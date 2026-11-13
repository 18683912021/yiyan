"""Deployment limits. Never return provider credentials to a client."""

import os
from dataclasses import dataclass


def flag(name: str, default=False):
    return os.getenv(name, str(default)).lower() in {"1", "true", "yes"}


@dataclass(frozen=True)
class TranslationSettings:
    max_sessions: int = 8
    max_sessions_per_user: int = 1
    max_duration_seconds: int = 3600
    max_segments: int = 2000
    max_source_chars: int = 12000
    max_pending_per_track: int = 32
    max_model_concurrency: int = 4
    max_asr_connections: int = 16
    max_output_tokens: int = 2048
    drain_timeout_seconds: float = 30
    reconnect_grace_seconds: float = 60
    srt_verified: bool = False

    @classmethod
    def from_env(cls):
        values = {}
        for name, field in cls.__dataclass_fields__.items():
            key = "TRANSLATION_" + name.upper()
            default = field.default
            if isinstance(default, bool):
                values[name] = flag(key, default)
            elif key in os.environ:
                values[name] = type(default)(os.environ[key])
                if values[name] <= 0:
                    raise ValueError(f"{key} must be positive")
        return cls(**values)


def provider_config():
    from app.services.translation_provider import provider_name
    return {
        "asr": provider_name(),
        "translation": "openai-compatible",
        "model": os.getenv("TRANSLATION_MODEL", "deepseek-flash"),
    }
