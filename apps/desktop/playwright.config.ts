import { defineConfig, devices } from "@playwright/test";

// Win UTM：4173 偶发杀不掉时由 test-desktop.sh 改 AGENTUP_E2E_PORT（只认纯数字）
const e2ePortMatch = (process.env.AGENTUP_E2E_PORT ?? "4173").trim().match(/^\d+$/);
const e2ePort = e2ePortMatch?.[0] ?? "4173";
const e2eOrigin = `http://127.0.0.1:${e2ePort}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // 测完强杀 Vite 端口，避免 Win 上等 webServer 退出挂死
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: e2eOrigin,
    // e2e 断言中文文案；勿跟系统/Chrome 默认 en，否则本机语言探测写成 en 后全红
    locale: "zh-CN",
  },
  webServer: {
    // env.AGENTUP_E2E → vite.config 关掉 /runtime 代理（勿用 Unix 式 VAR=1 cmd，Win cmd 不认）
    command: `pnpm exec vite --host 127.0.0.1 --port ${e2ePort} --strictPort`,
    url: e2eOrigin,
    env: {
      ...process.env,
      AGENTUP_E2E: "1",
    },
    // 禁止复用：旧 Vite 可能仍开着 /runtime→47391 代理，或未带 AGENTUP_E2E。
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
