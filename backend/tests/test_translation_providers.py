import gzip
import json
import struct

import httpx
import pytest

from app.services.translation_asr import ASRError, VolcASRProvider, decode_response
from app.services.translation_service import TranslationError, TranslationService, matching_terms


SEGMENT = {"source_text": "Do not delete the cache.", "source_language": "en", "target_language": "zh"}


def event(data):
    return f"data: {json.dumps(data)}\n\n"


@pytest.mark.asyncio
@pytest.mark.parametrize("ending,expected", [("length", "TRANSLATION_TRUNCATED"), (None, "TRANSLATION_INCOMPLETE")])
async def test_partial_stream_and_truncation_are_not_success(monkeypatch, ending, expected):
    monkeypatch.setenv("TRANSLATION_API_KEY", "synthetic-test-key")
    body = event({"choices": [{"delta": {"content": "不要删除"}, "finish_reason": None}]})
    if ending:
        body += event({"choices": [{"delta": {}, "finish_reason": ending}]})
    body += "data: [DONE]\n\n"
    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, text=body)))
    service = TranslationService(client)
    chunks = []
    with pytest.raises(TranslationError) as exc:
        async for part in service.stream(SEGMENT, [], []):
            chunks.append(part)
    assert chunks == ["不要删除"]
    assert exc.value.code == expected
    await client.aclose()


@pytest.mark.asyncio
async def test_translation_prompt_terms_and_reasoning_disabled(monkeypatch):
    monkeypatch.setenv("TRANSLATION_API_KEY", "synthetic-test-key")
    captured = {}
    body = event({"choices": [{"delta": {"content": "不要删除缓存。"}, "finish_reason": "stop"}]}) + "data: [DONE]\n\n"

    def handler(request):
        captured.update(json.loads(request.content))
        return httpx.Response(200, text=body)
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = TranslationService(client)
    terms = [{"source_language": "en", "target_language": "zh", "source_term": "cache", "target_term": "缓存"},
             {"source_language": "zh", "target_language": "en", "source_term": "cache", "target_term": "wrong direction"}]
    selected = matching_terms(SEGMENT, terms)
    result = "".join([part async for part in service.stream(SEGMENT, [], selected)])
    assert result == "不要删除缓存。"
    assert captured["thinking"] == {"type": "disabled"}
    payload = json.loads(captured["messages"][1]["content"])
    assert payload["source"] == SEGMENT["source_text"]
    assert len(payload["glossary"]) == 1
    assert "do not answer" in captured["messages"][0]["content"]
    await client.aclose()


def test_asr_binary_parser_and_clock_mapping_preserve_silence():
    payload = gzip.compress(json.dumps({"result": {"utterances": [{"text": "hi", "definite": True}]}}).encode())
    raw = bytes([0x11, 0x93, 0x11, 0]) + struct.pack(">iI", -7, len(payload)) + payload
    parsed, final = decode_response(raw)
    assert final and parsed["result"]["utterances"][0]["definite"]
    with pytest.raises(ASRError):
        decode_response(raw[:6])
    provider = VolcASRProvider("system", None, None)
    provider.mapping = [(0, 1000, 0), (1000, 2000, 4000)]
    assert provider.capture_time(500) == 500
    assert provider.capture_time(1000) == 4000
    assert provider.capture_time(1000, end=True) == 1000  # a prior utterance ends before the silent gap
    assert provider.capture_time(1500) == 4500


def asr_response(body, final=False):
    payload = gzip.compress(json.dumps(body).encode())
    return bytes([0x11, 0x92 if final else 0x90, 0x11, 0]) + struct.pack('>I', len(payload)) + payload


class FakeASRSocket:
    def __init__(self):
        import asyncio
        self.incoming = asyncio.Queue()
        self.sent = []
        self.closed = False

    async def send(self, data):
        self.sent.append(data)

    async def close(self):
        self.closed = True

    def __aiter__(self):
        return self

    async def __anext__(self):
        item = await self.incoming.get()
        if item is None:
            raise StopAsyncIteration
        return item


@pytest.mark.asyncio
async def test_asr_connect_waits_for_initialization_response_and_request_id(monkeypatch):
    import asyncio
    from app.services import translation_asr
    monkeypatch.setenv('VOLC_API_KEY', 'synthetic-test-key')
    socket, captured = FakeASRSocket(), {}
    async def connect(url, **kwargs):
        captured.update(kwargs)
        return socket
    monkeypatch.setattr(translation_asr.websockets, 'connect', connect)
    async def ignore(value):
        pass
    provider = VolcASRProvider('system', ignore, ignore)
    task = asyncio.create_task(provider.connect())
    await asyncio.sleep(0.02)
    try:
        assert not task.done(), 'A transport connection is not provider initialization'
        assert captured['additional_headers']['X-Api-Request-Id']
        socket.incoming.put_nowait(asr_response({}))
        await asyncio.wait_for(task, 1)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await provider.close()
    assert socket.closed


@pytest.mark.asyncio
async def test_asr_provider_error_rejects_connect_and_closes_socket(monkeypatch):
    from app.services import translation_asr
    monkeypatch.setenv('VOLC_API_KEY', 'synthetic-test-key')
    socket = FakeASRSocket()
    socket.incoming.put_nowait(bytes([0x11, 0xf0, 0, 0]) + struct.pack('>II', 45000001, 3) + b'bad')
    async def connect(*args, **kwargs):
        return socket
    async def ignore(value):
        pass
    monkeypatch.setattr(translation_asr.websockets, 'connect', connect)
    provider = VolcASRProvider('system', ignore, ignore)
    try:
        with pytest.raises(ASRError):
            await provider.connect()
    finally:
        await provider.close()
    assert socket.closed


@pytest.mark.asyncio
async def test_asr_close_without_tail_confirmation_is_not_success():
    import asyncio
    errors = []
    async def error(code):
        errors.append(code)
    provider = VolcASRProvider('system', None, error)
    provider.ws = FakeASRSocket()
    provider.finishing = True
    provider.ws.incoming.put_nowait(None)
    await provider._receive()
    assert errors == ['ASR_CONNECTION_LOST']


@pytest.mark.asyncio
async def test_asr_rejected_frame_does_not_advance_capture_mapping():
    import asyncio
    provider = VolcASRProvider('system', None, None)
    provider.ws = FakeASRSocket()
    provider.queue = asyncio.Queue(maxsize=1)
    provider.queue.put_nowait(b'filled')
    with pytest.raises(ASRError):
        await provider.feed(b'\0' * 1280, 9000)
    assert provider.mapping == []
    assert provider.total_ms == 0


@pytest.mark.asyncio
async def test_asr_partial_and_final_keep_identity_without_partial_end_time():
    results = []
    async def result(value):
        results.append(value)
    async def ignore(value):
        pass
    provider = VolcASRProvider('system', result, ignore)
    provider.ws = FakeASRSocket()
    provider.finishing = True
    provider.mapping = [(0, 1000, 0)]
    provider.ws.incoming.put_nowait(asr_response({'result': {'utterances': [{'start_time': 100, 'text': 'hello'}]}}))
    provider.ws.incoming.put_nowait(asr_response({'result': {'utterances': [{'start_time': 100, 'end_time': 800, 'text': 'hello world', 'definite': True}]}}, True))
    await provider._receive()
    assert len(results) == 2
    assert results[0].key == results[1].key
    assert results[1].final


@pytest.mark.parametrize('raw', [b'\x01\x90\x10\0\0\0\0\x02{}', b'\x11\x90\x12\0\0\0\0\x02{}'])
def test_asr_rejects_unsupported_version_and_compression(raw):
    with pytest.raises(ASRError):
        decode_response(raw)


@pytest.mark.asyncio
async def test_asr_batches_40ms_frames_and_flushes_final_tail():
    provider = VolcASRProvider('system', None, None)
    provider.ws = FakeASRSocket()
    samples = [bytes([number, 0]) * 640 for number in range(7)]
    for index, sample in enumerate(samples):
        await provider.feed(sample, index * 40)
    provider.queue.put_nowait(None)
    await provider._send()
    assert len(provider.ws.sent) == 2
    first, tail = provider.ws.sent
    assert first[1] & 15 == 1 and tail[1] & 15 == 3
    # The full-client JSON frame consumes sequence 1, even when that frame
    # carries no explicit sequence field. First audio must therefore be 2.
    assert struct.unpack_from('>i', first, 4)[0] == 2
    assert struct.unpack_from('>i', tail, 4)[0] == -3
    assert len(first[12:]) == 6400 and len(tail[12:]) == 2560
    assert first[12:] + tail[12:] == b''.join(samples)


@pytest.mark.asyncio
async def test_asr_init_audio_and_empty_eos_use_one_contiguous_sequence(monkeypatch):
    from app.services import translation_asr
    monkeypatch.setenv('VOLC_API_KEY', 'synthetic-test-key')
    errors = []
    socket = FakeASRSocket()
    send = socket.send

    async def accept_frame(frame):
        await send(frame)
        expected = len(socket.sent)
        if frame[1] >> 4 == 1:
            socket.incoming.put_nowait(asr_response({}))
            return
        sequence = struct.unpack_from('>i', frame, 4)[0]
        if abs(sequence) != expected:
            # Mirrors the real provider rejecting first PCM seq=1 after init.
            socket.incoming.put_nowait(bytes([0x11, 0xf0, 0, 0]) + struct.pack('>II', 45000000, 3) + b'bad')
        elif sequence < 0:
            socket.incoming.put_nowait(asr_response({}, final=True))

    socket.send = accept_frame
    async def connect(*args, **kwargs):
        return socket
    async def ignore(value):
        pass
    async def error(code):
        errors.append(code)
    monkeypatch.setattr(translation_asr.websockets, 'connect', connect)
    provider = VolcASRProvider('mic', ignore, error)
    await provider.connect()
    await provider.feed(b'\0' * 6400, 0)
    await provider.finish()
    assert errors == []
    assert provider.terminal_received and socket.closed
    assert [struct.unpack_from('>i', frame, 4)[0] for frame in socket.sent[1:]] == [2, -3]
    assert socket.sent[-1][12:] == b''


def test_proxy_policy_is_explicit_and_diagnostics_do_not_expose_credentials(monkeypatch):
    import socket
    from app.services.upstream_network import network_policy, public_network_policy, network_error_code
    monkeypatch.setenv('TRANSLATION_TRUST_ENV', 'false')
    monkeypatch.delenv('ASR_TRUST_ENV', raising=False)
    monkeypatch.delenv('ASR_PROXY', raising=False)
    policy = network_policy('ASR', 'wss://example.invalid')
    assert not policy['trust_env'] and policy['proxy_mode'] == 'direct'
    monkeypatch.setenv('ASR_PROXY', 'http://synthetic-user:synthetic-secret@localhost:1234')
    policy = network_policy('ASR', 'wss://example.invalid')
    assert policy['proxy_mode'] == 'explicit'
    public = public_network_policy('ASR', 'wss://example.invalid')
    assert 'proxy' not in public and 'synthetic-secret' not in json.dumps(public)
    assert network_error_code(ConnectionError('secret URL'), 'ASR', policy) == 'ASR_PROXY_ERROR'
    assert network_error_code(socket.gaierror(), 'ASR', policy) == 'ASR_DNS_ERROR'


@pytest.mark.asyncio
async def test_translation_client_respects_direct_network_selection(monkeypatch):
    from app.services import translation_service
    monkeypatch.setenv('TRANSLATION_TRUST_ENV', 'false')
    monkeypatch.setenv('TRANSLATION_API_KEY', 'synthetic-test-key')
    monkeypatch.delenv('TRANSLATION_PROXY', raising=False)
    monkeypatch.delenv('TRANSLATION_CA_FILE', raising=False)
    captured = {}
    body = event({'choices': [{'delta': {'content': '你好'}, 'finish_reason': 'stop'}]})
    original = httpx.AsyncClient
    def client_factory(**kwargs):
        captured.update(kwargs)
        return original(transport=httpx.MockTransport(lambda request: httpx.Response(200, text=body)), **kwargs)
    monkeypatch.setattr(translation_service.httpx, 'AsyncClient', client_factory)
    service = TranslationService()
    assert ''.join([part async for part in service.stream(SEGMENT, [], [])]) == '你好'
    assert captured['trust_env'] is False
    assert captured['proxy'] is None
    await service.close()
