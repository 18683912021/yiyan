"""邮箱验证码认证接口。

POST /api/auth/send-code       发送验证码
POST /api/auth/check-email     检查邮箱是否已注册
POST /api/auth/login           验证码登录
POST /api/auth/register        验证码注册
POST /api/auth/verify          验证 token 有效性
GET  /api/auth/status          邮件服务状态
"""

import logging
import contextlib
import re
import secrets
import smtplib
import string
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy import select, update, or_, delete
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.db_models import User, Token
from app.redis import get_redis
from app.services.email_service import send_code_email, get_smtp_config
from app.services.auth_service import (
    verify_code,
    get_or_create_user,
    get_user_by_email,
    hash_password,
    verify_password,
    create_token,
    verify_token,
    user_to_profile,
    TOKEN_TTL,
)

logger = logging.getLogger("auth")
router = APIRouter()

CODE_LENGTH = 6
CODE_TTL = 300
RESEND_COOLDOWN = 30


# ── Request models ──
class SendCodeRequest(BaseModel):
    email: str
    purpose: Literal["login", "register", "reset"] = "login"

class LoginRequest(BaseModel):
    email: str
    code: str
    purpose: Literal["login"] = "login"

class RegisterRequest(BaseModel):
    email: str
    code: str
    password: str
    purpose: Literal["register"] = "register"

class ResetPasswordRequest(BaseModel):
    email: str
    code: str
    password: str

class PasswordLoginRequest(BaseModel):
    email: str
    password: str

class VerifyRequest(BaseModel):
    token: str


def _generate_code() -> str:
    return "".join(secrets.choice(string.digits) for _ in range(CODE_LENGTH))


def _email(value: str) -> str:
    email = value.strip().lower()
    if len(email) > 255 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise HTTPException(400, "请输入有效的邮箱地址")
    return email


# ══════════════════════════════════════════════════════════════
# Endpoints
# ══════════════════════════════════════════════════════════════

@router.post("/auth/send-code")
async def send_code(body: SendCodeRequest):
    """发送邮箱验证码（Redis 存储，5 分钟 TTL）。"""
    email = _email(body.email)

    scope = f"{body.purpose}:{email}"

    cfg = get_smtp_config()
    if not cfg["configured"]:
        raise HTTPException(503, "当前后端尚未配置邮件发送服务，请联系服务管理员；已有账号仍可用密码登录")

    redis = await get_redis()
    if int(await redis.get(f"code:{scope}:attempts") or 0) >= 5:
        raise HTTPException(429, "验证码尝试次数过多，请 5 分钟后再试")
    cooldown_key = f"code:{scope}:cooldown"

    is_first = await redis.set(cooldown_key, "1", nx=True, ex=RESEND_COOLDOWN)
    if not is_first:
        ttl = await redis.ttl(cooldown_key)
        raise HTTPException(429, f"发送过于频繁，请 {max(1, ttl)} 秒后再试")

    code_key = f"code:{scope}"
    code = await redis.get(code_key) or _generate_code()
    # Preserve a usable code if the SMTP connection times out after delivery.
    await redis.set(code_key, code, ex=CODE_TTL)

    try:
        await send_code_email(email, code)
    except smtplib.SMTPAuthenticationError:
        await redis.delete(cooldown_key)
        logger.warning("SMTP authentication failed")
        raise HTTPException(503, "邮件服务认证失败，请联系服务管理员检查发件授权码")
    except (smtplib.SMTPException, RuntimeError, OSError, TimeoutError) as exc:
        await redis.delete(cooldown_key)
        logger.warning("SMTP delivery failed (%s)", type(exc).__name__)
        raise HTTPException(503, "邮件发送失败或超时，请检查收件箱后稍后重试")

    logger.info("Verification email delivery completed")
    return {"ok": True, "message": "验证码已发送", "cooldown": RESEND_COOLDOWN}


@router.post("/auth/check-email")
async def check_email(body: SendCodeRequest, db: AsyncSession = Depends(get_db)):
    """检查邮箱是否已注册。"""
    email = _email(body.email)
    user = await get_user_by_email(db, email)
    return {"ok": True, "exists": user is not None, "has_password": bool(user and user.password_hash)}


@router.post("/auth/login")
async def login(body: LoginRequest, db: AsyncSession = Depends(get_db)):
    """验证码登录。返回 token，15 天有效。"""
    email = _email(body.email)
    code = body.code.strip()

    if not email or not code:
        raise HTTPException(400, "邮箱和验证码不能为空")

    user = await get_user_by_email(db, email)
    if user is None:
        raise HTTPException(404, "该邮箱未注册，请先创建账号")
    scope = f"login:{email}"
    receipt = await verify_code(scope, code, recoverable=True)
    try:
        user, is_new = await get_or_create_user(db, email, commit=False)
        token_str, expires_at = await create_token(db, email)
    except SQLAlchemyError:
        await db.rollback()
        with contextlib.suppress(Exception):
            await receipt.restore_after_failure()
        raise HTTPException(503, "登录暂时失败，请重试；验证码过期后请重新获取")

    logger.info("用户登录成功: %s（新用户=%s）", email, is_new)
    return {
        "ok": True, "token": token_str, "email": email,
        "is_new": is_new, "expires_in": TOKEN_TTL, "expires_at": expires_at,
    }


@router.post("/auth/login-password")
async def login_password(body: PasswordLoginRequest, db: AsyncSession = Depends(get_db)):
    """密码登录。返回 token，15 天有效。"""
    email = _email(body.email)
    password = body.password
    redis = await get_redis()
    attempts_key = f"password-attempts:{email}"
    attempts = await redis.incr(attempts_key)
    if attempts == 1:
        await redis.expire(attempts_key, 300)
    if attempts > 10:
        raise HTTPException(429, "密码尝试次数过多，请 5 分钟后再试，或使用验证码登录")

    if not email or not password:
        raise HTTPException(400, "邮箱和密码不能为空")

    user = await get_user_by_email(db, email)
    if not user:
        raise HTTPException(401, "该邮箱未注册，请先注册")
    if not user.password_hash:
        raise HTTPException(401, "该账号尚未设置密码，请使用验证码登录，或通过注册完成首次设密")
    if not verify_password(password, user.password_hash):
        raise HTTPException(401, "密码错误")
    await redis.delete(attempts_key)

    try:
        token_str, expires_at = await create_token(db, email)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "登录暂时失败，请稍后重试")
    logger.info("用户密码登录成功: %s", email)
    return {
        "ok": True, "token": token_str, "email": email,
        "expires_in": TOKEN_TTL, "expires_at": expires_at,
    }


@router.post("/auth/register")
async def register(body: RegisterRequest, db: AsyncSession = Depends(get_db)):
    """验证码注册（带密码）。返回 token，15 天有效。"""
    email = _email(body.email)
    code = body.code.strip()
    password = body.password

    if not email or not code:
        raise HTTPException(400, "邮箱和验证码不能为空")
    if not password or len(password) < 8 or len(password) > 128:
        raise HTTPException(400, "密码需为 8～128 位")

    user = await get_user_by_email(db, email)
    if user and user.password_hash:
        raise HTTPException(409, "该邮箱已注册，请直接登录；注册不会覆盖已有密码")

    scope = f"register:{email}"
    receipt = await verify_code(scope, code, recoverable=True)
    try:
        if user:
            # 验证码登录创建的账号可在此设置首个密码，但该路由不能变成
            # 重置密码通道，也不能把已有密码覆盖掉。
            changed = await db.execute(update(User).where(User.id == user.id,
                or_(User.password_hash.is_(None), User.password_hash == "")
            ).values(password_hash=hash_password(password)))
            if not changed.rowcount:
                raise HTTPException(409, "该账号已有密码，请直接登录")
        else:
            db.add(User(email=email, password_hash=hash_password(password)))
        await db.flush()
        token_str, expires_at = await create_token(db, email)
    except IntegrityError:
        await db.rollback()
        with contextlib.suppress(Exception):
            await receipt.restore_after_failure()
        raise HTTPException(409, "该邮箱已注册，请直接登录")
    except HTTPException:
        await db.rollback()
        with contextlib.suppress(Exception):
            await receipt.restore_after_failure()
        raise
    except SQLAlchemyError:
        await db.rollback()
        with contextlib.suppress(Exception):
            await receipt.restore_after_failure()
        raise HTTPException(503, "注册未完成，请重试；验证码过期后请重新获取")
    logger.info("用户注册成功: %s", email)
    return {
        "ok": True, "token": token_str, "email": email,
        "expires_in": TOKEN_TTL, "expires_at": expires_at,
    }


@router.post("/auth/verify")
async def verify(body: VerifyRequest, db: AsyncSession = Depends(get_db)):
    """验证 token 是否有效。"""
    email = await verify_token(db, body.token.strip())
    if not email:
        raise HTTPException(401, "token 无效或已过期，请重新登录")
    return {"ok": True, "email": email}


@router.post("/auth/reset-password")
async def reset_password(body: ResetPasswordRequest, db: AsyncSession = Depends(get_db)):
    email = _email(body.email)
    if not 8 <= len(body.password) <= 128:
        raise HTTPException(400, "密码需为 8～128 位")
    receipt = await verify_code(f"reset:{email}", body.code.strip(), recoverable=True)
    try:
        user = await get_user_by_email(db, email)
        if not user:
            raise HTTPException(400, "无法重置此账号，请检查邮箱或创建账号")
        user.password_hash = hash_password(body.password)
        await db.execute(delete(Token).where(Token.email == email))
        await db.commit()
    except Exception:
        await db.rollback()
        with contextlib.suppress(Exception):
            await receipt.restore_after_failure()
        raise
    redis = await get_redis()
    await redis.delete(f"password-attempts:{email}")
    return {"ok": True, "message": "密码已更新，请使用新密码登录；其他设备需要重新登录"}


@router.get("/auth/status")
async def auth_status():
    """返回邮件服务配置状态。"""
    cfg = get_smtp_config()
    return {"ok": True, "email_enabled": cfg["configured"],
            "registration_enabled": cfg["configured"], "password_login_enabled": True,
            "code_login_enabled": cfg["configured"], "resend_cooldown": RESEND_COOLDOWN,
            "missing_configuration": cfg["missing"],
            "message": "邮箱验证码服务已配置，实际投递以发送结果为准" if cfg["configured"] else
                       "当前后端尚未配置邮件发送服务。已有账号可用密码登录；新账号需管理员先完成邮件配置。"}


# ══════════════════════════════════════════════════════════════
# Auth dependency（供其他路由获取当前用户）
# ══════════════════════════════════════════════════════════════

async def get_current_user(
    authorization: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
) -> str:
    """从 Authorization: Bearer <token> 头校验用户，返回 email。"""
    token = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not token:
        raise HTTPException(401, "未提供认证信息")
    email = await verify_token(db, token)
    if not email:
        raise HTTPException(401, "token 无效或已过期，请重新登录")
    return email


# ══════════════════════════════════════════════════════════════
# 用户接口
# ══════════════════════════════════════════════════════════════

@router.get("/user/profile")
async def get_profile(
    email: str = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """获取用户信息。"""
    user = await get_user_by_email(db, email)
    if not user:
        raise HTTPException(404, "用户不存在")
    return {"ok": True, "user": user_to_profile(user)}


class UpdateProfileRequest(BaseModel):
    name: str | None = None


@router.put("/user/profile")
async def update_profile(
    body: UpdateProfileRequest,
    email: str = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """更新用户偏好。"""
    user = await get_user_by_email(db, email)
    if not user:
        raise HTTPException(404, "用户不存在")
    if body.name is not None:
        name = body.name.strip()
        if not 1 <= len(name) <= 50:
            raise HTTPException(400, "昵称需为 1～50 个字符")
        user.name = name
    await db.commit()
    await db.refresh(user)
    return {"ok": True, "user": user_to_profile(user)}
