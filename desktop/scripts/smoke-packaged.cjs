// Read-only smoke of a packaged build against the configured backend.
const { _electron: electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

(async () => {
  const { loadEnv } = await import('vite');
  const envConfig = loadEnv('production', path.resolve(__dirname, '..'), 'VITE_');
  const backend = (envConfig.VITE_API_BASE_URL || 'http://127.0.0.1:8010').replace(/\/(?:api\/?)?$/, '');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-packaged-smoke-'));
  let app;
  try {
    const env = { ...process.env, TRANSLATION_USER_DATA_DIR: directory };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: process.env.TRANSLATION_PACKAGED_EXECUTABLE || path.resolve('release/mac-arm64/译言.app/Contents/MacOS/译言'),
      args: [`--user-data-dir=${directory}`], env,
    });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const page = await app.firstWindow();
    await page.waitForURL('file://**');
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    const status = await page.evaluate(async base => {
      const health = await fetch(base + '/api/health');
      const auth = await fetch(base + '/api/auth/status');
      return { healthOk: health.ok, protocol: (await health.json()).protocol, authOk: auth.ok, ...await auth.json() };
    }, backend);
    assert.equal(status.healthOk && status.authOk, true);
    assert.equal(status.protocol, 'translation.v1');
    if (!status.email_enabled) await expect(page.getByText('验证码邮件暂不可用。', { exact: false })).toBeVisible();
    await page.screenshot({ path: 'test-results-packaged/local-config-status.png' });
    console.log(JSON.stringify({ isPackaged: true, renderer: 'file:', backend, reachable: true, emailConfigured: status.email_enabled }));
  } finally {
    if (app) await app.close();
    await rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
