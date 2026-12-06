"""One replaceable live translation per audio track. Only final translations are stored."""
import asyncio
import logging
from contextlib import aclosing

from app.services.translation_service import matching_terms

logger = logging.getLogger(__name__)


class TrackPreview:
    def __init__(self, session):
        self.session = session
        self.segment = None
        self.task = None
        self.request_source = ""
        self.shown_source = ""
        self.next_request_at = 0.0

    def stop(self):
        if self.task and not self.task.done():
            self.task.cancel()
        self.task = self.segment = None
        self.request_source = self.shown_source = ""

    def observe(self, segment, final):
        text = segment["source_text"]
        if self.segment is not segment:
            if final:
                segment.pop("preview_text", None)
                return
            self.stop()
            self.segment = segment
        if not text.startswith(self.shown_source):
            segment.pop("preview_text", None)
            self.shown_source = ""
        if final:
            self.stop()
            return
        if self.task and not self.task.done():
            if text.startswith(self.request_source):
                return
            self.task.cancel()
            self.task = None
            self.request_source = ""
        if text != self.request_source and sum(c.isalnum() for c in text) >= 4:
            self.task = self.session._spawn(self._run(segment))

    async def _run(self, segment):
        loop = asyncio.get_running_loop()
        manager = self.session.manager
        # A fixed first deadline coalesces fast updates without waiting for silence.
        await asyncio.sleep(0.12)
        while self.segment is segment and segment["source_text"] != self.request_source:
            await asyncio.sleep(max(0, self.next_request_at - loop.time()))
            if manager.preview_slots.locked() or manager.semaphore.locked():
                await asyncio.sleep(0.2)
                continue
            self.request_source = segment["source_text"]
            self.next_request_at = loop.time() + 1.2
            request = dict(segment, operation="preview")
            async with manager.preview_slots, manager.semaphore:
                task = asyncio.current_task()
                manager.active_previews.add(task)
                try:
                    async with asyncio.timeout(5):
                        await self._stream(segment, request)
                except Exception as exc:
                    # A failed speculative request leaves the normal final path available.
                    logger.debug("Live translation preview skipped (%s)", type(exc).__name__)
                finally:
                    manager.active_previews.discard(task)

    async def _stream(self, segment, request):
        manager = self.session.manager
        terms = matching_terms(request, self.session.glossary)
        stream = manager.translator.stream(request, [], terms, min(384, manager.settings.max_output_tokens))
        text = ""
        last_sent = 0.0
        source = request["source_text"]

        def current():
            return (self.session.status == "live" and self.task is asyncio.current_task() and self.segment is segment
                    and segment["asr_state"] == "partial" and segment["source_text"].startswith(source))

        async def publish():
            self.shown_source = source
            segment["preview_text"] = text
            await self.session.emit("translation.preview", segment=segment)

        async with aclosing(stream):
            async for delta in stream:
                if not current():
                    return
                text += delta
                now = asyncio.get_running_loop().time()
                if now - last_sent >= 0.10 and len(text) >= len(segment.get("preview_text", "")):
                    await publish()
                    last_sent = now
        if current() and text and text != segment.get("preview_text"):
            await publish()
