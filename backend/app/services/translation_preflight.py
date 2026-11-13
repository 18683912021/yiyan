"""Bounded provider checks, distinct from configuration presence and audio quality."""
import asyncio
import contextlib
from datetime import datetime, timezone
import time

from app.services.translation_asr import ASRError
from app.services.translation_service import TranslationError


MESSAGES = {
    "ASR_NOT_CONFIGURED": "语音识别未配置，请检查当前供应商的服务端凭据",
    "ASR_CONCURRENCY_LIMIT": "语音识别连接已满，请稍后重试，或结束后改用单音轨",
    "ASR_CAPACITY_UNAVAILABLE": "语音连接容量服务暂不可用，请稍后重试",
    "ASR_QUOTA_EXHAUSTED": "语音识别额度已用完，请联系管理员补充额度",
    "ASR_ACCOUNT_OVERDUE": "语音服务账号欠费，请联系管理员处理",
    "ASR_NOT_ENABLED": "尚未开通语音识别服务，请联系管理员",
    "ASR_CONFIG_ERROR": "语音识别参数有误，请联系管理员检查引擎配置",
    "ASR_LANGUAGE_UNSUPPORTED": "当前语音服务尚未开放该语言",
    "ASR_AUDIO_TIMEOUT": "语音服务未收到音频，请检查音源后重新开始",
    "ASR_AUDIO_INVALID": "音频格式无效，请重新检测设备",
    "ASR_REGION_ERROR": "语音服务区域不匹配，请联系管理员检查网络配置",
    "TRANSLATION_NOT_CONFIGURED": "翻译模型未配置，请在后端配置翻译服务密钥后重启服务",
    "ASR_AUTH_FAILED": "语音识别授权失败，请检查密钥、已开通资源和额度",
    "ASR_INIT_TIMEOUT": "语音识别初始化超时，请检查后端网络与服务地址",
    "ASR_PROVIDER_ERROR": "语音识别服务拒绝请求，请检查资源配置和账号权限",
    "ASR_CONNECTION_LOST": "语音识别连接中断，请检查网络后重试",
    "TRANSLATION_AUTH_FAILED": "翻译服务授权失败，请检查密钥和账号额度",
    "TRANSLATION_PROVIDER_ERROR": "翻译服务不可用，请检查模型配置与账号额度",
    "TRANSLATION_NETWORK_ERROR": "翻译服务连接失败，请检查后端网络",
    "TRANSLATION_TIMEOUT": "翻译服务响应超时，请稍后重试",
    "PREFLIGHT_TIMEOUT": "服务检测超时，请检查后端网络后重试",
    "ASR_PROXY_ERROR": "识别服务代理连接失败，请检查 ASR_PROXY / 环境代理；直连可设置 ASR_TRUST_ENV=false",
    "TRANSLATION_PROXY_ERROR": "翻译服务代理连接失败，请检查 TRANSLATION_PROXY / 环境代理；直连可设置 TRANSLATION_TRUST_ENV=false",
    "ASR_DNS_ERROR": "无法解析识别服务域名，请检查后端 DNS 与服务地址",
    "TRANSLATION_DNS_ERROR": "无法解析翻译服务域名，请检查后端 DNS 与服务地址",
    "ASR_TLS_ERROR": "识别服务证书验证失败，请检查 ASR_CA_FILE 和受信任证书",
    "TRANSLATION_TLS_ERROR": "翻译服务证书验证失败，请检查 TRANSLATION_CA_FILE 和受信任证书",
}


def provider_message(code):
    return MESSAGES.get(code, "服务检测失败，请检查后端配置与网络后重试")


class ProviderPreflight:
    def __init__(self, manager):
        self.manager = manager
        self.lock = asyncio.Lock()
        self.cached = None
        self.checked_mono = 0.0

    async def run(self, force=False):
        async with self.lock:
            configured = self.manager.configuration()
            age = time.monotonic() - self.checked_mono
            if self.cached and all(self.cached[name]["configured"] == value for name, value in configured.items()) and age < (3 if force else 30):
                return self.cached

            async def check(name):
                if not configured[name]:
                    code = "ASR_NOT_CONFIGURED" if name == "asr" else "TRANSLATION_NOT_CONFIGURED"
                    return {"configured": False, "reachable": False, "code": code, "message": provider_message(code)}
                try:
                    await asyncio.wait_for(self._asr() if name == "asr" else self._translation(), timeout=12)
                    return {"configured": True, "reachable": True,
                            "message": "识别授权与初始化通过，音频质量需实际采集验证" if name == "asr" else "固定短文本翻译验证通过"}
                except asyncio.TimeoutError:
                    code = "PREFLIGHT_TIMEOUT"
                except (ASRError, TranslationError) as exc:
                    code = exc.code
                except Exception:
                    code = "ASR_CONNECTION_LOST" if name == "asr" else "TRANSLATION_NETWORK_ERROR"
                return {"configured": True, "reachable": False, "code": code, "message": provider_message(code)}

            asr, translation = await asyncio.gather(check("asr"), check("translation"))
            self.cached = {"ready": asr["reachable"] and translation["reachable"], "asr": asr, "translation": translation,
                           "checked_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")}
            self.checked_mono = time.monotonic()
            return self.cached

    async def _asr(self):
        failure = []

        async def on_result(result):
            pass

        async def on_error(code):
            failure.append(code)

        provider = self.manager.asr_factory("system", on_result, on_error)
        lease = None
        try:
            if hasattr(self.manager, "capacity"):
                lease = await self.manager.capacity.acquire(1)
            await provider.connect()
            if failure:
                raise ASRError(failure[0])
        finally:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(provider.close(), 3)
            if lease:
                await lease.close()

    async def _translation(self):
        # No captured audio or user text is sent by preflight.
        async with self.manager.semaphore:
            output = ""
            async for text in self.manager.translator.stream({"source_text": "Hello.", "source_language": "en", "target_language": "zh"}, [], [], 32):
                output += text
            if not output.strip():
                raise TranslationError("TRANSLATION_INCOMPLETE")
