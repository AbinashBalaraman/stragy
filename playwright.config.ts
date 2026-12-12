import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:3917';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  webServer: {
    command: 'npm start',
    url: baseURL + '/health/ready',
    reuseExistingServer: false,
    env: {
      NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '3917', PUBLIC_ORIGIN: baseURL,
      EXPOSURE_MODE: 'demo-public', DATA_MODE: 'demo', MARKET_PROVIDER: 'none',
      STORAGE_MODE: 'ephemeral', AI_PROVIDER: 'none', NODE_OPTIONS: '--max-old-space-size=450',
    },
  },
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
