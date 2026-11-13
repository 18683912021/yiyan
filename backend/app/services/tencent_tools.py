"""Bounded Tencent Cloud v3 requests for OCR and asynchronous file recognition.

Official contracts: /document/api/866/33526, /1093/37823, /1093/37822.
Never return upstream messages, signed headers, credentials or image data in logs.
"""
import datetime
import hashlib
import hmac
import json
import os
import time

import httpx
from fastapi import HTTPException
from app.services.upstream_network import create_client_ssl_context, network_policy


def credentials(service):
    prefix = 'TENCENT_OCR' if service == 'ocr' else 'TENCENT_ASR'
    return tuple(os.getenv(f'{prefix}_{key}', '') or os.getenv(f'TENCENT_ASR_{key}', '')
                 for key in ('SECRET_ID', 'SECRET_KEY'))


def headers(service, action, payload, timestamp=None):
    secret_id, secret_key = credentials(service)
    if not secret_id or not secret_key:
        raise HTTPException(503, '腾讯云服务尚未配置')
    timestamp = int(time.time()) if timestamp is None else timestamp
    date = datetime.datetime.fromtimestamp(timestamp, datetime.timezone.utc).strftime('%Y-%m-%d')
    host = f'{service}.tencentcloudapi.com'
    canonical = f'POST\n/\n\ncontent-type:application/json\nhost:{host}\n\ncontent-type;host\n' + hashlib.sha256(payload).hexdigest()
    scope = f'{date}/{service}/tc3_request'
    signing = f'TC3-HMAC-SHA256\n{timestamp}\n{scope}\n' + hashlib.sha256(canonical.encode()).hexdigest()
    def mac(key, value): return hmac.new(key, value.encode(), hashlib.sha256).digest()
    key = mac(mac(mac(('TC3' + secret_key).encode(), date), service), 'tc3_request')
    signature = hmac.new(key, signing.encode(), hashlib.sha256).hexdigest()
    return {'Content-Type': 'application/json', 'Host': host,
            'Authorization': f'TC3-HMAC-SHA256 Credential={secret_id}/{scope}, SignedHeaders=content-type;host, Signature={signature}',
            'X-TC-Action': action, 'X-TC-Version': '2018-11-19' if service == 'ocr' else '2019-06-14',
            'X-TC-Timestamp': str(timestamp)}


async def call(service, action, body):
    payload = json.dumps(body, separators=(',', ':'), ensure_ascii=False).encode()
    endpoint = f'https://{service}.tencentcloudapi.com'
    policy = network_policy('ASR', endpoint)
    try:
        async with httpx.AsyncClient(timeout=45, verify=create_client_ssl_context(),
                proxy=policy['proxy'], trust_env=policy['trust_env']) as client:
            response = await client.post(endpoint, content=payload, headers=headers(service, action, payload))
            response.raise_for_status()
            result = response.json()['Response']
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError, KeyError):
        raise HTTPException(502, '腾讯云连接失败，请稍后重试') from None
    if 'Error' in result:
        code = str(result['Error'].get('Code', ''))
        message = ('腾讯云鉴权失败，请检查服务权限' if 'Auth' in code else
                   ('腾讯云文字识别（OCR）尚未开通，请联系管理员开通服务' if service == 'ocr' else '腾讯云录音识别尚未开通，请联系管理员开通服务') if 'UnOpen' in code or 'NotRegistered' in code else
                   '腾讯云额度不足或服务已停用' if any(v in code for v in ('Amount', 'Balance', 'Isolate')) else
                   '腾讯云请求过于频繁，请稍后重试' if 'Limit' in code else
                   '腾讯云未能处理该文件，请检查文件格式与服务配置')
        raise HTTPException(502, message)
    return result
