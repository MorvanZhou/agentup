import { describe, expect, it } from "vitest";

import { guestBrowserCreateInput } from "../../src/pages/conversation/model/guest-browser-create";

describe("guestBrowserCreateInput", () => {
  it("无 seed 时不带 url（切回已有 Tab / 新建空页由宿主默认 blank）", () => {
    expect(guestBrowserCreateInput({ id: "browser-1", role: "human" })).toEqual({
      id: "browser-1",
      role: "human",
    });
    expect(guestBrowserCreateInput({ id: "browser-1", role: "human", seedUrl: "" })).toEqual({
      id: "browser-1",
      role: "human",
    });
    expect(guestBrowserCreateInput({ id: "browser-1", role: "human", seedUrl: "  " })).toEqual({
      id: "browser-1",
      role: "human",
    });
  });

  it("有意打开时才带 url（preview recipe / 地址栏导航）", () => {
    expect(
      guestBrowserCreateInput({
        id: "preview-1",
        role: "preview",
        seedUrl: "http://127.0.0.1:4173/",
      }),
    ).toEqual({
      id: "preview-1",
      role: "preview",
      url: "http://127.0.0.1:4173/",
    });
  });

  it("禁止默认塞 about:blank 当「无 seed」——那会冲掉已打开的真页", () => {
    const input = guestBrowserCreateInput({ id: "browser-2", role: "human" });
    expect(input).not.toHaveProperty("url");
    expect(JSON.stringify(input)).not.toContain("about:blank");
  });

  it("带 scope 时写入，供 Agent list 看见人手 Tab", () => {
    expect(
      guestBrowserCreateInput({
        id: "browser-1",
        role: "human",
        scope: "Pn8el53F",
      }),
    ).toEqual({ id: "browser-1", role: "human", scope: "Pn8el53F" });
  });
});
