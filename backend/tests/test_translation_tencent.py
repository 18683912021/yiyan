import asyncio
import base64
import hashlib
import hmac
import json
from urllib.parse import parse_qs, urlsplit

import pytest
from app.services.asr_capacity import ASRCapacity
from app.services.translation_asr import ASRError
from app.services.translation_tencent import TencentASRProvider, signed_url


def test_signature_and_engine_are_track_specific():
    url = signed_url("123", "test-id", "test-secret", "voice", "en", timestamp=1000, nonce=42)
    parsed = urlsplit(url)
    params = {k: v[0] for k, v in parse_qs(parsed.query).items()}
    signature = params.pop("signature")
    assert params["engine_model_type"] == "16k_en"
    assert params["vad_silence_time"] == "600"
    assert "vad_silence_time" not in signed_url("123", "test-id", "test-secret", "voice", "ja")
    canonical = parsed.netloc + parsed.path + "?" + "&".join(f"{k}={v}" for k, v in sorted(params.items()))
    assert signature == base64.b64encode(hmac.new(b"test-secret", canonical.encode(), hashlib.sha1).digest()).decode()
    assert "test-secret" not in url


class Socket:
    def __init__(self, code=0):
        self.queue = asyncio.Queue()
        self.queue.put_nowait(json.dumps({"code": code}))
        self.sent = []
        self.closed = False

    async def recv(self):
        return await self.queue.get()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self.recv()

    async def send(self, value):
        self.sent.append((asyncio.get_running_loop().time(), value))
        if isinstance(value, str):
            self.queue.put_nowait(json.dumps({"code": 0, "result": {"index": 0, "slice_type": 2,
                "voice_text_str": "Hello.", "start_time": 0, "end_time": 410}}))
            self.queue.put_nowait(json.dumps({"code": 0, "final": 1}))

    async def close(self):
        self.closed = True


@pytest.mark.asyncio
async def test_paced_tail_and_capture_clock(monkeypatch):
    for key in ("APP_ID", "SECRET_ID", "SECRET_KEY"):
        monkeypatch.setenv("TENCENT_ASR_" + key, "123")
    socket = Socket()
    async def connect(*args, **kwargs): return socket
    monkeypatch.setattr("app.services.translation_tencent.websockets.connect", connect)
    results, errors = [], []
    async def result(value): results.append(value)
    async def error(value): errors.append(value)
    provider = TencentASRProvider("system", result, error, "en")
    await provider.connect()
    await provider.feed(b"\0" * 13120, 2500)
    await provider.finish()
    assert socket.closed and not errors
    assert [len(v) for _, v in socket.sent[:-1]] == [6400, 6400, 320]
    assert socket.sent[1][0] - socket.sent[0][0] >= .19
    assert results[0].start_ms == 2500 and results[0].end_ms == 2910 and results[0].final
    assert provider.terminal_received and all(t.done() for t in provider.tasks)


@pytest.mark.asyncio
async def test_final_stream_never_finalizes_draft_and_late_draft_cannot_revert():
    results = []
    async def result(value): results.append(value)
    provider = TencentASRProvider("mic", result, result)
    provider.mapping = [(0, 5000, 1000)]
    for kind, text in [(1, "hello"), (2, "hello world"), (1, "late draft")]:
        await provider._consume({"result": {"index": 0, "slice_type": kind, "voice_text_str": text,
                                           "start_time": 0, "end_time": 1000}})
    await provider._consume({"final": 1})
    assert len(results) == 2 and results[-1].text == "hello world"


@pytest.mark.asyncio
async def test_capacity_reserves_dual_atomically_and_releases_idempotently():
    capacity = ASRCapacity(2, local=True)
    first = await capacity.acquire(1)
    with pytest.raises(ASRError, match="ASR_CONCURRENCY_LIMIT"):
        await capacity.acquire(2)
    assert sum(capacity.active.values()) == 1
    await first.close()
    await first.close()
    dual = await capacity.acquire(2)
    with pytest.raises(ASRError): await capacity.acquire(1)
    await dual.close()
    assert not capacity.active


@pytest.mark.asyncio
@pytest.mark.parametrize("code,expected", [(4002, "ASR_AUTH_FAILED"), (4004, "ASR_QUOTA_EXHAUSTED"), (4006, "ASR_CONCURRENCY_LIMIT")])
async def test_refusal_closes_without_reconnecting(monkeypatch, code, expected):
    for key in ("APP_ID", "SECRET_ID", "SECRET_KEY"):
        monkeypatch.setenv("TENCENT_ASR_" + key, "123")
    socket = Socket(code)
    async def connect(*args, **kwargs): return socket
    monkeypatch.setattr("app.services.translation_tencent.websockets.connect", connect)
    provider = TencentASRProvider("system", None, None)
    with pytest.raises(ASRError, match=expected): await provider.connect()
    assert socket.closed and not provider.tasks
