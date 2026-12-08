import { execFileSync } from "node:child_process";

/**
 * Win：Playwright 等 webServer（Vite）优雅退出时常挂死——未关的 SSE / pnpm 子进程树。
 * 测例跑完后在停 webServer 前强杀 e2e 端口，避免整包卡住不出退出码。
 */
export default async function globalTeardown(): Promise<void> {
  const raw = (process.env.AGENTUP_E2E_PORT ?? "4173").trim();
  const port = /^\d+$/.test(raw) ? raw : "4173";

  if (process.platform === "win32") {
    const script = `
      $ErrorActionPreference = 'Continue'
      $ids = @(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        Where-Object { $_ -and $_ -gt 4 })
      foreach ($id in $ids) {
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
      }
    `;
    try {
      execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
        stdio: "ignore",
        timeout: 15_000,
      });
    } catch {
      /* 已退出或无权 */
    }
    return;
  }

  try {
    const pids = execFileSync(
      "sh",
      ["-c", `lsof -tiTCP:${port} -sTCP:LISTEN 2>/dev/null || true`],
      { encoding: "utf8", timeout: 5_000 },
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        /* 已退出 */
      }
    }
  } catch {
    /* 无 lsof */
  }
}
