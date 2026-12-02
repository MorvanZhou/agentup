import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  readBrowserEngineChoice,
  resolveBrowserEngineChoice,
  writeBrowserEngineChoice,
} from "../src/session/mcp/browser-engine-choice.js";

describe("browser-engine-choice", () => {
  it("writes and reads guest/system choice", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-engine-"));
    writeBrowserEngineChoice(root, "system");
    expect(readBrowserEngineChoice(root)).toBe("system");
    writeBrowserEngineChoice(root, "guest");
    expect(readBrowserEngineChoice(root)).toBe("guest");
  });

  it("legacy env overrides file to system", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-engine-"));
    writeBrowserEngineChoice(root, "guest");
    expect(
      resolveBrowserEngineChoice(root, {
        readFileSync: (p, e) => fs.readFileSync(p, e),
        writeFileSync: (p, d, e) => fs.writeFileSync(p, d, e),
        mkdirSync: (d, o) => {
          fs.mkdirSync(d, o);
        },
        existsSync: (p) => fs.existsSync(p),
        env: { AGENTUP_BROWSER_LEGACY_SYSTEM: "1" },
      }),
    ).toBe("system");
  });

  it("defaults to guest when no file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-engine-"));
    expect(resolveBrowserEngineChoice(root)).toBe("guest");
  });
});
