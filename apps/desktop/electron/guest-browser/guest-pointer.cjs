/**
 * Guest Browser 真指针：Electron sendInputEvent（DIP≈CSS，与 getBoundingClientRect 同空间）
 * + 剧场遮罩抬起 + 假光标显式同步。对齐系统窗「先 move → 等 glide → press」。
 */

/** 与 theater-init .cursor.glide ~320ms、upstream-hub sleep(340) 对齐 */
const GLIDE_WAIT_MS = 340;

/** 走真指针的 act op（其余仍页内合成） */
const POINTER_OPS = new Set(["click", "hover", "drag"]);

/**
 * @param {boolean} on
 * @returns {string}
 */
function buildTheaterCaptureSource(on) {
  const flag = on ? "true" : "false";
  return `(() => {
    try {
      if (typeof window.__agentupTheaterSetCapture === "function") {
        window.__agentupTheaterSetCapture(${flag});
      }
    } catch (_) {}
    return true;
  })()`;
}

/**
 * 假光标挪到与即将派发的 Input 相同的视口坐标。
 * @param {number} x
 * @param {number} y
 * @param {boolean} [pulse]
 * @returns {string}
 */
function buildTheaterPointerSource(x, y, pulse = false) {
  const px = Number(x);
  const py = Number(y);
  const doPulse = pulse ? "true" : "false";
  return `(() => {
    try {
      if (typeof window.__agentupTheaterPointer === "function") {
        window.__agentupTheaterPointer(${JSON.stringify(px)}, ${JSON.stringify(py)}, ${doPulse});
      }
    } catch (_) {}
    return true;
  })()`;
}

/**
 * Guest 主进程挡键盘时页内 listener 收不到 keydown，经此唤起 Take Control 晃动。
 * @returns {string}
 */
function buildTheaterNudgeSource() {
  return `(() => {
    try {
      if (typeof window.__agentupTheaterNudgeTake === "function") {
        window.__agentupTheaterNudgeTake();
      }
    } catch (_) {}
    return true;
  })()`;
}

/**
 * @typedef {{ type: string, x: number, y: number, button?: string, clickCount?: number }} InputEvent
 */

/**
 * @param {number} x
 * @param {number} y
 * @returns {{ x: number, y: number }}
 */
function roundPoint(x, y) {
  return { x: Math.round(Number(x)), y: Math.round(Number(y)) };
}

/**
 * @param {number} x
 * @param {number} y
 * @returns {InputEvent[]}
 */
function hoverInputEvents(x, y) {
  const p = roundPoint(x, y);
  return [{ type: "mouseMove", x: p.x, y: p.y }];
}

/**
 * @param {number} x
 * @param {number} y
 * @returns {InputEvent[]}
 */
function clickInputEvents(x, y) {
  const p = roundPoint(x, y);
  return [
    { type: "mouseMove", x: p.x, y: p.y },
    { type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 },
    { type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 },
  ];
}

/**
 * @param {{ x: number, y: number }} start
 * @param {{ x: number, y: number }} end
 * @returns {InputEvent[]}
 */
function dragInputEvents(start, end) {
  const a = roundPoint(start.x, start.y);
  const b = roundPoint(end.x, end.y);
  return [
    { type: "mouseMove", x: a.x, y: a.y },
    { type: "mouseDown", x: a.x, y: a.y, button: "left", clickCount: 1 },
    { type: "mouseMove", x: b.x, y: b.y },
    { type: "mouseUp", x: b.x, y: b.y, button: "left", clickCount: 1 },
  ];
}

/**
 * @param {"click"|"hover"|"drag"} op
 * @param {{ x: number, y: number, start?: { x: number, y: number }, end?: { x: number, y: number } }} target
 * @returns {InputEvent[]}
 */
function pointerInputEventsForOp(op, target) {
  if (op === "hover") return hoverInputEvents(target.x, target.y);
  if (op === "click") return clickInputEvents(target.x, target.y);
  if (op === "drag") {
    const start = target.start || { x: target.x, y: target.y };
    const end = target.end;
    if (!end || typeof end.x !== "number" || typeof end.y !== "number") {
      throw new Error("drag requires end coordinates");
    }
    return dragInputEvents(start, end);
  }
  throw new Error(`unsupported pointer op: ${op}`);
}

module.exports = {
  GLIDE_WAIT_MS,
  POINTER_OPS,
  buildTheaterCaptureSource,
  buildTheaterPointerSource,
  buildTheaterNudgeSource,
  roundPoint,
  hoverInputEvents,
  clickInputEvents,
  dragInputEvents,
  pointerInputEventsForOp,
};
