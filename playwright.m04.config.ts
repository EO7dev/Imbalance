import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir:'./tests/e2e', testMatch:['**/m04-authenticated.spec.ts'],
  workers:1, fullyParallel:false, forbidOnly:!!process.env.CI, retries:0, timeout:120000,
  reporter:'list', use:{baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true,actionTimeout:15000,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{launchOptions:{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}}:{})},
  projects:[{name:'desktop',use:{...devices['Desktop Chrome']}},{name:'mobile',use:{...devices['Pixel 7']}}],
  webServer:{command:'node scripts/authenticated-test-server.mjs',url:'http://127.0.0.1:5173',reuseExistingServer:false,timeout:90000,gracefulShutdown:{signal:'SIGTERM',timeout:3000},env:{IMBALANCE_E2E_TEST:'1',IMBALANCE_M02_E2E:'1'}}
});
