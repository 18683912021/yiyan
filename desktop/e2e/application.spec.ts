import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

test.beforeEach(async ({ page, request }) => {
  const login = await request.post('/api/auth/login-password', {
    data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' },
  });
  expect(login.ok()).toBeTruthy();
  const { token } = await login.json() as { token: string };
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
  await page.goto('/#/translate');
  await expect(page.getByRole('heading', { name: '实时翻译' })).toBeVisible();
});

test('翻译布局、双向配置与窄窗口可用，浏览器不假装能采集', async ({ page }) => {
  await expect(page.getByRole('button', { name: '开始翻译', exact: true })).toBeDisabled();
  await expect(page.getByText('音频采集仅在桌面应用可用。', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '双向交流' }).click();
  await expect(page.getByRole('combobox', { name: 'system翻译方向' })).toHaveValue('en');
  await expect(page.getByRole('combobox', { name: 'mic翻译方向' })).toHaveValue('zh');
  await expect(page.getByText('面试赛道', { exact: true })).toHaveCount(0);
  await expect(page.getByText('隐身', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/workspace-1280.png' });
  await page.setViewportSize({ width: 960, height: 640 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByRole('button', { name: '开始翻译', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tr-app')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: 'test-results/workspace-960.png', animations: 'disabled', scale: 'css' });
  await page.getByRole('button', { name: '切换主题' }).click();
  await page.screenshot({ path: 'test-results/workspace-dark.png', animations: 'disabled', scale: 'css' });
  await page.getByRole('link', { name: '文字翻译', exact: true }).click();
  await page.screenshot({ path: 'test-results/text-dark.png', animations: 'disabled', scale: 'css' });
});

test('术语表创建重命名、词条修改搜索删除均落库，测试数据独立清理', async ({ page, request }) => {
  const token = await page.evaluate(() => localStorage.getItem('auth_token'));
  const headers = { Authorization: `Bearer ${token}` }; const name = `E2E 技术交流 ${randomUUID().slice(0, 8)}`;
  const renamed = `${name} · 已改名`; let glossaryId = '';
  try {
    await page.getByRole('link', { name: '术语与收藏', exact: true }).click();
    await page.getByRole('button', { name: '新建术语表', exact: true }).click();
    await page.getByPlaceholder('例如：软件开发 / 产品交流').fill(name);
    const created = page.waitForResponse(response => response.url().endsWith('/api/glossaries') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const createdResponse = await created; expect(createdResponse.ok()).toBeTruthy(); glossaryId = (await createdResponse.json()).id;
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.getByTitle('重命名术语表', { exact: true }).click();
    await page.getByRole('dialog', { name: '重命名术语表' }).getByRole('textbox').fill(renamed);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    await page.getByRole('button', { name: '添加词条', exact: true }).click();
    await page.getByPlaceholder('例如：deployment').fill('deployment');
    await page.getByPlaceholder('例如：部署').fill('部署');
    await page.getByRole('button', { name: '保存词条' }).click();
    await expect(page.getByRole('cell', { name: 'deployment', exact: true })).toBeVisible();
    await page.getByTitle('编辑词条', { exact: true }).click();
    await page.getByPlaceholder('例如：部署').fill('应用部署');
    await page.getByRole('button', { name: '保存词条' }).click();
    await expect(page.getByRole('cell', { name: '应用部署', exact: true })).toBeVisible();
    await page.reload();
    await page.locator('.tr-glossary-list button').filter({ hasText: renamed }).click();
    await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '应用部署', exact: true })).toBeVisible();
    const persisted = await request.get(`/api/glossaries/${glossaryId}`, { headers }); expect(persisted.ok()).toBeTruthy();
    expect(await persisted.json()).toMatchObject({ name: renamed, entries: [expect.objectContaining({ source_term: 'deployment', target_term: '应用部署' })] });
    await page.getByPlaceholder('查找词条').fill('unmatched-term');
    await expect(page.getByRole('heading', { name: '没有匹配的词条' })).toBeVisible();
    await page.getByPlaceholder('查找词条').fill('应用部署');
    await expect(page.getByRole('cell', { name: 'deployment', exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/glossary.png' });
    await page.getByTitle('删除词条', { exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'deployment', exact: true })).toHaveCount(0);
    expect((await (await request.get(`/api/glossaries/${glossaryId}`, { headers })).json()).entries).toHaveLength(0);
    await page.getByTitle('删除术语表', { exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.locator('.tr-glossary-list button').filter({ hasText: renamed })).toHaveCount(0);
    await expect.poll(async () => (await request.get(`/api/glossaries/${glossaryId}`, { headers })).status()).toBe(404);
  } finally { if (glossaryId) await request.delete(`/api/glossaries/${glossaryId}`, { headers }); }
});

test('105段历史全局搜索与分页，导出503恢复后下载完整文本，未验证SRT禁用', async ({ page }) => {
  // The shared 105-segment fixture is read-only; mutating history tests create their own draft.
  await page.getByRole('link', { name: '翻译记录', exact: true }).click();
  await page.getByRole('button').filter({ hasText: '验收样例 · 英文产品分享' }).click();
  await expect(page.getByRole('heading', { name: '验收样例 · 英文产品分享' })).toBeVisible();
  await expect(page.getByText('105 句', { exact: false })).toBeVisible();
  await expect(page.locator('article.tr-segment')).toHaveCount(100);
  const searched = page.waitForResponse(response => response.url().includes('/segments?') && new URL(response.url()).searchParams.get('q') === '105');
  await page.getByPlaceholder('在完整记录中查找原文或译文').fill('105');
  expect((await searched).ok()).toBeTruthy();
  await expect(page.locator('article.tr-segment')).toHaveCount(1);
  await expect(page.locator('article.tr-segment')).toContainText('Fixture sentence 105');
  await expect(page.locator('article.tr-segment')).toContainText('测试译文 105');
  await page.screenshot({ path: 'test-results/history-search.png' });
  await page.getByPlaceholder('在完整记录中查找原文或译文').clear();
  await expect(page.locator('article.tr-segment')).toHaveCount(100);
  await page.getByRole('button', { name: '加载更多字幕', exact: true }).click();
  await expect(page.locator('article.tr-segment')).toHaveCount(105);
  await expect(page.getByRole('button', { name: '加载更多字幕', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '导出记录' }).click();
  await expect(page.locator('option[value="srt"]')).toBeDisabled();
  const exportPath = /\/api\/translation\/sessions\/[^/]+\/export\?/;
  await page.route(exportPath, route => route.fulfill({ status: 503, json: { detail: { code: 'EXPORT_TEMPORARY_FAILURE', message: '导出服务暂时不可用，请重试' } } }));
  let downloads = 0; page.on('download', () => downloads++);
  await page.getByRole('button', { name: '保存到本地' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('导出服务暂时不可用');
  await expect(page.getByRole('button', { name: '保存到本地' })).toBeEnabled(); expect(downloads).toBe(0);
  await page.unroute(exportPath);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存到本地' }).click();
  const download = await downloadPromise; const filePath = await download.path(); expect(filePath).not.toBeNull(); await expect(download.failure()).resolves.toBeNull();
  const text = await readFile(filePath!, 'utf8');
  expect(download.suggestedFilename()).toBe('验收样例 · 英文产品分享.txt');
  expect(text).toContain('Fixture sentence 001'); expect(text).toContain('Fixture sentence 105'); expect(text).toContain('测试译文 105');
  expect(text.match(/Fixture sentence \d{3}/g)).toHaveLength(105);
  expect(text.match(/测试译文 \d{3}/g)).toHaveLength(105);
  expect(downloads).toBe(1);
});

test('独立会话可重命名、刷新后保留、按新标题检索并删除', async ({ page, request }) => {
  const token = await page.evaluate(() => localStorage.getItem('auth_token')); const headers = { Authorization: `Bearer ${token}` };
  const name = `独立草稿 ${randomUUID().slice(0, 8)}`; const renamed = `${name} 已改名`;
  const created = await request.post('/api/translation/sessions', { headers, data: { title: name, client_request_id: randomUUID(), tracks: [{ source: 'mic', source_language: 'zh', target_language: 'en' }] } });
  expect(created.ok()).toBeTruthy(); const { session_id: id } = await created.json() as { session_id: string };
  try {
    await page.goto(`/#/history/${id}`); await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.getByTitle('修改名称', { exact: true }).click();
    await page.getByRole('dialog', { name: '修改会话名称' }).getByRole('textbox').fill(renamed);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    await page.reload(); await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    expect((await (await request.get(`/api/translation/sessions/${id}`, { headers })).json()).title).toBe(renamed);
    await page.getByRole('link', { name: '所有翻译记录', exact: true }).click();
    await page.getByPlaceholder('搜索会话名称、原文或译文').fill(renamed);
    await expect(page.locator('.tr-record')).toHaveCount(1); await page.locator('.tr-record').click();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page).toHaveURL(/#\/history$/);
    await expect.poll(async () => (await request.get(`/api/translation/sessions/${id}`, { headers })).status()).toBe(404);
  } finally { await request.delete(`/api/translation/sessions/${id}`, { headers }); }
});

test('设置保存到账号、刷新恢复并用于工作台，浏览器字幕控件明确禁用', async ({ page, request }) => {
  const token = await page.evaluate(() => localStorage.getItem('auth_token')); const headers = { Authorization: `Bearer ${token}` };
  const before = await (await request.get('/api/translation/preferences', { headers })).json();
  const response = await request.post('/api/glossaries', { headers, data: { name: `设置验收 ${randomUUID().slice(0, 8)}` } }); expect(response.ok()).toBeTruthy(); const glossary = await response.json();
  try {
    await page.getByRole('link', { name: '设置', exact: true }).click();
    const defaults = page.locator('.tr-setting-section').filter({ has: page.getByRole('heading', { name: '新会话默认值', exact: true }) });
    await expect(defaults.getByRole('button', { name: '保存默认设置' })).toBeEnabled();
    await defaults.getByRole('combobox').nth(0).selectOption('both');
    await defaults.getByRole('combobox').nth(1).selectOption('zh'); await defaults.getByRole('combobox').nth(3).selectOption('en'); await defaults.getByRole('combobox').nth(5).selectOption(glossary.id);
    await defaults.getByRole('button', { name: '保存默认设置' }).click(); await expect(page.getByText('默认设置已保存', { exact: true })).toBeVisible();
    const expected = { tracks: [{ source: 'system', source_language: 'zh', target_language: 'en' }, { source: 'mic', source_language: 'en', target_language: 'zh' }], glossary_id: glossary.id };
    expect(await (await request.get('/api/translation/preferences', { headers })).json()).toMatchObject(expected);
    const font = page.getByRole('slider', { name: '工作台字号', exact: true }); await font.focus(); await font.press('End'); await expect(font).toHaveValue('23');
    await page.reload(); await expect(defaults.getByRole('button', { name: '保存默认设置' })).toBeEnabled();
    await expect(defaults.getByRole('combobox').nth(0)).toHaveValue('both'); await expect(defaults.getByRole('combobox').nth(1)).toHaveValue('zh'); await expect(defaults.getByRole('combobox').nth(2)).toHaveValue('en'); await expect(defaults.getByRole('combobox').nth(5)).toHaveValue(glossary.id); await expect(font).toHaveValue('23');
    await page.getByRole('button', { name: '字幕', exact: true }).click();
    const subtitle = page.locator('.tr-setting-section').filter({ has: page.getByRole('heading', { name: '桌面字幕窗口', exact: true }) });
    await expect(subtitle).toContainText('此功能需要桌面应用'); await expect(subtitle.getByRole('slider', { name: '字幕字号' })).toBeDisabled(); await expect(subtitle.getByRole('slider', { name: '字幕背景不透明度' })).toBeDisabled(); for (const select of await subtitle.getByRole('combobox').all()) await expect(select).toBeDisabled(); await expect(subtitle.getByRole('button', { name: '打开 / 关闭字幕窗' })).toBeDisabled(); await expect(subtitle.getByRole('button', { name: '解锁字幕窗' })).toBeDisabled();
    await page.getByRole('link', { name: '实时翻译', exact: true }).click(); await expect(page.getByRole('combobox', { name: 'system翻译方向' })).toHaveValue('zh'); await expect(page.getByRole('combobox', { name: 'mic翻译方向' })).toHaveValue('en');
  } finally { const restored = await request.patch('/api/translation/preferences', { headers, data: before }); expect(restored.ok()).toBeTruthy(); await request.delete(`/api/glossaries/${glossary.id}`, { headers }); }
});

test('独立重试：连续重试两句失败译文，后一句先完成仍继续刷新前一句并持久化', async ({ page, request }) => {
  const token = await page.evaluate(() => localStorage.getItem('auth_token')); const headers = { Authorization: `Bearer ${token}` };
  await page.getByRole('link', { name: '翻译记录', exact: true }).click();
  await page.getByRole('button').filter({ hasText: '独立重试验收 · 两句失败译文' }).click();
  await expect(page.getByRole('heading', { name: '独立重试验收 · 两句失败译文', exact: true })).toBeVisible();
  const firstText = 'Independent retry fixture: first slow sentence.'; const secondText = 'Independent retry fixture: second fast sentence.';
  const first = page.locator('article.tr-segment').filter({ has: page.locator('.tr-source', { hasText: firstText }) });
  const second = page.locator('article.tr-segment').filter({ has: page.locator('.tr-source', { hasText: secondText }) });
  await expect(first.getByRole('button', { name: '重试', exact: true })).toBeVisible(); await expect(second.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  const id = page.url().split('/history/')[1]!;
  const before = await (await request.get(`/api/translation/sessions/${id}/segments`, { headers })).json();
  expect(before.items).toHaveLength(2); expect(before.items.every((s: { can_retry: boolean; asr_state: string; translation_state: string }) => s.can_retry && s.asr_state === 'final' && s.translation_state === 'error')).toBe(true);
  const firstAck = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/segments/${before.items[0].segment_id}/retry`));
  await first.getByRole('button', { name: '重试', exact: true }).click();
  const firstResponse = await firstAck; expect(firstResponse.ok()).toBeTruthy(); expect(await firstResponse.json()).toMatchObject({ segment_id: before.items[0].segment_id, translation_revision: 2, status: 'pending' });
  await expect(first.locator('.tr-target')).toContainText('等待翻译');
  const secondAck = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/segments/${before.items[1].segment_id}/retry`));
  await second.getByRole('button', { name: '重试', exact: true }).click();
  const secondResponse = await secondAck; expect(secondResponse.ok()).toBeTruthy(); expect(await secondResponse.json()).toMatchObject({ segment_id: before.items[1].segment_id, translation_revision: 2, status: 'pending' });
  await expect(second.locator('.tr-target')).toContainText('等待翻译');
  await expect(second.locator('.tr-target')).toHaveText(`测试译文：${secondText}`);
  await expect(first.locator('.tr-target')).not.toContainText(`测试译文：${firstText}`);
  // No manual refresh: the shared polling loop must keep the earlier attempt alive.
  await expect(first.locator('.tr-target')).toHaveText(`测试译文：${firstText}`);
  await expect(page.getByText('0 段未完成', { exact: true })).toBeVisible();
  const saved = await (await request.get(`/api/translation/sessions/${id}/segments`, { headers })).json();
  expect(saved.items).toHaveLength(2);
  for (const [index, segment] of saved.items.entries()) expect(segment).toMatchObject({ segment_id: before.items[index].segment_id, asr_state: 'final', translation_state: 'done', translation_revision: 2, can_retry: false, source_text: before.items[index].source_text, translation_text: `测试译文：${before.items[index].source_text}` });
  await page.reload(); await expect(first.locator('.tr-target')).toHaveText(`测试译文：${firstText}`); await expect(second.locator('.tr-target')).toHaveText(`测试译文：${secondText}`);
  await expect(page.locator('article.tr-segment').getByRole('button', { name: '重试', exact: true })).toHaveCount(0);
});
