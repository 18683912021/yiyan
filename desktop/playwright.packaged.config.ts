import { defineConfig } from '@playwright/test';
import path from 'node:path';

process.env.NO_PROXY = [process.env.NO_PROXY, process.env.no_proxy, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
process.env.no_proxy = process.env.NO_PROXY;

// Build against TRANSLATION_TEST_PORT before running. No development renderer.
const port = process.env.TRANSLATION_TEST_PORT || '18011';
process.env.TRANSLATION_PACKAGED_EXECUTABLE ||= path.resolve('release/mac-arm64/译言.app/Contents/MacOS/译言');
export default defineConfig({
  testDir: './e2e', testMatch: 'electron.spec.ts', workers: 1, timeout: 80_000,
  expect: { timeout: 10_000 }, reporter: 'list', outputDir: 'test-results-packaged',
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: {
    command: '../backend/.venv/bin/python e2e/start_backend.py',
    env: { TRANSLATION_TEST_PORT: port }, url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false, timeout: 60_000,
  },
});
