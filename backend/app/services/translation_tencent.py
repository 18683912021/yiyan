"""Tencent adapter for translation sessions, preserving the capture clock.

Implements the Tencent ASR v2 signing, chunking and pacing protocol.
No credentials or signed URLs are logged or sent to the desktop.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from urllib.parse import urlencode

import websockets

from app.services.translation_asr import ASRError, ASRResult, VolcASRProvider
from app.services.upstream_network import network_error_code, network_policy

ENGINES = {"zh": "16k_zh", "en": "16k_en", "ja": "16k_ja", "ko": "16k_ko",
           "fr": "16k_fr", "de": "16k_de", "es": "16k_es"}
ERRORS = {4001: "ASR_CONFIG_ERROR", 4002: "ASR_AUTH_FAILED", 4003: "ASR_NOT_ENABLED",
          4004: "ASR_QUOTA_EXHAUSTED", 4005: "ASR_ACCOUNT_OVERDUE", 4006: "ASR_CONCURRENCY_LIMIT",
          4007: "ASR_AUDIO_INVALID", 4008: "ASR_AUDIO_TIMEOUT", 6001: "ASR_REGION_ERROR"}


def signed_url(app_id, secret_id, secret_key, voice_id, language="zh", *, timestamp=None, nonce=None):
    if not app_id.isascii() or not app_id.isdigit() or not secret_id or not secret_key:
        raise ASRError("ASR_NOT_CONFIGURED")
    if language not in ENGINES:
        raise ASRError("ASR_LANGUAGE_UNSUPPORTED")
    now = int(time.time()) if timestamp is None else timestamp
    params = {"convert_num_mode": 1, "engine_model_type": ENGINES[language], "expired": now + 3600,
              "filter_empty_result": 0, "filter_punc": 0, "needvad": 1,
              "nonce": secrets.randbelow(1_000_000_000) if nonce is None else nonce,
              "secretid": secret_id, "timestamp": now,
              "voice_format": 1, "voice_id": voice_id}
    if language in {"zh", "en"}:
        params["vad_silence_time"] = 600
    ordered = sorted(params.items())
    path = f"asr.cloud.tencent.com/asr/v2/{app_id}"
    canonical = path + "?" + "&".join(f"{k}={v}" for k, v in ordered)
    signature = base64.b64encode(hmac.new(secret_key.encode(), canonical.encode(), hashlib.sha1).digest()).decode()
    return "wss://" + path + "?" + urlencode(ordered + [("signature", signature)])


class TencentASRProvider(VolcASRProvider):
    """Reuse bounded buffering, capture mapping and cleanup; replace wire protocol."""
    @staticmethod
    def is_configured():
        return all(os.getenv(f"TENCENT_ASR_{key}", "").strip() for key in ("APP_ID", "SECRET_ID", "SECRET_KEY"))

    def __init__(self, source, callback, on_error, language="zh"):
        super().__init__(source, callback, on_error)
        self.language = language
        self.voice_id = ""
        self.next_send_at = 0.0

    def _parse(self, raw):
        if not isinstance(raw, str):
            raise ASRError("ASR_INVALID_FRAME")
        try:
            packet = json.loads(raw)
        except ValueError:
            raise ASRError("ASR_INVALID_FRAME") from None
        if not isinstance(packet, dict) or type(packet.get("code")) is not int:
            raise ASRError("ASR_INVALID_FRAME")
        if packet.get("voice_id") not in (None, self.voice_id):
            raise ASRError("ASR_INVALID_FRAME")
        if packet["code"]:
            raise ASRError(ERRORS.get(packet["code"], "ASR_PROVIDER_ERROR"))
        return packet

    async def _connect(self, ctx, request_id):
        self.voice_id = request_id
        endpoint = signed_url(*(os.getenv(f"TENCENT_ASR_{k}", "").strip()
                                for k in ("APP_ID", "SECRET_ID", "SECRET_KEY")), request_id, self.language)
        policy = network_policy("ASR", "wss://asr.cloud.tencent.com")
        try:
            self.ws = await websockets.connect(endpoint, ssl=ctx, ping_interval=20, ping_timeout=10,
                open_timeout=8, close_timeout=3, max_size=4 * 1024 * 1024,
                proxy=policy["proxy"] or (True if policy["trust_env"] else None))
            ack = self._parse(await asyncio.wait_for(self.ws.recv(), 8))
            if ack.get("result") or ack.get("final"):
                raise ASRError("ASR_INVALID_FRAME")
        except ASRError:
            raise
        except Exception as exc:
            raise ASRError(network_error_code(exc, "ASR", policy)) from None
        self.initialized.set()
        self.tasks = [asyncio.create_task(self._send()), asyncio.create_task(self._receive())]

    async def _send_audio(self, payload, final=False):
        loop = asyncio.get_running_loop()
        now = loop.time()
        # Anchor consecutive packets to the audio clock. Network write time and
        # scheduler jitter must not accumulate into seconds of lag on a long call.
        deadline = self.next_send_at if self.next_send_at >= now - 0.01 else now
        await asyncio.sleep(max(0, deadline - now))
        if payload:
            self.next_send_at = deadline + len(payload) / 32000
            await self.ws.send(payload)
        if final:
            await asyncio.sleep(max(0, self.next_send_at - loop.time()))
            await self.ws.send(json.dumps({"type": "end"}))

    async def _consume(self, packet):
        result = packet.get("result")
        if result is None:
            return
        if not isinstance(result, dict):
            raise ASRError("ASR_INVALID_FRAME")
        index, kind = result.get("index"), result.get("slice_type")
        text, start, end = result.get("voice_text_str", ""), result.get("start_time"), result.get("end_time")
        if (type(index) is not int or index < 0 or type(kind) is not int or kind not in (0, 1, 2)
                or not isinstance(text, str) or type(start) is not int or type(end) is not int
                or start < 0 or end < start):
            raise ASRError("ASR_INVALID_FRAME")
        key, final = f"{self.voice_id}:{index}", kind == 2
        signature = (text, final, end)
        if not text.strip() or self.seen.get(key) == signature or self.seen.get(key, (None, False))[1]:
            return
        self.seen[key] = signature
        await self.callback(ASRResult(key, text.strip(), final, self.capture_time(start),
                                      self.capture_time(end, end=True)))

    async def _receive(self):
        try:
            async for raw in self.ws:
                packet = self._parse(raw)
                await self._consume(packet)
                if packet.get("final") == 1:
                    if not self.finishing:
                        raise ASRError("ASR_UNEXPECTED_END")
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
            # Provider refusals must not leave a sender occupying a connection.
            for task in self.tasks:
                if task is not asyncio.current_task():
                    task.cancel()
            if self.ws:
                await self.ws.close()
