// Checks native track acquisition only. Never reads, saves, plays or uploads audio samples.
const { _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const desktop = path.resolve(__dirname, '..');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'translation-system-audio-check-'));
  const report = { checked_at: new Date().toISOString(), samplesRead: false, audioSaved: false, audioUploaded: false, audioContentVerified: false, cleanup: false };
  let app;
  try {
    const env = { ...process.env, TRANSLATION_USER_DATA_DIR: directory, TRANSLATION_USE_BUILT_RENDERER: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const executablePath = process.env.TRANSLATION_PACKAGED_EXECUTABLE;
    app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [`--user-data-dir=${directory}`] : ['.'], cwd: desktop, env });
    const page = await app.firstWindow();
    report.packaged = await app.evaluate(({ app }) => app.isPackaged);
    report.capabilities = await page.evaluate(() => window.electronAPI.translation.getCaptureCapabilities());
    await page.evaluate(() => {
      window.systemAudioTrackCheck = { pending: true };
      const button = document.createElement('button');
      button.textContent = '检查系统音轨并立即释放';
      button.style.cssText = 'position:fixed;top:10px;left:10px;z-index:2147483647;background:white;color:black;padding:10px';
      button.onclick = async () => {
        let stream;
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
          const tracks = stream.getTracks();
          const audio = stream.getAudioTracks();
          window.systemAudioTrackCheck = { pending: false, acquired: true, liveAudioTracks: audio.filter(track => track.readyState === 'live').length, videoTracks: stream.getVideoTracks().length };
          tracks.forEach(track => track.stop());
          window.systemAudioTrackCheck.allTracksStopped = tracks.every(track => track.readyState === 'ended');
        } catch (error) {
          window.systemAudioTrackCheck = { pending: false, acquired: false, errorName: error instanceof Error ? error.name : 'CAPTURE_FAILED' };
        } finally { stream?.getTracks().forEach(track => track.stop()); }
      };
      document.body.appendChild(button);
    });
    await page.getByRole('button', { name: '检查系统音轨并立即释放', exact: true }).click();
    try { await page.waitForFunction(() => !window.systemAudioTrackCheck.pending, undefined, { timeout: 12000 }); }
    catch { report.permissionOrDevicePending = true; }
    report.result = await page.evaluate(() => window.systemAudioTrackCheck);
    report.ok = report.result.liveAudioTracks > 0 && report.result.allTracksStopped === true;
  } finally {
    if (app) await app.close();
    await fs.rm(directory, { recursive: true, force: true });
    report.cleanup = true;
    await fs.writeFile(path.join(desktop, '../docs/system-audio-track-check-latest.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
  }
  if (!report.ok) process.exitCode = 1;
})().catch(error => { console.error(error.name || 'SYSTEM_AUDIO_CHECK_FAILED'); process.exitCode = 1; });
