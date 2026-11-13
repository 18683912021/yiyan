"""Isolated UI test server. Never loads a production account or sends email/audio.

The fixed login exists only in the temporary database owned by this process.
"""
import asyncio
import os
from pathlib import Path
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))


def main():
    with tempfile.TemporaryDirectory(prefix="translation-e2e-") as directory:
        os.environ.update({
            "LOCAL_DEV": "true",
            "MEDIA_JOB_DIR": str(Path(directory) / "media-jobs"),
            "DATABASE_URL": f"sqlite+aiosqlite:///{directory}/test.db",
            "VOLC_API_KEY": "",
            "TRANSLATION_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
            "DEEPSEEK_API_KEY": "",
            "SMTP_HOST": "test-mail.invalid",
            "SMTP_USER": "sender@example.test",
            "SMTP_PASSWORD": "test-only-not-a-real-credential",
        })
        from alembic import command
        from alembic.config import Config

        command.upgrade(Config(str(ROOT / "backend" / "alembic.ini")), "head")
        from app.main import app
        from app.db import async_session
        from app.models.db_models import User
        from app.models.translation import TranslationSession, TranslationSegment
        from app.services.auth_service import hash_password
        from app.services import translation_session
        from providers import FixtureASR, FixtureTranslator
        import uvicorn

        class HistoryRetryTranslator(FixtureTranslator):
            async def stream(self, segment, context, terms, max_tokens):
                # Finish the second retry first. A UI that monitors only the
                # most recently clicked row must fail the independent-retry test.
                if segment["source_text"] == "Independent retry fixture: first slow sentence.":
                    await asyncio.sleep(4)
                async for chunk in super().stream(segment, context, terms, max_tokens):
                    yield chunk

        translation_session.manager = translation_session.TranslationSessionManager(
            translator=HistoryRetryTranslator(), asr_factory=FixtureASR,
        )
        # Only this isolated test launcher intercepts email. The real auth routes,
        # OTP generation, expiry, registration and password login still execute.
        from app.services import tencent_tools
        async def cloud_fixture(service, action, body):
            if action == 'GeneralBasicOCR': return {'TextDetections': [{'DetectedText': 'Read the original carefully.', 'Confidence': 98}]}
            if action == 'CreateRecTask': return {'Data': {'TaskId': 1}}
            if action == 'DescribeTaskStatus': return {'Data': {'Status': 2, 'ResultDetail': [{'FinalSentence': 'A useful recording.', 'StartMs': 0, 'EndMs': 1000}]}}
            raise RuntimeError('Unknown fixture operation')
        tencent_tools.call = cloud_fixture
        from app.routers import auth
        mailbox = {}

        async def capture_mail(email, code):
            if not email.endswith("@example.test"):
                raise RuntimeError("Only test recipients are accepted")
            mailbox[email] = code

        auth.send_code_email = capture_mail

        @app.get("/__test__/mailbox")
        async def test_mailbox(email: str):
            return {"code": mailbox.get(email)}

        async def seed():
            async with async_session() as db:
                user = User(
                    email="translation-e2e@example.test",
                    name="界面验收账号",
                    password_hash=hash_password("Translation-e2e-only-42"),
                )
                db.add(user)
                await db.flush()
                session = TranslationSession(
                    user_id=user.id,
                    command_id="fixture-history",
                    title="验收样例 · 英文产品分享",
                    mode="single",
                    tracks=[{"source": "system", "source_language": "en", "target_language": "zh"}],
                    status="completed", started_at=time.time()-600, ended_at=time.time(), duration_ms=600000,
                )
                db.add(session)
                await db.flush()
                for i in range(1, 106):
                    db.add(TranslationSegment(
                        session_id=session.id, source="system", segment_seq=i,
                        start_ms=i*5000, end_ms=i*5000+2500, time_precision="estimated",
                        source_language="en", target_language="zh",
                        source_text=f"Fixture sentence {i:03d} about product updates.",
                        translation_text=f"测试译文 {i:03d}：产品更新。",
                        source_revision=1, translation_revision=1, request_id=str(uuid.uuid4()),
                        asr_state="final", translation_state="done",
                    ))
                retry_session = TranslationSession(
                    user_id=user.id, command_id="fixture-independent-history-retry",
                    title="独立重试验收 · 两句失败译文", mode="single",
                    tracks=[{"source": "system", "source_language": "en", "target_language": "zh"}],
                    status="partial", started_at=time.time()-30, ended_at=time.time(), duration_ms=10000,
                )
                db.add(retry_session)
                await db.flush()
                for i, text in enumerate((
                    "Independent retry fixture: first slow sentence.",
                    "Independent retry fixture: second fast sentence.",
                ), 1):
                    db.add(TranslationSegment(
                        session_id=retry_session.id, source="system", segment_seq=i,
                        start_ms=i*3000, end_ms=i*3000+1500, time_precision="estimated",
                        source_language="en", target_language="zh", source_text=text,
                        translation_text="", source_revision=1, translation_revision=1,
                        request_id=str(uuid.uuid4()), asr_state="final", translation_state="error",
                        error_code="TRANSLATION_TIMEOUT", can_retry=True,
                    ))
                await db.commit()

        app.add_event_handler("startup", seed)
        port = int(os.getenv("TRANSLATION_TEST_PORT", "18010"))
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        asyncio.run(uvicorn.Server(config).serve())


if __name__ == "__main__":
    main()
