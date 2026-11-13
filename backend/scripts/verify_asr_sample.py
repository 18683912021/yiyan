#!/usr/bin/env python3
"""Explicit, bounded real-ASR probe; does not access application data or email.

Run from backend:
  .venv/bin/python scripts/verify_asr_sample.py --audio /path/to/sample.wav
  .venv/bin/python scripts/verify_asr_sample.py --audio /path/to/sample.pcm --format pcm

Only 16 kHz mono signed 16-bit little-endian PCM is accepted. This uploads the
specified audio to the configured ASR provider and may incur provider charges.
The JSON output intentionally contains its recognized text, but no credentials,
headers, endpoint URLs, exception payloads, or local audio path. No audio is saved.
"""
import argparse
import asyncio
import json
import logging
import os
from pathlib import Path
import re
import sys
import time
import wave

from dotenv import load_dotenv


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app.services.translation_asr import ASRError, VolcASRProvider  # noqa: E402
from app.services.upstream_network import public_network_policy  # noqa: E402


BYTES_PER_SECOND = 32000
FRAME_BYTES = 6400  # 200 ms, using the same production provider aggregation.
MAX_AUDIO_SECONDS = 30


class SampleError(Exception):
    """Stable public error code; never includes file paths or raw exception text."""


def read_audio(path, audio_format):
    try:
        if audio_format == "wav":
            with wave.open(str(path), "rb") as audio:
                if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getcomptype()) != (16000, 1, 2, "NONE"):
                    raise SampleError("AUDIO_REQUIRES_PCM_S16LE_16000_MONO")
                frames = audio.getnframes()
                if frames > 16000 * MAX_AUDIO_SECONDS:
                    raise SampleError("AUDIO_EXCEEDS_30_SECONDS")
                pcm = audio.readframes(frames)
                if len(pcm) != frames * 2:
                    raise SampleError("AUDIO_TRUNCATED")
        else:
            with open(path, "rb") as audio:
                pcm = audio.read(BYTES_PER_SECOND * MAX_AUDIO_SECONDS + 1)
            if pcm.startswith(b"RIFF"):
                raise SampleError("AUDIO_FORMAT_MISMATCH")
        if len(pcm) > BYTES_PER_SECOND * MAX_AUDIO_SECONDS:
            raise SampleError("AUDIO_EXCEEDS_30_SECONDS")
        if not pcm or len(pcm) % 2:
            raise SampleError("AUDIO_EMPTY_OR_INCOMPLETE_SAMPLE")
        return pcm
    except (OSError, wave.Error, EOFError) as exc:
        raise SampleError("AUDIO_UNREADABLE_OR_INVALID") from exc


def safe_asr_code(value):
    return value if isinstance(value, str) and re.fullmatch(r"ASR_[A-Z0-9_]{1,64}", value) else "ASR_PROBE_FAILED"


class ObservedProvider(VolcASRProvider):
    """Observes production wire sends without replacing recognition behavior."""

    def __init__(self, callback, on_error):
        super().__init__("mic", callback, on_error)
        self.audio_packets = 0
        self.audio_bytes = 0
        self.full_packets = 0
        self.terminal_packet_bytes = None

    async def _send_audio(self, payload, final=False):
        await super()._send_audio(payload, final)
        self.audio_packets += 1
        self.audio_bytes += len(payload)
        self.full_packets += int(not final and len(payload) == FRAME_BYTES)
        if final:
            self.terminal_packet_bytes = len(payload)


async def probe(pcm, silence_tail_ms):
    started = time.monotonic()
    fed_at = None
    finish_at = None
    states = {}
    first_partial_ms = None
    first_final_ms = None
    errors = []
    callbacks = 0
    report = {"ok": False, "code": "ASR_PROBE_FAILED", "provider_initialized": False,
              "format": {"sample_rate": 16000, "channels": 1, "bits": 16},
              "input_duration_ms": round(len(pcm) / 32), "silence_tail_ms": silence_tail_ms}

    async def on_result(result):
        nonlocal first_partial_ms, first_final_ms, callbacks
        callbacks += 1
        observed_ms = round((time.monotonic() - (fed_at or started)) * 1000)
        if result.final and first_final_ms is None:
            first_final_ms = observed_ms
        if not result.final and first_partial_ms is None:
            first_partial_ms = observed_ms
        states[result.key] = {"text": result.text, "final": result.final,
                              "start_ms": result.start_ms, "end_ms": result.end_ms,
                              "time_precision": result.time_precision,
                              "observed_after_audio_start_ms": observed_ms}

    async def on_error(code):
        errors.append(safe_asr_code(code))

    provider = ObservedProvider(on_result, on_error)
    stream_audio = pcm + b"\0" * (silence_tail_ms * 32)
    endpoint = os.getenv("TRANSLATION_ASR_ENDPOINT", "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel")
    report["network"] = public_network_policy("ASR", endpoint)

    async def run():
        nonlocal fed_at, finish_at
        await provider.connect()
        report["provider_initialized"] = True
        report["initialization_ms"] = round((time.monotonic() - started) * 1000)
        fed_at = time.monotonic()
        for offset in range(0, len(stream_audio), FRAME_BYTES):
            # Supply real-time capture offsets, never send the whole file in a
            # burst. The provider retains its production 200 ms/tail behavior.
            due = fed_at + offset / BYTES_PER_SECOND
            await asyncio.sleep(max(0, due - time.monotonic()))
            if provider.failure:
                raise ASRError(provider.failure)
            await provider.feed(stream_audio[offset:offset + FRAME_BYTES], offset / 32)
        await asyncio.sleep(max(0, fed_at + len(stream_audio) / BYTES_PER_SECOND - time.monotonic()))
        finish_at = time.monotonic()
        await provider.finish()
        report["drain_ms"] = round((time.monotonic() - finish_at) * 1000)
        if provider.failure:
            raise ASRError(provider.failure)
        if not provider.terminal_received:
            raise ASRError("ASR_MISSING_TERMINAL_RESPONSE")
        if not any(item["final"] and item["text"] for item in states.values()):
            raise ASRError("ASR_NO_FINAL_SPEECH")
        report.update(ok=True, code="ASR_OK")

    try:
        await asyncio.wait_for(run(), len(stream_audio) / BYTES_PER_SECOND + 25)
    except ASRError as exc:
        report["code"] = safe_asr_code(exc.code)
    except asyncio.TimeoutError:
        report["code"] = "ASR_PROBE_TIMEOUT"
    except Exception:
        # Never render upstream exceptions: they can carry headers or payloads.
        report["code"] = "ASR_PROBE_FAILED"
    finally:
        try:
            await asyncio.wait_for(provider.close(), 5)
        except Exception:
            report.update(ok=False, code="ASR_CLOSE_FAILED")
        report.update(total_ms=round((time.monotonic() - started) * 1000),
                      first_partial_ms=first_partial_ms, first_final_ms=first_final_ms,
                      terminal_received=provider.terminal_received, callbacks=callbacks,
                      audio_packets=provider.audio_packets, full_200ms_packets=provider.full_packets,
                      audio_bytes_sent=provider.audio_bytes, terminal_packet_bytes=provider.terminal_packet_bytes,
                      errors=errors, utterances=list(states.values()))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--audio", required=True, type=Path, help="Explicit short speech sample, at most 30 seconds")
    parser.add_argument("--format", choices=("wav", "pcm"), default="wav", help="Raw PCM requires --format pcm")
    parser.add_argument("--silence-tail-ms", type=int, default=800, help="Append 0–2000 ms silence before EOS (default: 800)")
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    try:
        if not 0 <= args.silence_tail_ms <= 2000:
            raise SampleError("AUDIO_SILENCE_TAIL_OUT_OF_RANGE")
        pcm = read_audio(args.audio, args.format)
        load_dotenv(ROOT / ".env", override=False)
        result = asyncio.run(probe(pcm, args.silence_tail_ms))
    except SampleError as exc:
        result = {"ok": False, "code": str(exc)}
    except KeyboardInterrupt:
        result = {"ok": False, "code": "ASR_PROBE_CANCELLED"}
    except Exception:
        result = {"ok": False, "code": "ASR_PROBE_FAILED"}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
