"""Read-only, redacted deployment checks; external providers require --providers."""
import argparse
import asyncio
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import smtplib
import ssl
import sys
from types import SimpleNamespace

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def safe_identifier(value):
    return value if re.fullmatch(r'[A-Za-z0-9_.:/+-]{1,100}', value or '') else '(invalid)'


async def database_check(allow_remote=False):
    from alembic.config import Config
    from alembic.script import ScriptDirectory
    from sqlalchemy import inspect, text
    from sqlalchemy.engine import make_url
    from sqlalchemy.ext.asyncio import create_async_engine

    url = os.getenv('DATABASE_URL')
    if not url and os.getenv('LOCAL_DEV', '').lower() in {'1', 'true', 'yes'}:
        url = f'sqlite+aiosqlite:///{ROOT / "data" / "dev.db"}'
    if not url:
        return {'ok': False, 'configured': False, 'connected': False, 'code': 'DATABASE_NOT_CONFIGURED',
                'message': '请配置 DATABASE_URL，或使用 LOCAL_DEV=true 的本地 SQLite'}
    try:
        parsed = make_url(url)
        driver = safe_identifier(parsed.drivername)
        local = parsed.get_backend_name() == 'sqlite' or parsed.host in {'localhost', '::1'}
        if not local and parsed.host:
            try:
                local = ipaddress.ip_address(parsed.host).is_loopback
            except ValueError:
                pass
        if not local and not allow_remote:
            return {'ok': False, 'configured': True, 'driver': driver, 'connected': None,
                    'code': 'REMOTE_DATABASE_NOT_CHECKED', 'message': '默认不连接远端数据库；可显式传入 --database 进行只读检查'}
        if parsed.get_backend_name() == 'sqlite':
            filename = parsed.database
            if not filename or filename == ':memory:':
                return {'ok': False, 'configured': True, 'driver': driver, 'connected': False,
                        'code': 'DATABASE_NOT_PERSISTENT', 'message': '内存数据库不能保存真实会话，请使用持久数据库'}
            if not Path(filename).is_file():
                return {'ok': False, 'configured': True, 'driver': driver, 'connected': False,
                        'code': 'DATABASE_FILE_MISSING', 'message': 'SQLite 文件尚不存在；请先运行 alembic upgrade head，诊断不会创建数据库'}
        config = Config(str(ROOT / 'alembic.ini'))
        config.set_main_option('script_location', str(ROOT / 'migrations'))
        expected = ScriptDirectory.from_config(config).get_heads()
        engine = create_async_engine(url, echo=False)
        try:
            async def inspect_database():
                async with engine.connect() as connection:
                    await connection.execute(text('SELECT 1'))
                    tables = await connection.run_sync(lambda sync: set(inspect(sync).get_table_names()))
                    current = list((await connection.execute(text('SELECT version_num FROM alembic_version'))).scalars()) if 'alembic_version' in tables else []
                    required = {'users', 'tokens', 'translation_sessions', 'translation_segments',
                                'translation_glossaries', 'translation_glossary_entries', 'translation_preferences'}
                    migrated = set(current) == set(expected) and required.issubset(tables)
                    return {'ok': migrated, 'configured': True, 'driver': driver, 'connected': True,
                            'migration': {'current': [safe_identifier(value) for value in current], 'expected': expected,
                                          'ready': migrated},
                            'message': '数据库可读且迁移就绪' if migrated else '数据库可读，但请先运行 alembic upgrade head'}
            return await asyncio.wait_for(inspect_database(), 5)
        finally:
            await engine.dispose()
    except asyncio.TimeoutError:
        code = 'DATABASE_TIMEOUT'
    except Exception:
        code = 'DATABASE_CONNECTION_FAILED'
    return {'ok': False, 'configured': True, 'connected': False, 'code': code,
            'message': '数据库检查失败，请核对数据库地址、服务状态和驱动；连接串未输出'}


def smtp_login_check():
    """Authenticate only. Never issues MAIL FROM, RCPT TO or DATA."""
    from app.services.email_service import get_smtp_config
    from app.services.upstream_network import create_client_ssl_context

    config = get_smtp_config()
    result = {'login_checked': True, 'authenticated': False, 'delivery_checked': False}
    if not config['configured']:
        return {**result, 'code': 'SMTP_NOT_CONFIGURED'}
    try:
        context = create_client_ssl_context(os.getenv('SMTP_CA_FILE') or None)
        if config['security'] == 'ssl':
            connection = smtplib.SMTP_SSL(config['host'], config['port'], timeout=10, context=context)
        else:
            connection = smtplib.SMTP(config['host'], config['port'], timeout=10)
        with connection:
            connection.ehlo()
            if config['security'] == 'starttls':
                connection.starttls(context=context)
                connection.ehlo()
            connection.login(config['user'], os.getenv('SMTP_PASSWORD', ''))
            result['authenticated'] = True
    except smtplib.SMTPAuthenticationError:
        result['code'] = 'SMTP_AUTH_FAILED'
    except ssl.SSLError:
        result['code'] = 'SMTP_TLS_ERROR'
    except (TimeoutError, OSError, smtplib.SMTPException, ValueError):
        result['code'] = 'SMTP_CONNECTION_FAILED'
    return result


async def diagnose(*, providers=False, database=False, smtp_login=False):
    from app.services.email_service import get_smtp_config
    from app.services.translation_provider import create_provider, provider_ready, provider_name
    from app.services.asr_capacity import ASRCapacity
    from app.services.translation_preflight import ProviderPreflight
    from app.services.translation_service import TranslationService
    from app.services.upstream_network import public_network_policy

    smtp = get_smtp_config()
    result = {
        'mode': 'providers' if providers else 'local',
        'smtp': {'configured': smtp['configured'], 'missing': smtp['missing'], 'port': smtp['port'],
                 'security': smtp['security'] if smtp['security'] in {'ssl', 'starttls'} else '(invalid)',
                 'delivery_checked': False,
                 'message': '邮件配置字段完整，尚未验证真实投递' if smtp['configured'] else '邮件服务配置不完整，注册和验证码登录不可用'},
        'database': await database_check(allow_remote=database),
    }
    if smtp_login:
        try:
            result['smtp'].update(await asyncio.wait_for(asyncio.to_thread(smtp_login_check), 25))
        except asyncio.TimeoutError:
            result['smtp'].update(login_checked=True, authenticated=False, code='SMTP_TIMEOUT')
        result['smtp']['message'] = ('SMTP 登录成功，未发送邮件，尚未验证投递' if result['smtp'].get('authenticated')
                                    else 'SMTP 登录检查失败，请核对授权码、网络与证书配置')
    translator = None
    try:
        translator = TranslationService()
        configured = {'asr': provider_ready(), 'translation': translator.ready}
        result['providers'] = {
            'configured': configured, 'checked': providers,
            'translation_model': safe_identifier(translator.model), 'asr_provider': provider_name(),
            'asr_network': public_network_policy('ASR', ('wss://asr.cloud.tencent.com' if provider_name() == 'tencent' else os.getenv('TRANSLATION_ASR_ENDPOINT', 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel'))),
            'translation_network': public_network_policy('TRANSLATION', translator.base_url),
        }
        if providers:
            # This standalone probe does not import app.db or mutate application
            # sessions. It uses the same real adapters as the normal API preflight.
            manager = SimpleNamespace(translator=translator, asr_factory=create_provider, capacity=ASRCapacity(int(os.getenv("TRANSLATION_MAX_ASR_CONNECTIONS", "16"))),
                                      semaphore=asyncio.Semaphore(1), configuration=lambda: configured)
            result['providers']['preflight'] = await ProviderPreflight(manager).run(force=True)
        provider_ok = all(configured.values()) and (not providers or result['providers']['preflight']['ready'])
    except Exception:
        provider_ok = False
        result['providers'] = {'configured': False, 'checked': providers, 'code': 'PROVIDER_CONFIGURATION_INVALID',
                               'message': '供应商配置无法解析，请检查配置格式；敏感值未输出'}
    finally:
        if translator is not None:
            await translator.close()
    smtp_ok = result['smtp']['configured'] and (not smtp_login or result['smtp'].get('authenticated', False))
    result['ok'] = smtp_ok and result['database']['ok'] and provider_ok
    result['note'] = '默认仅本地配置与本地数据库检查；未发送邮件。配置完整不等于真实投递或语音质量已经验证。'
    return result


def main():
    parser = argparse.ArgumentParser(description='输出脱敏诊断 JSON，不修改数据，不发送邮件')
    parser.add_argument('--providers', action='store_true', help='显式探测真实 ASR 初始化与固定短文本翻译，不上传音频')
    parser.add_argument('--smtp-login', action='store_true', help='检查真实 SMTP TLS 和登录授权，不发送邮件')
    parser.add_argument('--database', action='store_true', help='允许只读检查已配置的远端数据库（默认仅本地数据库）')
    args = parser.parse_args()
    load_dotenv(ROOT / '.env', override=False)
    # Third-party exception/log payloads can contain credentials or proxy URLs.
    logging.disable(logging.CRITICAL)
    try:
        result = asyncio.run(diagnose(providers=args.providers, database=args.database, smtp_login=args.smtp_login))
    except Exception:
        result = {'ok': False, 'code': 'DIAGNOSTIC_FAILED', 'message': '诊断无法完成，请检查运行依赖与配置格式'}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
