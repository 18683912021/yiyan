import { defineConfig } from '@playwright/test';

// Health probes and test APIs must reach the isolated loopback servers even
// when the developer's terminal inherits an unavailable external proxy.
process.env.NO_PROXY = [process.env.NO_PROXY, process.env.no_proxy, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
process.env.no_proxy = process.env.NO_PROXY;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5176',
    browserName: 'chromium',
    channel: 'chrome',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: '../backend/.venv/bin/python e2e/start_backend.py',
      url: 'http://127.0.0.1:18010/api/health',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5176',
      url: 'http://127.0.0.1:5176',
      env: { VITE_API_BASE_URL: 'http://127.0.0.1:18010' },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
