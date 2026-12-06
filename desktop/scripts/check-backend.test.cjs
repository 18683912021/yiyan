const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { checkBackend } = require('./check-backend.cjs');

async function serve(handler, run) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('accepts a running translation backend through a direct request', async () => {
  await serve((request, response) => {
    assert.equal(request.url, '/api/health');
    response.end(JSON.stringify({ status: 'ok', protocol: 'translation.v1' }));
  }, async base => {
    for (const suffix of ['', '/api', '/api/']) {
      assert.deepEqual(await checkBackend(base + suffix), { ok: true, code: 'BACKEND_READY' });
    }
  });
});

test('rejects a different service on the expected port', async () => {
  await serve((_request, response) => response.end(JSON.stringify({ status: 'ok' })),
    async base => assert.equal((await checkBackend(base)).ok, false));
  await serve((_request, response) => response.end('<html>Vite fallback</html>'),
    async base => assert.deepEqual(await checkBackend(base), { ok: false, code: 'INVALID_HEALTH_RESPONSE' }));
});

test('rejects unhealthy status even with a valid body', async () => {
  await serve((_request, response) => { response.writeHead(503); response.end(JSON.stringify({ status: 'ok', protocol: 'translation.v1' })); },
    async base => assert.equal((await checkBackend(base)).ok, false));
});

test('connection refusal and stalled health endpoints finish within the configured deadline', async () => {
  let closedBase;
  await serve(() => {}, async base => { closedBase = base; assert.deepEqual(await checkBackend(base, 50), { ok: false, code: 'BACKEND_TIMEOUT' }); });
  assert.deepEqual(await checkBackend(closedBase, 100), { ok: false, code: 'BACKEND_UNREACHABLE' });
});

test('invalid configuration fails without requesting another protocol', async () => {
  assert.deepEqual(await checkBackend('file:///private'), { ok: false, code: 'INVALID_BACKEND_URL' });
});
