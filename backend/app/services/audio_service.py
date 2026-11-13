"""ACP1 二进制音频帧协议：实时翻译链路与服务端共享的包头解析。"""

import struct
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

PACKET_MAGIC = b"ACP1"
PACKET_VERSION = 1
PACKET_HEADER = struct.Struct(">4sBBBB16sqqI")
MAX_PACKET_BYTES = 1024 * 1024

KIND_BY_ID: dict[int, Literal["realtime", "backfill"]] = {
    1: "realtime",
    2: "backfill",
}
SOURCE_BY_ID: dict[int, Literal["mic", "system"]] = {
    1: "mic",
    2: "system",
}


class ProtocolError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class AudioPacketHeader:
    kind: Literal["realtime", "backfill"]
    source: Literal["mic", "system"]
    flags: int
    session_id: UUID
    sequence: int
    capture_offset_us: int
    payload_length: int

    @classmethod
    def decode(cls, packet: bytes) -> tuple["AudioPacketHeader", bytes]:
        if len(packet) < PACKET_HEADER.size:
            raise ProtocolError("E_PACKET_HEADER", "binary packet is smaller than 44 bytes")

        (
            magic,
            version,
            kind_id,
            source_id,
            flags,
            session_bytes,
            sequence,
            capture_offset_us,
            payload_length,
        ) = PACKET_HEADER.unpack_from(packet)

        if magic != PACKET_MAGIC:
            raise ProtocolError("E_PACKET_MAGIC", "invalid packet magic")
        if version != PACKET_VERSION:
            raise ProtocolError("E_PACKET_VERSION", f"unsupported packet version: {version}")
        if kind_id not in KIND_BY_ID:
            raise ProtocolError("E_PACKET_KIND", f"unknown packet kind: {kind_id}")
        if source_id not in SOURCE_BY_ID:
            raise ProtocolError("E_PACKET_SOURCE", f"unknown packet source: {source_id}")
        if sequence < 0:
            raise ProtocolError("E_PACKET_SEQUENCE", "sequence must be non-negative")
        if capture_offset_us < 0:
            raise ProtocolError("E_PACKET_OFFSET", "capture offset must be non-negative")
        if payload_length < 0 or payload_length > MAX_PACKET_BYTES:
            raise ProtocolError("E_PACKET_LENGTH", "payload length is outside the allowed range")
        if len(packet) != PACKET_HEADER.size + payload_length:
            raise ProtocolError("E_PACKET_LENGTH", "payload length does not match packet size")

        return (
            cls(
                kind=KIND_BY_ID[kind_id],
                source=SOURCE_BY_ID[source_id],
                flags=flags,
                session_id=UUID(bytes=session_bytes),
                sequence=sequence,
                capture_offset_us=capture_offset_us,
                payload_length=payload_length,
            ),
            packet[PACKET_HEADER.size :],
        )
