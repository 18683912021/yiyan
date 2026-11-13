"""认证业务逻辑 —— 验证码校验 / Token 签发 / 用户查询。

从 router 层抽离，方便单元测试和后期扩展。
"""

import hashlib
import logging
import os
import random
import re
import secrets
import time
from dataclasses import dataclass, field

from sqlalchemy import select, delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db_models import User, Token
from app.redis import get_redis, consume_matching_code

logger = logging.getLogger("auth_service")

TOKEN_TTL = 15 * 24 * 3600  # 15 天


# ══════════════════════════════════════════════════════════════
# 验证码
# ══════════════════════════════════════════════════════════════

@dataclass(frozen=True)
class ConsumedCode:
    email: str = field(repr=False)
    code: str = field(repr=False)
    deadline: float

    async def restore_after_failure(self):
        """Restore only our still-valid code; never replace a newly issued code."""
        remaining = int(self.deadline - time.monotonic())
        if remaining <= 0:
            return False
        redis = await get_redis()
        return await redis.set(f"code:{self.email}", self.code, ex=remaining, nx=True)


async def verify_code(email: str, code: str, *, recoverable=False) -> ConsumedCode | None:
    """校验验证码，不通过抛 HTTPException。通过后自动清除。"""
    from fastapi import HTTPException

    if not re.fullmatch(r"[0-9]{6}", code):
        raise HTTPException(400, "验证码需为 6 位数字")
    redis = await get_redis()
    code_key = f"code:{email}"
    attempts_key = f"code:{email}:attempts"
    attempts = await redis.incr(attempts_key)
    if attempts == 1:
        await redis.expire(attempts_key, 300)
    if attempts > 5:
        await redis.delete(code_key)
        raise HTTPException(429, "验证码尝试次数过多，请稍后重新获取")
    stored = await redis.get(code_key)
    if not stored:
        raise HTTPException(401, "验证码无效或已过期，请重新获取")
    if not secrets.compare_digest(stored, code):
        raise HTTPException(401, "验证码错误")

    ttl = await redis.ttl(code_key) if recoverable else 0
    deadline = time.monotonic() + max(0, ttl)
    # Atomic consumption ensures concurrent attempts cannot both use one code.
    if not await consume_matching_code(redis, code_key, stored):
        raise HTTPException(401, "验证码已使用，请重新获取")
    await redis.delete(f"code:{email}:cooldown", attempts_key)
    return ConsumedCode(email, code, deadline) if recoverable else None


# ══════════════════════════════════════════════════════════════
# 用户
# ══════════════════════════════════════════════════════════════

async def get_or_create_user(db: AsyncSession, email: str, *, commit=True) -> tuple[User, bool]:
    """查用户，不存在则创建。返回 (user, is_new)。"""
    result = await db.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if user:
        if not user.name:
            user.name = email.split("@")[0]
            if commit:
                await db.commit()
                await db.refresh(user)
        return user, False

    name = email.split("@")[0] if "@" in email else email
    user = User(email=email, name=name)
    db.add(user)
    if commit:
        await db.commit()
        await db.refresh(user)
    logger.info("新用户自动注册: %s", email)
    return user, True


async def get_user_by_email(db: AsyncSession, email: str) -> User | None:
    result = await db.execute(select(User).where(User.email == email))
    return result.scalar_one_or_none()


# ══════════════════════════════════════════════════════════════
# 密码
# ══════════════════════════════════════════════════════════════

def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000)
    return salt.hex() + ":" + dk.hex()


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split(":")
        salt = bytes.fromhex(salt_hex)
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000)
        return secrets.compare_digest(dk.hex(), dk_hex)
    except Exception:
        return False


# ══════════════════════════════════════════════════════════════
# Token
# ══════════════════════════════════════════════════════════════

async def create_token(db: AsyncSession, email: str) -> tuple[str, float]:
    """生成 token，写入 DB，返回 (token, expires_at)。"""
    raw = f"{email}:{time.time()}:{os.urandom(8).hex()}"
    token_str = hashlib.sha256(raw.encode()).hexdigest()
    token_hash = hashlib.sha256(token_str.encode()).hexdigest()
    expires_at = time.time() + TOKEN_TTL

    row = Token(token_hash=token_hash, email=email, expires_at=expires_at)
    db.add(row)
    # 概率清理过期 token（5%）
    if random.random() < 0.05:
        await db.execute(delete(Token).where(Token.expires_at < time.time()))
    # A pending registration and its token share this commit. Cleanup must not
    # fail after token issuance and turn a successful write into a failed login.
    await db.commit()

    return token_str, expires_at


async def verify_token(db: AsyncSession, raw_token: str) -> str | None:
    """验证 token，有效返回 email，无效返回 None。"""
    token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    result = await db.execute(
        select(Token).join(User, User.email == Token.email).where(Token.token_hash == token_hash)
    )
    row = result.scalar_one_or_none()
    if not row or time.time() > row.expires_at:
        if row:
            await db.delete(row)
            await db.commit()
        return None
    return row.email


def user_to_profile(user: User) -> dict:
    """将 User 模型转为前端需要的 profile 字典。"""
    return {
        "email": user.email,
        "name": user.name or user.email.split("@")[0],
    }
