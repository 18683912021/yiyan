"""Probe actual text translation with public fixed samples; never fakes ASR.

Run from backend: .venv/bin/python scripts/probe_translation.py --output ../docs/translation-provider-probe.json
Reads the usual local configuration. The output contains only fixed samples,
translations and measured durations, never configuration, tokens or headers.
"""
import argparse
import asyncio
import json
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
from dotenv import load_dotenv
load_dotenv(ROOT / "backend" / ".env", override=False)
from app.services.translation_service import TranslationService


async def main(output):
    service = TranslationService()
    if not service.ready:
        raise SystemExit("未配置翻译凭据；没有发送任何请求。")
    samples = json.loads((ROOT / "docs" / "translation-evaluation-samples.json").read_text())
    results = []
    try:
        for sample in samples:
            start = time.monotonic()
            first = None
            translated = ""
            try:
                async for chunk in service.stream({**sample, "source_text": sample["text"]}, [], sample.get("terms", []), 512):
                    if chunk and first is None:
                        first = time.monotonic() - start
                    translated += chunk
                result = {**sample, "translation": translated, "first_token_seconds": round(first, 3) if first is not None else None,
                          "total_seconds": round(time.monotonic() - start, 3), "status": "completed"}
            except Exception as exc:
                result = {**sample, "status": "error", "error_type": type(exc).__name__}
            results.append(result)
            print(f"{sample['id']}: {result['status']}")
    finally:
        await service.close()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({"kind": "actual-text-provider-probe", "model": service.model, "measured_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                                 "scope": "text translation only; no ASR, audio or end-to-end latency", "results": results}, ensure_ascii=False, indent=2)+"\n")
    if any(result["status"] == "error" for result in results):
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    asyncio.run(main(parser.parse_args().output))
