import { test, expect } from '@playwright/test';

test('文字翻译、收藏、备注与历史形成完整流程', async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json();
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  await page.goto('/#/text');
  await expect(page.getByRole('heading', { name: '文字翻译', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '待翻译文字' }).fill('A clear plan makes the next step easier.');
  await page.getByRole('combobox', { name: '原文语言' }).selectOption('en');
  await page.locator('.text-actions .primary').click();
  await expect(page.getByText('已保存到翻译记录', { exact: true })).toBeVisible();
  await expect(page.locator('.text-output')).toContainText('A clear plan');
  await page.screenshot({ path: 'test-results/v2-text.png' });
  await page.getByTitle('收藏当前内容').click();
  await expect(page.getByText('已加入收藏', { exact: true })).toBeVisible();
  await page.goto('/#/saved');
  await expect(page.locator('.phrase-source').filter({ hasText: 'A clear plan' }).first()).toBeVisible();
  const card = page.locator('.phrase-item').filter({ hasText: 'A clear plan' }).first();
  await card.getByRole('button', { name: '添加备注' }).click();
  await card.getByRole('textbox', { name: '收藏备注' }).fill('用于项目周报');
  await card.getByRole('button', { name: '保存备注' }).click();
  await page.reload();
  await expect(page.getByText('用于项目周报', { exact: true }).first()).toBeVisible();
  await page.goto('/#/history/text');
  await expect(page.locator('.text-history-item').filter({ hasText: 'A clear plan' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/v2-history.png' });
});

test('登录、注册、找回密码和窄窗口布局', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '欢迎回来' })).toBeVisible();
  await page.screenshot({ path: 'test-results/v2-login.png' });
  await page.getByRole('button', { name: '忘记密码？' }).click();
  await expect(page.getByRole('heading', { name: '找回密码' })).toBeVisible();
  await expect(page.getByLabel('验证码', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '去登录', exact: true }).click();
  await page.getByRole('button', { name: '创建账号', exact: true }).click();
  await page.setViewportSize({ width: 900, height: 640 });
  await expect(page.getByRole('button', { name: '注册并进入工作台' })).toBeInViewport();
  await page.screenshot({ path: 'test-results/v2-register.png' });
});

test('字幕文件保留时间轴并提供下载', async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json();
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  await page.goto('/#/tools');
  await page.locator('.subtitle-file-tool input[type=file]').setInputFiles({ name: 'sample.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello world.\n') });
  await page.getByRole('button', { name: '翻译字幕', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存字幕' })).toBeVisible();
  await expect(page.locator('.subtitle-file-preview')).toContainText('00:00:01,000 --> 00:00:03,000');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存字幕' }).click();
  expect((await download).suggestedFilename()).toBe('sample.zh.srt');
});

test('图片识别后可以校对文字，音频任务离开页面后仍可导出', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('邮箱地址', { exact: true }).fill('translation-e2e@example.test');
  await page.getByLabel('密码', { exact: true }).fill('Translation-e2e-only-42');
  await page.getByLabel('已阅读并同意', { exact: false }).check();
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('link', { name: '工具', exact: true }).click();
  const png = await page.screenshot();
  await page.locator('.image-tool input[type=file]').setInputFiles({ name: 'example.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: '识别文字', exact: true }).click();
  await expect(page.getByLabel('校对识别结果')).toHaveValue('Read the original carefully.');
  await page.getByLabel('校对识别结果').fill('Corrected source text.');
  await page.getByRole('button', { name: '翻译校对后的文字' }).click();
  await expect(page.getByRole('textbox', { name: '待翻译文字' })).toHaveValue('Corrected source text.');
  await page.getByRole('link', { name: '工具', exact: true }).click();
  const wav = Buffer.alloc(32044); wav.write('RIFF'); wav.writeUInt32LE(32036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(32000, 40);
  await page.locator('.media-tool input[type=file]').setInputFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: wav });
  await page.getByRole('button', { name: '开始处理', exact: true }).click();
  await expect(page.locator('.media-jobs')).toContainText('sample.wav');
  await page.getByRole('link', { name: '文字翻译', exact: true }).click();
  await page.getByRole('link', { name: '工具', exact: true }).click();
  await expect(page.locator('.media-jobs')).toContainText('已完成', { timeout: 15000 });
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'SRT', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('sample.双语.srt');
  await page.screenshot({ path: 'test-results/v2-tools.png', fullPage: true });
});

test('快速离开保留草稿、旧结果不可误收藏、键盘确认可取消', async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json();
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  await page.goto('/#/text');
  const source = page.getByRole('textbox', { name: '待翻译文字' });
  await expect(source).toBeEditable();
  await source.fill('Keep the draft when I leave.');
  await page.getByRole('link', { name: '工具', exact: true }).click();
  await page.getByRole('link', { name: '文字翻译', exact: true }).click();
  await expect(source).toHaveValue('Keep the draft when I leave.');
  await source.press('Control+Enter');
  await expect(page.getByText('已保存到翻译记录', { exact: true })).toBeVisible();
  await expect(page.getByTitle('收藏当前内容')).toBeEnabled();
  await source.fill('A different source must be translated again.');
  await expect(page.getByTitle('收藏当前内容')).toBeDisabled();
  await expect(page.getByRole('button', { name: '复制双语', exact: true })).toBeDisabled();
  await expect(page.getByText('设置或原文已改变，请重新翻译')).toBeVisible();
  await page.getByTitle('清空原文').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible(); await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(dialog.getByRole('button', { name: '确定' })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await expect(source).toHaveValue('A different source must be translated again.');
  await expect(page.getByTitle('清空原文')).toBeFocused();
});

test('字幕更换语言或选择无效文件后不能导出旧结果', async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json(); await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  await page.goto('/#/tools');
  const file = page.locator('.subtitle-file-tool input[type=file]');
  await file.setInputFiles({ name: 'valid.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello.\n') });
  await page.getByRole('button', { name: '翻译字幕', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存字幕' })).toBeVisible();
  await page.getByLabel('字幕目标语言').selectOption('ja');
  await expect(page.getByRole('button', { name: '保存字幕' })).toHaveCount(0);
  await file.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid') });
  await expect(page.getByRole('button', { name: '翻译字幕', exact: true })).toBeDisabled();
  await expect(page.getByText('选择或拖入字幕文件')).toBeVisible();
});

test('字幕历史重新打开仍按字幕导出，交换语言不丢失未翻译原文', async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json(); await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  const original = '1\n00:00:02,000 --> 00:00:04,000\nArchive subtitle fixture.';
  await request.post('/api/workspace/run', { headers: { Authorization: `Bearer ${token}` }, data: { text: original, subtitle_format: 'srt', target_language: 'ja' } });
  await page.goto('/#/history/text');
  await page.locator('.text-history-item').filter({ hasText: 'Archive subtitle fixture.' }).first().click();
  await expect(page.getByRole('heading', { name: '翻译工具', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保存字幕' })).toBeVisible();
  await expect(page.locator('.subtitle-file-tool .subtitle-file-preview')).toContainText('00:00:02,000 --> 00:00:04,000');
  await page.getByRole('link', { name: '文字翻译', exact: true }).click();
  await page.getByLabel('待翻译文字').fill('Keep the original when there is no translation.');
  await page.getByLabel('原文语言', { exact: true }).selectOption('en');
  await page.getByLabel('交换语言').click();
  await expect(page.getByLabel('待翻译文字')).toHaveValue('Keep the original when there is no translation.');
});
