import { defineConfig } from '@playwright/test';
import { secrets } from './demo-secrets.mjs';

const port = Number(process.env.PORT ?? 4174);
for (const [name, value] of Object.entries(secrets)) process.env[name] ??= value;

// TRACE_VARIANT=no-snapshots keeps the action log, without DOM snapshots, screenshots or the network log
const trace = process.env.TRACE_VARIANT === 'no-snapshots'
  ? { mode: 'on' as const, snapshots: false, screenshots: false }
  : 'on';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  expect: { timeout: 5000 },
  use: { actionTimeout: 5000, baseURL: `http://localhost:${port}`, browserName: 'chromium', trace },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    { name: 'chromium', dependencies: ['setup'], use: { storageState: 'playwright/.auth/user.json' } },
  ],
  webServer: {
    command: 'node app/server.mjs',
    url: `http://localhost:${port}`,
    env: { PORT: String(port), ...secrets },
    reuseExistingServer: false,
  },
});
