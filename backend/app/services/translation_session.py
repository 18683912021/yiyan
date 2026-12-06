"""Single-worker session orchestration. No global transcription queue or audio files."""

import asyncio
import contextlib
import copy
import time
import uuid
from collections import OrderedDict

from fastapi import HTTPException

from app.services.audio_service import AudioPacketHeader, ProtocolError
from app.services.translation_asr import ASRError, VolcASRProvider
from app.services.translation_provider import create_provider, provider_ready
from app.services.translation_preview import TrackPreview
from app.services.asr_capacity import ASRCapacity
from app.services.translation_config import TranslationSettings
from app.services.translation_repository import TranslationRepository
from app.services.translation_service import TranslationError, TranslationService, matching_terms


TERMINAL = {"completed", "partial", "failed", "interrupted"}


class TranslationSessionContext:
    def __init__(self, manager, row, session):
        self.manager = manager
        self.repo = manager.repo
        self.settings = manager.settings
        self.id, self.user_id = str(row.id), row.user_id
        self.session = session
        self.tracks = {t["source"]: t for t in row.tracks}
        self.glossary = row.glossary_snapshot
        self.segments = OrderedDict()
        self.seq = {source: 0 for source in self.tracks}
        self.providers = {}
        self.asr_lease = None
        self.provider_generation = 0
        self.queues = {source: asyncio.Queue(maxsize=self.settings.max_pending_per_track) for source in self.tracks}
        self.previews = {source: TrackPreview(self) for source in self.tracks}
        self.workers = []
        self.lock = asyncio.Lock()
        self.command_results = OrderedDict()
        self.epoch = 0
        self.event_seq = 0
        self.ws = self.output = self.writer = None
        self.disconnect_task = None
        self.watchdog = None
        self.started_mono = None
        self.active_start = None
        self.active_duration_ms = 0
        self.last_capture_ms = 0
        self.interval_start = None
        self.next_packet_seq = {}
        self.last_offsets = {}
        self.rate_buckets = {}
        self.persistence_failed = False
        self.asr_failures = set()
        self.auxiliary_tasks = set()

    @property
    def status(self):
        return self.session["status"]

    async def attach(self, ws):
        # A reconnect may cancel the grace timer, but not an in-flight stop.
        async with self.lock:
            if self.ws is not None:
                raise HTTPException(409, "会话正在另一个连接使用")
            if self.disconnect_task:
                self.disconnect_task.cancel()
                self.disconnect_task = None
            self.epoch += 1
            self.ws = ws
            self.output = asyncio.Queue(maxsize=256)
            queue = self.output
            self.writer = asyncio.create_task(self._writer(ws, queue))

    async def _writer(self, ws, queue):
        try:
            while True:
                event, sent = await queue.get()
                try:
                    await asyncio.wait_for(ws.send_json(event), timeout=5)
                    if sent and not sent.done():
                        sent.set_result(None)
                finally:
                    queue.task_done()
        except asyncio.CancelledError:
            raise
        except Exception:
            with contextlib.suppress(Exception):
                await ws.close(code=1011)

    async def emit(self, event_type, *, wait=False, **payload):
        self.event_seq += 1
        event = {"type": event_type, "protocol": "translation.v1", "session_id": self.id,
                 "connection_epoch": self.epoch, "event_seq": self.event_seq, **copy.deepcopy(payload)}
        if self.output is None or not self.writer or self.writer.done():
            return
        sent = asyncio.get_running_loop().create_future() if wait else None
        try:
            await asyncio.wait_for(self.output.put((event, sent)), 2)
            if sent:
                await asyncio.wait_for(sent, 6)
        except asyncio.TimeoutError:
            # Durable state + a fresh snapshot recover final text. Never buffer an
            # unbounded token stream for a slow/disconnected desktop.
            if self.ws:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(self.ws.close(code=1013), 1)

    def _remember(self, segment):
        current = self.segments.get(segment["segment_id"])
        if current and (current["source_revision"], current["translation_revision"]) > (segment["source_revision"], segment["translation_revision"]):
            return
        self.segments[segment["segment_id"]] = segment
        self.segments.move_to_end(segment["segment_id"])
        # Keep pending and partial segments; complete history lives in the DB.
        while len(self.segments) > 200:
            removable = next((key for key, item in self.segments.items()
                              if item["translation_state"] in {"done", "error"} and not item.get("_unsaved")), None)
            if removable is None:
                break
            self.segments.pop(removable)

    async def snapshot(self):
        self.session = (await self.repo.get_session(self.id))[1]
        persisted = {s["segment_id"]: s for s in await self.repo.segments(self.id)}
        persisted.update(self.segments)
        segments = sorted(persisted.values(), key=lambda s: (s["start_ms"], s["source"], s["segment_seq"]))[-200:]
        await self.emit("session.snapshot", session=self.session, segments=segments)

    async def update_status(self, status, **values):
        if self.started_mono is not None:
            values.setdefault("duration_ms", max(self.last_capture_ms, int((time.monotonic() - self.started_mono) * 1000)))
        values.setdefault("active_duration_ms", self.active_duration_ms)
        self.session = await self.repo.update_session(self.id, status=status, **values)

    async def _persist(self, operation):
        for attempt in range(3):
            try:
                return await operation()
            except Exception:
                if attempt == 2:
                    self.persistence_failed = True
                    await self.emit("session.error", code="PERSISTENCE_FAILED", message="保存失败，请导出当前可用文本", retryable=True)
                    raise
                await asyncio.sleep(0.1 * (attempt + 1))

    def _spawn(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.auxiliary_tasks.add(task)
        task.add_done_callback(self.auxiliary_tasks.discard)
        return task

    async def _open_asr(self):
        self.provider_generation += 1
        generation = self.provider_generation
        # ACP1 sequence numbers and capture offsets belong to the logical session,
        # not an ASR/provider connection. Desktop keeps them across pause/reconnect.
        self.rate_buckets.clear()
        for source in self.tracks:
            keys = {}

            async def callback(result, src=source, ids=keys, gen=generation):
                if gen == self.provider_generation:
                    await self.on_asr(src, ids, result)

            async def on_error(code, src=source, gen=generation):
                from app.services.translation_preflight import provider_message
                if gen != self.provider_generation:
                    return
                self.asr_failures.add(code)
                await self.emit("session.error", code=code, source=src, message=provider_message(code), retryable=code not in {"ASR_AUTH_FAILED", "ASR_QUOTA_EXHAUSTED", "ASR_ACCOUNT_OVERDUE", "ASR_NOT_ENABLED"})
                if self.status == "live":
                    self._spawn(self.pause_for_error(code))

            provider = self.manager.make_asr(source, callback, on_error, self.tracks[source]["source_language"])
            self.providers[source] = provider
        try:
            self.asr_lease = await self.manager.capacity.acquire(len(self.providers))
            results = await asyncio.gather(*(provider.connect() for provider in self.providers.values()), return_exceptions=True)
            failure = next((result for result in results if isinstance(result, BaseException)), None)
            if failure:
                raise failure
            self.asr_lease.watch(lambda: self._spawn(self.pause_for_error("ASR_CAPACITY_UNAVAILABLE")))
        except BaseException:
            await asyncio.gather(*(p.close() for p in self.providers.values()), return_exceptions=True)
            self.providers.clear()
            await self._release_asr()
            raise

    async def _release_asr(self):
        lease, self.asr_lease = self.asr_lease, None
        if lease:
            await lease.close()

    def _start_workers(self):
        if not self.workers:
            self.workers = [asyncio.create_task(self._worker(source)) for source in self.tracks]

    async def start(self):
        if self.status != "preparing":
            raise HTTPException(409, "会话已经启动或结束")
        if not self.manager.translator.ready:
            raise TranslationError("TRANSLATION_NOT_CONFIGURED", False)
        await self._open_asr()
        self.started_mono = time.monotonic()
        self.active_start = time.monotonic()
        self._start_workers()
        await self.update_status("live", started_at=time.time())
        self.watchdog = asyncio.create_task(self._watch_duration())

    async def _watch_duration(self):
        await asyncio.sleep(self.settings.max_duration_seconds)
        async with self.lock:
            if self.status not in TERMINAL:
                await self.emit("session.error", code="SESSION_DURATION_LIMIT", message="已达到会话时长上限", retryable=False)
                await self.stop()

    async def feed(self, raw):
        if self.status != "live":
            raise ProtocolError("SESSION_NOT_LIVE", "会话尚未就绪或已暂停")
        header, pcm = AudioPacketHeader.decode(raw)
        if str(header.session_id) != self.id or header.source not in self.tracks:
            raise ProtocolError("INVALID_AUDIO_OWNER", "音频不属于当前会话或音轨")
        if header.kind != "realtime":
            raise ProtocolError("BACKFILL_NOT_SUPPORTED", "翻译会话不接收录音补传")
        if not pcm or len(pcm) % 2 or len(pcm) > 16000:
            raise ProtocolError("INVALID_AUDIO_FORMAT", "只接收 16 kHz PCM16 单声道，单包不超过 500 ms")
        expected = self.next_packet_seq.get(header.source, 0)
        if header.sequence < expected:
            raise ProtocolError("AUDIO_SEQUENCE", "重复或乱序的音频帧")
        if header.sequence > expected:
            await self.emit("metrics", source=header.source, missing_frames=header.sequence - expected)
        offset = header.capture_offset_us / 1000
        if offset < self.last_offsets.get(header.source, 0):
            raise ProtocolError("AUDIO_TIME", "采集时间不能倒退")
        if offset > self.settings.max_duration_seconds * 1000:
            raise ProtocolError("AUDIO_TIME", "音频超过会话时长上限")
        now = time.monotonic()
        tokens, updated = self.rate_buckets.get(header.source, (64000.0, now))
        tokens = min(64000, tokens + (now - updated) * 35200)
        if tokens < len(pcm):
            raise ProtocolError("AUDIO_RATE_LIMIT", "音频发送速度超过实时上限")
        self.rate_buckets[header.source] = (tokens - len(pcm), now)
        try:
            await self.providers[header.source].feed(pcm, offset)
        except ASRError as exc:
            self.asr_failures.add(exc.code)
            self._spawn(self.pause_for_error(exc.code))
            raise
        self.next_packet_seq[header.source] = header.sequence + 1
        self.last_offsets[header.source] = offset
        self.last_capture_ms = max(self.last_capture_ms, round(offset + len(pcm) / 32))

    async def on_asr(self, source, keys, result):
        if not result.text.strip() or self.status in TERMINAL:
            return
        if len(result.text) > self.settings.max_source_chars:
            await self.emit("session.error", code="SOURCE_TEXT_LIMIT", message="识别段过长，已暂停采集", retryable=False)
            self._spawn(self.pause_for_error("SOURCE_TEXT_LIMIT"))
            return
        segment = keys.get(result.key)
        if segment and segment["asr_state"] == "final":
            return
        if segment is None:
            if sum(self.seq.values()) >= self.settings.max_segments:
                self._spawn(self.pause_for_error("SEGMENT_LIMIT"))
                return
            self.seq[source] += 1
            segment = {
                "session_id": self.id, "segment_id": str(uuid.uuid4()), "source": source,
                "segment_seq": self.seq[source], "start_ms": result.start_ms, "end_ms": result.end_ms,
                "time_precision": result.time_precision, **{k: self.tracks[source][k] for k in ("source_language", "target_language")},
                "source_text": "", "source_revision": 0, "translation_text": "", "translation_revision": 0,
                "request_id": None, "asr_state": "partial", "translation_state": "pending", "error_code": None, "can_retry": False,
            }
            keys[result.key] = segment
        segment.update(source_text=result.text, source_revision=segment["source_revision"] + 1,
                       end_ms=result.end_ms, time_precision=result.time_precision)
        if result.final or self.status == "live":
            self.previews[source].observe(segment, result.final)
        self._remember(segment)
        if not result.final:
            await self.emit("transcript.partial", segment=segment)
            return
        segment.update(asr_state="final", translation_revision=1, request_id=str(uuid.uuid4()))
        try:
            await self._persist(lambda: self.repo.save_source(segment))
        except Exception:
            self._spawn(self.pause_for_error("PERSISTENCE_FAILED"))
            return
        await self.emit("transcript.final", segment=segment)
        queue = self.queues[source]
        try:
            queue.put_nowait(segment)
        except asyncio.QueueFull:
            segment.update(translation_state="error", error_code="TRANSLATION_BACKPRESSURE", can_retry=True)
            await self._persist(lambda: self.repo.update_segment(segment))
            await self.emit("segment.error", segment=segment, retryable=True)
            self._spawn(self.pause_for_error("TRANSLATION_BACKPRESSURE"))

    async def _worker(self, source):
        queue = self.queues[source]
        while True:
            segment = await queue.get()
            try:
                await self.manager.translate(segment, self.glossary, self.emit)
                self._remember(segment)
            except asyncio.CancelledError:
                segment.update(translation_state="error", error_code="TRANSLATION_INTERRUPTED", can_retry=True)
                with contextlib.suppress(Exception):
                    await self.repo.update_segment(segment)
                    await self.emit("segment.error", segment=segment, retryable=True)
                raise
            except Exception:
                self.persistence_failed = True
                segment.update(translation_state="error", error_code="PERSISTENCE_FAILED", can_retry=True, _unsaved=True)
                await self.emit("session.error", code="PERSISTENCE_FAILED", message="翻译结果保存失败", retryable=True)
                await self.emit("segment.error", segment=segment, retryable=False)
                self._spawn(self.pause_for_error("PERSISTENCE_FAILED"))
            finally:
                queue.task_done()

    async def _close_asr(self):
        providers, self.providers = self.providers, {}
        results = await asyncio.gather(*(provider.finish() for provider in providers.values()), return_exceptions=True)
        if any(isinstance(result, BaseException) for result in results):
            self.asr_failures.add("ASR_DRAIN_FAILED")
            await asyncio.gather(*(provider.close() for provider in providers.values()), return_exceptions=True)
            await self.emit("session.error", code="ASR_DRAIN_FAILED", message="语音识别未完整结束，已保存可用字幕", retryable=False)
        await self._release_asr()
        for preview in self.previews.values():
            preview.stop()
        for segment in list(self.segments.values()):
            if segment["asr_state"] == "partial":
                segment.pop("preview_text", None)
                segment.update(asr_state="interrupted", translation_state="error", error_code="ASR_INCOMPLETE", can_retry=False)
                await self._persist(lambda item=segment: self.repo.save_source(item))
                await self.emit("segment.error", segment=segment, retryable=False)

    def _stop_active_clock(self):
        if self.active_start is not None:
            self.active_duration_ms += int((time.monotonic() - self.active_start) * 1000)
            self.active_start = None

    async def pause(self, reason="paused"):
        if self.status == "paused":
            return
        if self.status != "live":
            raise HTTPException(409, "当前状态不能暂停")
        self._stop_active_clock()
        await self.update_status("paused")
        await self._close_asr()
        self.interval_start = {"type": reason, "start_ms": self.session["duration_ms"], "end_ms": None}
        intervals = list(self.session.get("intervals", [])) + [self.interval_start]
        await self.update_status("paused", intervals=intervals)

    async def pause_for_error(self, code):
        async with self.lock:
            if self.status == "live":
                await self.pause(code)
                await self.emit("session.paused", session=self.session, reason=code)

    async def resume(self):
        if self.status not in {"paused", "reconnecting"}:
            raise HTTPException(409, "当前状态不能恢复")
        await self._open_asr()
        intervals = copy.deepcopy(self.session.get("intervals", []))
        if intervals and intervals[-1].get("end_ms") is None:
            intervals[-1]["end_ms"] = int((time.monotonic() - self.started_mono) * 1000)
        self.interval_start = None
        self.active_start = time.monotonic()
        await self.update_status("live", intervals=intervals)

    async def stop(self, disconnected=False):
        if self.status in TERMINAL:
            await self.emit("session.completed", session=self.session, wait=True)
            return
        self._stop_active_clock()
        await self.update_status("draining")
        await self.emit("session.draining", session=self.session)
        await self._close_asr()
        try:
            await asyncio.wait_for(asyncio.gather(*(queue.join() for queue in self.queues.values())), self.settings.drain_timeout_seconds)
        except asyncio.TimeoutError:
            for worker in self.workers:
                worker.cancel()
            await asyncio.gather(*self.workers, return_exceptions=True)
            self.workers.clear()
            for queue in self.queues.values():
                while not queue.empty():
                    segment = queue.get_nowait()
                    segment.update(translation_state="error", error_code="TRANSLATION_DRAIN_TIMEOUT", can_retry=True)
                    await self._persist(lambda item=segment: self.repo.update_segment(item))
                    await self.emit("segment.error", segment=segment, retryable=True)
                    queue.task_done()
        for worker in self.workers:
            worker.cancel()
        await asyncio.gather(*self.workers, return_exceptions=True)
        self.workers.clear()
        if self.watchdog and self.watchdog is not asyncio.current_task():
            self.watchdog.cancel()
        self.session = (await self.repo.get_session(self.id))[1]
        if self.interval_start:
            intervals = copy.deepcopy(self.session.get("intervals", []))
            if intervals and intervals[-1].get("end_ms") is None:
                intervals[-1]["end_ms"] = max(self.last_capture_ms, int((time.monotonic() - self.started_mono) * 1000))
            self.session = await self.repo.update_session(self.id, intervals=intervals)
        if self.asr_failures:
            intervals = list(self.session.get("intervals", [])) + [{
                "type": "asr_error", "start_ms": self.session["duration_ms"], "end_ms": self.session["duration_ms"],
                "codes": sorted(self.asr_failures),
            }]
            self.session = await self.repo.update_session(self.id, intervals=intervals)
        status = "interrupted" if disconnected else "partial" if self.session["error_count"] or self.persistence_failed or self.asr_failures else "completed"
        await self.update_status(status, ended_at=time.time())
        await self.emit("session.completed", session=self.session, wait=True)
        self.manager.contexts.pop(self.id, None)

    async def command(self, command):
        async with self.lock:
            command_id = command.command_id
            action = command.type
            if command_id in self.command_results:
                old_action, event = self.command_results[command_id]
                if old_action != action:
                    raise HTTPException(409, "command_id 已用于其他命令")
                await self.emit(event, session=self.session)
                return
            if action == "session.start":
                await self.start()
                event = "session.started"
            elif action == "session.resume":
                await self.resume()
                event = "session.resumed"
            elif action == "session.pause":
                await self.pause()
                event = "session.paused"
            else:
                await self.stop()
                event = "session.completed"
            if action != "session.stop":
                await self.emit(event, session=self.session)
            self.command_results[command_id] = (action, event)
            if len(self.command_results) > 100:
                self.command_results.popitem(last=False)
            if action in {"session.start", "session.resume"}:
                await self.snapshot()

    async def detach(self):
        self.ws = None
        self.output = None
        if self.writer:
            self.writer.cancel()
            await asyncio.gather(self.writer, return_exceptions=True)
        self.writer = None
        if self.status == "preparing":
            self.manager.contexts.pop(self.id, None)
            await self.shutdown()
            return
        if self.status in TERMINAL:
            return
        async with self.lock:
            if self.status == "live":
                await self.pause("disconnected")
            await self.update_status("reconnecting")

        async def expire():
            await asyncio.sleep(self.settings.reconnect_grace_seconds)
            async with self.lock:
                if self.ws is None and self.status not in TERMINAL:
                    await self.stop(disconnected=True)
        self.disconnect_task = asyncio.create_task(expire())

    async def shutdown(self):
        for preview in self.previews.values():
            preview.stop()
        if self.disconnect_task:
            self.disconnect_task.cancel()
        if self.watchdog:
            self.watchdog.cancel()
        for task in self.auxiliary_tasks:
            task.cancel()
        await asyncio.gather(*self.auxiliary_tasks, return_exceptions=True)
        await asyncio.gather(*(p.close() for p in self.providers.values()), return_exceptions=True)
        await self._release_asr()
        for worker in self.workers:
            worker.cancel()
        await asyncio.gather(*self.workers, return_exceptions=True)
        if self.writer:
            self.writer.cancel()
            await asyncio.gather(self.writer, return_exceptions=True)


class TranslationSessionManager:
    def __init__(self, repo=None, translator=None, asr_factory=None, settings=None):
        self.repo = repo or TranslationRepository()
        self.translator = translator or TranslationService()
        self.asr_factory = asr_factory or create_provider
        # Non-default providers are an explicit dependency injection (e.g. tests),
        # never an automatic production fallback for missing credentials.
        self.asr_configured = provider_ready if asr_factory is None else (VolcASRProvider.is_configured if asr_factory is VolcASRProvider else lambda: True)
        self.settings = settings or TranslationSettings.from_env()
        self.capacity = ASRCapacity(self.settings.max_asr_connections, local=True if asr_factory is not None else None)
        self.semaphore = asyncio.Semaphore(self.settings.max_model_concurrency)
        self.preview_slots = asyncio.Semaphore(max(1, self.settings.max_model_concurrency // 2))
        self.active_previews = set()
        self.contexts = {}
        self.lock = asyncio.Lock()
        self.retry_tasks = set()
        from app.services.translation_preflight import ProviderPreflight
        self.preflight = ProviderPreflight(self)

    def make_asr(self, source, callback, on_error, language="zh"):
        if self.asr_factory is create_provider:
            return self.asr_factory(source, callback, on_error, language)
        return self.asr_factory(source, callback, on_error)

    def configuration(self):
        return {"asr": bool(self.asr_configured()), "translation": bool(self.translator.ready)}

    def require_configuration(self):
        configured = self.configuration()
        if not all(configured.values()):
            missing = "语音识别" if not configured["asr"] else "翻译模型"
            raise HTTPException(503, f"{missing}服务未配置，请完成后端服务配置后再开始翻译")

    async def save_translation(self, segment, **extra):
        for attempt in range(3):
            try:
                return await self.repo.update_segment(segment, **extra)
            except Exception:
                if attempt == 2:
                    raise
                await asyncio.sleep(0.1 * (attempt + 1))

    async def acquire(self, session_id, user_id, ws, allow_terminal=False):
        async with self.lock:
            row, session = await self.repo.get_session(session_id)
            if row.user_id != user_id:
                raise HTTPException(404, "翻译会话不存在")
            context = self.contexts.get(str(session_id))
            if context is None:
                if allow_terminal and session["status"] in TERMINAL:
                    context = TranslationSessionContext(self, row, session)
                    await context.attach(ws)
                    return context
                if session["status"] != "preparing":
                    raise HTTPException(409, "会话已结束或服务重启，请创建新会话")
                if len(self.contexts) >= self.settings.max_sessions or sum(c.user_id == user_id for c in self.contexts.values()) >= self.settings.max_sessions_per_user:
                    raise HTTPException(429, "同时进行的翻译会话过多")
                context = TranslationSessionContext(self, row, session)
                self.contexts[str(session_id)] = context
            await context.attach(ws)
            return context

    async def translate(self, segment, glossary, emit=None):
        for attempt in range(2):
            await self._translate_once(segment, glossary, emit)
            if segment["translation_state"] != "error" or not segment.get("can_retry") or attempt:
                return
            await asyncio.sleep(0.3)
            try:
                retried = await self.repo.retry(uuid.UUID(segment["session_id"]), uuid.UUID(segment["segment_id"]),
                                               expected_revision=segment["translation_revision"])
            except HTTPException as exc:
                # A user's retry can win the race with this bounded automatic retry.
                # Its newer attempt owns the segment; this is not a storage failure.
                if exc.status_code == 409:
                    return
                raise
            segment.update(retried)

    async def _translate_once(self, segment, glossary, emit=None):
        if self.semaphore.locked() and self.active_previews:
            next(iter(self.active_previews)).cancel()
        async with self.semaphore:
            started = time.monotonic()
            segment.update(translation_state="streaming", error_code=None, can_retry=False)
            if not await self.save_translation(segment):
                return
            if emit:
                await emit("translation.started", segment=segment)
            recent = await self.repo.preceding_segments(segment)
            context = [{"source": s["source_text"][:1500], "translation": s["translation_text"][:1500]}
                       for s in recent if s["source"] == segment["source"] and s["translation_state"] == "done"
                       and s["segment_seq"] < segment["segment_seq"]][-4:]
            terms = matching_terms(segment, glossary)
            try:
                index = 0
                async for delta in self.translator.stream(segment, context, terms, self.settings.max_output_tokens):
                    segment["translation_text"] += delta
                    if emit:
                        await emit("translation.delta", segment_id=segment["segment_id"], source=segment["source"],
                                   source_revision=segment["source_revision"], translation_revision=segment["translation_revision"],
                                   request_id=segment["request_id"], chunk_index=index, delta=delta)
                    index += 1
                segment.update(translation_state="done", error_code=None, can_retry=False)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                segment.update(translation_state="error", error_code=exc.code if isinstance(exc, TranslationError) else "TRANSLATION_FAILED",
                               can_retry=exc.retryable if isinstance(exc, TranslationError) else True)
            segment.pop("preview_text", None)
            if not await self.save_translation(segment, model_latency_ms=int((time.monotonic() - started) * 1000),
                                                  terms_used=[e["source_term"] for e in terms]):
                return
            if emit:
                await emit("translation.final" if segment["translation_state"] == "done" else "segment.error", segment=segment)
            await self.repo.refresh_terminal_status(segment["session_id"])

    async def retry(self, row, segment):
        context = self.contexts.get(str(row.id))
        if context and context.status not in TERMINAL:
            context._remember(segment)
            context._start_workers()
            try:
                context.queues[segment["source"]].put_nowait(segment)
            except asyncio.QueueFull:
                segment.update(translation_state="error", error_code="TRANSLATION_BACKPRESSURE", can_retry=True)
                await self.repo.update_segment(segment)
                raise HTTPException(429, "待翻译字幕过多，请稍后重试")
        else:
            if len(self.retry_tasks) >= self.settings.max_model_concurrency * 4:
                segment.update(translation_state="error", error_code="TRANSLATION_BACKPRESSURE", can_retry=True)
                await self.repo.update_segment(segment)
                raise HTTPException(429, "重试任务过多")
            task = asyncio.create_task(self._historical_retry(segment, row.glossary_snapshot))
            self.retry_tasks.add(task)
            task.add_done_callback(self.retry_tasks.discard)

    async def _historical_retry(self, segment, glossary):
        try:
            await self.translate(segment, glossary)
        except BaseException as exc:
            if not isinstance(exc, (Exception, asyncio.CancelledError)):
                raise
            segment.update(translation_state="error", error_code=("TRANSLATION_INTERRUPTED" if isinstance(exc, asyncio.CancelledError)
                                                                  else "PERSISTENCE_FAILED"), can_retry=True)
            # Keep any generated text and settle the durable attempt. A complete
            # database outage is recovered by recover_after_restart; never leave
            # an unobserved background task exception or claim successful saving.
            with contextlib.suppress(Exception):
                await self.save_translation(segment)
                await self.repo.refresh_terminal_status(segment["session_id"])
            if isinstance(exc, asyncio.CancelledError):
                raise

    async def close(self):
        await asyncio.gather(*(c.shutdown() for c in list(self.contexts.values())), return_exceptions=True)
        for task in self.retry_tasks:
            task.cancel()
        await asyncio.gather(*self.retry_tasks, return_exceptions=True)
        self.contexts.clear()
        await self.translator.close()


manager = TranslationSessionManager()
