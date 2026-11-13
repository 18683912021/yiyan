"""Verified upstream TLS, explicit proxy choices, and redacted diagnostics."""
import os
import socket
import ssl
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

import certifi

from app.services.translation_config import flag


def create_client_ssl_context(ca_file=None):
    """Preserve operator/system trust, with a CA bundle for empty Python installs.

    OpenSSL may lazily load SSL_CERT_DIR roots, so an explicit environment trust
    configuration must never trigger the empty-store fallback. An invalid
    provider-specific bundle is an error, not permission to broaden trust.
    """
    if ca_file:
        return ssl.create_default_context(cafile=ca_file)
    context = ssl.create_default_context()
    explicit_trust = os.getenv("SSL_CERT_FILE") or os.getenv("SSL_CERT_DIR")
    if not explicit_trust and context.cert_store_stats()["x509_ca"] == 0:
        context.load_verify_locations(cafile=certifi.where())
    return context


def network_policy(provider, endpoint):
    trust_env = flag('TRANSLATION_TRUST_ENV', True)
    if provider == 'ASR':
        trust_env = flag('ASR_TRUST_ENV', trust_env)
    explicit = os.getenv(f'{provider}_PROXY', '').strip() or None
    environment_proxy = False
    if trust_env and not explicit:
        host = urlsplit(endpoint).hostname or ''
        if not proxy_bypass(host):
            environment_proxy = any(getproxies().get(name) for name in ('wss', 'https', 'all', 'socks'))
    return {
        'trust_env': trust_env, 'proxy': explicit,
        'proxy_mode': 'explicit' if explicit else 'environment' if environment_proxy else 'direct',
    }


def public_network_policy(provider, endpoint):
    policy = network_policy(provider, endpoint)
    return {key: policy[key] for key in ('trust_env', 'proxy_mode')}


def network_error_code(exc, provider, policy):
    errors = []
    while exc is not None and len(errors) < 10:
        errors.append(exc)
        exc = exc.__cause__ or exc.__context__
    if any(isinstance(error, ssl.SSLError) for error in errors):
        reason = 'TLS_ERROR'
    elif any(isinstance(error, socket.gaierror) for error in errors):
        reason = 'DNS_ERROR'
    elif any('proxy' in type(error).__name__.lower() for error in errors) or policy['proxy_mode'] != 'direct':
        reason = 'PROXY_ERROR'
    else:
        reason = 'CONNECTION_LOST' if provider == 'ASR' else 'NETWORK_ERROR'
    return f'{provider}_{reason}'
