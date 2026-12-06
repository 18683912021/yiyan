// Sequential UI -> real current local backend -> persistence verification.
// No route interception, email capture or replacement ASR/model provider.
// This script verifies account/UI flows and real provider preflight only.
// It never records audio or sends mail when SMTP is configured; see verify-real-audio.cjs for audio acceptance.
const { _electron: electron, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const desktop = path.join(root, 'desktop');
const backend = 'http://127.0.0.1:8010';
const python = path.join(root, 'backend/.venv/bin/python');
const helper = path.join(desktop, 'e2e/local_account.py');
const argument = process.argv.indexOf('--database');
if (argument < 0 || !process.argv[argument + 1]) throw new Error('Pass --database with the existing local SQLite path; no migrations are run');
const database = path.resolve(process.argv[argument + 1]);
const reportFile = path.join(root, 'docs/local-integration-latest.json');
const output = path.join(desktop, 'local-integration-results');

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'translation-local-integration-'));
  const accountFile = path.join(directory, 'accounts.json');
  const report = { backend, providerReplacement: false, started_at: new Date().toISOString(), steps: [], cleanup: false, checksCompleted: false, uiChecksPassed: false, fullFlowReady: false, providerPreflightReady: null, emailServiceConfigured: null, loginRequestChecks: [], coverage: { providerPreflight: 'not-run', realAudio: 'not-run-use-verify-real-audio.cjs', mailDelivery: 'not-run-no-real-recipient', otpLogin: 'not-submitted', registration: 'not-submitted' } };
  let app; let page; let created = false;
  const network = [];
  const controlAccount = action => execFileSync(python, [helper, action, '--state', accountFile, ...(action === 'create' ? ['--database', database] : [])], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const step = async (name, execute) => {
    const from = network.length;
    try {
      const evidence = await execute();
      const result = evidence?.blocked ? 'blocked' : 'passed';
      report.steps.push({ name, result, evidence, requests: network.slice(from) });
      console.log(`${result.toUpperCase()} ${String(report.steps.length).padStart(2, '0')} ${name}`);
    } catch (error) {
      report.steps.push({ name, result: 'failed', error: error.message.slice(0, 1200), requests: network.slice(from) });
      if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      throw error;
    }
  };
  const invoke = (endpoint, method = 'GET', body) => page.evaluate(async ({ backend, endpoint, method, body }) => {
    const token = await window.electronAPI.storage.get('auth_token');
    const response = await fetch(`${backend}${endpoint}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  }, { backend, endpoint, method, body });
  const safeLoginError = async (response, secrets) => {
    if (response.status() < 400) return null;
    const payload = await response.json().catch(() => null);
    const detail = payload?.detail;
    const raw = typeof detail === 'string' ? detail : typeof detail?.message === 'string' ? detail.message : typeof payload?.message === 'string' ? payload.message : 'No readable error detail';
    let message = raw;
    for (const secret of secrets) if (typeof secret === 'string' && secret) message = message.split(secret).join('[redacted]');
    message = message.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
      .replace(/(?:password|token|secret|api[_-]?key)\s*[:=]\s*(?:"[^"]*"|\S+)/gi, '[redacted]');
    return message.slice(0, 240);
  };
  const submitLogin = async (account, password = account.password, expectedStatus = 200) => {
    const emailInput = page.getByLabel('邮箱地址', { exact: true });
    const passwordInput = page.getByLabel('密码', { exact: true });
    await expect(emailInput).toBeEnabled(); await expect(passwordInput).toBeEnabled();
    await emailInput.fill(account.email);
    await passwordInput.fill(password);
    await page.getByLabel('已阅读并同意', { exact: false }).check();
    const emailInputMatches = await emailInput.inputValue() === account.email;
    const passwordInputMatches = await passwordInput.inputValue() === password;
    const pendingResponse = page.waitForResponse(r => r.url().endsWith('/api/auth/login-password') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const response = await pendingResponse;
    const body = response.request().postDataJSON();
    const check = { emailInputMatches, passwordInputMatches, emailPayloadMatches: body?.email === account.email.trim(), passwordPayloadMatches: body?.password === password, status: response.status(), errorDetail: await safeLoginError(response, [account.email, account.password, password]) };
    report.loginRequestChecks.push(check);
    // Assert only booleans. Never pass credentials as assertion operands or logs.
    assert.equal(check.emailInputMatches, true, 'Email input does not contain the expected account');
    assert.equal(check.passwordInputMatches, true, 'Password input does not contain the expected value');
    assert.equal(check.emailPayloadMatches, true, 'Submitted email does not match the expected account');
    assert.equal(check.passwordPayloadMatches, true, 'Submitted password differs from the expected value despite the UI fill');
    assert.equal(response.status(), expectedStatus, `Password login returned HTTP ${response.status()}: ${check.errorDetail || 'no safe error detail'}`);
    return response;
  };
  const workspace = () => expect(page.getByRole('heading', { name: '听见世界，读懂每一句', exact: true })).toBeVisible();
  const settings = () => page.getByRole('link', { name: '设置', exact: true }).click();
  let authStatus; let glossaryId;
  try {
    await fs.mkdir(output, { recursive: true });
    controlAccount('create'); created = true;
    const { accounts: [accountA, accountB] } = JSON.parse(await fs.readFile(accountFile, 'utf8'));
    const env = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_USE_BUILT_RENDERER: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ ...(process.env.TRANSLATION_PACKAGED_EXECUTABLE ? { executablePath: process.env.TRANSLATION_PACKAGED_EXECUTABLE } : {}), args: process.env.TRANSLATION_PACKAGED_EXECUTABLE ? [`--user-data-dir=${directory}`] : ['.'], cwd: desktop, env });
    report.packaged = await app.evaluate(({ app }) => app.isPackaged);
    page = await app.firstWindow();
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/')) network.push({ method: response.request().method(), path: url.pathname, status: response.status(), origin: url.origin });
    });
    await step('打开登录页并核对真实后端连接、邮件状态', async () => {
      await page.reload();
      await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
      authStatus = await invoke('/api/auth/status');
      assert.equal(authStatus.status, 200);
      assert.equal(typeof authStatus.data.email_enabled, 'boolean');
      report.emailServiceConfigured = authStatus.data.email_enabled;
      assert.equal((await invoke('/api/health')).status, 200);
      assert.equal(new URL(page.url()).protocol, 'file:');
      await page.screenshot({ path: path.join(output, '01-login.png') });
      return { email_enabled: authStatus.data.email_enabled, missing_configuration: authStatus.data.missing_configuration };
    });
    await step('密码登录：错误密码返回401并显示错误', async () => {
      assert.equal((await submitLogin(accountA, 'definitely-incorrect-local-test-password', 401)).status(), 401);
      await expect(page.getByRole('alert')).toContainText('密码错误');
      assert.equal(await page.evaluate(() => window.electronAPI.storage.get('auth_token')), null);
      return { tokenStored: false };
    });
    await step('密码登录：正确密码进入工作台且账号资料一致', async () => {
      assert.equal((await submitLogin(accountA)).status(), 200); await workspace();
      const profile = await invoke('/api/user/profile'); assert.equal(profile.status, 200); assert.equal(profile.data.user.email, accountA.email);
      await settings(); await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
      return { profileMatchesLogin: true };
    });
    await step('刷新桌面页面：后端重新验证Token并保留登录', async () => {
      const verification = page.waitForResponse(r => r.url().endsWith('/api/auth/verify'));
      await page.reload(); assert.equal((await verification).status(), 200);
      await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
      return { verified: true };
    });
    await step('翻译记录：新账号真实返回空列表', async () => {
      await page.getByRole('link', { name: '翻译记录', exact: true }).click();
      await expect(page.getByRole('heading', { name: '你的第一份翻译记录，从这里开始', exact: true })).toBeVisible();
      const sessions = await invoke('/api/translation/sessions'); assert.equal(sessions.status, 200); assert.deepEqual(sessions.data.items, []);
      return { count: 0 };
    });
    await step('术语表：页面新建、词条新增编辑、刷新后核对落库', async () => {
      await page.getByRole('link', { name: '术语表', exact: true }).click();
      await page.getByRole('button', { name: '新建术语表', exact: true }).click();
      await page.getByPlaceholder('例如：软件开发 / 产品交流').fill('真实本地联调 · 技术词表');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByRole('heading', { name: '真实本地联调 · 技术词表', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '添加词条', exact: true }).click();
      await page.getByPlaceholder('例如：deployment').fill('deployment');
      await page.getByPlaceholder('例如：部署').fill('部署');
      await page.getByRole('button', { name: '保存词条' }).click();
      await page.getByTitle('编辑词条', { exact: true }).click();
      await page.getByPlaceholder('例如：部署').fill('应用部署');
      const savedEntry = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes('/entries/'));
      await page.getByRole('button', { name: '保存词条' }).click();
      assert.equal((await savedEntry).status(), 200);
      await page.reload(); await expect(page.getByRole('cell', { name: '应用部署', exact: true })).toBeVisible();
      const result = await invoke('/api/glossaries'); assert.equal(result.status, 200); assert.equal(result.data.items.length, 1);
      glossaryId = result.data.items[0].id;
      assert.equal(result.data.items[0].entries[0].target_term, '应用部署');
      await page.screenshot({ path: path.join(output, '06-glossary.png') });
      return { persisted: true, entryCount: 1 };
    });
    await step('设置：音源方向和术语默认值保存，刷新及工作台同步', async () => {
      await settings();
      const defaults = page.locator('.tr-setting-section').filter({ has: page.getByRole('heading', { name: '新会话默认值', exact: true }) });
      await expect(defaults.getByRole('button', { name: '保存默认设置' })).toBeEnabled();
      await defaults.getByRole('combobox').nth(0).selectOption('mic');
      await defaults.getByRole('combobox').nth(1).selectOption('zh');
      await defaults.getByRole('combobox').nth(2).selectOption(glossaryId);
      await defaults.getByRole('button', { name: '保存默认设置' }).click();
      await expect(page.getByText('默认设置已保存', { exact: true })).toBeVisible();
      await page.reload(); await expect(defaults.getByRole('combobox').nth(0)).toHaveValue('mic');
      const saved = await invoke('/api/translation/preferences');
      assert.deepEqual(saved.data.tracks, [{ source: 'mic', source_language: 'zh', target_language: 'en' }]); assert.equal(saved.data.glossary_id, glossaryId);
      await page.getByRole('link', { name: '实时翻译', exact: true }).click();
      await expect(page.getByRole('combobox', { name: 'mic翻译方向' })).toHaveValue('zh');
      return { persisted: true, direction: 'zh→en', glossaryAttached: true };
    });
    await step('翻译服务：真实预检；未就绪验证启动门禁，就绪时不启动录音', async () => {
      let createRequests = 0;
      const observe = request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/translation/sessions') createRequests++; };
      page.on('request', observe);
      // A fail-closed guard also prevents a readiness race from opening a device.
      // The ready branch never presses Start. This does not replace either provider.
      await page.evaluate(() => {
        window.localCheckCaptureCalls = 0;
        const disallowRecording = async () => { window.localCheckCaptureCalls++; throw new Error('This account/UI check never records audio; use verify-real-audio.cjs'); };
        navigator.mediaDevices.getUserMedia = disallowRecording;
        navigator.mediaDevices.getDisplayMedia = disallowRecording;
      });
      try {
        await page.getByRole('button', { name: '设备检测', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '音频设备与连接检测', exact: true });
        const preflight = page.waitForResponse(r => new URL(r.url()).pathname === '/api/translation/preflight', { timeout: 45_000 });
        await dialog.getByRole('button', { name: '检测服务连接', exact: true }).click();
        const response = await preflight; const actual = await response.json(); assert.equal(response.status(), 200);
        assert.equal(typeof actual.ready, 'boolean');
        report.providerPreflightReady = actual.ready;
        report.coverage.providerPreflight = actual.ready ? 'passed-real-provider-probes' : 'not-ready';
        await expect(dialog.getByText(actual.ready ? '服务连接验证通过' : '服务尚未就绪', { exact: true })).toBeVisible();
        await page.screenshot({ path: path.join(output, '08-real-preflight.png') });
        await dialog.getByRole('button', { name: '完成', exact: true }).click();
        if (actual.ready) {
          assert.equal(actual.asr.configured, true); assert.equal(actual.asr.reachable, true);
          assert.equal(actual.translation.configured, true); assert.equal(actual.translation.reachable, true);
          // ASR initialization + a fixed text translation do not prove an audio pipeline.
          assert.equal(createRequests, 0); assert.equal(await page.evaluate(() => window.localCheckCaptureCalls), 0);
          assert.equal((await page.evaluate(() => window.electronAPI.translation.getSnapshot())).status, 'idle');
          assert.deepEqual((await invoke('/api/translation/sessions')).data.items, []);
          return { ready: true, asr: actual.asr, translation: actual.translation, uiPreflightVerified: true, startClicked: false, createRequests, captureRequests: 0, realAudio: report.coverage.realAudio };
        }
        // Preserve the genuine unconfigured/unreachable-provider failure path.
        const failedStart = page.waitForResponse(r => new URL(r.url()).pathname === '/api/translation/preflight', { timeout: 45_000 });
        await page.getByRole('button', { name: '开始翻译', exact: true }).click();
        const failedResponse = await failedStart; assert.equal(failedResponse.status(), 200);
        assert.equal((await failedResponse.json()).ready, false, 'Provider readiness changed during the check; recording is guarded, rerun this account/UI check');
        await expect(page.locator('.tr-notice.error')).toBeVisible();
        assert.equal(createRequests, 0); assert.equal(await page.evaluate(() => window.localCheckCaptureCalls), 0);
        assert.equal((await page.evaluate(() => window.electronAPI.translation.getSnapshot())).status, 'idle');
        assert.deepEqual((await invoke('/api/translation/sessions')).data.items, []);
        return { blocked: true, ready: false, asr: actual.asr, translation: actual.translation, uiPreflightVerified: true, startFailureGateVerified: true, createRequests, captureRequests: 0, realAudio: 'blocked-by-provider-preflight' };
      } finally { page.off('request', observe); }
    });
    await step('字幕设置与浮窗：空会话提示、修改字号、关闭', async () => {
      const opened = app.waitForEvent('window');
      await page.getByRole('button', { name: '字幕浮窗', exact: true }).click(); const overlay = await opened;
      await expect(overlay.getByText('开始翻译后，双语字幕将显示在这里', { exact: true })).toBeVisible();
      await settings(); await page.getByRole('slider', { name: '字幕字号', exact: true }).press('End');
      await expect(overlay.locator('.tr-overlay-text')).toHaveCSS('font-size', '40px');
      await overlay.getByTitle('关闭字幕窗', { exact: true }).click(); await expect.poll(() => overlay.isClosed()).toBe(true);
      return { settingsReachedOverlay: true };
    });
    await step('退出账号：清Token与资料，重新打开仍是登录页', async () => {
      await page.getByRole('button', { name: '退出登录', exact: true }).click();
      await page.getByRole('button', { name: '确定', exact: true }).click();
      await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
      assert.equal(await page.evaluate(() => window.electronAPI.storage.get('auth_token')), null);
      assert.equal(await page.evaluate(() => window.electronAPI.storage.get('auth_profile')), null);
      await page.reload(); await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
      return { tokenCleared: true, profileCleared: true };
    });
    await step('验证码登录与注册：核对真实能力及按钮状态，不向测试地址投递邮件', async () => {
      // Re-read rather than assuming the configuration seen at launch is unchanged.
      authStatus = await invoke('/api/auth/status'); assert.equal(authStatus.status, 200);
      assert.equal(typeof authStatus.data.email_enabled, 'boolean');
      const emailEnabled = authStatus.data.email_enabled;
      const codeEnabled = emailEnabled && authStatus.data.code_login_enabled !== false;
      const registrationEnabled = emailEnabled && authStatus.data.registration_enabled !== false;
      report.emailServiceConfigured = emailEnabled;
      let sendCodeRequests = 0;
      const observe = request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/send-code') sendCodeRequests++; };
      page.on('request', observe);
      try {
        const codeLogin = page.getByRole('button', { name: '验证码登录', exact: true });
        if (codeEnabled) {
          await expect(codeLogin).toBeEnabled(); await codeLogin.click();
          await page.getByLabel('邮箱地址', { exact: true }).fill(accountB.email);
          await expect(page.getByLabel('验证码', { exact: true })).toBeVisible();
          await expect(page.getByRole('button', { name: '发送验证码', exact: true })).toBeEnabled();
          await page.getByRole('button', { name: '密码登录', exact: true }).click();
        } else await expect(codeLogin).toBeDisabled();
        await page.getByRole('button', { name: '创建账号', exact: true }).click();
        await page.getByLabel('邮箱地址', { exact: true }).fill(accountB.email);
        const sendButton = page.getByRole('button', { name: '发送验证码', exact: true });
        const registerButton = page.getByRole('button', { name: '注册并进入工作台', exact: true });
        if (registrationEnabled) { await expect(sendButton).toBeEnabled(); await expect(registerButton).toBeEnabled(); }
        else { await expect(sendButton).toBeDisabled(); await expect(registerButton).toBeDisabled(); }
        let actualSendCodeStatus = null;
        if (!emailEnabled) {
          // The real server's explicit missing-SMTP guard must reject before delivery.
          // Never issue this request in the enabled-SMTP branch (recipients are example.test).
          const current = await invoke('/api/auth/status'); assert.equal(current.status, 200);
          assert.equal(current.data.email_enabled, false, 'SMTP configuration changed; rerun without issuing a send request');
          const actual = await invoke('/api/auth/send-code', 'POST', { email: accountB.email });
          actualSendCodeStatus = actual.status; assert.equal(actualSendCodeStatus, 503);
          report.coverage.mailDelivery = 'blocked-by-SMTP-configuration';
        } else assert.equal(sendCodeRequests, 0, 'Configured SMTP must never receive a send request to the test account');
        await page.screenshot({ path: path.join(output, emailEnabled ? '11-registration-configured.png' : '11-registration-blocked.png') });
        await page.getByRole('button', { name: '去登录', exact: true }).click();
        await page.getByRole('button', { name: '密码登录', exact: true }).click();
        return { ...(emailEnabled ? {} : { blocked: true }), email_enabled: emailEnabled, code_login_enabled: codeEnabled, registration_enabled: registrationEnabled, uiStateVerified: true, realDelivery: report.coverage.mailDelivery, otpLogin: 'not-submitted', registration: 'not-submitted', sendCodeRequests, actualSendCodeStatus };
      } finally { page.off('request', observe); }
    });
    await step('服务端Token撤销后刷新：旧账号缓存清理，再登录另一账号', async () => {
      assert.equal((await submitLogin(accountA)).status(), 200); await workspace();
      controlAccount('revoke');
      const verification = page.waitForResponse(r => r.url().endsWith('/api/auth/verify'));
      await page.reload(); assert.equal((await verification).status(), 401);
      await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
      assert.equal(await page.evaluate(() => window.electronAPI.storage.get('auth_profile')), null);
      assert.equal((await submitLogin(accountB)).status(), 200); await workspace();
      await settings(); await expect(page.getByText(accountB.email, { exact: true })).toBeVisible();
      await expect(page.getByText(accountA.email, { exact: true })).toHaveCount(0);
      await page.getByRole('link', { name: '术语表', exact: true }).click();
      await expect(page.getByRole('heading', { name: '建立你的第一份术语表', exact: true })).toBeVisible();
      assert.deepEqual((await invoke('/api/glossaries')).data.items, []);
      return { oldIdentityCleared: true, accountsIsolated: true };
    });
    assert(network.every(request => request.origin === backend));
    report.checksCompleted = true;
    report.uiChecksPassed = report.steps.every(step => step.result !== 'failed');
    // This script cannot certify the entire product: it intentionally skips
    // real audio, actual email delivery, OTP authentication and registration.
    report.fullFlowReady = report.uiChecksPassed && report.providerPreflightReady === true
      && report.coverage.realAudio === 'passed' && report.coverage.mailDelivery === 'passed'
      && report.coverage.otpLogin === 'passed' && report.coverage.registration === 'passed';
  } finally {
    if (app) await app.close();
    if (created) { controlAccount('cleanup'); report.cleanup = true; }
    report.finished_at = new Date().toISOString();
    await fs.writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`);
    if (report.cleanup || !created) await fs.rm(directory, { recursive: true, force: true });
    console.log(`Report: ${reportFile}; temporary accounts cleaned: ${report.cleanup}`);
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
