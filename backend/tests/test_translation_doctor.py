import json
import os
from pathlib import Path
import subprocess
import sys

from test_translation_migrations import migrate

ROOT = Path(__file__).resolve().parents[1]


def run_doctor(tmp_path, database):
    env = {**os.environ, 'DATABASE_URL': f'sqlite+aiosqlite:///{database}', 'LOCAL_DEV': 'true', 'ASR_PROVIDER': 'volcengine',
           'VOLC_API_KEY': 'synthetic-asr-secret', 'TRANSLATION_API_KEY': 'synthetic-model-secret',
           'SMTP_HOST': 'smtp.example.invalid', 'SMTP_USER': 'synthetic-user@example.invalid',
           'SMTP_PASSWORD': 'synthetic-mail-secret', 'SMTP_PORT': '465', 'SMTP_SECURITY': 'ssl',
           'TRANSLATION_PROXY': 'http://user:synthetic-proxy-secret@localhost:1234',
           'ASR_PROXY': '', 'TRANSLATION_TRUST_ENV': 'false', 'ASR_TRUST_ENV': 'false'}
    return subprocess.run([sys.executable, str(ROOT / 'scripts' / 'doctor.py')], cwd=tmp_path, env=env,
                          capture_output=True, text=True, timeout=10)


def test_doctor_missing_database_is_read_only_and_redacted(tmp_path):
    path = tmp_path / 'must-not-be-created.sqlite3'
    output = run_doctor(tmp_path, path)
    assert output.returncode == 1 and not path.exists()
    result = json.loads(output.stdout)
    assert result['database']['code'] == 'DATABASE_FILE_MISSING'
    assert result['database']['driver'] == 'sqlite+aiosqlite'
    assert result['providers']['checked'] is False
    assert result['smtp']['delivery_checked'] is False
    assert result['providers']['translation_network']['proxy_mode'] == 'explicit'
    for forbidden in ['synthetic-asr-secret', 'synthetic-model-secret', 'synthetic-mail-secret',
                      'synthetic-proxy-secret', 'synthetic-user@example.invalid', ':///', str(path)]:
        assert forbidden not in output.stdout + output.stderr


def test_doctor_reports_migration_version_without_contacting_providers(tmp_path):
    path = tmp_path / 'migrated.sqlite3'
    migrate(path)
    output = run_doctor(tmp_path, path)
    assert output.returncode == 0, output.stdout
    result = json.loads(output.stdout)
    assert result['database']['driver'] == 'sqlite+aiosqlite'
    assert result['database']['migration'] == {'current': ['0003_workspace'], 'expected': ['0003_workspace'], 'ready': True}
    assert result['providers']['checked'] is False
    assert 'preflight' not in result['providers']
