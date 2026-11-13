"""Explicit real-local-backend UI check accounts. No provider or mail injection.

Only creates two random, namespaced accounts in an existing migrated SQLite file.
Cleanup is restricted to the recorded IDs and random emails from this run.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
import secrets
import sys
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))


async def run(args):
    if args.action == 'create':
        database = args.database.resolve()
        if not database.is_file() or args.state.exists():
            raise SystemExit('Use an existing SQLite file and a new state path')
        state = {'database': str(database), 'accounts': []}
    else:
        state = json.loads(args.state.read_text())
        database = Path(state['database'])
        if not database.is_file():
            raise SystemExit('Recorded database is missing')
    os.environ['LOCAL_DEV'] = 'true'
    os.environ['DATABASE_URL'] = f'sqlite+aiosqlite:///{database}'
    from sqlalchemy import delete, select
    from app.db import async_session, close_db, init_db
    from app.models.db_models import User, Token
    from app.models.translation import TranslationSession, TranslationSegment, TranslationPreference, Glossary, GlossaryEntry
    from app.services.auth_service import hash_password
    try:
        await init_db()  # Check only. Never runs migrations or creates tables.
        async with async_session() as db:
            if args.action == 'create':
                for label in ('a', 'b'):
                    email = f'translation-local-check-{uuid.uuid4().hex}-{label}@example.test'
                    password = secrets.token_urlsafe(24)
                    user = User(email=email, name=f'本地联调账号 {label.upper()}', password_hash=hash_password(password))
                    db.add(user)
                    await db.flush()
                    state['accounts'].append({'id': str(user.id), 'email': email, 'password': password})
                # Record ownership before commit so a later failed test can clean up.
                descriptor = os.open(args.state, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(descriptor, 'w') as output:
                    json.dump(state, output)
                await db.commit()
                print('Created 2 temporary local integration accounts; credentials withheld')
                return
            for account in state['accounts']:
                if not account['email'].startswith('translation-local-check-') or not account['email'].endswith('@example.test'):
                    raise SystemExit('Refusing a non-test account')
                user = await db.get(User, uuid.UUID(account['id']))
                if not user:
                    continue
                if user.email != account['email']:
                    raise SystemExit('Recorded account does not match')
                await db.execute(delete(Token).where(Token.email == user.email))
                if args.action == 'revoke':
                    continue
                sessions = select(TranslationSession.id).where(TranslationSession.user_id == user.id)
                glossaries = select(Glossary.id).where(Glossary.user_id == user.id)
                await db.execute(delete(TranslationSegment).where(TranslationSegment.session_id.in_(sessions)))
                await db.execute(delete(TranslationSession).where(TranslationSession.user_id == user.id))
                await db.execute(delete(GlossaryEntry).where(GlossaryEntry.glossary_id.in_(glossaries)))
                await db.execute(delete(Glossary).where(Glossary.user_id == user.id))
                await db.execute(delete(TranslationPreference).where(TranslationPreference.user_id == user.id))
                await db.delete(user)
            await db.commit()
            if args.action == 'cleanup':
                remaining = (await db.execute(select(User.id).where(User.id.in_([uuid.UUID(a['id']) for a in state['accounts']])))).all()
                if remaining:
                    raise SystemExit('Test account cleanup incomplete')
            print('Temporary account cleanup verified' if args.action == 'cleanup' else 'Only this run\'s tokens revoked')
    finally:
        await close_db()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['create', 'revoke', 'cleanup'])
    parser.add_argument('--state', required=True, type=Path)
    parser.add_argument('--database', type=Path)
    arguments = parser.parse_args()
    if arguments.action == 'create' and arguments.database is None:
        parser.error('create requires --database pointing to the existing local SQLite file')
    asyncio.run(run(arguments))
