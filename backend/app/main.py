import logging
import os
import sys
import traceback
from pathlib import Path

from dotenv import load_dotenv

# 自动加载项目自身的 .env（poc-audio-capture/.env）
_env_path = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(_env_path)

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.routers.auth import router as auth_router
from app.routers.translation import router as translation_router
from app.routers.workspace import router as workspace_router
from app.routers import media
from app.services import translation_session
from app.db import init_db, close_db
from app.redis import close_redis

# 日志：DEBUG 级别，打印到 stderr，方便在终端直接看到
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-5s | %(name)s | %(message)s",
    stream=sys.stderr,
)

# 抑制过于啰嗦的第三方库日志
logging.getLogger("websockets").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("hpack").setLevel(logging.WARNING)

logger = logging.getLogger("main")

# 全局未捕获异常处理
def _global_exception_handler(exc_type, exc_value, exc_tb):
    if issubclass(exc_type, KeyboardInterrupt):
        sys.__excepthook__(exc_type, exc_value, exc_tb)
        return
    logging.critical(
        "未捕获异常:\n%s",
        "".join(traceback.format_exception(exc_type, exc_value, exc_tb)),
    )

sys.excepthook = _global_exception_handler

app = FastAPI(title="AI 实时翻译助手", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    # Packaged Electron renderer loads file:// and sends Origin: null. Bearer
    # authentication is still mandatory; cookies/credentialed CORS are disabled.
    allow_origins=[origin.strip() for origin in os.getenv("CORS_ALLOWED_ORIGINS", "null").split(",") if origin.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.on_event("startup")
async def _startup():
    await init_db()
    await translation_session.manager.repo.recover_after_restart()
    await media.recover()
    logger.info("数据库 + Redis 已就绪")


@app.on_event("shutdown")
async def _shutdown():
    await media.close()
    await translation_session.manager.close()
    await close_db()
    await close_redis()
    logger.info("数据库 + Redis 已关闭")


@app.exception_handler(Exception)
async def _unhandled_error(request: Request, exc: Exception):
    logger.exception("请求异常: %s %s", request.method, request.url)
    return JSONResponse(
        status_code=500,
        content={"detail": "服务暂时不可用，请稍后重试"},
    )


app.include_router(auth_router, prefix="/api")
app.include_router(translation_router, prefix="/api")
app.include_router(workspace_router, prefix="/api")


@app.get("/health", include_in_schema=False)
@app.get("/api/", include_in_schema=False)
@app.get("/api/health")
async def health():
    return {"status": "ok", "version": app.version, "protocol": "translation.v1"}

app.include_router(media.router, prefix="/api")
