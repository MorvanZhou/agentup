/**
 * AgentUp Browser Use 真窗剧场：呼吸边框 + 光晕指针 + 点击高亮 + Take Control。
 * 由 Playwright MCP --init-script **以及** Desktop Guest 宿主在 dom-ready 注入
 * （宿主 loadURL 不会走 PW init-script，故两端都要灌）。
 */
(function agentupBrowserTheater() {
  // 改指针/遮罩等设计时 bump：Guest 与系统窗都读同一 theater-init.js，旧页可热替换
  var THEATER_REV = "pointer-head-6";
  var HOST_ID = "agentup-browser-theater-host";
  if (window.__agentupTheaterRev === THEATER_REV) return;
  var previous = document.getElementById(HOST_ID);
  if (previous) previous.remove();
  window.__agentupTheaterRev = THEATER_REV;
  window.__agentupTheaterInstalled = true;

  var zh =
    typeof navigator !== "undefined" &&
    typeof navigator.language === "string" &&
    navigator.language.toLowerCase().indexOf("zh") === 0;
  var LABEL_TAKE = zh ? "接管控制" : "Take control";
  var LABEL_RESUME = zh ? "交还 Agent" : "Return to agent";

  var host = document.createElement("div");
  host.id = HOST_ID;
  host.setAttribute("data-agentup-theater", "1");
  // 盖在所有内容上：默认 Agent 模式抢事件，挡住用户点页面（避免与自动化竞态）；
  // Take 按钮仍 pointer-events:auto。Human 接管后 host 改为 none，点击穿透。
  host.style.cssText =
    "all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:auto;overflow:hidden;";

  var root = host.attachShadow({ mode: "open" });
  root.innerHTML =
    "<style>" +
    ":host{all:initial}" +
    "*{box-sizing:border-box}" +
    /* 视口呼吸边框：标识「本页正被 AgentUp 控制」 */
    ".frame{" +
    "position:fixed;inset:0;pointer-events:none;z-index:0;" +
    "border:2px solid rgba(255,106,0,.88);" +
    "border-radius:3px;" +
    "box-shadow:" +
    "inset 0 0 24px rgba(255,106,0,.22)," +
    "inset 0 0 48px rgba(255,106,0,.12)," +
    "0 0 16px rgba(255,106,0,.35)," +
    "0 0 36px rgba(255,106,0,.22);" +
    "animation:agentup-breathe 2.4s ease-in-out infinite;" +
    "opacity:.9}" +
    ".frame.paused{" +
    "animation:none;opacity:.35;" +
    "border-color:rgba(120,120,120,.55);" +
    "box-shadow:inset 0 0 12px rgba(0,0,0,.08)}" +
    "@keyframes agentup-breathe{" +
    "0%,100%{" +
    "opacity:.52;" +
    "border-color:rgba(255,106,0,.55);" +
    "box-shadow:inset 0 0 14px rgba(255,106,0,.14),inset 0 0 28px rgba(255,106,0,.08),0 0 10px rgba(255,106,0,.22),0 0 22px rgba(255,106,0,.12)" +
    "}" +
    "50%{" +
    "opacity:1;" +
    "border-color:rgba(255,106,0,.95);" +
    "box-shadow:inset 0 0 32px rgba(255,106,0,.32),inset 0 0 56px rgba(255,106,0,.16),0 0 22px rgba(255,106,0,.48),0 0 48px rgba(255,106,0,.28)" +
    "}}" +
    ".cursor{" +
    "position:absolute;width:28px;height:28px;left:0;top:0;" +
    "transform:translate(24px,24px);opacity:1;" +
    "will-change:transform,filter;" +
    "z-index:2;" +
    "animation:agentup-cursor-breathe 2.8s ease-in-out infinite}" +
    ".cursor.hidden{opacity:0 !important;pointer-events:none}" +
    ".cursor.glide{" +
    "transition:transform .32s cubic-bezier(.22,.61,.36,1)}" +
    /* 光晕贴尖端，弱一档，避免盖过箭头轮廓 */
    ".cursor .glow{" +
    "position:absolute;left:-6px;top:-6px;width:32px;height:32px;" +
    "border-radius:50%;" +
    "background:radial-gradient(circle at 30% 30%,rgba(255,106,0,.34) 0%,rgba(255,106,0,.12) 42%,rgba(255,106,0,0) 72%);" +
    "filter:blur(1.5px);" +
    "pointer-events:none}" +
    ".cursor svg{" +
    "position:relative;display:block;width:20px;height:20px;overflow:visible;" +
    "filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.45)) drop-shadow(0 0 5px rgba(255,106,0,.4))}" +
    "@keyframes agentup-cursor-breathe{" +
    "0%,100%{filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.4)) drop-shadow(0 0 3px rgba(255,106,0,.28))}" +
    "50%{filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.4)) drop-shadow(0 0 8px rgba(255,106,0,.55))}}" +
    ".cursor.pulse{" +
    "animation:agentup-click-pulse .4s ease-out}" +
    "@keyframes agentup-click-pulse{" +
    "0%{filter:drop-shadow(0 0 0 rgba(255,106,0,.7)) drop-shadow(0 0 6px rgba(255,106,0,.45))}" +
    "100%{filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.4)) drop-shadow(0 0 3px rgba(255,106,0,.28))}}" +
    ".hilite{" +
    "position:absolute;border:2px solid rgba(255,106,0,.95);border-radius:8px;" +
    "background:rgba(255,106,0,.1);" +
    "box-shadow:0 0 0 1px rgba(255,255,255,.55),0 0 14px rgba(255,106,0,.35);" +
    "opacity:0;transition:opacity .15s ease;pointer-events:none;z-index:1}" +
    ".hilite.visible{opacity:1}" +
    /* Codex 式中央接管钮：唯一可点层 */
    ".take{" +
    "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);" +
    "z-index:5;pointer-events:auto;" +
    "appearance:none;border:0;cursor:pointer;" +
    "padding:10px 18px;border-radius:999px;" +
    "font:600 13px/1.2 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;" +
    "color:#fff;background:rgba(28,28,30,.88);" +
    "box-shadow:0 8px 28px rgba(0,0,0,.28),0 0 0 1px rgba(255,255,255,.12);" +
    "backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);" +
    "transition:transform .15s ease,background .15s ease,opacity .2s ease;" +
    "opacity:.92}" +
    ".take:hover{background:rgba(255,106,0,.95);transform:translate(-50%,-50%) scale(1.03);opacity:1}" +
    ".take:active{transform:translate(-50%,-50%) scale(.98)}" +
    ".take.human{background:rgba(255,106,0,.92)}" +
    /* 用户点遮罩（无效点击）→ 晃动接管钮引起注意 */
    ".take.nudge{" +
    "animation:agentup-take-nudge .48s cubic-bezier(.36,.07,.19,.97);" +
    "background:rgba(255,106,0,.95);opacity:1}" +
    "@keyframes agentup-take-nudge{" +
    "0%,100%{transform:translate(-50%,-50%)}" +
    "12%{transform:translate(calc(-50% - 9px),-50%) rotate(-1.5deg)}" +
    "24%{transform:translate(calc(-50% + 9px),-50%) rotate(1.5deg)}" +
    "36%{transform:translate(calc(-50% - 7px),-50%) rotate(-1deg)}" +
    "48%{transform:translate(calc(-50% + 7px),-50%) rotate(1deg)}" +
    "60%{transform:translate(calc(-50% - 4px),-50%)}" +
    "72%{transform:translate(calc(-50% + 4px),-50%)}" +
    "84%{transform:translate(-50%,-50%) scale(1.04)}" +
    "}" +
    "</style>" +
    '<div class="frame" part="frame" aria-hidden="true"></div>' +
    '<div class="hilite" part="hilite"></div>' +
    '<div class="cursor" part="cursor" aria-hidden="true">' +
    '<div class="glow" aria-hidden="true"></div>' +
    /* 尖头箭头（无柄）：深色衬底 + 白芯橙边，深浅页都清晰 */
    '<svg viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M1 1 L1 15.2 L6.4 11.2 L14.6 10.4 Z" fill="none" ' +
    'stroke="rgba(0,0,0,.55)" stroke-width="3.1" stroke-linejoin="round"/>' +
    '<path d="M1 1 L1 15.2 L6.4 11.2 L14.6 10.4 Z" ' +
    'fill="#fff" stroke="#ff6a00" stroke-width="1.35" stroke-linejoin="round"/>' +
    "</svg></div>" +
    '<button type="button" class="take" part="take-control"></button>';

  var cursor = root.querySelector(".cursor");
  var hilite = root.querySelector(".hilite");
  var frame = root.querySelector(".frame");
  var takeBtn = root.querySelector(".take");
  var hiliteTimer = 0;
  var glideTimer = 0;
  var nudgeTimer = 0;
  var lastX = 24;
  var lastY = 24;
  var GLIDE_MIN_PX = 48;
  var humanControl = false;
  // true=遮罩抢用户输入；系统浏览器跑 PW 真鼠标前会短暂抬起
  var captureInput = true;
  var controlOrigin = "";
  try {
    if (typeof window.__agentupTheaterControlOrigin === "string") {
      controlOrigin = window.__agentupTheaterControlOrigin.trim();
    }
  } catch (_) {}

  function mount() {
    var parent = document.documentElement || document.body;
    if (!parent) return;
    if (!host.isConnected) parent.appendChild(host);
  }

  function syncCaptureStyle() {
    // Human：穿透；Agent+capture：挡用户；Agent 动作中抬起：让 PW/CDP 点到页面
    if (humanControl) {
      host.style.pointerEvents = "none";
      return;
    }
    host.style.pointerEvents = captureInput ? "auto" : "none";
  }

  function announce(human) {
    // Guest：Desktop 听 console 落盘；系统窗：无 console 桥，改 POST 控制面（同源文件）
    try {
      console.log("[agentup-theater] human-control=" + (human ? "1" : "0"));
    } catch (_) {}
    try {
      window.__agentupHumanControl = human;
    } catch (_) {}
    if (!controlOrigin) return;
    try {
      fetch(controlOrigin + "/human-control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ humanControl: Boolean(human) }),
        mode: "cors",
        keepalive: true,
      }).catch(function () {});
    } catch (_) {}
  }

  function applyHumanControl(next) {
    humanControl = Boolean(next);
    takeBtn.textContent = humanControl ? LABEL_RESUME : LABEL_TAKE;
    takeBtn.classList.toggle("human", humanControl);
    frame.classList.toggle("paused", humanControl);
    cursor.classList.toggle("hidden", humanControl);
    if (humanControl) captureInput = false;
    else captureInput = true;
    syncCaptureStyle();
    announce(humanControl);
  }

  /** 系统浏览器：theater 在 PW 动作前后抬起/恢复遮罩，避免挡真鼠标 */
  try {
    window.__agentupTheaterSetCapture = function (on) {
      if (humanControl) {
        captureInput = false;
        syncCaptureStyle();
        return;
      }
      captureInput = Boolean(on);
      syncCaptureStyle();
    };
  } catch (_) {}

  /** Guest 宿主：用与 Input 相同的 CSS 坐标显式挪假光标（不依赖 CDP 是否冒泡 DOM mousemove） */
  try {
    window.__agentupTheaterPointer = function (x, y, doPulse) {
      showCursor(Number(x) || 0, Number(y) || 0);
      if (doPulse) pulse();
    };
  } catch (_) {}

  takeBtn.textContent = LABEL_TAKE;
  takeBtn.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    applyHumanControl(!humanControl);
  });

  /** 未接管时用户任何 input（点/滚/键）→ 晃动 Take Control */
  function nudgeTake() {
    if (humanControl) return;
    takeBtn.classList.remove("nudge");
    void takeBtn.offsetWidth;
    takeBtn.classList.add("nudge");
    if (nudgeTimer) clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(function () {
      takeBtn.classList.remove("nudge");
      nudgeTimer = 0;
    }, 520);
  }

  try {
    window.__agentupTheaterNudgeTake = nudgeTake;
  } catch (_) {}

  function isTakePath(e) {
    try {
      var path = typeof e.composedPath === "function" ? e.composedPath() : [];
      for (var i = 0; i < path.length; i++) {
        if (path[i] === takeBtn) return true;
      }
    } catch (_) {}
    return e.target === takeBtn;
  }

  /** 事件来自剧场遮罩/按钮（用户指针），不是页内自动化合成事件 */
  function isTheaterPointerEvent(e) {
    try {
      var path = typeof e.composedPath === "function" ? e.composedPath() : [];
      for (var i = 0; i < path.length; i++) {
        if (path[i] === host) return true;
      }
    } catch (_) {}
    var t = e.target;
    if (t === host) return true;
    try {
      if (t && t.id === HOST_ID) return true;
      if (t && typeof t.getRootNode === "function" && t.getRootNode() === root) return true;
    } catch (_) {}
    return false;
  }

  function showCursor(x, y) {
    if (humanControl) return;
    mount();
    var dx = x - lastX;
    var dy = y - lastY;
    var dist = Math.sqrt(dx * dx + dy * dy);
    lastX = x;
    lastY = y;
    if (dist >= GLIDE_MIN_PX) {
      // 大位移：开 CSS glide；定时摘类（勿在同坐标的后续 mousedown/click 上提前摘掉）
      cursor.classList.add("glide");
      if (glideTimer) clearTimeout(glideTimer);
      glideTimer = setTimeout(function () {
        cursor.classList.remove("glide");
        glideTimer = 0;
      }, 360);
    } else if (dist > 0) {
      // 小位移：瞬移并清 glide
      cursor.classList.remove("glide");
      if (glideTimer) {
        clearTimeout(glideTimer);
        glideTimer = 0;
      }
    }
    // dist===0（同点 mousedown 后再 click）：保持进行中的 glide，避免掐动画
    cursor.style.transform = "translate(" + x + "px," + y + "px)";
  }

  function pulse() {
    if (humanControl) return;
    cursor.classList.remove("pulse");
    void cursor.offsetWidth;
    cursor.classList.add("pulse");
  }

  function highlightTarget(el) {
    if (humanControl) return;
    if (!el || el === document.documentElement || el === document.body) {
      hilite.classList.remove("visible");
      return;
    }
    try {
      var rect = el.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) {
        hilite.classList.remove("visible");
        return;
      }
      mount();
      hilite.style.left = rect.left - 3 + "px";
      hilite.style.top = rect.top - 3 + "px";
      hilite.style.width = rect.width + 6 + "px";
      hilite.style.height = rect.height + 6 + "px";
      hilite.classList.add("visible");
      if (hiliteTimer) clearTimeout(hiliteTimer);
      hiliteTimer = setTimeout(function () {
        hilite.classList.remove("visible");
      }, 900);
    } catch (_) {
      hilite.classList.remove("visible");
    }
  }

  function onMove(e) {
    // 未接管：假鼠标跟 Agent 页内事件 / __agentupTheaterPointer，不跟用户在遮罩上的移动
    if (isTheaterPointerEvent(e)) return;
    showCursor(e.clientX, e.clientY);
  }

  function onDown(e) {
    if (isTheaterPointerEvent(e)) return;
    showCursor(e.clientX, e.clientY);
    pulse();
    highlightTarget(e.target);
  }

  // 遮罩上的无效交互（Agent 模式）：点 / 滚轮 → 晃动接管钮
  host.addEventListener(
    "pointerdown",
    function (e) {
      if (humanControl || !captureInput) return;
      if (isTakePath(e)) return;
      nudgeTake();
    },
    true,
  );
  host.addEventListener(
    "wheel",
    function (e) {
      if (humanControl || !captureInput) return;
      if (isTakePath(e)) return;
      e.preventDefault();
      e.stopPropagation();
      nudgeTake();
    },
    { capture: true, passive: false },
  );

  // 系统窗无 Electron before-input：未接管挡键盘并晃动；Guest 另由主进程 before-input + __agentupTheaterNudgeTake
  document.addEventListener(
    "keydown",
    function (e) {
      if (humanControl || !captureInput) return;
      e.preventDefault();
      e.stopPropagation();
      nudgeTake();
    },
    true,
  );

  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("click", onDown, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
  showCursor(lastX, lastY);
  announce(false);
})();
