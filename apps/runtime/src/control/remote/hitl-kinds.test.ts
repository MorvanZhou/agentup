import { expect, it } from "vitest";

import { REMOTE_CONSOLE_RPC_METHODS } from "./console-relay.js";
import { REMOTE_HITL_KINDS, REMOTE_HITL_RESOLVE_METHODS } from "./hitl-kinds.js";

it("locks remote HITL kinds to Desktop AskUser / Approval / ShellHang", () => {
  expect([...REMOTE_HITL_KINDS]).toEqual(["ask_user", "approval", "shell_hang"]);
  expect([...REMOTE_HITL_RESOLVE_METHODS]).toEqual([
    "resolve_ask",
    "approve",
    "resolve_shell",
  ]);
});

it("every HITL resolve method is registered on the console relay RPC table", () => {
  // 新增 HITL 只改 kinds、忘了接 relay switch → 本测红
  for (const method of REMOTE_HITL_RESOLVE_METHODS) {
    expect(REMOTE_CONSOLE_RPC_METHODS).toContain(method);
  }
});

it("HITL kinds and resolve methods stay 1:1", () => {
  expect(REMOTE_HITL_KINDS.length).toBe(REMOTE_HITL_RESOLVE_METHODS.length);
});
