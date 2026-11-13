"""Explicit local-development account creation; no network backdoor or seed user."""
import os

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.db import async_session
from app.models.db_models import User
from app.services.auth_service import hash_password


async def create_local_user(email, password, factory=None):
    if os.getenv("LOCAL_DEV", "").lower() not in {"true", "1", "yes"}:
        raise ValueError("仅 LOCAL_DEV=true 允许创建本地演示账号")
    email = email.strip().lower()
    if not email or "@" not in email or len(email) > 255:
        raise ValueError("邮箱格式无效")
    if len(password) < 8:
        raise ValueError("密码至少 8 位")
    async with (factory or async_session)() as db:
        if await db.scalar(select(User.id).where(User.email == email)):
            raise ValueError("邮箱已经存在；此工具不会覆盖现有密码")
        user = User(email=email, name=email.split("@")[0], password_hash=hash_password(password))
        db.add(user)
        try:
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            raise ValueError("邮箱已经存在；此工具不会覆盖现有密码") from exc
        return user.id
