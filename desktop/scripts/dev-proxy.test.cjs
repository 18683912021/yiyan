const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

test('actual Vite proxy reports an offline backend as structured 503 and preserves backend errors', async () => {
  const upstream = http.createServer((request, response) => {
    assert.equal(request.url, '/api/auth/check-email');
    response.writeHead(422, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ detail: '保留后端参数校验结果' }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const previous = process.env.VITE_API_BASE_URL;
  process.env.VITE_API_BASE_URL = `http://127.0.0.1:${upstream.address().port}/api`;
  let vite;
  try {
    const { createServer } = await import('vite');
    vite = await createServer({ configFile: path.resolve(__dirname, '../vite.config.ts'), root: path.resolve(__dirname, '..'), server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'silent' });
    await vite.listen();
    const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const validation = await fetch(`${base}/api/auth/check-email`, { method: 'POST' });
    assert.equal(validation.status, 422);
    assert.deepEqual(await validation.json(), { detail: '保留后端参数校验结果' });
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
    const offline = await fetch(`${base}/api/auth/check-email`, { method: 'POST' });
    assert.equal(offline.status, 503);
    const body = await offline.json();
    assert.equal(body.detail.code, 'BACKEND_UNREACHABLE');
    assert.match(body.detail.message, /先启动 backend/);
  } finally {
    if (previous === undefined) delete process.env.VITE_API_BASE_URL; else process.env.VITE_API_BASE_URL = previous;
    upstream.closeAllConnections();
    if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
    if (vite) await vite.close();
  }
});
