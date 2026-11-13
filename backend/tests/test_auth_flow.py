import asyncio
import smtplib
import time

import pytest

from app.redis import close_redis, get_redis
from app.routers import auth
from app.services import email_service
from app.services.auth_service import verify_code


@pytest.fixture(autouse=True)
def isolated_mail(monkeypatch):
    for key in ('SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_PORT', 'SMTP_SECURITY'):
        monkeypatch.delenv(key, raising=False)
    asyncio.run(close_redis())
    yield
    asyncio.run(close_redis())


def configure_mail(monkeypatch):
    monkeypatch.setenv('SMTP_HOST', 'mail.example.invalid')
    monkeypatch.setenv('SMTP_USER', 'sender@example.invalid')
    monkeypatch.setenv('SMTP_PASSWORD', 'test-authorization-secret')


def test_missing_or_invalid_mail_config_is_visible_without_crashing(backend, monkeypatch):
    client = backend['client']
    status = client.get('/api/auth/status').json()
    assert not status['registration_enabled']
    assert status['password_login_enabled']
    assert 'SMTP_PASSWORD' in status['missing_configuration']
    assert client.post('/api/auth/send-code', json={'email': 'new@example.test'}).status_code == 503
    configure_mail(monkeypatch)
    monkeypatch.setenv('SMTP_PORT', 'invalid-port')
    assert not client.get('/api/auth/status').json()['email_enabled']


def test_complete_email_registration_password_login_and_code_consumption(backend, monkeypatch, caplog):
    configure_mail(monkeypatch)
    delivered = []

    async def capture(email, code):
        delivered.append((email, code))
    monkeypatch.setattr(auth, 'send_code_email', capture)
    client = backend['client']
    email = 'registration@example.test'
    assert client.post('/api/auth/send-code', json={'email': email, 'purpose': 'register'}).status_code == 200
    assert client.post('/api/auth/send-code', json={'email': email, 'purpose': 'register'}).status_code == 429
    code = delivered[0][1]
    assert len(code) == 6 and code.isdecimal() and code not in caplog.text
    response = client.post('/api/auth/register', json={'email': email, 'code': code, 'password': 'Correct-password-42'})
    assert response.status_code == 200
    token = response.json()['token']
    assert client.post('/api/auth/verify', json={'token': token}).status_code == 200
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'Correct-password-42'}).status_code == 200
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'wrong'}).status_code == 401
    assert client.post('/api/auth/login', json={'email': email, 'code': code}).status_code == 401
    assert client.post('/api/auth/register', json={'email': email, 'code': code, 'password': 'Replacement-42'}).status_code == 409
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'Correct-password-42'}).status_code == 200


def test_code_attempt_limit_and_no_reuse():
    async def exercise():
        redis = await get_redis()
        await redis.set('code:limited@example.test', '123456', ex=300)
        for _ in range(5):
            with pytest.raises(Exception) as caught:
                await verify_code('limited@example.test', '000000')
            assert caught.value.status_code == 401
        with pytest.raises(Exception) as caught:
            await verify_code('limited@example.test', '123456')
        assert caught.value.status_code == 429
        await redis.set('code:once@example.test', '654321', ex=300)
        results = await asyncio.gather(verify_code('once@example.test', '654321'), verify_code('once@example.test', '654321'), return_exceptions=True)
        assert sum(result is None for result in results) == 1
    asyncio.run(exercise())


def test_delivery_completion_never_restores_consumed_code(backend, monkeypatch):
    configure_mail(monkeypatch)
    delivered = []

    async def verify_before_smtp_returns(email, code):
        delivered.append(code)
        await verify_code(f'login:{email}', code)

    monkeypatch.setattr(auth, 'send_code_email', verify_before_smtp_returns)
    client = backend['client']
    email = backend['users'][0]['email']
    assert client.post('/api/auth/send-code', json={'email': email}).status_code == 200
    assert client.post('/api/auth/login', json={'email': email, 'code': delivered[0]}).status_code == 401
    assert client.post('/api/auth/login', json={'email': email, 'code': '中文错误验证码'}).status_code == 400


@pytest.mark.parametrize('failure', [smtplib.SMTPAuthenticationError(535, b'private provider text'), OSError('private network configuration')])
def test_mail_failure_is_sanitized_and_can_retry(backend, monkeypatch, failure):
    configure_mail(monkeypatch)

    async def fail(*args):
        raise failure
    monkeypatch.setattr(auth, 'send_code_email', fail)
    client = backend['client']
    for _ in range(2):
        response = client.post('/api/auth/send-code', json={'email': 'failure@example.test'})
        assert response.status_code == 503
        assert 'private' not in response.text and 'test-authorization-secret' not in response.text


@pytest.mark.asyncio
async def test_smtp_does_not_block_realtime_event_loop_and_template_is_translation(monkeypatch):
    configure_mail(monkeypatch)
    completed = []

    def slow_send(*args):
        time.sleep(0.08)
        completed.append(True)
    monkeypatch.setattr(email_service, '_send_sync', slow_send)
    delivery = asyncio.create_task(email_service.send_code_email('user@example.test', '123456'))
    await asyncio.sleep(0.01)
    assert not completed  # Other async work ran while SMTP was blocking in a thread.
    await delivery
    mail = email_service._build_email('user@example.test', '123456')
    assert '翻译助手' in str(mail['Subject'])
    assert '面试' not in mail.get_body(preferencelist=('html',)).get_content()
    assert 'test-authorization-secret' not in mail.as_string()


def test_orphan_token_cannot_validate_a_missing_account(backend):
    from sqlalchemy import delete
    from app.models.db_models import User
    client = backend['client']
    user = backend['users'][0]
    token = user['headers']['Authorization'].removeprefix('Bearer ')
    async def remove_fixture_user():
        async with backend['factory']() as db:
            await db.execute(delete(User).where(User.id == user['id']))
            await db.commit()
    client.portal.call(remove_fixture_user)
    assert client.post('/api/auth/verify', json={'token': token}).status_code == 401
    assert client.get('/api/user/profile', headers=user['headers']).status_code == 401


def test_registration_token_failure_rolls_back_account_and_preserves_code(backend, monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError
    client, email = backend['client'], 'atomic-registration@example.test'
    async def seed_code():
        await (await get_redis()).set(f'code:register:{email}', '123456', ex=120)
    client.portal.call(seed_code)
    original = auth.create_token
    async def fail_token(*args):
        raise SQLAlchemyError('synthetic token transaction failure')
    monkeypatch.setattr(auth, 'create_token', fail_token)
    body = {'email': email, 'code': '123456', 'password': 'Correct-password-42'}
    response = client.post('/api/auth/register', json=body)
    assert response.status_code == 503
    assert client.post('/api/auth/check-email', json={'email': email}).json()['exists'] is False
    async def check_code():
        redis = await get_redis()
        assert await redis.get(f'code:register:{email}') == '123456'
        assert 0 < await redis.ttl(f'code:register:{email}') <= 120
    client.portal.call(check_code)
    monkeypatch.setattr(auth, 'create_token', original)
    registered = client.post('/api/auth/register', json=body)
    assert registered.status_code == 200
    profile = client.get('/api/user/profile', headers={'Authorization': f"Bearer {registered.json()['token']}"})
    assert profile.status_code == 200 and profile.json()['user']['email'] == email


def test_failed_registration_never_overwrites_a_newer_verification_code(backend, monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError
    client, email = backend['client'], 'reissued-code@example.test'
    async def seed_code():
        await (await get_redis()).set(f'code:register:{email}', '123456', ex=120)
    client.portal.call(seed_code)
    async def new_code_then_fail(*args):
        await (await get_redis()).set(f'code:register:{email}', '654321', ex=120)
        raise SQLAlchemyError('synthetic token transaction failure')
    monkeypatch.setattr(auth, 'create_token', new_code_then_fail)
    response = client.post('/api/auth/register', json={'email': email, 'code': '123456', 'password': 'Correct-password-42'})
    assert response.status_code == 503
    async def check_code():
        assert await (await get_redis()).get(f'code:register:{email}') == '654321'
    client.portal.call(check_code)


def test_passwordless_account_can_finish_registration_without_replacing_account(backend):
    client, user = backend['client'], backend['users'][0]
    email = user['email']
    assert client.post('/api/auth/check-email', json={'email': email}).json()['has_password'] is False
    async def seed_code():
        await (await get_redis()).set(f'code:register:{email}', '123456', ex=120)
    client.portal.call(seed_code)
    registered = client.post('/api/auth/register', json={'email': email, 'code': '123456', 'password': 'First-password-42'})
    assert registered.status_code == 200
    assert client.post('/api/auth/check-email', json={'email': email}).json()['has_password'] is True
    logged_in = client.post('/api/auth/login-password', json={'email': email.upper(), 'password': 'First-password-42'})
    assert logged_in.status_code == 200 and logged_in.json()['email'] == email
    async def unchanged_identity():
        from app.models.db_models import User
        async with backend['factory']() as db:
            assert (await db.get(User, user['id'])).email == email
    client.portal.call(unchanged_identity)
    # An authenticated user keeps the same identity and profile after first password setup.
    assert client.get('/api/user/profile', headers=user['headers']).json()['user']['email'] == email


def test_code_login_requires_existing_account(backend):
    email = 'unregistered-code-user@example.test'
    async def seed_code():
        await (await get_redis()).set(f'code:login:{email}', '123456', ex=120)
    backend['client'].portal.call(seed_code)
    response = backend['client'].post('/api/auth/login', json={'email': email, 'code': '123456'})
    assert response.status_code == 404
    async def unused_code():
        assert await (await get_redis()).get(f'code:login:{email}') == '123456'
    backend['client'].portal.call(unused_code)
    assert not backend['client'].post('/api/auth/check-email', json={'email': email}).json()['exists']


def test_code_consumption_never_deletes_a_concurrently_reissued_code(monkeypatch):
    from app.services import auth_service
    async def exercise():
        redis = await get_redis()
        email = 'consume-race@example.test'
        key = f'code:{email}'
        await redis.set(key, '123456', ex=120)
        original_get = redis.get
        replaced = False
        async def get_then_reissue(requested):
            nonlocal replaced
            value = await original_get(requested)
            if requested == key and not replaced:
                replaced = True
                await redis.set(key, '654321', ex=120)
            return value
        monkeypatch.setattr(redis, 'get', get_then_reissue)
        with pytest.raises(Exception) as caught:
            await auth_service.verify_code(email, '123456')
        assert caught.value.status_code == 401
        assert await original_get(key) == '654321'
    asyncio.run(exercise())


def test_registration_validation_and_existing_password_leave_code_usable(backend):
    client = backend['client']
    email = 'validation@example.test'
    async def seed_code(scope='register'):
        await (await get_redis()).set(f'code:{scope}:{email}', '123456', ex=120)
    client.portal.call(seed_code)
    assert client.post('/api/auth/register', json={'email': email, 'code': '123456', 'password': 'short'}).status_code == 400
    created = client.post('/api/auth/register', json={'email': email, 'code': '123456', 'password': 'Correct-password-42'})
    assert created.status_code == 200
    client.portal.call(seed_code)
    assert client.post('/api/auth/register', json={'email': email, 'code': '123456', 'password': 'Replacement-password-42'}).status_code == 409
    async def code_unused():
        assert await (await get_redis()).get(f'code:register:{email}') == '123456'
    client.portal.call(code_unused)
    client.portal.call(seed_code, 'login')
    assert client.post('/api/auth/login', json={'email': email, 'code': '123456'}).status_code == 200
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'Correct-password-42'}).status_code == 200
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'Replacement-password-42'}).status_code == 401
