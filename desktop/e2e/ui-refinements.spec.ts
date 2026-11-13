import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page, request }) => {
  const response = await request.post('/api/auth/login-password', { data: { email: 'translation-e2e@example.test', password: 'Translation-e2e-only-42' } });
  const { token } = await response.json();
  await page.addInitScript(value => localStorage.setItem('auth_token', value), token);
});

test('历史侧栏限制焦点、Esc 返回触发按钮，通知悬停保留', async ({ page }) => {
  await page.goto('/#/text');
  const source = page.getByLabel('待翻译文字');
  await expect(source).toBeEditable();
  await expect(page.getByLabel('原文语言', {exact: true})).not.toHaveCSS('background-image', 'none');
  await source.fill('A considered detail makes a difference.');
  await page.locator('.text-actions .primary').click();
  await expect(page.getByText('已保存到翻译记录', { exact: true })).toBeVisible();
  await page.getByTitle('收藏当前内容').click();
  const notification = page.locator('.workspace-toast').filter({ hasText: '已加入收藏' });
  await notification.hover();
  await page.waitForTimeout(4300);
  await expect(notification).toBeVisible();
  await notification.getByLabel('关闭通知').click();
  await expect(notification).toHaveCount(0);
  const trigger = page.getByRole('button', { name: '最近翻译', exact: true });
  await trigger.click();
  const drawer = page.getByRole('dialog', { name: '最近翻译' });
  await expect(drawer.getByLabel('关闭最近翻译')).toBeFocused();
  await expect(drawer.locator('.text-history-item').last()).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(drawer.locator('.text-history-item').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.screenshot({ path: 'test-results/refined-text.png' });
});

test('从弹窗内部拖到遮罩不误关闭，筛选支持多语言并可复位', async ({ page }) => {
  await page.goto('/#/text');
  const source = page.getByLabel('待翻译文字');
  await expect(source).toBeEditable();
  await source.fill('Preserve this draft.');
  await page.getByTitle('清空原文').click();
  const dialog = page.getByRole('alertdialog');
  const box = await dialog.boundingBox();
  await page.mouse.move(box!.x + 35, box!.y + 35);
  await page.mouse.down(); await page.mouse.move(12, 12); await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(source).toHaveValue('Preserve this draft.');
  await page.goto('/#/history');
  await page.getByLabel('源语言筛选').selectOption('ja');
  await page.getByPlaceholder('搜索会话名称、原文或译文').fill('no-match-ui-refinement');
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.getByLabel('源语言筛选')).toHaveValue('');
  await expect(page.getByPlaceholder('搜索会话名称、原文或译文')).toHaveValue('');
});

test('窄窗口的控件不溢出，深浅色选择器都保留箭头留白', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await page.goto('/#/settings');
  const select = page.getByLabel('默认音源模式');
  await expect(select).toBeEnabled();
  await select.selectOption('both');
  for (const control of await page.locator('select:visible').all()) {
    const metrics = await control.evaluate(el => ({ right: el.getBoundingClientRect().right, padding: parseFloat(getComputedStyle(el).paddingRight), arrow: getComputedStyle(el).backgroundImage }));
    expect(metrics.right).toBeLessThanOrEqual(900);
    expect(metrics.padding).toBeGreaterThanOrEqual(36);
    expect(metrics.arrow).not.toBe('none');
  }
  await page.screenshot({ path: 'test-results/refined-settings-light.png' });
  await page.getByRole('button', { name: '浅色 · 切换' }).click();
  await expect(page.getByRole('button', { name: '深色 · 切换' })).toBeVisible();
  await page.mouse.move(10, 10);
  await expect(page.getByRole('button', { name: '深色 · 切换' })).toHaveCSS('background-color', 'rgb(29, 37, 32)');
  await page.locator('.tr-page-scroll').evaluate(el => el.scrollTop = 0);
  await page.screenshot({ path: 'test-results/refined-settings-dark.png' });
});

test('会话列表滚动时标题和筛选栏保持固定', async ({ page }) => {
  await page.route('**/api/translation/sessions?*', route => route.fulfill({json: {items: Array.from({length: 40}, (_, i) => ({session_id: `scroll-${i}`, title: `会议记录 ${i}`, status: 'completed', segment_count: 12, duration_ms: 60000, created_at: new Date().toISOString(), tracks: [{source: 'mic', source_language: 'zh', target_language: 'en'}]})), next_cursor: null}}));
  await page.setViewportSize({width: 900, height: 640});
  await page.goto('/#/history');
  const search = page.getByLabel('搜索会话');
  await expect(page.locator('.tr-record')).toHaveCount(40);
  const before = await search.boundingBox();
  const list = page.getByLabel('会话列表', {exact: true});
  await list.hover(); await page.mouse.wheel(0, 900);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await search.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0);
  await page.screenshot({path: 'test-results/fixed-history-scroll.png'});
});

test('短窗口长原文独立滚动且翻译按钮始终可见', async ({ page }) => {
  await page.setViewportSize({width: 800, height: 560});
  await page.goto('/#/text');
  const input = page.getByLabel('待翻译文字');
  await expect(input).toBeEditable();
  await input.fill('A paragraph with a clear meaning.\n'.repeat(180));
  const button = page.locator('.text-actions .primary');
  await expect(button).toBeInViewport();
  await input.hover(); await page.mouse.wheel(0, 700);
  await expect.poll(() => input.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(button).toBeInViewport();
  expect(await page.locator('.text-workspace-body').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await page.screenshot({path: 'test-results/fixed-text-short-window.png'});
});

test('删除术语表等待服务器并保留失败后的重试入口', async ({ page }) => {
  await page.route('**/api/glossaries', route => route.fulfill({json: {items: [{id: 'delete-regression', name: '待删除术语表', version: 1, entries: []}]}}));
  let finish: () => void = () => {};
  await page.route('**/api/glossaries/delete-regression', async route => {
    await new Promise<void>(resolve => { finish = resolve; });
    await route.fulfill({status: 503, json: {detail: '连接中断，请重试'}});
  });
  await page.goto('/#/glossaries');
  await page.getByTitle('删除术语表').click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', {name: '确定', exact: true}).click();
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  finish();
  await expect(dialog.getByRole('button', {name: '确定', exact: true})).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText('连接中断');
  await dialog.getByRole('button', {name: '取消'}).click();
});
