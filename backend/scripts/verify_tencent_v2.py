#!/usr/bin/env python3
"""Explicit synthetic speech integration probe; uploads only generated test phrases.
Requires macOS say and imageio-ffmpeg. Reports no credentials or signed URLs.
"""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import wave
from dotenv import load_dotenv
ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / '.env')
sys.path.insert(0, str(ROOT))
from app.services.translation_tencent import TencentASRProvider
import imageio_ffmpeg

SAMPLES = {
    'zh': ('Tingting', '你好，今天我们讨论产品设计。请在明天下午三点之前发送会议记录。'),
    'en': ('Samantha', 'Hello, today we are discussing product design. Please send the meeting notes before three tomorrow afternoon.'),
    'ja': ('Kyoko', 'こんにちは。今日は製品の設計について話します。'),
    'ko': ('Yuna', '안녕하세요. 오늘은 제품 디자인에 대해 이야기합니다.'),
    'fr': ('Thomas', 'Bonjour. Nous discutons de la conception du produit.'),
    'de': ('Anna', 'Guten Tag. Heute sprechen wir über das Produktdesign.'),
    'es': ('Monica', 'Hola. Hoy hablamos del diseño del producto.'),
}

async def probe(language, pcm, source='mic'):
    results, errors = [], []
    async def callback(result):
        if result.final: results.append({'text': result.text, 'start_ms': result.start_ms, 'end_ms': result.end_ms})
    async def error(code): errors.append(code)
    provider = TencentASRProvider(source, callback, error, language)
    try:
        await provider.connect()
        for offset in range(0, len(pcm), 6400):
            await provider.feed(pcm[offset:offset + 6400], offset / 32)
            await asyncio.sleep(.2)
        await provider.finish()
        return {'language': language, 'source': source, 'ok': bool(results) and not errors and provider.terminal_received,
                'errors': errors, 'terminal': provider.terminal_received, 'sentences': results}
    except Exception as exc:
        return {'language': language, 'source': source, 'ok': False, 'code': getattr(exc, 'code', type(exc).__name__)}
    finally: await provider.close()

async def main():
    audio = {}
    with tempfile.TemporaryDirectory(prefix='yiyan-synthetic-') as folder:
        for language, (voice, text) in SAMPLES.items():
            aiff, wav = Path(folder) / f'{language}.aiff', Path(folder) / f'{language}.wav'
            subprocess.run(['say', '-v', voice, '-o', str(aiff), text], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-i', str(aiff), '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', str(wav)], check=True)
            with wave.open(str(wav)) as stream: audio[language] = stream.readframes(stream.getnframes()) + bytes(32000)
        for language in SAMPLES:
            print(json.dumps(await probe(language, audio[language]), ensure_ascii=False), flush=True)
        dual = await asyncio.gather(probe('zh', audio['zh'], 'mic'), probe('en', audio['en'], 'system'))
        print(json.dumps({'dual_track': dual, 'ok': all(r['ok'] for r in dual)}, ensure_ascii=False), flush=True)

if __name__ == '__main__': asyncio.run(main())
