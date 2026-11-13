"""数据库 —— SQLAlchemy 异步引擎 + 会话管理。

生产环境：PostgreSQL（DATABASE_URL 指向 Docker 服务）
本地开发：SQLite（LOCAL_DEV=true，零依赖，文件存项目 data/ 目录）
"""

import os
from pathlib import Path
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase

LOCAL_DEV = os.getenv("LOCAL_DEV", "").lower() in ("1", "true", "yes")

_explicit_url = os.getenv("DATABASE_URL")
if _explicit_url:
    DATABASE_URL = _explicit_url
    if DATABASE_URL.startswith("sqlite"):
        from sqlalchemy.engine import make_url
        _configured_path = make_url(DATABASE_URL).database
        if _configured_path and _configured_path != ":memory:":
            Path(_configured_path).parent.mkdir(parents=True, exist_ok=True)
    _engine_kw = dict(echo=False)
elif LOCAL_DEV:
    _db_path = Path(__file__).resolve().parents[1] / "data" / "dev.db"
    _db_path.parent.mkdir(parents=True, exist_ok=True)
    DATABASE_URL = f"sqlite+aiosqlite:///{_db_path}"
    _engine_kw = dict(echo=False)
else:
    DATABASE_URL = os.getenv(
        "DATABASE_URL",
        "postgresql+asyncpg://ai_interview:ai_interview_pwd@db:5432/ai_interview",
    )
    _engine_kw = dict(echo=False, pool_size=10, max_overflow=20)

engine = create_async_engine(DATABASE_URL, **_engine_kw)
async_session = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_db() -> AsyncSession:
    """FastAPI 依赖注入：每个请求一个数据库会话。"""
    async with async_session() as session:
        try:
            yield session
        finally:
            await session.close()


async def init_db():
    """Schema changes are applied explicitly by Alembic, never to an unknown user DB."""
    async with engine.begin() as conn:
        from app.models.db_models import Token, User  # noqa: F401
        from app.models import translation  # noqa: F401
        from sqlalchemy import inspect
        tables = await conn.run_sync(lambda sync: set(inspect(sync).get_table_names()))
        if not set(Base.metadata.tables).issubset(tables):
            raise RuntimeError("数据库尚未迁移，请在 backend 运行: python -m alembic upgrade head")


async def close_db():
    """关闭时释放连接池。"""
    await engine.dispose()
