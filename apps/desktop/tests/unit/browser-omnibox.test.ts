import { describe, expect, it } from "vitest";

import { resolveBrowserOmniboxInput } from "../../src/pages/conversation/model/space/browser-omnibox";

describe("resolveBrowserOmniboxInput", () => {
  it("空输入不导航", () => {
    expect(resolveBrowserOmniboxInput("")).toBe("");
    expect(resolveBrowserOmniboxInput("   ")).toBe("");
  });

  it("已有 scheme 的地址原样保留", () => {
    expect(resolveBrowserOmniboxInput("https://example.com/a")).toBe("https://example.com/a");
    expect(resolveBrowserOmniboxInput("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(resolveBrowserOmniboxInput("about:blank")).toBe("about:blank");
  });

  it("像网址则补协议并直访", () => {
    expect(resolveBrowserOmniboxInput("example.com")).toBe("https://example.com");
    expect(resolveBrowserOmniboxInput("www.bing.com/search")).toBe("https://www.bing.com/search");
    expect(resolveBrowserOmniboxInput("localhost:5173")).toBe("http://localhost:5173");
    expect(resolveBrowserOmniboxInput("127.0.0.1:8080/app")).toBe("http://127.0.0.1:8080/app");
  });

  it("搜索词进 Bing", () => {
    expect(resolveBrowserOmniboxInput("红烧肉怎么做")).toBe(
      "https://www.bing.com/search?q=%E7%BA%A2%E7%83%A7%E8%82%89%E6%80%8E%E4%B9%88%E5%81%9A",
    );
    expect(resolveBrowserOmniboxInput("hello world")).toBe(
      "https://www.bing.com/search?q=hello%20world",
    );
    expect(resolveBrowserOmniboxInput("nodejs")).toBe(
      "https://www.bing.com/search?q=nodejs",
    );
  });
});
