import { spawn } from 'node:child_process';
import { _electron as electron, test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TranslationSnapshot } from '../electron/translation/contracts';

test('预检失败不采集不建草稿；权限准备取消后可立即重开', async ({ request }) => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-cancel-e2e-'));
  const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
  const env: NodeJS.ProcessEnv = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_RENDERER_URL: 'http://127.0.0.1:5176' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath, args: [...(executablePath ? [`--user-data-dir=${directory}`] : ['.']), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env });
  try {
    const login = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
    const { token } = await login.json() as { token: string };
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.electronAPI?.storage);
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    await page.evaluate(value => window.electronAPI!.storage.set('auth_token', value), token);
    await page.reload();
    await expect(page.getByRole('heading', { name: '实时翻译' })).toBeVisible();
    await page.getByRole('button', { name: '单向听译' }).click();
    await page.getByRole('combobox', { name: '音频来源' }).selectOption('mic');
    await page.getByPlaceholder('例如：英文产品分享').fill('E2E 取消准备的草稿');
    await page.evaluate(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      let first = true; let resolveLate: ((value: MediaStream) => void) | undefined; let late: MediaStream | undefined;
      navigator.mediaDevices.getUserMedia = constraints => {
        if (!first) return original(constraints);
        first = false;
        Object.assign(window, { latePermissionRequested: true });
        return new Promise(resolve => { resolveLate = resolve; });
      };
      Object.assign(window, { releaseLatePermission: async () => { late = await original({ audio: true }); resolveLate?.(late); }, latePermissionClosed: () => !!late && late.getTracks().every(t => t.readyState === 'ended') });
    });
    await page.route('**/api/translation/preflight', route => route.fulfill({ json: {
      ready: false, asr: { configured: true, reachable: false, message: '测试：识别网络暂不可用' },
      translation: { configured: true, reachable: true, message: '已连接' }, checked_at: new Date().toISOString(),
    } }));
    await page.getByRole('button', { name: '开始翻译', exact: true }).click();
    await expect(page.getByText('语音识别：测试：识别网络暂不可用', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: '开始翻译', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { latePermissionRequested?: boolean }).latePermissionRequested)).not.toBe(true);
    expect((await (await request.get('/api/translation/sessions?q=E2E%20取消准备的草稿', { headers: { Authorization: `Bearer ${token}` } })).json()).items).toHaveLength(0);
    await page.unroute('**/api/translation/preflight');
    await page.getByRole('button', { name: '开始翻译', exact: true }).click();
    await page.waitForFunction(() => (window as unknown as { latePermissionRequested?: boolean }).latePermissionRequested);
    await page.getByRole('button', { name: '取消准备', exact: true }).click();
    const snapshot = () => page.evaluate(() => window.electronAPI!.translation.getSnapshot()) as Promise<TranslationSnapshot>;
    await expect.poll(async () => (await snapshot()).status).toBe('idle');
    await expect.poll(async () => (await (await request.get('/api/translation/sessions?q=E2E%20取消准备的草稿', { headers: { Authorization: `Bearer ${token}` } })).json()).items.length).toBe(0);
    await page.getByPlaceholder('例如：英文产品分享').fill('E2E 取消后立即重新开始');
    await page.getByRole('button', { name: /^开始(翻译|新会话)$/ }).click();
    await expect.poll(async () => (await snapshot()).status).toBe('live');
    await page.evaluate(() => (window as unknown as { releaseLatePermission: () => Promise<void> }).releaseLatePermission());
    await expect.poll(() => page.evaluate(() => (window as unknown as { latePermissionClosed: () => boolean }).latePermissionClosed())).toBe(true);
    expect((await snapshot()).status).toBe('live');
    await expect.poll(async () => (await snapshot()).segments.some(s => s.translation_state === 'done')).toBe(true);
    await page.getByRole('button', { name: '结束', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(async () => (await snapshot()).status).toBe('completed');
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('双音轨：两个合成输入分别识别、保存相反语向和独立段ID', async ({ request }) => {
  test.skip(process.platform !== 'darwin', '此测试以 macOS 虚拟输入路径验证两路 PCM；Windows WASAPI 需真机另测');
  test.setTimeout(60_000);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-dual-e2e-'));
  const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
  const env: NodeJS.ProcessEnv = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_RENDERER_URL: 'http://127.0.0.1:5176' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath, args: [...(executablePath ? [`--user-data-dir=${directory}`] : ['.']), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env });
  try {
    const { token } = await (await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } })).json() as { token: string };
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.electronAPI?.storage);
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    await page.evaluate(async value => {
      await window.electronAPI!.storage.set('auth_token', value);
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      const device = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audioinput' && !!d.deviceId);
      media.getTracks().forEach(t => t.stop());
      if (!device) throw new Error('合成输入不可用');
      await window.electronAPI!.storage.set('translation-local-preferences', JSON.stringify({ systemDeviceId: device.deviceId }));
    }, token);
    await page.reload();
    await expect(page.getByRole('heading', { name: '实时翻译' })).toBeVisible();
    await page.getByRole('button', { name: '双向交流', exact: true }).click();
    await page.getByPlaceholder('例如：英文产品分享').fill('E2E 双轨合成输入');
    await page.getByRole('button', { name: '开始翻译', exact: true }).click();
    const snapshot = () => page.evaluate(() => window.electronAPI!.translation.getSnapshot()) as Promise<TranslationSnapshot>;
    await expect.poll(async () => (await snapshot()).segments.length).toBe(4);
    await page.getByRole('button', { name: '结束', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(async () => (await snapshot()).status).toBe('completed');
    const completed = await snapshot();
    expect(new Set(completed.segments.map(s => s.segment_id)).size).toBe(4);
    for (const source of ['mic', 'system'] as const) {
      const segments = completed.segments.filter(s => s.source === source);
      expect(segments).toHaveLength(2);
      expect(segments.every(s => s.source_language === (source === 'mic' ? 'zh' : 'en') && s.target_language === (source === 'mic' ? 'en' : 'zh') && s.translation_state === 'done')).toBe(true);
      const result = await request.get(`/api/translation/sessions/${completed.session_id}/export?format=txt&source=${source}&content=bilingual`, { headers: { Authorization: `Bearer ${token}` } });
      expect(result.ok()).toBe(true);
      expect(await result.text()).toContain('E2E fixture: tail sentence.');
    }
    const overlayPromise = app.waitForEvent('window');
    await page.getByRole('button', { name: '字幕浮窗', exact: true }).click();
    const overlay = await overlayPromise;
    await expect(overlay.locator('.tr-overlay-segment')).toHaveCount(2);
    await expect(overlay.locator('.tr-overlay-target').nth(0)).toBeInViewport({ ratio: 1 });
    await expect(overlay.locator('.tr-overlay-target').nth(1)).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => window.electronAPI!.window.updateSubtitlePreferences({ fontSize: 40 }));
    await expect(overlay.locator('.tr-overlay-target').nth(0)).toBeInViewport({ ratio: 1 });
    await expect(overlay.locator('.tr-overlay-target').nth(1)).toBeInViewport({ ratio: 1 });
    await overlay.screenshot({ path: 'test-results/electron-dual-overlay.png' });
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('真实Electron：验证码注册、跨页采集、浮窗、尾句、导出归档及退出（测试provider）', async ({ request }) => {
  test.setTimeout(80_000);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-electron-e2e-'));
  const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
  const env: NodeJS.ProcessEnv = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_RENDERER_URL: 'http://127.0.0.1:5176' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath, args: [...(executablePath ? [`--user-data-dir=${directory}`] : ['.']), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env });
  try {
    const page = await app.firstWindow();
    if (executablePath) {
      expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
      await page.waitForURL('file://**');
    }
    await page.waitForFunction(() => !!window.electronAPI?.storage);
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    const email = `desktop-registration-${Date.now()}@example.test`;
    await page.getByRole('button', { name: '创建账号', exact: true }).click();
    await page.getByLabel('邮箱地址', { exact: true }).fill(email);
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await expect(page.getByText('验证码已发送，请检查收件箱和垃圾邮件。')).toBeVisible();
    const port = executablePath ? process.env.TRANSLATION_TEST_PORT || '18011' : '18010';
    const { code } = await (await request.get(`http://127.0.0.1:${port}/__test__/mailbox?email=${encodeURIComponent(email)}`)).json() as { code: string };
    expect(code).toMatch(/^\d{6}$/);
    await page.getByLabel('验证码', { exact: true }).fill(code);
    await page.getByLabel('设置密码', { exact: true }).fill('Desktop-registered-password-42');
    await page.getByLabel('确认密码', { exact: true }).fill('Desktop-registered-password-42');
    await page.getByLabel('已阅读并同意', { exact: false }).check();
    await page.getByRole('button', { name: '注册并进入工作台' }).click();
    await expect(page.getByRole('heading', { name: '实时翻译' })).toBeVisible();
    await page.getByRole('button', { name: '稍后设置' }).click();
    const token = await page.evaluate(() => window.electronAPI!.storage.get('auth_token')) as string;
    await page.getByRole('button', { name: '单向听译' }).click();
    await page.getByRole('combobox', { name: '音频来源' }).selectOption('mic');
    await page.getByRole('combobox', { name: 'mic翻译方向' }).selectOption('en');
    await page.getByPlaceholder('例如：英文产品分享').fill('E2E 桌面音频链路（测试provider）');
    await page.getByRole('button', { name: '开始翻译', exact: true }).click();
    const snapshot = () => page.evaluate(() => window.electronAPI!.translation.getSnapshot()) as Promise<TranslationSnapshot>;
    await expect.poll(async () => (await snapshot()).status).toBe('live');
    await expect.poll(async () => (await snapshot()).segments.filter(s => s.translation_state === 'done').length).toBe(1);
    await page.getByRole('link', { name: '术语与收藏', exact: true }).click();
    await expect.poll(async () => (await snapshot()).segments.length).toBe(2);
    expect((await snapshot()).status).toBe('live');
    await page.getByRole('link', { name: '实时翻译', exact: true }).click();
    const overlayPromise = app.waitForEvent('window');
    await page.getByRole('button', { name: '字幕浮窗', exact: true }).click();
    const overlay = await overlayPromise;
    await expect(overlay.getByText('E2E fixture: first sentence.', { exact: true })).toBeVisible();
    await expect(overlay.getByText('E2E fixture: tail sentence.', { exact: true })).toBeVisible();
    await expect(overlay.getByText('同传预览', { exact: true })).toBeVisible();
    expect(await overlay.evaluate(() => 'storage' in window.electronAPI!)).toBe(false);
    await overlay.screenshot({ path: 'test-results/electron-overlay.png' });
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await expect.poll(async () => (await snapshot()).status).toBe('paused');
    await expect.poll(async () => (await snapshot()).segments.filter(s => s.translation_state === 'done').length).toBe(2);
    await expect(overlay.getByText('E2E fixture: tail sentence.', { exact: true })).toBeVisible();
    const paused = await snapshot();
    await page.screenshot({ path: 'test-results/electron-paused.png' });
    await page.getByRole('button', { name: '继续', exact: true }).click();
    await expect.poll(async () => (await snapshot()).segments.length).toBe(4);
    await page.getByRole('button', { name: '结束', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(async () => (await snapshot()).status).toBe('completed');
    const completed = await snapshot();
    expect(completed.segments).toHaveLength(4);
    expect(completed.segments.every(s => s.translation_state === 'done')).toBe(true);
    expect(completed.segments[2]!.start_ms).toBeGreaterThan(paused.segments[1]!.end_ms!);
    const segments = await request.get(`/api/translation/sessions/${completed.session_id}/segments`, { headers: { Authorization: `Bearer ${token}` } });
    expect(segments.ok()).toBeTruthy();
    expect((await segments.json()).items).toHaveLength(4);
    const exportPath = path.join(directory, 'emergency.txt');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, exportPath);
    await page.getByRole('button', { name: '导出当前文本', exact: true }).click();
    await expect.poll(() => readFile(exportPath, 'utf8').catch(() => '')).toContain('E2E fixture: tail sentence.');
    expect(await readFile(exportPath, 'utf8')).toContain('不是完整本地备份');
    await page.screenshot({ path: 'test-results/electron-completed.png' });
    await page.getByRole('link', { name: '查看记录', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'E2E 桌面音频链路（测试provider）' })).toBeVisible();
    await expect(page.locator('article.tr-segment')).toHaveCount(4);
    await page.evaluate(() => {
      Object.assign(window, { copiedTexts: [] });
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => { (window as unknown as { copiedTexts: string[] }).copiedTexts.push(text); } });
    });
    await page.getByRole('button', { name: '复制原文', exact: true }).first().click();
    await page.getByRole('button', { name: '复制译文', exact: true }).first().click();
    expect(await page.evaluate(() => (window as unknown as { copiedTexts: string[] }).copiedTexts)).toEqual(['E2E fixture: first sentence.', '测试译文：E2E fixture: first sentence.']);
    const quickPromise = app.waitForEvent('window');
    await page.evaluate(() => window.electronAPI!.window.openQuick!());
    const quick = await quickPromise;
    await quick.getByRole('textbox', { name: '快捷翻译原文' }).fill('Quick translation fixture.');
    await quick.getByRole('button', { name: '翻译', exact: true }).click();
    await expect(quick.locator('.quick-result')).toContainText('测试译文：Quick translation fixture.');
    expect(await quick.evaluate(() => 'translation' in window.electronAPI!)).toBe(false);
    await quick.close();
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '字幕', exact: true }).click();
    await page.getByRole('slider', { name: '字幕字号', exact: true }).press('End');
    await expect(overlay.locator('.tr-overlay-text')).toHaveCSS('font-size', '40px');
    await overlay.getByTitle('锁定字幕窗（Ctrl/⌘+Shift+U 解锁）').click();
    await expect.poll(() => page.evaluate(() => window.electronAPI!.window.getSubtitlePreferences())).toMatchObject({ locked: true, fontSize: 40 });
    await page.getByRole('button', { name: '解锁字幕窗', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.electronAPI!.window.getSubtitlePreferences())).toMatchObject({ locked: false });
    await page.getByRole('button', { name: '账户', exact: true }).click();
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.electronAPI!.storage.get('auth_token'))).toBeNull();
    expect((await snapshot()).segments).toHaveLength(0);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const action of ['close', 'quit'] as const) test(`桌面退出：${action} 结束所有窗口和进程，macOS 显示 Dock`, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-quit-e2e-'));
  const env: NodeJS.ProcessEnv = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_RENDERER_URL: 'http://127.0.0.1:5176' }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
  const app = await electron.launch({ executablePath, args: executablePath ? [`--user-data-dir=${directory}`] : ['.'], env }); const child = app.process(); let closed = false;
  try {
    const page = await app.firstWindow(); await expect(page.getByRole('button', { name: '退出应用', exact: true })).toBeVisible();
    if (process.platform === 'darwin') expect(await app.evaluate(({ app }) => app.dock!.isVisible())).toBe(true);
    await page.evaluate(() => window.electronAPI!.window.openQuick!());
    await expect.poll(async () => app.windows().length).toBe(2);
    const ended = app.waitForEvent('close');
    if (action === 'quit') await page.getByRole('button', { name: '退出应用', exact: true }).click();
    else await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#/quick'))!.close());
    await ended; closed = true;
    await expect.poll(() => child.exitCode).toBe(0);
  } finally { if (!closed) await app.close(); await rm(directory, { recursive: true, force: true }); }
});


test('重复启动只唤回已有主窗口，不产生第二个应用进程', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'translation-instance-e2e-'));
  const env: NodeJS.ProcessEnv = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_RENDERER_URL: 'http://127.0.0.1:5176' }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
  const args = executablePath ? [`--user-data-dir=${directory}`] : ['.'];
  const app = await electron.launch({ executablePath, args, env });
  let secondary: ReturnType<typeof spawn> | undefined;
  try {
    await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize());
    secondary = spawn(app.process().spawnfile, args, { env, stdio: 'ignore' });
    await expect.poll(() => secondary!.exitCode).toBe(0);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible() && !window.isMinimized()).length)).toBe(1);
    expect(app.windows()).toHaveLength(1);
  } finally { if (secondary && secondary.exitCode === null) secondary.kill(); await app.close(); await rm(directory, { recursive: true, force: true }); }
});
