"""Explicit deployment selection. No silent paid-provider fallback."""
import os
from app.services.translation_asr import ASRError, VolcASRProvider
from app.services.translation_tencent import TencentASRProvider, ENGINES


def provider_name():
    name = os.getenv("ASR_PROVIDER", "tencent").strip().lower()
    if name not in {"tencent", "volcengine"}:
        raise ValueError("ASR_PROVIDER must be tencent or volcengine")
    return name


def provider_ready():
    return (TencentASRProvider if provider_name() == "tencent" else VolcASRProvider).is_configured()


def speech_languages():
    supported = set(ENGINES) if provider_name() == "tencent" else {"zh", "en"}
    # Deployments can reduce this set to languages evaluated for their own audio.
    return [code for code in os.getenv("ASR_ENABLED_LANGUAGES", "zh,en,ja,ko,fr,de,es").split(",") if code in supported]


def create_provider(source, callback, on_error, language="zh"):
    if language not in speech_languages():
        raise ASRError("ASR_LANGUAGE_UNSUPPORTED")
    if provider_name() == "tencent":
        return TencentASRProvider(source, callback, on_error, language)
    return VolcASRProvider(source, callback, on_error)
