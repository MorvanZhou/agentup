import { createRequire } from "node:module";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";

const { CAPTURE_AX_SOURCE, buildActSource, buildEvaluateSource } = createRequire(
  import.meta.url,
)("../../electron/guest-browser/guest-ax.cjs") as {
  CAPTURE_AX_SOURCE: string;
  buildActSource(input: {
    op: string;
    ref?: string;
    text?: string;
    submit?: boolean;
    values?: string[];
    key?: string;
  }): string;
  buildEvaluateSource(input: { function?: string; ref?: string }): string;
};

describe("guest-ax CAPTURE_AX_SOURCE", () => {
  let win: Window | undefined;

  afterEach(() => {
    win?.close();
    win = undefined;
  });

  it("给可点节点戳 data-agentup-ref 并产出非空 yaml（含零尺寸，模拟未展示 Guest）", () => {
    win = new Window({ url: "https://example.test/" });
    // 故意保持 happy-dom 默认 0×0 rect：宿主 AX 不得依赖布局尺寸
    win.document.write(`<!doctype html><html><body>
      <h1>Hello</h1>
      <a href="/next">Go</a>
      <button type="button">OK</button>
      <input type="text" placeholder="Name" />
      <button type="button" hidden>Hidden</button>
    </body></html>`);
    // happy-dom 下把源码当函数体跑（与 Electron executeJavaScript IIFE 同结果）
    const result = win.eval(CAPTURE_AX_SOURCE) as {
      url: string;
      yaml: string;
      refCount: number;
      ready: boolean;
    };
    expect(result.refCount).toBeGreaterThanOrEqual(4);
    expect(result.yaml).toContain("[ref=e");
    expect(result.yaml).toMatch(/heading/);
    expect(result.yaml).toMatch(/link|button|textbox/);
    expect(result.yaml).not.toContain("Hidden");
    expect(win.document.querySelectorAll("[data-agentup-ref]").length).toBe(result.refCount);
  });

  it("buildActSource click/hover 只回中心坐标（pointer），不合成点击——宿主走真指针", () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body>
      <button type="button" id="btn">Press</button>
    </body></html>`);
    const shot = win.eval(CAPTURE_AX_SOURCE) as { yaml: string; refCount: number };
    expect(shot.refCount).toBe(1);
    const refMatch = shot.yaml.match(/\[ref=(e\d+)\]/);
    expect(refMatch?.[1]).toBeTruthy();
    let clicked = false;
    win.document.getElementById("btn")!.addEventListener("click", () => {
      clicked = true;
    });
    const acted = win.eval(buildActSource({ op: "click", ref: refMatch![1] })) as {
      ok: boolean;
      op: string;
      ref: string;
      pointer?: boolean;
      x?: number;
      y?: number;
      url: string;
    };
    expect(acted.ok).toBe(true);
    expect(acted.pointer).toBe(true);
    expect(acted.op).toBe("click");
    expect(acted.ref).toBe(refMatch![1]);
    expect(typeof acted.x).toBe("number");
    expect(typeof acted.y).toBe("number");
    expect(clicked).toBe(false);
    const hovered = win.eval(buildActSource({ op: "hover", ref: refMatch![1] })) as {
      pointer?: boolean;
    };
    expect(hovered.pointer).toBe(true);
  });

  it("fill 写入 input value", () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body>
      <input type="text" id="name" />
    </body></html>`);
    const shot = win.eval(CAPTURE_AX_SOURCE) as { yaml: string };
    const ref = shot.yaml.match(/\[ref=(e\d+)\]/)?.[1];
    expect(ref).toBeTruthy();
    const acted = win.eval(buildActSource({ op: "fill", ref, text: "Ada" })) as {
      ok: boolean;
    };
    expect(acted.ok).toBe(true);
    expect((win.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Ada");
  });

  it("buildEvaluateSource 跑页内函数并返回可序列化结果", async () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body><h1>Hi</h1></body></html>`);
    const evaluated = (await win.eval(
      buildEvaluateSource({ function: "() => document.title || document.querySelector('h1')?.textContent" }),
    )) as { ok: boolean; resultText?: string };
    expect(evaluated.ok).toBe(true);
    expect(evaluated.resultText).toMatch(/Hi|example\.test/);
  });

  it("select_option 按 value/label 选中", () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body>
      <select id="s"><option value="a">Alpha</option><option value="b">Beta</option></select>
    </body></html>`);
    const shot = win.eval(CAPTURE_AX_SOURCE) as { yaml: string };
    const ref = shot.yaml.match(/\[ref=(e\d+)\]/)?.[1];
    expect(ref).toBeTruthy();
    const acted = win.eval(buildActSource({ op: "select", ref, values: ["Beta"] })) as {
      ok: boolean;
    };
    expect(acted.ok).toBe(true);
    expect((win.document.getElementById("s") as unknown as HTMLSelectElement).value).toBe("b");
  });

  it("无名关闭类按钮在 snapshot 里标成「关闭」", () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body>
      <button type="button" class="login-close-btn"></button>
    </body></html>`);
    const shot = win.eval(CAPTURE_AX_SOURCE) as { yaml: string };
    expect(shot.yaml).toMatch(/button "关闭" \[ref=e\d+\]/);
  });

  it("press Enter 可 requestSubmit", () => {
    win = new Window({ url: "https://example.test/" });
    win.document.write(`<!doctype html><html><body>
      <form id="f"><input id="i" type="text" /></form>
    </body></html>`);
    let submitted = false;
    win.document.getElementById("f")!.addEventListener("submit", (e) => {
      e.preventDefault();
      submitted = true;
    });
    (win.document.getElementById("i") as unknown as HTMLInputElement).focus();
    const acted = win.eval(buildActSource({ op: "press", key: "Enter" })) as { ok: boolean };
    expect(acted.ok).toBe(true);
    expect(submitted).toBe(true);
  });
});
