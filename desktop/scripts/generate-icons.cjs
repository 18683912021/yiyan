// Regenerate native icons from the editable vector. Requires Chrome and Python/Pillow.
const { chromium } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
(async () => {
  const assets = path.resolve(__dirname, '../assets');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
    await page.setContent(`<style>body{margin:0;background:transparent}</style>${await readFile(path.join(assets, 'translation-icon.svg'), 'utf8')}`);
    await page.screenshot({ path: path.join(assets, 'icon.png'), omitBackground: true });
  } finally { await browser.close(); }
  execFileSync(path.resolve(__dirname, '../../backend/.venv/bin/python'), ['-c',
    "from PIL import Image; import sys; from pathlib import Path; p=Path(sys.argv[1]); im=Image.open(p/'icon.png'); im.save(p/'icon.ico',sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)]); im.save(p/'icon.icns')", assets]);
})().catch(error => { console.error(error); process.exitCode = 1; });
