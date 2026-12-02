import { expect, it } from "vitest";

import { DESKTOP_HITL_KINDS } from "../../src/pages/conversation/model/thread/desktop-hitl-kinds";

it("Desktop HITL docks stay aligned with remote console kinds", () => {
  // 与 runtime control/remote/hitl-kinds / web REMOTE_CONSOLE_HITL_KINDS 同序同值；
  // 只改 Desktop 漏改远程时：本测仍绿但 remote/web 测与文档会漂——合入前对照三端。
  // 新增种类时必须同步改这三处，否则远程漏接。
  expect([...DESKTOP_HITL_KINDS]).toEqual(["ask_user", "approval", "shell_hang"]);
});
