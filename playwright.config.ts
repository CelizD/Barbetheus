import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3100',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec next start -H 127.0.0.1 -p 3100',
      url: 'http://127.0.0.1:3100/api/v1/health',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'pnpm exec next start -H 127.0.0.1 -p 3101',
      url: 'http://127.0.0.1:3101/api/v1/health',
      env: { BARBETHEUS_PRODUCT_PROFILE: 'mvp' },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
