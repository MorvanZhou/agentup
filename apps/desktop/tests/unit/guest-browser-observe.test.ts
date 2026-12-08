import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const {
  formatNetworkRequestLine,
  formatConsoleMessageLine,
  normalizeConsoleLevel,
} = createRequire(import.meta.url)("../../electron/guest-browser/host-observe.cjs") as {
  formatNetworkRequestLine(req: {
    method?: string;
    url?: string;
    statusCode?: number | null;
    statusText?: string;
    failed?: boolean;
  }): string;
  formatConsoleMessageLine(msg: {
    level?: string;
    text?: string;
    sourceId?: string;
    line?: number;
  }): string;
  normalizeConsoleLevel(level: unknown): string;
};

describe("guest-browser observe format", () => {
  it("network 行对齐 Playwright [METHOD] url => [status] text", () => {
    expect(
      formatNetworkRequestLine({
        method: "get",
        url: "https://example.com/api",
        statusCode: 200,
      }),
    ).toBe("[GET] https://example.com/api => [200] OK");
    expect(
      formatNetworkRequestLine({
        method: "POST",
        url: "https://example.com/x",
        statusCode: 404,
      }),
    ).toBe("[POST] https://example.com/x => [404] Not Found");
    expect(
      formatNetworkRequestLine({
        method: "GET",
        url: "https://example.com/fail",
        failed: true,
      }),
    ).toBe("[GET] https://example.com/fail");
  });

  it("console 行对齐 [LEVEL] text @ source:line", () => {
    expect(normalizeConsoleLevel(3)).toBe("ERROR");
    expect(normalizeConsoleLevel("warning")).toBe("WARNING");
    expect(
      formatConsoleMessageLine({
        level: "error",
        text: "boom",
        sourceId: "https://a.test/app.js",
        line: 12,
      }),
    ).toBe("[ERROR] boom @ https://a.test/app.js:12");
    expect(formatConsoleMessageLine({ level: "log", text: "hi" })).toBe("[LOG] hi");
  });
});
