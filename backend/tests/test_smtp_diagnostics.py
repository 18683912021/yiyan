import json
import smtplib
import ssl

import pytest

from scripts import doctor


@pytest.mark.parametrize('security,port', [('ssl', '465'), ('starttls', '587')])
def test_smtp_diagnostic_authenticates_without_sending(monkeypatch, security, port):
    for key, value in {'SMTP_HOST': 'smtp.example.invalid', 'SMTP_USER': 'sender@example.invalid',
                       'SMTP_PASSWORD': 'private-authorization-code', 'SMTP_PORT': port,
                       'SMTP_SECURITY': security}.items():
        monkeypatch.setenv(key, value)
    events = []

    class Server:
        def __init__(self, host, actual_port, **kwargs):
            assert actual_port == int(port)
            if security == 'ssl':
                assert kwargs['context'].verify_mode == ssl.CERT_REQUIRED
        def __enter__(self):
            return self
        def __exit__(self, *args):
            events.append('quit')
        def ehlo(self):
            events.append('ehlo')
        def starttls(self, *, context):
            assert context.check_hostname
            events.append('tls')
        def login(self, user, password):
            assert password == 'private-authorization-code'
            events.append('login')
        def send_message(self, *args, **kwargs):
            pytest.fail('Diagnostics must never send email')

    monkeypatch.setattr(doctor.smtplib, 'SMTP_SSL', Server)
    monkeypatch.setattr(doctor.smtplib, 'SMTP', Server)
    result = doctor.smtp_login_check()
    assert result == {'login_checked': True, 'authenticated': True, 'delivery_checked': False}
    assert events == (['ehlo', 'login', 'quit'] if security == 'ssl'
                      else ['ehlo', 'tls', 'ehlo', 'login', 'quit'])
    assert 'private-authorization-code' not in json.dumps(result)


@pytest.mark.parametrize('failure,code', [
    (smtplib.SMTPAuthenticationError(535, b'private upstream payload'), 'SMTP_AUTH_FAILED'),
    (ssl.SSLCertVerificationError('private upstream payload'), 'SMTP_TLS_ERROR'),
    (OSError('private upstream payload'), 'SMTP_CONNECTION_FAILED'),
])
def test_smtp_diagnostic_redacts_failures(monkeypatch, failure, code):
    for key, value in {'SMTP_HOST': 'smtp.example.invalid', 'SMTP_USER': 'sender@example.invalid',
                       'SMTP_PASSWORD': 'private-secret', 'SMTP_PORT': '465', 'SMTP_SECURITY': 'ssl'}.items():
        monkeypatch.setenv(key, value)
    def fail(*args, **kwargs):
        raise failure
    monkeypatch.setattr(doctor.smtplib, 'SMTP_SSL', fail)
    result = doctor.smtp_login_check()
    assert result['authenticated'] is False
    assert result['delivery_checked'] is False
    assert result['code'] == code
    assert 'private' not in json.dumps(result)
