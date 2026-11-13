import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const account = 'translation-e2e@example.test';
const password = 'Translation-e2e-only-42';
const welcome = '欢迎回来';
const workspace = '实时翻译';

test('空输入与未同意协议不发登录请求，回车及重复提交只登录一次', async ({ page }) => {
  let attempts = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/login-password', async route => { attempts++; const response = await route.fetch(); await gate; await route.fulfill({ response }); });
  await page.goto('/'); await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '登录', exact: true }).click(); await expect(page.getByText('请输入有效的邮箱地址', { exact: true })).toBeVisible();
  await page.getByLabel('邮箱地址', { exact: true }).fill(account); await page.getByLabel('密码', { exact: true }).press('Enter');
  await expect(page.getByText('请先阅读并同意服务协议和隐私政策', { exact: true })).toBeVisible(); expect(attempts).toBe(0);
  await page.getByLabel('已阅读并同意', { exact: false }).check(); await page.getByLabel('密码', { exact: true }).press('Enter'); await expect(page.getByRole('alert')).toContainText('请输入密码'); expect(attempts).toBe(0);
  await page.getByLabel('密码', { exact: true }).fill(password); await page.getByLabel('密码', { exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: '处理中…', exact: true })).toBeDisabled();
  // A second form event during the actual in-flight request must hit the guard.
  await page.locator('form').evaluate(form => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(attempts).toBe(1); release(); await expect(page.getByRole('heading', { name: workspace, exact: true })).toBeVisible(); expect(attempts).toBe(1);
  const token = await page.evaluate(() => localStorage.getItem('auth_token')); expect(token).toBeTruthy();
  await page.reload(); await expect(page.getByRole('heading', { name: workspace, exact: true })).toBeVisible(); expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(token); expect(attempts).toBe(1);
});

test('换邮箱清空旧验证码与提示，倒计时按收件邮箱隔离且切回仍生效', async ({ page, request }) => {
  const first = `code-first-${randomUUID().slice(0, 8)}@example.test`; const second = `code-second-${randomUUID().slice(0, 8)}@example.test`;
  await page.goto('/'); await page.getByRole('button', { name: '创建账号', exact: true }).click(); await page.getByLabel('邮箱地址', { exact: true }).fill(first);
  await page.getByRole('button', { name: '发送验证码', exact: true }).click(); await expect(page.getByText('验证码已发送，请检查收件箱和垃圾邮件。', { exact: true })).toBeVisible();
  await page.getByLabel('验证码', { exact: true }).fill('123456'); await page.getByLabel('邮箱地址', { exact: true }).fill(second);
  await expect(page.getByLabel('验证码', { exact: true })).toHaveValue(''); await expect(page.getByText('验证码已发送，请检查收件箱和垃圾邮件。', { exact: true })).toHaveCount(0); await expect(page.getByRole('button', { name: '发送验证码', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '发送验证码', exact: true }).click(); await expect(page.getByText('验证码已发送，请检查收件箱和垃圾邮件。', { exact: true })).toBeVisible();
  for (const email of [first, second]) { const mail = await request.get(`http://127.0.0.1:18010/__test__/mailbox?email=${encodeURIComponent(email)}`); expect((await mail.json()).code).toMatch(/^\d{6}$/); }
  await page.getByLabel('邮箱地址', { exact: true }).fill(first); await expect(page.getByRole('button', { name: /\d+s 后重发/ })).toBeDisabled();
});

test('密码显示与协议键盘返回保留表单，切换模式和刷新不泄露密码', async ({ page }) => {
  await page.goto('/'); await expect(page.getByRole('heading', { name: welcome, exact: true })).toBeVisible();
  const input = page.getByLabel('密码', { exact: true }); await page.getByLabel('邮箱地址', { exact: true }).fill(account); await input.fill(password);
  await page.getByRole('button', { name: '显示密码', exact: true }).click(); await expect(input).toHaveAttribute('type', 'text'); await expect(input).toHaveValue(password);
  await page.getByRole('button', { name: '隐藏密码', exact: true }).click(); await expect(input).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: '服务协议', exact: true }).click(); const service = page.getByRole('dialog', { name: '服务协议', exact: true }); await expect(service).toBeVisible(); await expect(service.getByRole('button', { name: '关闭服务协议' })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(service.getByRole('button', { name: '关闭服务协议' })).toBeFocused(); await page.keyboard.press('Escape'); await expect(service).toHaveCount(0); await expect(page.getByRole('button', { name: '服务协议', exact: true })).toBeFocused(); await expect(input).toHaveValue(password);
  await page.getByRole('button', { name: '隐私政策', exact: true }).click(); await expect(page.getByRole('dialog', { name: '隐私政策', exact: true })).toContainText('音频和文本'); await page.getByRole('button', { name: '关闭隐私政策' }).click(); await expect(page.getByLabel('邮箱地址', { exact: true })).toHaveValue(account);
  await page.getByRole('button', { name: '显示密码', exact: true }).click(); await page.getByRole('button', { name: '创建账号', exact: true }).click(); await expect(page.getByLabel('设置密码')).toHaveValue(''); await expect(page.getByLabel('设置密码')).toHaveAttribute('type', 'password');
  await page.reload(); await expect(page.getByRole('heading', { name: welcome, exact: true })).toBeVisible(); await expect(page.getByLabel('邮箱地址', { exact: true })).toHaveValue(''); await expect(page.getByLabel('密码', { exact: true })).toHaveValue('');
});

for (const scenario of ['unavailable', 'wrong-user'] as const) test(`登录后的资料响应${scenario}不会继承其他账号缓存`, async ({ page }) => {
  await page.goto('/'); await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled();
  await page.evaluate(() => localStorage.setItem('auth_profile', JSON.stringify({ email: 'stale-account@example.test', name: '旧账号' })));
  await page.route('**/api/user/profile', route => scenario === 'unavailable' ? route.fulfill({ status: 503, json: { detail: '资料服务暂时不可用' } }) : route.fulfill({ json: { ok: true, user: { email: 'wrong-user@example.test' } } }));
  await page.getByLabel('邮箱地址', { exact: true }).fill(account); await page.getByLabel('密码', { exact: true }).fill(password); await page.getByLabel('已阅读并同意', { exact: false }).check(); await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: workspace, exact: true })).toBeVisible(); expect(await page.evaluate(() => localStorage.getItem('auth_profile'))).toBeNull();
  await page.getByRole('link', { name: '设置', exact: true }).click(); await expect(page.getByText('stale-account@example.test', { exact: true })).toHaveCount(0); await expect(page.getByText('wrong-user@example.test', { exact: true })).toHaveCount(0);
  await page.unroute('**/api/user/profile'); await page.reload(); await page.getByRole('button', { name: '账户', exact: true }).click(); await expect(page.getByText(account, { exact: true })).toBeVisible();
});

test('登录后资料明确401不冒充成功，清除本次token并允许重新提交', async ({ page }) => {
  await page.route('**/api/user/profile', route => route.fulfill({ status: 401, json: { detail: '本次登录凭证已失效，请重新登录' } }));
  await page.goto('/'); await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled(); await page.getByLabel('邮箱地址', { exact: true }).fill(account); await page.getByLabel('密码', { exact: true }).fill(password); await page.getByLabel('已阅读并同意', { exact: false }).check(); await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('本次登录凭证已失效'); await expect(page.getByRole('heading', { name: welcome, exact: true })).toBeVisible(); await expect(page.getByRole('heading', { name: workspace, exact: true })).toHaveCount(0); expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();
  await page.unroute('**/api/user/profile'); await page.getByRole('button', { name: '登录', exact: true }).click(); await expect(page.getByRole('heading', { name: workspace, exact: true })).toBeVisible();
});

test('注册独立能力关闭时不发送验证码，重新检测服务后恢复', async ({ page }) => {
  await page.route('**/api/auth/status', route => route.fulfill({ json: { ok: true, email_enabled: true, registration_enabled: false, password_login_enabled: true, code_login_enabled: true } }));
  await page.goto('/'); await page.getByRole('button', { name: '创建账号', exact: true }).click(); await page.getByLabel('邮箱地址', { exact: true }).fill(`disabled-${randomUUID().slice(0, 8)}@example.test`);
  await expect(page.getByText('当前服务暂未开放注册。请选择可用的登录方式。', { exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: '发送验证码', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '注册并进入工作台' })).toBeDisabled();
  await page.unroute('**/api/auth/status'); await page.getByRole('button', { name: '重新检测', exact: true }).click(); await expect(page.getByRole('button', { name: '发送验证码', exact: true })).toBeEnabled();
});
