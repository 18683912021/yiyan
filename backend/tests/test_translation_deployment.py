import asyncio

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.models.db_models import User
from app.services.auth_service import verify_password
from app.services.local_account import create_local_user


def test_public_api_root_and_health_use_the_same_protocol():
    from app.main import app
    client = TestClient(app)
    for path in ("/api/", "/api/health", "/health"):
        assert client.get(path).json() == {"status": "ok", "version": app.version, "protocol": "translation.v1"}
    assert client.get("/").status_code == 404


def test_packaged_electron_cors_preflight_and_unknown_origin_rejected():
    from app.main import app
    # No lifespan/database startup is needed for CORS middleware preflight.
    client = TestClient(app)
    headers = {"Origin": "null", "Access-Control-Request-Method": "POST",
               "Access-Control-Request-Headers": "authorization,content-type"}
    response = client.options("/api/auth/login-password", headers=headers)
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "null"
    assert "access-control-allow-credentials" not in response.headers
    assert client.options("/api/auth/login-password", headers={**headers, "Origin": "https://untrusted.example"}).status_code == 400


def test_local_account_creation_refuses_overwrite_and_nonlocal(backend, monkeypatch):
    async def exercise():
        await create_local_user("Demo@Example.invalid", "synthetic-local-password", backend["factory"])
        async with backend["factory"]() as db:
            user = await db.scalar(select(User).where(User.email == "demo@example.invalid"))
            assert verify_password("synthetic-local-password", user.password_hash)
            original = user.password_hash
        with pytest.raises(ValueError, match="不会覆盖"):
            await create_local_user("demo@example.invalid", "different-password", backend["factory"])
        async with backend["factory"]() as db:
            user = await db.scalar(select(User).where(User.email == "demo@example.invalid"))
            assert user.password_hash == original
        monkeypatch.setenv("LOCAL_DEV", "false")
        with pytest.raises(ValueError, match="LOCAL_DEV"):
            await create_local_user("second@example.invalid", "synthetic-local-password", backend["factory"])
    asyncio.run(exercise())
