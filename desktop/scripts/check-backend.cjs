// Development startup guard. Uses direct HTTP(S), never the shell's HTTP proxy.
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

function checkBackend(target, timeoutMs = 3000) {
  return new Promise(resolve => {
    let url;
    try {
      url = new URL(`${target.replace(/\/(?:api\/?)?$/, '')}/api/health`);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
    } catch { resolve({ ok: false, code: 'INVALID_BACKEND_URL' }); return; }
    const request = (url.protocol === 'https:' ? https : http).get(url, response => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        data += chunk;
        if (data.length > 8192) request.destroy(new Error('INVALID_HEALTH_RESPONSE'));
      });
      response.on('end', () => {
        try {
          const value = JSON.parse(data);
          const ok = response.statusCode === 200 && value.status === 'ok' && value.protocol === 'translation.v1';
          resolve({ ok, code: ok ? 'BACKEND_READY' : 'BACKEND_NOT_READY' });
        } catch { resolve({ ok: false, code: 'INVALID_HEALTH_RESPONSE' }); }
      });
      response.on('error', () => resolve({ ok: false, code: 'BACKEND_UNREACHABLE' }));
    });
    const timer = setTimeout(() => request.destroy(new Error('BACKEND_TIMEOUT')), timeoutMs);
    request.on('close', () => clearTimeout(timer));
    request.on('error', error => resolve({ ok: false, code: error.message === 'BACKEND_TIMEOUT' ? 'BACKEND_TIMEOUT' : 'BACKEND_UNREACHABLE' }));
  });
}

async function main() {
  const desktop = path.resolve(__dirname, '..');
  const { loadEnv } = await import('vite');
  const env = loadEnv('development', desktop, 'VITE_');
  const target = env.VITE_API_BASE_URL || `http://${env.VITE_API_HOST || '127.0.0.1'}:8010`;
  const result = await checkBackend(target);
  if (result.ok) { console.log('[backend] 翻译后端已就绪'); return; }
  let address = '配置的后端地址';
  try { address = new URL(target).origin; } catch { /* Never print arbitrary environment values. */ }
  console.error(`[backend] 无法连接可用的翻译后端（${address}，${result.code}）。`);
  console.error('请先在另一个终端启动后端，然后重新执行 pnpm dev：');
  console.error(`  cd "${path.resolve(desktop, '../backend')}"`);
  console.error('  .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8010 --reload');
  console.error('使用远端服务时，请检查 VITE_API_BASE_URL。桌面开发服务尚未启动。');
  process.exitCode = 1;
}

module.exports = { checkBackend };
if (require.main === module) main().catch(() => { console.error('[backend] 无法读取后端配置，请检查 desktop/.env 配置格式'); process.exitCode = 1; });
