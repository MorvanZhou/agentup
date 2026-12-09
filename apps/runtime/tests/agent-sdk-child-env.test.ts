import { afterEach, describe, expect, it } from "vitest";

import {
  agentSdkChildEnv,
  pickAgentSdkProxyEnv,
} from "../src/session/external/sdk/host/child-env.js";
import {
  codexClientOptionsOf,
  codexCompactClientOptionsOf,
} from "../src/session/external/sdk/adapters/codex/options.js";
import { opencodeEnv } from "../src/session/external/sdk/adapters/opencode/load.js";

const PROXY_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
] as const;

const saved: Partial<Record<(typeof PROXY_KEYS)[number], string | undefined>> = {};

afterEach(() => {
  for (const key of PROXY_KEYS) {
    if (key in saved) {
      const prev = saved[key];
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
      delete saved[key];
    }
  }
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
});

function stashProxy(key: (typeof PROXY_KEYS)[number], value: string) {
  if (!(key in saved)) saved[key] = process.env[key];
  process.env[key] = value;
}

describe("agentSdkChildEnv 代理白名单", () => {
  it("透传非空 PROXY / SSL，跳过空串", () => {
    const picked = pickAgentSdkProxyEnv({
      HTTP_PROXY: "http://127.0.0.1:7891",
      HTTPS_PROXY: "http://127.0.0.1:7891",
      ALL_PROXY: "socks5h://127.0.0.1:7891",
      NO_PROXY: "localhost,127.0.0.1",
      http_proxy: "http://127.0.0.1:7891",
      SSL_CERT_FILE: "/tmp/ca.pem",
      NODE_EXTRA_CA_CERTS: "/tmp/extra.pem",
      HTTPS_PROXY_EMPTY: "",
    } as NodeJS.ProcessEnv);
    expect(picked.HTTP_PROXY).toBe("http://127.0.0.1:7891");
    expect(picked.ALL_PROXY).toBe("socks5h://127.0.0.1:7891");
    expect(picked.NO_PROXY).toBe("localhost,127.0.0.1");
    expect(picked.SSL_CERT_FILE).toBe("/tmp/ca.pem");
    expect(picked).not.toHaveProperty("HTTPS_PROXY_EMPTY");
  });

  it("不继承其它供应商 Key；vendor 键可覆盖", () => {
    const env = agentSdkChildEnv(
      { CODEX_HOME: "/tmp/codex-home", OPENAI_API_KEY: undefined },
      {
        PATH: "/usr/bin",
        HOME: "/Users/me",
        HTTP_PROXY: "http://127.0.0.1:7891",
        OPENAI_API_KEY: "sk-should-not-leak",
        ANTHROPIC_API_KEY: "sk-ant-leak",
      } as NodeJS.ProcessEnv,
    );
    expect(env.CODEX_HOME).toBe("/tmp/codex-home");
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7891");
    expect(env.HOME).toBe("/Users/me");
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });
});

describe("Codex / OpenCode 子进程 env 接入共享白名单", () => {
  it("codexClientOptionsOf / compact 带上 HTTP_PROXY，不含其它 Key", () => {
    stashProxy("HTTP_PROXY", "http://127.0.0.1:7891");
    stashProxy("HTTPS_PROXY", "http://127.0.0.1:7891");
    stashProxy("ALL_PROXY", "http://127.0.0.1:7891");
    stashProxy("NO_PROXY", "localhost,127.0.0.1");
    process.env.OPENAI_API_KEY = "sk-leak";

    const turn = codexClientOptionsOf(
      {
        prompt: "hi",
        cwd: "/tmp/proj",
        additionalDirs: [],
        systemAppend: "",
        abortController: new AbortController(),
        userDataRoot: "/tmp",
        templateId: "codex-sdk",
      },
      { cliPath: "/fake/codex", codexHome: "/tmp/codex-home" },
    );
    expect(turn.env.CODEX_HOME).toBe("/tmp/codex-home");
    expect(turn.env.HTTP_PROXY).toBe("http://127.0.0.1:7891");
    expect(turn.env.HTTPS_PROXY).toBe("http://127.0.0.1:7891");
    expect(turn.env.ALL_PROXY).toBe("http://127.0.0.1:7891");
    expect(turn.env.NO_PROXY).toContain("localhost");
    expect(turn.env).not.toHaveProperty("OPENAI_API_KEY");

    const compact = codexCompactClientOptionsOf({
      cliPath: "/fake/codex",
      codexHome: "/tmp/codex-home",
    });
    expect(compact.env.HTTPS_PROXY).toBe("http://127.0.0.1:7891");
    expect(compact.env).not.toHaveProperty("OPENAI_API_KEY");
  });

  it("opencodeEnv 同样透传代理", () => {
    stashProxy("HTTP_PROXY", "http://127.0.0.1:7891");
    process.env.ANTHROPIC_API_KEY = "sk-ant-leak";
    const env = opencodeEnv("/tmp/user-data", "opencode-sdk");
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7891");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env.OPENCODE_DATA_DIR).toContain("opencode-sdk");
  });
});
