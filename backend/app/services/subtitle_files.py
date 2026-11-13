"""Parse subtitle cues without rewriting timestamps, identifiers or VTT metadata."""
import re
from fastapi import HTTPException

TIME = re.compile(r"^(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}(?:\s+.*)?$")


def parse_subtitles(text, format):
    text = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip()
    if format == "vtt" and not text.startswith("WEBVTT"):
        raise HTTPException(400, "VTT 文件缺少 WEBVTT 文件头")
    blocks = []
    cues = 0
    for block in re.split(r"\n[ \t]*\n", text):
        lines = block.split("\n")
        index = next((i for i, line in enumerate(lines) if TIME.fullmatch(line.strip())), None)
        if index is not None:
            if index > 1 or index == len(lines) - 1:
                raise HTTPException(400, "字幕时间轴或正文格式不完整")
            cues += 1
            blocks.append(("\n".join(lines[:index + 1]), "\n".join(lines[index + 1:])))
        elif format == "vtt" and (block.startswith("WEBVTT") or re.match(r"^(NOTE|STYLE|REGION)(?:\s|$)", block)):
            blocks.append((block, None))
        else:
            raise HTTPException(400, "存在无法识别的字幕段，请检查 SRT/VTT 格式")
    if not cues or cues > 200:
        raise HTTPException(400, "每次支持 1～200 条字幕，请将较长文件分段后导入")
    return blocks
