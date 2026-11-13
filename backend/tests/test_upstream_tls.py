"""TLS trust selection without contacting any external service."""
import ssl

import certifi
import pytest

from app.services import email_service, translation_asr, upstream_network


@pytest.fixture(autouse=True)
def clean_ca_environment(monkeypatch):
    for key in ("SSL_CERT_FILE", "SSL_CERT_DIR", "ASR_CA_FILE", "SMTP_CA_FILE"):
        monkeypatch.delenv(key, raising=False)


def assert_verified(context):
    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True


def test_empty_system_ca_store_uses_certifi_with_verification(monkeypatch):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    assert context.cert_store_stats()["x509_ca"] == 0
    monkeypatch.setattr(upstream_network.ssl, "create_default_context", lambda: context)
    result = upstream_network.create_client_ssl_context()
    assert result is context
    assert result.cert_store_stats()["x509_ca"] > 0
    assert_verified(result)


def test_populated_system_trust_is_not_replaced(monkeypatch):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cafile=certifi.where())
    monkeypatch.setattr(upstream_network.ssl, "create_default_context", lambda: context)

    def unexpected_fallback():
        pytest.fail("a working system trust store must remain unchanged")

    monkeypatch.setattr(upstream_network.certifi, "where", unexpected_fallback)
    assert upstream_network.create_client_ssl_context() is context
    assert_verified(context)


@pytest.mark.parametrize("environment_key", ["SSL_CERT_FILE", "SSL_CERT_DIR"])
def test_explicit_openssl_trust_does_not_silently_expand(monkeypatch, environment_key):
    # A hashed CA directory may have no eagerly loaded certificates. It must not
    # be mistaken for a broken platform and supplemented with unrelated roots.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    monkeypatch.setattr(upstream_network.ssl, "create_default_context", lambda: context)
    monkeypatch.setenv(environment_key, "/operator-selected-trust")

    def unexpected_fallback():
        pytest.fail("explicit OpenSSL trust must not be overridden")

    monkeypatch.setattr(upstream_network.certifi, "where", unexpected_fallback)
    assert upstream_network.create_client_ssl_context() is context
    assert context.cert_store_stats()["x509_ca"] == 0
    assert_verified(context)


def test_explicit_provider_bundle_is_used_and_invalid_bundle_fails(tmp_path):
    context = upstream_network.create_client_ssl_context(certifi.where())
    assert context.cert_store_stats()["x509_ca"] > 0
    assert_verified(context)
    invalid = tmp_path / "invalid.pem"
    invalid.write_text("not a certificate")
    with pytest.raises(ssl.SSLError):
        upstream_network.create_client_ssl_context(str(invalid))


@pytest.mark.asyncio
async def test_asr_connect_uses_shared_trust_and_provider_override(monkeypatch):
    monkeypatch.setenv("VOLC_API_KEY", "synthetic-asr-key")
    monkeypatch.setenv("ASR_CA_FILE", "/operator-asr.pem")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    received = {}

    def context_factory(ca_file=None):
        received["ca_file"] = ca_file
        return context

    async def connect(instance, actual_context, request_id):
        received["context"] = actual_context
        assert request_id

    monkeypatch.setattr(translation_asr, "create_client_ssl_context", context_factory)
    monkeypatch.setattr(translation_asr.VolcASRProvider, "_connect", connect)
    provider = translation_asr.VolcASRProvider("mic", None, None)
    await provider.connect()
    assert received == {"ca_file": "/operator-asr.pem", "context": context}
    assert_verified(context)


@pytest.mark.parametrize("security,port", [("ssl", "465"), ("starttls", "587")])
def test_smtp_uses_shared_trust_for_both_transports(monkeypatch, security, port):
    for key, value in {"SMTP_HOST": "smtp.example.invalid", "SMTP_USER": "sender@example.invalid",
                       "SMTP_PASSWORD": "synthetic-secret", "SMTP_SECURITY": security,
                       "SMTP_PORT": port, "SMTP_CA_FILE": "/operator-smtp.pem"}.items():
        monkeypatch.setenv(key, value)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    received = {}

    def context_factory(ca_file=None):
        received["ca_file"] = ca_file
        return context

    class LocalSMTP:
        def __init__(self, host, port, timeout, **kwargs):
            received["connect_context"] = kwargs.get("context")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def ehlo(self):
            pass

        def starttls(self, *, context):
            received["starttls_context"] = context

        def login(self, *args):
            received["login"] = True

        def send_message(self, message):
            received["send"] = True

    monkeypatch.setattr(email_service, "create_client_ssl_context", context_factory)
    monkeypatch.setattr(email_service.smtplib, "SMTP_SSL", LocalSMTP)
    monkeypatch.setattr(email_service.smtplib, "SMTP", LocalSMTP)
    email_service._send_sync("recipient@example.invalid", "123456")
    assert received["ca_file"] == "/operator-smtp.pem"
    assert received["connect_context" if security == "ssl" else "starttls_context"] is context
    assert received["login"] and received["send"]
    assert_verified(context)
