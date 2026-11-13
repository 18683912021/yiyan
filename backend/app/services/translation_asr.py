"""Volcengine bidirectional ASR adapter with utterance finals and capture-time mapping.

Unlike the legacy adapter, this keeps the connection alive across sentences, does
not write audio to disk, and drains the provider's final response before closing.
"""

import asyncio
import gzip
import json
import os
import ssl
import struct
import uuid
from dataclasses import dataclass

import websockets

from app.services.upstream_network import create_client_ssl_context, network_error_code, network_policy


class ASRError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


@dataclass
class ASRResult:
    key: str
    text: str
    final: bool
    start_ms: int
    end_ms: int | None
    time_precision: str = "provider"


def decode_response(raw: bytes):
    if len(raw) < 8:
        raise ASRError("ASR_INVALID_FRAME")
    offset = (raw[0] & 15) * 4
    kind, flags, compression = raw[1] >> 4, raw[1] & 15, raw[2] & 15
    if raw[0] >> 4 != 1 or offset < 4 or offset > len(raw) or compression not in {0, 1}:
        raise ASRError("ASR_INVALID_FRAME")
    if kind == 15:
        if len(raw) < offset + 8:
            raise ASRError("ASR_INVALID_FRAME")
        raise ASRError("ASR_PROVIDER_ERROR")
    if kind != 9:
        raise ASRError("ASR_INVALID_FRAME")
    if raw[2] >> 4 != 1 or flags not in {0, 1, 2, 3}:
        raise ASRError("ASR_INVALID_FRAME")
    if flags & 1:
        offset += 4
    if len(raw) < offset + 4:
        raise ASRError("ASR_INVALID_FRAME")
    size = struct.unpack_from(">I", raw, offset)[0]
    payload = raw[offset + 4:offset + 4 + size]
    if len(payload) != size:
        raise ASRError("ASR_INVALID_FRAME")
    try:
        if compression == 1:
            payload = gzip.decompress(payload)
        packet = json.loads(payload)
        if not isinstance(packet, dict):
            raise ValueError()
    except (OSError, ValueError, EOFError) as exc:
        raise ASRError("ASR_INVALID_FRAME") from exc
    # Current v3 recognition payloads usually omit code; never interpret an
    # explicitly failed response as an initialization acknowledgement.
    if "code" in packet and packet["code"] not in {0, 20000000}:
        raise ASRError("ASR_PROVIDER_ERROR")
    return packet, bool(flags & 2)


class VolcASRProvider:
    @staticmethod
    def is_configured():
        return bool(os.getenv("VOLC_API_KEY", "").strip())

    def __init__(self, source, callback, on_error):
        self.source, self.callback, self.on_error = source, callback, on_error
        self.ws = None
        self.queue = asyncio.Queue(maxsize=100)
        self.tasks = []
        # The initial full-client request implicitly consumes sequence 1 even
        # without a sequence field. PCM packets continue with 2, 3, ..., -N.
        self.sequence = 2
        self.finishing = False
        self.done = asyncio.Event()
        self.initialized = asyncio.Event()
        self.failure = None
        self.terminal_received = False
        self.total_ms = 0.0
        self.mapping = []  # contiguous ASR clock ranges -> original capture clock
        self.seen = {}
        self.fallback = None

    @property
    def ready(self):
        return self.is_configured()

    async def connect(self):
        if not self.ready:
            raise ASRError("ASR_NOT_CONFIGURED")
        try:
            ctx = create_client_ssl_context(os.getenv("ASR_CA_FILE") or None)
        except (OSError, ssl.SSLError) as exc:
            raise ASRError("ASR_TLS_ERROR") from exc
        request_id = str(uuid.uuid4())
        try:
            await self._connect(ctx, request_id)
        except BaseException:
            await self.close()
            raise

    async def _connect(self, ctx, request_id):
        endpoint = os.getenv("TRANSLATION_ASR_ENDPOINT", "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel")
        policy = network_policy("ASR", endpoint)
        try:
            self.ws = await websockets.connect(
                endpoint,
                additional_headers={
                    "X-Api-Key": os.environ["VOLC_API_KEY"],
                    "X-Api-Resource-Id": os.getenv("TRANSLATION_ASR_RESOURCE", "volc.seedasr.sauc.duration"),
                    "X-Api-Request-Id": request_id,
                    "X-Api-Connect-Id": request_id,
                }, ssl=ctx, open_timeout=8, close_timeout=3, max_size=2 * 1024 * 1024,
                proxy=policy["proxy"] or (True if policy["trust_env"] else None),
            )
        except Exception as exc:
            response = getattr(exc, "response", None)
            status = getattr(response, "status_code", None)
            raise ASRError("ASR_AUTH_FAILED" if status in {401, 403} else network_error_code(exc, "ASR", policy)) from exc
        config = {
            "user": {"uid": "translation-session"},
            "audio": {"format": "pcm", "rate": 16000, "bits": 16, "channel": 1},
            "request": {"model_name": "bigmodel", "enable_itn": True, "enable_punc": True,
                        "end_window_size": 800, "show_utterances": True, "result_type": "full"},
        }
        # Source language is a translation expectation. Do not pretend an unsupported
        # provider parameter can force recognition into Chinese or English.
        payload = gzip.compress(json.dumps(config).encode())
        await self.ws.send(bytes([0x11, 0x10, 0x11, 0]) + struct.pack(">I", len(payload)) + payload)
        self.tasks = [asyncio.create_task(self._send()), asyncio.create_task(self._receive())]
        try:
            await asyncio.wait_for(self.initialized.wait(), 4)
        except asyncio.TimeoutError as exc:
            raise ASRError("ASR_INIT_TIMEOUT") from exc
        if self.failure:
            raise ASRError(self.failure)

    async def feed(self, pcm, capture_ms):
        if self.finishing or self.failure or not self.ws:
            raise ASRError("ASR_NOT_RUNNING")
        try:
            self.queue.put_nowait(pcm)
        except asyncio.QueueFull as exc:
            raise ASRError("ASR_BACKPRESSURE") from exc
        duration = len(pcm) / 32.0
        # Mappings coalesce only when both clocks are contiguous, preserving silence,
        # paused intervals and missing frames without inventing precise timestamps.
        item = (self.total_ms, self.total_ms + duration, float(capture_ms))
        if self.mapping and abs(self.mapping[-1][1] - item[0]) < 0.01 and abs(
                self.mapping[-1][2] + self.mapping[-1][1] - self.mapping[-1][0] - item[2]) < 1:
            previous = self.mapping[-1]
            self.mapping[-1] = (previous[0], item[1], previous[2])
        else:
            self.mapping.append(item)
        self.total_ms += duration

    def capture_time(self, time_ms, *, end=False):
        for first, last, capture in reversed(self.mapping):
            inside = first < time_ms <= last if end else first <= time_ms < last
            if inside:
                return max(0, round(capture + time_ms - first))
        if self.mapping:
            first, last, capture = self.mapping[-1]
            return max(0, round(capture + min(max(time_ms - first, 0), last - first)))
        return 0

    async def _send(self):
        buffer = bytearray()
        try:
            while True:
                try:
                    pcm = await asyncio.wait_for(self.queue.get(), 0.2) if buffer else await self.queue.get()
                except asyncio.TimeoutError:
                    await self._send_audio(bytes(buffer))
                    buffer.clear()
                    continue
                try:
                    final = pcm is None
                    if final:
                        await self._send_audio(bytes(buffer), final=True)
                        return
                    buffer.extend(pcm)
                    # Official API recommends 100–200 ms packets. Desktop uses
                    # 40 ms ACP1 frames; aggregate without losing the final tail.
                    while len(buffer) >= 6400:
                        await self._send_audio(bytes(buffer[:6400]))
                        del buffer[:6400]
                finally:
                    self.queue.task_done()
        except asyncio.CancelledError:
            raise
        except Exception:
            await self._fail("ASR_CONNECTION_LOST")

    async def _send_audio(self, payload, final=False):
        flags = 3 if final else 1
        seq = -self.sequence if final else self.sequence
        await self.ws.send(bytes([0x11, 0x20 | flags, 0, 0]) + struct.pack(">iI", seq, len(payload)) + payload)
        self.sequence += 1

    async def _fail(self, code):
        if self.failure:
            return
        self.failure = code
        self.initialized.set()
        self.done.set()
        await self.on_error(code)

    async def _receive(self):
        try:
            async for raw in self.ws:
                if not isinstance(raw, bytes):
                    raise ASRError("ASR_INVALID_FRAME")
                packet, last = decode_response(raw)
                if packet is None:
                    continue
                if last and not self.finishing:
                    raise ASRError("ASR_UNEXPECTED_END")
                self.initialized.set()
                result = packet.get("result", {})
                if isinstance(result, list):
                    result = result[0] if result else {}
                utterances = result.get("utterances") or []
                if utterances:
                    for utterance in utterances:
                        text = utterance.get("text", "").strip()
                        if not text:
                            continue
                        start = utterance.get("start_time")
                        end = utterance.get("end_time")
                        precise = isinstance(start, (int, float)) and isinstance(end, (int, float))
                        key = str(start) if isinstance(start, (int, float)) else str(utterance.get("id", "current"))
                        final = bool(utterance.get("definite")) or last
                        signature = (text, final)
                        if self.seen.get(key) == signature:
                            continue
                        # A previously definite utterance is immutable for v1.
                        if self.seen.get(key, (None, False))[1]:
                            continue
                        self.seen[key] = signature
                        await self.callback(ASRResult(key, text, final,
                            self.capture_time(start or 0), self.capture_time(end, end=True) if precise else None,
                            "provider" if precise else "estimated"))
                elif result.get("text"):
                    text = result["text"].strip()
                    self.fallback = ASRResult("cumulative", text, last,
                        self.capture_time(0), self.capture_time(self.total_ms, end=True), "estimated")
                    if self.seen.get("cumulative") != (text, last):
                        self.seen["cumulative"] = (text, last)
                        await self.callback(self.fallback)
                if last:
                    self.terminal_received = True
                    self.done.set()
                    return
            await self._fail("ASR_CONNECTION_LOST")
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await self._fail(exc.code if isinstance(exc, ASRError) else "ASR_PROVIDER_ERROR")
        finally:
            self.done.set()

    async def finish(self):
        if self.finishing:
            return
        self.finishing = True
        try:
            await asyncio.wait_for(self.queue.put(None), 3)
            await asyncio.wait_for(self.done.wait(), 8)
        except asyncio.TimeoutError:
            await self._fail("ASR_DRAIN_TIMEOUT")
        finally:
            await self.close()

    async def close(self):
        self.finishing = True
        current = asyncio.current_task()
        for task in self.tasks:
            if task is not current:
                task.cancel()
        await asyncio.gather(*(t for t in self.tasks if t is not current), return_exceptions=True)
        if self.ws:
            await self.ws.close()
            self.ws = None
