"""Deterministic providers for integration tests only, never imported by app code.

Real Chromium fake-device PCM still crosses Worklet, IPC, ACP1 and the WebSocket.
These fixtures test orchestration, not ASR accuracy or model quality.
"""
import asyncio
from app.services.translation_asr import ASRResult


class FixtureASR:
    def __init__(self, source, callback, on_error):
        self.callback = callback
        self.frames = 0
        self.start_ms = 0
        self.end_ms = 0

    async def connect(self):
        pass

    async def feed(self, pcm, capture_ms):
        self.frames += 1
        self.end_ms = int(capture_ms + len(pcm) / 32)
        if self.frames == 1:
            self.start_ms = int(capture_ms)
        if self.frames in (5, 10):
            await self.callback(ASRResult("first", "E2E fixture: first sentence.", self.frames == 10,
                                          self.start_ms, self.end_ms, "estimated"))
        if self.frames == 11:
            await self.callback(ASRResult("tail", "E2E fixture: tail sentence.", False,
                                          self.end_ms, None, "estimated"))

    async def finish(self):
        if self.frames >= 11:
            await self.callback(ASRResult("tail", "E2E fixture: tail sentence.", True,
                                          self.start_ms + 400, self.end_ms, "estimated"))

    async def close(self):
        pass


class FixtureTranslator:
    ready = True

    async def stream(self, segment, context, terms, max_tokens):
        for chunk in ("测试译文：", segment["source_text"]):
            await asyncio.sleep(0.03)
            yield chunk

    async def close(self):
        pass
