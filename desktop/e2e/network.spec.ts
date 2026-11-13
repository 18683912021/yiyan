import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

async function savedLogin(page: Page, request: APIRequestContext) {
  const login = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  expect(login.ok()).toBeTruthy(); const { token } = await login.json() as { token: string };
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  return token;
}
const workspace = (page: Page) => page.getByRole('heading', { name: '实时翻译', exact: true });
const sessionList = /\/api\/translation\/sessions(?:\?|$)/;

test('已有登录在启动验证断网时保留token，重试真实验证后回到工作台', async ({ page, request }) => {
  const token = await savedLogin(page, request); let failedChecks = 0;
  await page.route('**/api/auth/verify', route => { failedChecks++; return route.abort('connectionrefused'); });
  await page.goto('/#/translate');
  await expect(page.getByRole('heading', { name: '暂时无法连接翻译服务' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('无法连接服务');
  await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token); expect(failedChecks).toBeGreaterThan(0);
  await page.unroute('**/api/auth/verify');
  const verified = page.waitForResponse(response => response.url().endsWith('/api/auth/verify') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '重试', exact: true }).click(); expect((await verified).ok()).toBeTruthy();
  await expect(workspace(page)).toBeVisible(); expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token);
});

test('已认证请求401提示重新登录，保留token和主应用且不自动退出', async ({ page, request }) => {
  const token = await savedLogin(page, request); await page.goto('/#/translate'); await expect(workspace(page)).toBeVisible();
  await page.route(sessionList, route => route.fulfill({ status: 401, json: { detail: { code: 'AUTHENTICATION_REQUIRED', message: '登录已过期，请重新登录' } } }));
  await page.getByRole('link', { name: '翻译记录', exact: true }).click();
  const banner = page.locator('.tr-auth-warning'); await expect(banner).toContainText('当前窗口的字幕仍保留');
  await expect(page.locator('.tr-notice.error')).toContainText('登录已过期');
  await expect(page.getByRole('link', { name: '实时翻译', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token);
  await banner.getByRole('button', { name: '重新登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '继续你的工作', exact: true })).toBeVisible();
  await expect(page.getByLabel('邮箱地址', { exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '返回当前工作', exact: true }).click(); expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token);
  await page.unroute(sessionList); await page.locator('.tr-notice.error').getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button').filter({ hasText: '验收样例 · 英文产品分享' })).toBeVisible(); await expect(banner).toBeVisible();
});

test('HTTP200返回HTML会显示响应错误，重试真实记录请求可恢复', async ({ page, request }) => {
  const token = await savedLogin(page, request); await page.goto('/#/translate'); await expect(workspace(page)).toBeVisible();
  await page.route(sessionList, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Proxy fallback</body></html>' }));
  await page.getByRole('link', { name: '翻译记录', exact: true }).click();
  await expect(page.locator('.tr-notice.error')).toContainText('服务返回了无效数据');
  expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token);
  await page.unroute(sessionList); await page.locator('.tr-notice.error').getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button').filter({ hasText: '验收样例 · 英文产品分享' })).toBeVisible(); await expect(page.locator('.tr-notice.error')).toHaveCount(0);
});

test('默认设置读取失败不能覆盖服务端偏好，重试成功后才允许保存', async ({ page, request }) => {
  await savedLogin(page, request); await page.goto('/#/translate'); await expect(workspace(page)).toBeVisible();
  let patches = 0;
  await page.route('**/api/translation/preferences', route => {
    if (route.request().method() === 'PATCH') { patches++; return route.continue(); }
    return route.fulfill({ status: 503, json: { detail: { code: 'PREFERENCES_UNAVAILABLE', message: '默认设置暂时无法读取' } } });
  });
  await page.getByRole('link', { name: '设置', exact: true }).click();
  const defaults = page.locator('.tr-setting-section').filter({ has: page.getByRole('heading', { name: '新会话默认值', exact: true }) });
  await expect(defaults).toContainText('默认设置暂时无法读取'); await expect(defaults.getByRole('button', { name: '保存默认设置' })).toBeDisabled(); await expect(defaults.getByRole('combobox').first()).toBeDisabled(); expect(patches).toBe(0);
  await page.unroute('**/api/translation/preferences'); await defaults.getByRole('button', { name: '重试加载', exact: true }).click(); await expect(defaults.getByRole('button', { name: '保存默认设置' })).toBeEnabled(); expect(patches).toBe(0);
});

test('服务检测验证实际可达性，失败和恢复都不申请麦克风权限', async ({ page, request }) => {
  await savedLogin(page, request);
  await page.addInitScript(() => {
    Object.assign(window, { permissionRequests: 0 });
    navigator.mediaDevices.getUserMedia = async () => { (window as unknown as { permissionRequests: number }).permissionRequests++; throw new Error('This service-only test must never request microphone permission'); };
  });
  await page.goto('/#/translate'); await expect(workspace(page)).toBeVisible();
  await page.route('**/api/translation/preflight?force=true', route => route.fulfill({ json: { ready: false, checked_at: new Date().toISOString(), asr: { configured: true, reachable: false, code: 'ASR_AUTH_ERROR', message: '语音服务拒绝当前凭证' }, translation: { configured: true, reachable: true, message: '固定短句翻译通过' } } }));
  await page.getByRole('button', { name: '设备检测', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '音频设备与连接检测', exact: true });
  await dialog.getByRole('button', { name: '检测服务连接', exact: true }).click();
  await expect(dialog.getByText('服务尚未就绪', { exact: true })).toBeVisible(); await expect(dialog).toContainText('语音服务拒绝当前凭证');
  expect(await page.evaluate(() => (window as unknown as { permissionRequests: number }).permissionRequests)).toBe(0);
  await page.unroute('**/api/translation/preflight?force=true');
  const preflight = page.waitForResponse(response => response.url().includes('/api/translation/preflight?force=true'));
  await dialog.getByRole('button', { name: '检测服务连接', exact: true }).click(); expect((await preflight).ok()).toBeTruthy();
  await expect(dialog.getByText('服务连接验证通过', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { permissionRequests: number }).permissionRequests)).toBe(0);
  await dialog.getByRole('button', { name: '完成', exact: true }).click(); await expect(dialog).toHaveCount(0);
});
