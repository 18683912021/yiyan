import asyncio
import os
import uuid
from contextlib import asynccontextmanager

# Never select or connect to the user's dev DB while importing application modules.
os.environ.setdefault("LOCAL_DEV", "true")
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db import Base, get_db
from app.models.db_models import User
from app.routers.auth import router as auth_router
from app.routers.workspace import router as workspace_router
from app.routers import media
from app.routers.translation import router
from app.services import translation_session as runtime
from app.services.auth_service import create_token
from app.services.translation_asr import ASRResult
from app.services.translation_config import TranslationSettings
from app.services.translation_repository import TranslationRepository


class FakeTranslator:
    """Explicit test fixture; there is no production fallback to this provider."""
    ready = True

    def __init__(self):
        self.calls = []
        self.fail = False
        self.delay = 0

    async def stream(self, segment, context, terms, max_tokens):
        from app.services.translation_service import TranslationError
        self.calls.append((segment.copy(), context, terms))
        await asyncio.sleep(self.delay)
        if self.fail:
            raise TranslationError("TEST_PROVIDER_FAILURE", False)
        yield "译文："
        yield segment["source_text"]

    async def close(self):
        pass


class FakeASR:
    instances = []

    def __init__(self, source, callback, on_error):
        self.source, self.callback, self.on_error = source, callback, on_error
        self.count = 0
        self.pending = None
        self.closed = False
        type(self).instances.append(self)

    async def connect(self):
        pass

    async def feed(self, pcm, capture_ms):
        self.count += 1
        text = f"{self.source} speech {self.count}"
        self.pending = ASRResult(str(self.count), text, False, round(capture_ms), round(capture_ms + 40))
        await self.callback(self.pending)
        # A zero test sample deliberately leaves a tail for pause/stop to flush.
        if pcm[0] != 0:
            self.pending.final = True
            await self.callback(self.pending)
            self.pending = None

    async def finish(self):
        if self.pending:
            self.pending.final = True
            await self.callback(self.pending)
            self.pending = None
        self.closed = True

    async def close(self):
        self.closed = True


@pytest.fixture
def backend(tmp_path, monkeypatch):
    monkeypatch.setattr(media, "JOB_ROOT", tmp_path / "media-jobs")
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.sqlite3'}", poolclass=NullPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    translator = FakeTranslator()
    settings = TranslationSettings(drain_timeout_seconds=1, reconnect_grace_seconds=2)
    manager = runtime.TranslationSessionManager(TranslationRepository(factory), translator, FakeASR, settings)
    monkeypatch.setattr(runtime, "manager", manager)
    users = []

    async def seed():
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with factory() as db:
            for number in range(2):
                user = User(email=f"test-{number}@example.invalid")
                db.add(user)
                await db.commit()
                token, _ = await create_token(db, user.email)
                users.append({"id": user.id, "email": user.email, "headers": {"Authorization": f"Bearer {token}"}})
    asyncio.run(seed())

    async def database():
        async with factory() as db:
            yield db

    @asynccontextmanager
    async def lifespan(app):
        yield
        await media.close()
        await manager.close()
        await engine.dispose()

    app = FastAPI(lifespan=lifespan)
    app.include_router(auth_router, prefix="/api")
    app.include_router(router, prefix="/api")
    app.include_router(workspace_router, prefix="/api")
    app.include_router(media.router, prefix="/api")
    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        yield {"client": client, "users": users, "factory": factory, "manager": manager, "translator": translator}
