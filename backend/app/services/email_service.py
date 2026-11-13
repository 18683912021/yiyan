"""SMTP verification mail. Never logs credentials or verification codes."""
import asyncio
from email.message import EmailMessage
from email.utils import formataddr
import html
import os
import smtplib

from app.services.upstream_network import create_client_ssl_context


def get_smtp_config() -> dict:
    """Public configuration metadata, never the password or authorization code."""
    missing = [key for key in ("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD") if not os.getenv(key, "").strip()]
    try:
        port = int(os.getenv("SMTP_PORT", "465"))
        if not 1 <= port <= 65535:
            raise ValueError
    except ValueError:
        port = 465
        missing.append("SMTP_PORT")
    security = os.getenv("SMTP_SECURITY", "ssl" if port == 465 else "starttls").lower()
    if security not in {"ssl", "starttls"}:
        missing.append("SMTP_SECURITY")
    return {"host": os.getenv("SMTP_HOST", "").strip(), "port": port,
            "user": os.getenv("SMTP_USER", "").strip(), "security": security,
            "configured": not missing, "missing": missing}


def _build_email(to_email: str, code: str) -> EmailMessage:
    config = get_smtp_config()
    name = os.getenv("SMTP_FROM_NAME", "AI实时翻译助手")
    message = EmailMessage()
    message["Subject"] = "【AI实时翻译助手】邮箱验证码"
    message["From"] = formataddr((name, config["user"]))
    message["To"] = to_email
    message.set_content(f"你的验证码是 {code}，5 分钟内有效。用于 AI 实时翻译助手身份验证。请勿转发；如非本人操作，请忽略。")
    safe_code = html.escape(code)
    message.add_alternative(f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<body style="margin:0;padding:40px 16px;background:#f4f7f6;font-family:Arial,sans-serif;color:#183833">
<div style="max-width:440px;margin:auto;padding:32px;background:white;border-radius:16px;border:1px solid #deebe7">
<p style="color:#197369;font-size:13px;letter-spacing:2px">AI 实时翻译助手</p>
<h1 style="font-size:24px">验证你的邮箱</h1><p>请使用以下验证码完成注册或登录：</p>
<p style="font-size:36px;letter-spacing:9px;color:#197369;font-weight:bold">{safe_code}</p>
<p style="font-size:13px;color:#647873;line-height:1.8">验证码 5 分钟内有效，请勿转发给他人。<br>如非本人操作，请忽略此邮件。</p>
</div></body></html>''', subtype="html")
    return message


def _send_sync(to_email: str, code: str) -> None:
    config = get_smtp_config()
    if not config["configured"]:
        raise RuntimeError("SMTP_NOT_CONFIGURED")
    message = _build_email(to_email, code)
    context = create_client_ssl_context(os.getenv("SMTP_CA_FILE") or None)
    if config["security"] == "ssl":
        server = smtplib.SMTP_SSL(config["host"], config["port"], timeout=10, context=context)
    else:
        server = smtplib.SMTP(config["host"], config["port"], timeout=10)
    with server:
        if config["security"] == "starttls":
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
        server.login(config["user"], os.getenv("SMTP_PASSWORD", ""))
        server.send_message(message)


async def send_code_email(to_email: str, code: str) -> None:
    # Blocking SMTP must never stall real-time speech and translation event loops.
    await asyncio.wait_for(asyncio.to_thread(_send_sync, to_email, code), timeout=25)
