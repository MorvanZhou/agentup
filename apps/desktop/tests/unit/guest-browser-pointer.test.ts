import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const {
  GLIDE_WAIT_MS,
  POINTER_OPS,
  buildTheaterCaptureSource,
  buildTheaterPointerSource,
  buildTheaterNudgeSource,
  clickInputEvents,
  hoverInputEvents,
  dragInputEvents,
  pointerInputEventsForOp,
  roundPoint,
} = createRequire(import.meta.url)("../../electron/guest-browser/guest-pointer.cjs") as {
  GLIDE_WAIT_MS: number;
  POINTER_OPS: Set<string>;
  buildTheaterCaptureSource(on: boolean): string;
  buildTheaterPointerSource(x: number, y: number, pulse?: boolean): string;
  buildTheaterNudgeSource(): string;
  clickInputEvents(x: number, y: number): Array<{ type: string; x: number; y: number }>;
  hoverInputEvents(x: number, y: number): Array<{ type: string; x: number; y: number }>;
  dragInputEvents(
    start: { x: number; y: number },
    end: { x: number; y: number },
  ): Array<{ type: string; x: number; y: number }>;
  pointerInputEventsForOp(
    op: string,
    target: {
      x: number;
      y: number;
      start?: { x: number; y: number };
      end?: { x: number; y: number };
    },
  ): Array<{ type: string; x: number; y: number }>;
  roundPoint(x: number, y: number): { x: number; y: number };
};

describe("guest-pointer 真指针契约", () => {
  it("POINTER_OPS 含 click/hover/drag，对齐系统窗需真指针的动作", () => {
    expect(POINTER_OPS.has("click")).toBe(true);
    expect(POINTER_OPS.has("hover")).toBe(true);
    expect(POINTER_OPS.has("drag")).toBe(true);
    expect(POINTER_OPS.has("fill")).toBe(false);
  });

  it("glide 等待与系统窗 theater sleep 对齐（≥320ms）", () => {
    expect(GLIDE_WAIT_MS).toBeGreaterThanOrEqual(320);
    expect(GLIDE_WAIT_MS).toBeLessThanOrEqual(500);
  });

  it("坐标取整为 DIP 整数（sendInputEvent）", () => {
    expect(roundPoint(10.6, 20.2)).toEqual({ x: 11, y: 20 });
  });

  it("hover 只发 mouseMove", () => {
    expect(hoverInputEvents(120.5, 40)).toEqual([{ type: "mouseMove", x: 121, y: 40 }]);
  });

  it("click 序列：move → down → up（调用方在 move 后等 glide）", () => {
    const evs = clickInputEvents(10.2, 20.8);
    expect(evs.map((e) => e.type)).toEqual(["mouseMove", "mouseDown", "mouseUp"]);
    expect(evs[0]).toEqual({ type: "mouseMove", x: 10, y: 21 });
    expect(evs[1]).toMatchObject({ type: "mouseDown", button: "left", clickCount: 1 });
    expect(evs[2]).toMatchObject({ type: "mouseUp", button: "left", clickCount: 1 });
  });

  it("drag 序列：起点 move/down → 终点 move → up", () => {
    const evs = dragInputEvents({ x: 1, y: 2 }, { x: 80, y: 90 });
    expect(evs.map((e) => e.type)).toEqual(["mouseMove", "mouseDown", "mouseMove", "mouseUp"]);
    expect(evs[2]).toMatchObject({ type: "mouseMove", x: 80, y: 90 });
  });

  it("pointerInputEventsForOp 按 op 分发；drag 缺 end 抛错", () => {
    expect(pointerInputEventsForOp("hover", { x: 1, y: 2 })).toHaveLength(1);
    expect(pointerInputEventsForOp("click", { x: 1, y: 2 })).toHaveLength(3);
    expect(
      pointerInputEventsForOp("drag", {
        x: 0,
        y: 0,
        start: { x: 1, y: 1 },
        end: { x: 2, y: 2 },
      }),
    ).toHaveLength(4);
    expect(() => pointerInputEventsForOp("drag", { x: 1, y: 1 })).toThrow(/end/);
  });

  it("抬起遮罩与显式假光标源码", () => {
    expect(buildTheaterCaptureSource(false)).toContain("__agentupTheaterSetCapture(false)");
    expect(buildTheaterPointerSource(12, 34, false)).toContain("__agentupTheaterPointer");
    expect(buildTheaterPointerSource(12, 34, false)).toContain("12");
    expect(buildTheaterPointerSource(12, 34, false)).toContain("34");
  });

  it("挡键盘时唤起 Take Control 晃动", () => {
    expect(buildTheaterNudgeSource()).toContain("__agentupTheaterNudgeTake");
  });
});
