// Real local 8010 ASR/translation acceptance. Only the input device is replaced
// with fixed offline speech; Worklet, IPC, ACP1, providers, REST and persistence are real.
// Prepare (no network/DB): node scripts/verify-real-audio.cjs --prepare-only
// Run: node scripts/verify-real-audio.cjs --database /absolute/existing.db [--dual]
const { _electron: electron, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 30000 });
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { prepareFixtures } = require('./real-audio-fixtures.cjs');

const root = path.resolve(__dirname, '../..'); const desktop = path.join(root, 'desktop');
const backend = 'http://127.0.0.1:8010';
const python = path.join(root, 'backend/.venv/bin/python'); const helper = path.join(desktop, 'e2e/local_account.py');
const reportFile = path.join(root, 'docs/real-audio-integration-latest.json');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.join(desktop, 'local-integration-results', `real-audio-${stamp}`);
const databaseIndex = process.argv.indexOf('--database');
const prepareOnly = process.argv.includes('--prepare-only'); const includeDual = process.argv.includes('--dual');
const privateValues = [];
const safeError = error => {
  let message = error instanceof Error ? error.message : String(error);
  for (const value of privateValues) if (value) message = message.split(value).join('[redacted]');
  return message.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]').replace(/((?:api[_-]?key|token|password)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[redacted]').slice(0, 1400);
};

async function installFileInputs(page, fixtures, plan) {
  const files = {};
  for (const fixture of fixtures) files[fixture.id] = (await fs.readFile(fixture.file)).toString('base64');
  await page.evaluate(({ files, plan }) => {
    const runs = []; const counts = { mic: 0, system: 0 };
    navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('Real-audio acceptance never captures the screen or system hardware'); };
    navigator.mediaDevices.getUserMedia = async constraints => {
      const device = typeof constraints?.audio === 'object' ? constraints.audio.deviceId : undefined;
      const id = typeof device === 'string' ? device : device?.exact;
      const source = id === 'acceptance-system' ? 'system' : id === 'acceptance-mic' ? 'mic' : null;
      if (!source) throw new Error('Refusing an unspecified input: no real microphone is used');
      const sampleId = plan[source]?.[counts[source]++];
      if (!sampleId || !files[sampleId]) throw new Error(`No fixed speech file for ${source} capture generation`);
      const bytes = Uint8Array.from(atob(files[sampleId]), character => character.charCodeAt(0));
      const context = new AudioContext({ sampleRate: 16000 });
      const buffer = await context.decodeAudioData(bytes.buffer); await context.resume();
      const destination = context.createMediaStreamDestination(); const input = context.createBufferSource();
      input.buffer = buffer; input.connect(destination); // Never connects to context.destination/speakers.
      const run = { id: runs.length, source, sampleId, context, input, started: false, ended: false, closed: false, started_at_ms: null, ended_at_ms: null, duration_ms: buffer.duration * 1000 };
      input.onended = () => { run.ended = true; run.ended_at_ms = performance.timeOrigin + performance.now(); };
      runs.push(run);
      for (const track of destination.stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); if (!run.closed) { run.closed = true; if (run.started && !run.ended) input.stop(); void context.close(); } };
      }
      return destination.stream;
    };
    window.realAudioAcceptance = {
      play: () => {
        const pending = runs.filter(run => !run.closed && !run.started);
        if (!pending.length) throw new Error('No prepared file input');
        for (const run of pending) { run.started = true; run.started_at_ms = performance.timeOrigin + performance.now(); run.input.start(); }
        return pending.map(run => ({ id: run.id, source: run.source, sampleId: run.sampleId, duration_ms: run.duration_ms, started_at_ms: run.started_at_ms }));
      },
      state: () => runs.map(({ id, source, sampleId, started, ended, closed, started_at_ms, ended_at_ms, duration_ms }) => ({ id, source, sampleId, started, ended, closed, started_at_ms, ended_at_ms, duration_ms })),
    };
  }, { files, plan });
  await page.evaluate(() => window.electronAPI.storage.set('translation-local-preferences', JSON.stringify({ micDeviceId: 'acceptance-mic', systemDeviceId: 'acceptance-system' })));
}

function assertTranslation(segments, source, sourceLanguage, targetLanguage, requiredWords) {
  const selected = segments.filter(segment => segment.source === source);
  assert(selected.length > 0, `No ${source} transcript received`);
  assert(selected.every(segment => segment.asr_state === 'final' && segment.translation_state === 'done'), `${source} contains incomplete ASR or translation`);
  assert(selected.every(segment => segment.source_language === sourceLanguage && segment.target_language === targetLanguage), `${source} language direction changed`);
  const original = selected.map(segment => segment.source_text).join(' ').toLowerCase();
  const translated = selected.map(segment => segment.translation_text).join(' ');
  for (const word of requiredWords) assert(original.includes(word), `Recognized ${source} speech is missing expected word ${word}`);
  assert(translated.trim().length > 0, `${source} translation is empty`);
  assert(targetLanguage === 'zh' ? /[\u3400-\u9fff]/u.test(translated) : /[a-z]{3}/i.test(translated), `${source} translation does not contain the target language`);
  return { source, source_language: sourceLanguage, target_language: targetLanguage, original, translated, segments: selected.length };
}

(async () => {
  if (!prepareOnly && (databaseIndex < 0 || !process.argv[databaseIndex + 1])) throw new Error('Pass --database with the existing local SQLite path, or --prepare-only (offline only)');
  const fixtures = await prepareFixtures(path.join(output, 'audio'));
  if (prepareOnly) { console.log(`Prepared ${fixtures.length} offline fixed-speech WAV files: ${path.join(output, 'audio/manifest.json')}; no backend requests or accounts created`); return; }
  const database = path.resolve(process.argv[databaseIndex + 1]);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'translation-real-audio-')); const accountFile = path.join(directory, 'accounts.json');
  const report = { kind: 'real-local-audio-integration', backend, providerReplacement: false, input: 'offline fixed WAV via test-only getUserMedia MediaStreamDestination; no speaker or physical microphone', hardwareVerified: false, started_at: new Date().toISOString(), fixtures, steps: [], sessions: [], cleanup: false };
  let app; let page; let created = false; let failure;
  const network = []; const failedRequests = [];
  report.failed_requests = failedRequests;
  const controlAccount = action => execFileSync(python, [helper, action, '--state', accountFile, ...(action === 'create' ? ['--database', database] : [])], { cwd: root, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  const step = async (name, work) => {
    const first = network.length;
    try { const evidence = await work(); report.steps.push({ name, result: 'passed', evidence, requests: network.slice(first) }); console.log(`PASS ${String(report.steps.length).padStart(2, '0')} ${name}`); return evidence; }
    catch (error) { report.steps.push({ name, result: 'failed', error: safeError(error), requests: network.slice(first) }); if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error; }
  };
  const snapshot = () => page.evaluate(() => window.electronAPI.translation.getSnapshot());
  const waitState = async status => { await expect.poll(async () => (await snapshot()).status, { timeout: 50000, intervals: [100, 250, 500] }).toBe(status); return snapshot(); };
  const invoke = (endpoint, text = false) => page.evaluate(async ({ endpoint, backend, text }) => {
    const token = await window.electronAPI.storage.get('auth_token');
    const response = await fetch(`${backend}${endpoint}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
    return { status: response.status, data: text ? await response.text() : await response.json() };
  }, { endpoint, backend, text });
  const playCurrent = async () => {
    assert.equal((await snapshot()).status, 'live');
    const playing = await page.evaluate(() => window.realAudioAcceptance.play());
    await page.waitForFunction(ids => { const runs = window.realAudioAcceptance.state(); return ids.every(id => runs.some(run => run.id === id && run.ended)); }, playing.map(run => run.id), { timeout: Math.max(...playing.map(run => run.duration_ms)) + 15000 });
    return playing;
  };
  const assertInputsClosed = async () => {
    const inputs = await page.evaluate(() => window.realAudioAcceptance.state());
    assert(inputs.length > 0 && inputs.every(input => input.closed), 'A prepared audio input remained open after pause or stop');
    return inputs;
  };
  const stopUsingUi = async () => { await page.getByRole('button', { name: '结束', exact: true }).click(); await page.getByRole('button', { name: '确定', exact: true }).click(); return waitState('completed'); };
  const persistedSegments = async id => {
    const items = []; let cursor;
    do {
      const result = await invoke(`/api/translation/sessions/${id}/segments?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(result.status, 200); items.push(...result.data.items); cursor = result.data.next_cursor;
    } while (cursor);
    return items;
  };
  const checkHistoryAndExport = async (completed, label) => {
    await page.getByRole('link', { name: '查看记录', exact: true }).click();
    await expect(page.getByRole('heading', { name: completed.session.title, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: completed.session.title, exact: true })).toBeVisible();
    const persisted = await persistedSegments(completed.session_id);
    const shape = items => items.map(({ segment_id, source, source_text, translation_text, asr_state, translation_state }) => ({ segment_id, source, source_text, translation_text, asr_state, translation_state })).sort((a, b) => a.segment_id.localeCompare(b.segment_id));
    assert.deepEqual(shape(persisted), shape(completed.segments), 'Persisted history differs from the completed live snapshot');
    await expect(page.locator('article.tr-segment')).toHaveCount(persisted.length);
    const exported = [];
    for (const track of completed.session.tracks) {
      const file = path.join(output, `${label}-${track.source}.txt`);
      // Redirect only the native save chooser. The UI, export REST request and file IPC stay real.
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
      await page.getByRole('button', { name: '导出记录', exact: true }).click();
      const modal = page.getByRole('dialog', { name: '导出翻译记录', exact: true });
      await modal.getByRole('combobox').nth(0).selectOption('txt');
      await modal.getByRole('combobox').nth(1).selectOption(track.source);
      await modal.getByRole('combobox').nth(2).selectOption('bilingual');
      await modal.getByRole('button', { name: '保存到本地', exact: true }).click();
      await expect(modal).toHaveCount(0);
      await expect.poll(() => fs.readFile(file, 'utf8').catch(() => ''), { timeout: 15000 }).not.toBe('');
      const actual = await fs.readFile(file, 'utf8');
      const canonical = await invoke(`/api/translation/sessions/${completed.session_id}/export?format=txt&source=${track.source}&content=bilingual`, true);
      assert.equal(canonical.status, 200); assert.equal(actual, canonical.data);
      for (const segment of persisted.filter(item => item.source === track.source)) { assert(actual.includes(segment.source_text)); assert(actual.includes(segment.translation_text)); }
      exported.push({ source: track.source, file, bytes: Buffer.byteLength(actual) });
    }
    await page.screenshot({ path: path.join(output, `${label}-history.png`) });
    return { session_id: completed.session_id, status: completed.status, persisted_segments: persisted.length, segments: persisted.map(({ source, source_text, translation_text, start_ms, end_ms, time_precision, asr_state, translation_state }) => ({ source, source_text, translation_text, start_ms, end_ms, time_precision, asr_state, translation_state })), exported, srt: 'not tested; this runner never changes SRT verification settings' };
  };
  try {
    controlAccount('create'); created = true;
    const { accounts: [account] } = JSON.parse(await fs.readFile(accountFile, 'utf8')); privateValues.push(account.password, account.email);
    const env = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_USE_BUILT_RENDERER: '1' }; delete env.ELECTRON_RUN_AS_NODE;
    const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [`--user-data-dir=${directory}`] : ['.']), '--autoplay-policy=no-user-gesture-required'], cwd: desktop, env });
    report.packaged = await app.evaluate(({ app }) => app.isPackaged);
    await app.evaluate(({ session }) => { session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => { const url = new URL(details.url); callback({ cancel: url.hostname !== '127.0.0.1' || url.port !== '8010' }); }); });
    page = await app.firstWindow(); page.setDefaultTimeout(30000);
    page.on('requestfailed', request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/')) failedRequests.push({ method: request.method(), path: url.pathname, origin: url.origin, error: safeError(request.failure()?.errorText || 'request failed') });
    });
    page.on('response', response => { const url = new URL(response.url()); if (url.pathname.startsWith('/api/')) network.push({ method: response.request().method(), path: url.pathname, status: response.status(), origin: url.origin }); });
    await page.reload();
    await step('真实本地账号通过UI密码登录', async () => {
      await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
      await page.getByLabel('邮箱地址', { exact: true }).fill(account.email); await page.getByLabel('密码', { exact: true }).fill(account.password);
      await page.getByLabel('已阅读并同意', { exact: false }).check();
      const [response] = await Promise.all([
        page.waitForResponse(item => item.url() === `${backend}/api/auth/login-password` && item.request().method() === 'POST'),
        page.getByRole('button', { name: '登录', exact: true }).click(),
      ]);
      assert.equal(response.status(), 200);
      await expect(page.getByRole('heading', { name: '听见世界，读懂每一句', exact: true })).toBeVisible();
      assert.equal(new URL(page.url()).protocol, 'file:'); return { account: 'temporary owned acceptance account', backend, login: 'actual UI/password endpoint' };
    });
    await installFileInputs(page, fixtures, { mic: ['en-before-pause', 'en-after-resume'], system: [] });
    await step('单向英译中：真实预检与ASR初始化后播放固定语音', async () => {
      await page.getByRole('button', { name: '单向听译', exact: true }).click();
      await page.getByRole('combobox', { name: '音频来源', exact: true }).selectOption('mic');
      await page.getByRole('combobox', { name: 'mic翻译方向', exact: true }).selectOption('en');
      await page.getByPlaceholder('例如：英文产品分享').fill('真实语音验收 · 英译中与暂停尾句');
      const [response] = await Promise.all([
        page.waitForResponse(item => new URL(item.url()).pathname === '/api/translation/preflight'),
        page.getByRole('button', { name: /^开始(翻译|新会话)$/ }).click(),
      ]);
      assert.equal(response.status(), 200); const checks = await response.json();
      assert.equal(checks.ready, true, `Real provider preflight is not ready: ASR=${checks.asr?.code || checks.asr?.message}; translation=${checks.translation?.code || checks.translation?.message}`);
      await waitState('live'); const playback = await playCurrent();
      return { checks: { asr: checks.asr, translation: checks.translation }, playback };
    });
    let paused;
    await step('暂停冲刷尾句，真实翻译完成且暂停期间无新语音', async () => {
      await page.getByRole('button', { name: '暂停', exact: true }).click(); await waitState('paused');
      await expect.poll(async () => { const segments = (await snapshot()).segments; return segments.length > 0 && segments.every(segment => segment.asr_state === 'final' && segment.translation_state === 'done'); }, { timeout: 60000 }).toBe(true);
      paused = await snapshot(); const text = assertTranslation(paused.segments, 'mic', 'en', 'zh', ['database', 'backup', 'deployment']);
      const before = paused.segments.map(segment => segment.segment_id); await page.waitForTimeout(1800);
      assert.deepEqual((await snapshot()).segments.map(segment => segment.segment_id), before);
      await page.screenshot({ path: path.join(output, 'single-paused.png') }); return { ...text, status: 'paused', tail_saved: true, inputs: await assertInputsClosed() };
    });
    let completed;
    await step('继续后第二段已知语音，结束收尾并保持会话时间轴', async () => {
      await page.getByRole('button', { name: '继续', exact: true }).click(); await waitState('live'); const playback = await playCurrent();
      completed = await stopUsingUi();
      const previous = new Set(paused.segments.map(segment => segment.segment_id)); const resumed = completed.segments.filter(segment => !previous.has(segment.segment_id));
      const text = assertTranslation(resumed, 'mic', 'en', 'zh', ['meeting', 'tomorrow']);
      const last = Math.max(...paused.segments.map(segment => segment.end_ms || segment.start_ms));
      assert(resumed.every(segment => segment.start_ms >= last), 'Resume compressed or reversed the session audio timeline');
      assert(completed.gaps.some(gap => gap.reason === 'paused' && gap.end_ms - gap.start_ms >= 1500), 'Pause interval missing from the client timeline');
      await page.screenshot({ path: path.join(output, 'single-completed.png') }); return { ...text, status: completed.status, inputs: await assertInputsClosed(), playback, gaps: completed.gaps, dropped_frames: completed.dropped_frames };
    });
    report.sessions.push(await step('刷新真实历史并通过UI导出TXT，逐段核对服务端记录', () => checkHistoryAndExport(completed, 'single')));
    if (includeDual) {
      assert.equal(process.platform, 'darwin', 'Dual input acceptance uses the macOS virtual-input path; WASAPI hardware is not replaced');
      await page.getByRole('link', { name: '实时翻译', exact: true }).click();
      await installFileInputs(page, fixtures, { mic: ['zh-dual'], system: ['en-after-resume'] });
      await step('双音轨：同时播放不同中英文件并通过真实ASR和翻译', async () => {
        await page.getByRole('button', { name: '双向交流', exact: true }).click();
        await page.getByPlaceholder('例如：英文产品分享').fill('真实语音验收 · 双音轨中英互译');
        await page.getByRole('button', { name: /^开始(翻译|新会话)$/ }).click(); await waitState('live'); const playback = await playCurrent();
        completed = await stopUsingUi();
        const mic = assertTranslation(completed.segments, 'mic', 'zh', 'en', ['数据库', '备份']);
        const system = assertTranslation(completed.segments, 'system', 'en', 'zh', ['meeting', 'tomorrow']);
        assert.equal(new Set(completed.segments.map(segment => segment.segment_id)).size, completed.segments.length);
        const [overlay] = await Promise.all([
          app.waitForEvent('window'),
          page.getByRole('button', { name: '字幕浮窗', exact: true }).click(),
        ]);
        await expect(overlay.locator('.tr-overlay-segment')).toHaveCount(2); await expect(overlay.locator('.tr-overlay-target').nth(0)).toBeInViewport({ ratio: 1 }); await expect(overlay.locator('.tr-overlay-target').nth(1)).toBeInViewport({ ratio: 1 });
        await overlay.screenshot({ path: path.join(output, 'dual-overlay.png') }); await overlay.getByTitle('关闭字幕窗', { exact: true }).click();
        return { mic, system, playback, status: completed.status, inputs: await assertInputsClosed(), dropped_frames: completed.dropped_frames };
      });
      report.sessions.push(await step('双轨真实记录分别导出TXT，方向和文本不串轨', () => checkHistoryAndExport(completed, 'dual')));
    }
    assert(network.every(request => request.origin === backend), 'A desktop API request used a non-local backend');
    report.fullFlowReady = true;
  } catch (error) {
    failure = error; report.fullFlowReady = false; report.error = safeError(error);
    if (page) { try { const current = await snapshot(); report.failure_snapshot = { status: current.status, connection: current.connection, error: current.error, segments: current.segments, dropped_frames: current.dropped_frames }; } catch { /* App may already be closed. */ } }
  } finally {
    if (page) await page.evaluate(() => window.electronAPI?.translation.logout({ discardUnsaved: true })).catch(() => {});
    if (app) { const kill = setTimeout(() => app.process().kill('SIGTERM'), 12000); try { await app.close(); } catch { /* Cleanup ownership still remains below. */ } finally { clearTimeout(kill); } }
    // The account helper records ownership before committing. Clean that state
    // even if its process exits after commit but before returning success.
    const recorded = created || await fs.stat(accountFile).then(stat => stat.isFile()).catch(() => false);
    if (recorded) { try { controlAccount('cleanup'); report.cleanup = true; } catch (error) { report.cleanup_error = safeError(error); report.recovery_state = accountFile; failure ||= error; } }
    report.finished_at = new Date().toISOString(); report.output = output;
    await fs.writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`);
    if (report.cleanup || !recorded) await fs.rm(directory, { recursive: true, force: true });
    console.log(`Report: ${reportFile}; temporary account cleanup: ${report.cleanup ? 'verified' : 'incomplete'}`);
  }
  if (failure) throw failure;
})().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
