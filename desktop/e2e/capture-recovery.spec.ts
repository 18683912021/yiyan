import { test, expect } from '@playwright/test';

// Renderer recovery only: every API and media call is isolated, and no recording
// stream is opened. Native CoreAudio behavior has separate main-process tests.
async function installFailureState(page: import('@playwright/test').Page, active = false) {
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    // Vite also serves /src/api/*.ts modules; only intercept backend requests.
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/auth/verify') return route.fulfill({ json: { ok: true, email: 'capture-recovery@example.test' } });
    if (url.pathname === '/api/user/profile') return route.fulfill({ json: { ok: true, user: { email: 'capture-recovery@example.test' } } });
    if (url.pathname === '/api/translation/preferences') return route.fulfill({ json: { tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }], glossary_id: null } });
    if (url.pathname === '/api/glossaries') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ status: 500, json: { detail: 'Unexpected request in recording-free renderer recovery test' } });
  });
  await page.addInitScript(({ active }) => {
    const counters = { starts: 0, captures: 0, enumeration: 0 }; const devices: MediaDeviceInfo[] = [];
    const storage = { get: async (key: string) => localStorage.getItem(key), set: async (key: string, value: string) => { localStorage.setItem(key, value); }, remove: async (key: string) => { localStorage.removeItem(key); } };
    localStorage.setItem('auth_token', 'renderer-recovery-fixture');
    localStorage.setItem('translation-local-preferences', JSON.stringify({ micDeviceId: '', systemDeviceId: 'offline-virtual-input', fontSize: 18, opacity: .88, translationOnly: false }));
    const noCapture = async () => { counters.captures++; throw new Error('No recording is allowed in recovery UI verification'); };
    navigator.mediaDevices.getUserMedia = noCapture; navigator.mediaDevices.getDisplayMedia = noCapture;
    navigator.mediaDevices.enumerateDevices = async () => { counters.enumeration++; return devices; };
    const snapshot = { version: 1, session: null, session_id: null, status: active ? 'paused' : 'failed', connection: 'closed', segments: [], last_event_seq: 0, connection_epoch: 0, levels: { mic: 0, system: 0 }, error: 'SYSTEM_AUDIO_NO_TRACK: 系统音频采集没有返回可用音轨。请在“系统设置 → 隐私与安全性 → 屏幕与系统录音（仅系统音频录制）”中允许本应用；开发模式也可能需要授权启动它的终端或 IDE。检查后重新开始，或通过页面按钮主动改用麦克风。', dropped_frames: 0, gaps: [], platform: 'darwin', elapsed_ms: 0, pending_count: 0 };
    Object.assign(window, {
      recoveryCounters: counters,
      addRecoveryDevice: () => { devices.push({ kind: 'audioinput', deviceId: 'offline-virtual-input', groupId: 'fixture', label: 'BlackHole fixture' } as MediaDeviceInfo); navigator.mediaDevices.dispatchEvent(new Event('devicechange')); },
      electronAPI: {
        storage,
        translation: { getSnapshot: async () => snapshot, onSnapshot: () => () => {}, onCaptureCommand: () => () => {}, captureHostReady: async () => {}, getCaptureCapabilities: async () => ({ platform: 'darwin', system_picker_available: false, system_audio_available: true, system_audio_backend: 'core-audio-tap' }), start: async () => { counters.starts++; return snapshot; }, resume: async () => { throw new Error("Error invoking remote method 'translation:resume': Error: SYSTEM_AUDIO_NO_TRACK: 系统音频未就绪，请重新检测设备。"); } },
      },
    });
  }, { active });
  await page.goto('/#/translate'); await expect(page.getByRole('heading', { name: '实时翻译', exact: true })).toBeVisible();
}

test('没有音轨后可检测/刷新设备并显式切麦克风，全程不自动采集或替换偏好', async ({ page }) => {
  const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message));
  await installFailureState(page);
  const recovery = page.getByRole('region', { name: '音频采集失败后的恢复操作' });
  await expect(recovery).toBeVisible(); await page.setViewportSize({ width: 960, height: 640 }); await expect(page.getByRole('button', { name: '开始翻译', exact: true })).toBeInViewport({ ratio: 1 }); await expect(page.getByRole('combobox', { name: '音频来源', exact: true })).toHaveValue('system');
  await recovery.getByRole('button', { name: '重新检测设备', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '音频设备与连接检测', exact: true });
  await expect(dialog).toContainText('无需安装虚拟声卡'); await expect(dialog).not.toContainText('CoreAudio Tap'); await expect(dialog).toContainText('已保存的设备不在当前列表');
  await expect(dialog.getByRole('combobox', { name: '系统音频输入设备', exact: true })).toHaveValue('offline-virtual-input');
  const before = await page.evaluate(() => (window as unknown as { recoveryCounters: { enumeration: number } }).recoveryCounters.enumeration);
  await dialog.getByRole('button', { name: '刷新设备', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { recoveryCounters: { enumeration: number } }).recoveryCounters.enumeration)).toBeGreaterThan(before);
  await page.evaluate(() => (window as unknown as { addRecoveryDevice: () => void }).addRecoveryDevice());
  await expect(dialog.getByText('已保存的设备不在当前列表中，可能已拔出或缺少访问权限。请连接设备后刷新，或主动选择其他输入；应用不会自动替换音源。', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: '系统音频输入设备', exact: true })).toHaveValue('offline-virtual-input');
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await recovery.getByRole('button', { name: '改用麦克风', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '音频来源', exact: true })).toHaveValue('mic'); await expect(page.getByRole('combobox', { name: 'mic翻译方向', exact: true })).toHaveValue('en');
  await expect(recovery.getByRole('status')).toContainText('当前没有启动录音');
  const state = await page.evaluate(() => ({ counters: (window as unknown as { recoveryCounters: { starts: number; captures: number } }).recoveryCounters, local: JSON.parse(localStorage.getItem('translation-local-preferences') || '{}') }));
  expect(state.counters.starts).toBe(0); expect(state.counters.captures).toBe(0); expect(state.local.systemDeviceId).toBe('offline-virtual-input');
  expect(pageErrors).toEqual([]);
});

test('活动会话发生采集错误时恢复操作不能更改音源', async ({ page }) => {
  const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message));
  await installFailureState(page, true); const recovery = page.getByRole('region', { name: '音频采集失败后的恢复操作' });
  await expect(recovery).toContainText('请先结束当前会话'); await expect(recovery.getByRole('button', { name: '重新检测设备', exact: true })).toBeDisabled(); await expect(recovery.getByRole('button', { name: '改用麦克风', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '查看设置', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '音频来源', exact: true })).toHaveValue('system'); await expect(page.getByRole('combobox', { name: '音频来源', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as { recoveryCounters: { starts: number; captures: number } }).recoveryCounters)).toMatchObject({ starts: 0, captures: 0 });
  await page.getByRole('button', { name: '继续', exact: true }).click();
  // The persistent error and toast both use the actionable message, while the
  // original IPC error remains available inside the session diagnostics.
  await expect(page.getByText('系统音频未就绪，请重新检测设备。', { exact: true })).toHaveCount(2);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('系统音频未就绪，请重新检测设备。');
  await expect(page.locator('body')).not.toContainText('Error invoking remote method');
  await expect(page.locator('body')).not.toContainText('SYSTEM_AUDIO_NO_TRACK');
  expect(pageErrors).toEqual([]);
});
