/**
 * Guest 页内无障碍树 + ref 戳记 / 按 ref 操作。
 * 经 webContents.executeJavaScript 跑；不依赖 Playwright MCP（宿主导航后 PW snapshot 易空或卡死）。
 * click/hover/drag 只回中心坐标（pointer:true），由宿主 guest-pointer CDP Input 真点；
 * type/fill/select/press/fill_form 仍在此合成。
 */

/** 采集可交互树并戳 data-agentup-ref=eN，返回 MCP 风格 Page state 文本。 */
const CAPTURE_AX_SOURCE = `(() => {
  const ATTR = "data-agentup-ref";
  document.querySelectorAll("[" + ATTR + "]").forEach((el) => el.removeAttribute(ATTR));
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "META", "LINK", "TEMPLATE"]);
  let next = 0;
  const lines = [];

  function roleOf(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "A") return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      if (t === "submit" || t === "button" || t === "reset") return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "search") return "searchbox";
      return "textbox";
    }
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "H1") return "heading";
    if (tag === "H2") return "heading";
    if (tag === "H3") return "heading";
    if (tag === "H4") return "heading";
    if (tag === "H5") return "heading";
    if (tag === "H6") return "heading";
    if (tag === "IMG") return "img";
    if (tag === "NAV") return "navigation";
    if (tag === "MAIN") return "main";
    if (tag === "HEADER") return "banner";
    if (tag === "FOOTER") return "contentinfo";
    if (tag === "LI") return "listitem";
    if (tag === "UL" || tag === "OL") return "list";
    return "generic";
  }

  function nameOf(el) {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim().slice(0, 120);
    if (el.tagName === "IMG") {
      const alt = el.getAttribute("alt");
      if (alt && alt.trim()) return alt.trim().slice(0, 120);
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      const ph = el.getAttribute("placeholder");
      if (ph && ph.trim()) return ph.trim().slice(0, 120);
      const val = typeof el.value === "string" ? el.value.trim() : "";
      if (val) return val.slice(0, 80);
    }
    const labelled = el.getAttribute("aria-labelledby");
    if (labelled) {
      const bits = labelled.split(/\\s+/).map((id) => {
        const n = document.getElementById(id);
        return n ? (n.innerText || n.textContent || "").trim() : "";
      }).filter(Boolean);
      if (bits.length) return bits.join(" ").slice(0, 120);
    }
    const text = (el.innerText || "").replace(/\\s+/g, " ").trim();
    if (text) return text.slice(0, 120);
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim().slice(0, 120);
    // 图标关闭钮常无障碍名：靠 class/id 标成「关闭」，避免 Agent 猜错邻近无名 button
    const role = roleOf(el);
    if (role === "button" || role === "link" || el.tagName === "BUTTON" || el.tagName === "A") {
      const hint =
        ((el.className && String(el.className)) || "") +
        " " +
        (el.id || "") +
        " " +
        (el.getAttribute("data-testid") || "");
      if (/close|dismiss|关闭|icon-close|btn-close|login-close/i.test(hint)) return "关闭";
    }
    return "";
  }

  function isVisible(el) {
    if (!(el instanceof Element)) return false;
    // Guest WebContentsView 未 setBounds / visible=false 时整页 rect 常为 0；
    // 仍须出树给 Agent（与 PW AX 一致），故不按几何尺寸过滤，只看 CSS / aria 隐藏。
    if (el.closest("[hidden], [aria-hidden=true], [inert]")) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (style.opacity === "0") return false;
    return true;
  }

  function interesting(el) {
    if (!isVisible(el)) return false;
    if (SKIP.has(el.tagName)) return false;
    if (el.closest("#agentup-browser-theater-host")) return false;
    const role = roleOf(el);
    if (["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "menuitem", "tab", "switch"].includes(role)) {
      return true;
    }
    if (el.tagName === "A" || el.tagName === "BUTTON" || el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") {
      return true;
    }
    if (el.isContentEditable) return true;
    if (el.onclick || el.getAttribute("tabindex")) return true;
    if (/^H[1-6]$/.test(el.tagName)) return true;
    // 新版 example.com 等只有大段 <p>：仍给出可读节点，避免「有页却空树」
    if (el.tagName === "P" || el.tagName === "LABEL" || el.tagName === "SUMMARY") {
      const t = (el.innerText || "").replace(/\\s+/g, " ").trim();
      if (t.length >= 24) return true;
    }
    return false;
  }

  function walk(el, depth) {
    if (!(el instanceof Element) || depth > 14) return;
    if (SKIP.has(el.tagName)) return;
    if (el.id === "agentup-browser-theater-host") return;

    const kids = Array.from(el.children || []);
    const show = interesting(el);
    if (show) {
      const ref = "e" + (++next);
      el.setAttribute(ATTR, ref);
      const role = roleOf(el);
      const name = nameOf(el);
      const indent = "  ".repeat(Math.min(depth, 8));
      const namePart = name ? " " + JSON.stringify(name) : "";
      let extra = "";
      if (/^H[1-6]$/.test(el.tagName)) extra = " [level=" + el.tagName.slice(1) + "]";
      lines.push(indent + "- " + role + namePart + " [ref=" + ref + "]" + extra);
      for (const kid of kids) walk(kid, depth + 1);
      return;
    }
    for (const kid of kids) walk(kid, depth);
  }

  if (document.body) walk(document.body, 0);

  const yaml = lines.length ? lines.join("\\n") : "";
  return {
    url: location.href,
    title: document.title || "",
    yaml,
    refCount: next,
    ready: next > 0 || ((document.body && (document.body.innerText || "").trim().length) > 40),
  };
})()`;

/**
 * @param {{
 *   op: string,
 *   ref?: string,
 *   endRef?: string,
 *   text?: string,
 *   submit?: boolean,
 *   values?: string[],
 *   fields?: Array<{ ref?: string, type?: string, value?: string }>,
 *   key?: string,
 * }} input
 */
function buildActSource(input) {
  const op = JSON.stringify(String(input.op || ""));
  const ref = JSON.stringify(typeof input.ref === "string" ? input.ref : "");
  const endRef = JSON.stringify(typeof input.endRef === "string" ? input.endRef : "");
  const text = JSON.stringify(typeof input.text === "string" ? input.text : "");
  const submit = input.submit ? "true" : "false";
  const values = JSON.stringify(Array.isArray(input.values) ? input.values.map(String) : []);
  const fields = JSON.stringify(Array.isArray(input.fields) ? input.fields : []);
  const key = JSON.stringify(typeof input.key === "string" ? input.key : "");
  // 与 CAPTURE 同一次 executeJavaScript：先同步重戳再点，避免两次调用之间 SPA 清掉 ref
  return `(() => {
    try {
      const op = ${op};
      const ref = ${ref};
      const endRef = ${endRef};
      const text = ${text};
      const submit = ${submit};
      const values = ${values};
      const fields = ${fields};
      const key = ${key};
      const ATTR = "data-agentup-ref";
      function restamp() {
        document.querySelectorAll("[" + ATTR + "]").forEach((n) => n.removeAttribute(ATTR));
        const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "META", "LINK", "TEMPLATE"]);
        let next = 0;
        function roleOf(el) {
          const explicit = el.getAttribute("role");
          if (explicit) return explicit;
          const tag = el.tagName;
          if (tag === "A") return "link";
          if (tag === "BUTTON") return "button";
          if (tag === "INPUT") {
            const t = (el.type || "text").toLowerCase();
            if (t === "submit" || t === "button" || t === "reset") return "button";
            if (t === "checkbox") return "checkbox";
            if (t === "radio") return "radio";
            if (t === "search") return "searchbox";
            return "textbox";
          }
          if (tag === "SELECT") return "combobox";
          if (tag === "TEXTAREA") return "textbox";
          if (/^H[1-6]$/.test(tag)) return "heading";
          return "generic";
        }
        function isVisible(el) {
          if (!(el instanceof Element)) return false;
          if (el.closest("[hidden], [aria-hidden=true], [inert]")) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
          return true;
        }
        function interesting(el) {
          if (!isVisible(el) || SKIP.has(el.tagName)) return false;
          if (el.closest("#agentup-browser-theater-host")) return false;
          const role = roleOf(el);
          if (["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "menuitem", "tab", "switch"].includes(role)) return true;
          if (el.tagName === "A" || el.tagName === "BUTTON" || el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") return true;
          if (el.isContentEditable || el.onclick || el.getAttribute("tabindex")) return true;
          if (/^H[1-6]$/.test(el.tagName)) return true;
          if (el.tagName === "P" || el.tagName === "LABEL" || el.tagName === "SUMMARY") {
            const t = (el.innerText || "").replace(/\\s+/g, " ").trim();
            if (t.length >= 24) return true;
          }
          return false;
        }
        function walk(el, depth) {
          if (!(el instanceof Element) || depth > 14) return;
          if (SKIP.has(el.tagName) || el.id === "agentup-browser-theater-host") return;
          const kids = Array.from(el.children || []);
          if (interesting(el)) {
            el.setAttribute(ATTR, "e" + (++next));
            for (const kid of kids) walk(kid, depth + 1);
            return;
          }
          for (const kid of kids) walk(kid, depth);
        }
        if (document.body) walk(document.body, 0);
        return next;
      }
      function findRef(target) {
        if (!target) return null;
        return Array.prototype.find.call(
          document.querySelectorAll("[" + ATTR + "]"),
          (node) => node.getAttribute(ATTR) === target,
        ) || null;
      }
      function resolveRef(target) {
        let el = findRef(target);
        if (!el) {
          restamp();
          el = findRef(target);
        }
        return el;
      }
      function isFixedLike(el) {
        let n = el;
        while (n && n.nodeType === 1) {
          try {
            const p = window.getComputedStyle(n).position;
            if (p === "fixed" || p === "sticky") return true;
          } catch (e) {}
          n = n.parentElement;
        }
        return false;
      }
      function center(el) {
        // fixed/sticky 弹层上的关闭钮：勿 scrollIntoView，否则会滚背后内容，假光标看起来「飞到别处」
        if (!isFixedLike(el)) {
          try { el.scrollIntoView({ block: "center", inline: "nearest" }); } catch (e) {}
        }
        const rect = el.getBoundingClientRect();
        let x = rect.left + (rect.width > 0 ? rect.width / 2 : 1);
        let y = rect.top + (rect.height > 0 ? rect.height / 2 : 1);
        const vw = window.innerWidth || document.documentElement.clientWidth || 0;
        const vh = window.innerHeight || document.documentElement.clientHeight || 0;
        if (vw > 0) x = Math.min(Math.max(x, 1), vw - 1);
        if (vh > 0) y = Math.min(Math.max(y, 1), vh - 1);
        return { x, y };
      }
      function fireAt(el, type, opts) {
        const c = center(el);
        el.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, view: window, ...opts,
        }));
      }
      function setValue(el, next, replace) {
        el.focus();
        if ("value" in el) {
          const proto = el.tagName === "TEXTAREA"
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, "value");
          const setter = desc && desc.set;
          if (replace && setter) setter.call(el, "");
          if (setter) setter.call(el, (replace ? "" : (el.value || "")) + next);
          else el.value = replace ? next : ((el.value || "") + next);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (el.isContentEditable) {
          if (replace) el.textContent = next;
          else el.textContent = (el.textContent || "") + next;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      function selectValues(el, vals) {
        if (el.tagName !== "SELECT") {
          // 非原生 select：尝试点开后按文案点 option（弱）
          setValue(el, vals[0] || "", true);
          return;
        }
        const multi = el.multiple;
        if (!multi) {
          for (const opt of Array.from(el.options)) opt.selected = false;
        }
        for (const v of vals) {
          const match = Array.from(el.options).find(
            (o) => o.value === v || (o.textContent || "").trim() === v || (o.label || "") === v,
          );
          if (match) match.selected = true;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }

      if (op === "press") {
        const target = document.activeElement || document.body;
        if (target && typeof target.focus === "function") target.focus();
        const opts = { key: key, code: key.length === 1 ? "Key" + key.toUpperCase() : key, bubbles: true, cancelable: true };
        target.dispatchEvent(new KeyboardEvent("keydown", opts));
        target.dispatchEvent(new KeyboardEvent("keypress", opts));
        target.dispatchEvent(new KeyboardEvent("keyup", opts));
        if (key === "Enter" || key === "Return") {
          const form = target.form || (target.closest && target.closest("form"));
          if (form && form.requestSubmit) form.requestSubmit();
        }
        return { ok: true, op, key, url: location.href };
      }

      if (op === "fill_form") {
        restamp();
        for (const field of fields) {
          const fref = field && field.ref;
          const el = resolveRef(fref);
          if (!el) return { ok: false, error: "ref not found: " + fref };
          const ftype = field.type || "textbox";
          const fval = field.value == null ? "" : String(field.value);
          if (ftype === "checkbox" || ftype === "radio") {
            const on = fval === "true" || fval === "1";
            if ("checked" in el) {
              el.checked = on;
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            } else if (on) fireAt(el, "click", { button: 0 });
          } else if (ftype === "combobox") {
            selectValues(el, [fval]);
          } else {
            setValue(el, fval, true);
          }
        }
        return { ok: true, op, count: fields.length, url: location.href };
      }

      // click/hover/drag：只解析中心坐标，由宿主 CDP Input 真指针完成（对齐系统窗）
      if (op === "drag") {
        const start = resolveRef(ref);
        const end = resolveRef(endRef);
        if (!start) return { ok: false, error: "ref not found: " + ref };
        if (!end) return { ok: false, error: "endRef not found: " + endRef };
        const a = center(start);
        const b = center(end);
        return {
          ok: true,
          op,
          ref,
          endRef,
          pointer: true,
          x: a.x,
          y: a.y,
          start: a,
          end: b,
          url: location.href,
        };
      }

      const el = resolveRef(ref);
      if (!el && op !== "press") {
        const stamped = document.querySelectorAll("[" + ATTR + "]").length;
        const sample = document.body
          ? (document.body.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 80)
          : "";
        return {
          ok: false,
          error: "ref not found: " + ref + " (stamped=" + stamped + ", href=" + location.href + ", sample=" + sample + ")",
        };
      }
      if (op === "hover" || op === "click") {
        const c = center(el);
        return {
          ok: true,
          op,
          ref,
          pointer: true,
          x: c.x,
          y: c.y,
          url: location.href,
        };
      }
      if (op === "type" || op === "fill") {
        setValue(el, text, op === "fill");
        if (submit) {
          const form = el.form || el.closest("form");
          if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
          else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        }
        return { ok: true, op, ref, url: location.href };
      }
      if (op === "select") {
        selectValues(el, values.length ? values : (text ? [text] : []));
        return { ok: true, op, ref, values, url: location.href };
      }
      return { ok: false, error: "unsupported op: " + op };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  })()`;
}

/**
 * Playwright MCP browser_evaluate：function 为 `() => …` 或 `(element) => …`。
 * @param {{ function?: string, ref?: string }} input
 */
function buildEvaluateSource(input) {
  const fnSrc = JSON.stringify(typeof input.function === "string" ? input.function : "");
  const ref = JSON.stringify(typeof input.ref === "string" ? input.ref : "");
  return `(async () => {
    try {
      const fnSrc = ${fnSrc};
      const ref = ${ref};
      if (!fnSrc.trim()) return { ok: false, error: "function required" };
      let fn;
      try {
        fn = (0, eval)("(" + fnSrc + ")");
      } catch (e) {
        return { ok: false, error: "invalid function: " + (e && e.message ? e.message : String(e)) };
      }
      if (typeof fn !== "function") return { ok: false, error: "function must be a function expression" };

      const ATTR = "data-agentup-ref";
      function findRef(target) {
        return Array.prototype.find.call(
          document.querySelectorAll("[" + ATTR + "]"),
          (node) => node.getAttribute(ATTR) === target,
        ) || null;
      }
      function restamp() {
        document.querySelectorAll("[" + ATTR + "]").forEach((n) => n.removeAttribute(ATTR));
        const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "META", "LINK", "TEMPLATE"]);
        let next = 0;
        function interesting(el) {
          if (!(el instanceof Element)) return false;
          if (el.closest("[hidden], [aria-hidden=true], [inert], #agentup-browser-theater-host")) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
          if (SKIP.has(el.tagName)) return false;
          const tag = el.tagName;
          if (tag === "A" || tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return true;
          if (el.getAttribute("role") || el.isContentEditable || el.onclick || el.getAttribute("tabindex")) return true;
          if (/^H[1-6]$/.test(tag)) return true;
          if (tag === "P" || tag === "LABEL" || tag === "SUMMARY") {
            const t = (el.innerText || "").replace(/\\s+/g, " ").trim();
            if (t.length >= 24) return true;
          }
          return false;
        }
        function walk(el, depth) {
          if (!(el instanceof Element) || depth > 14) return;
          if (SKIP.has(el.tagName) || el.id === "agentup-browser-theater-host") return;
          const kids = Array.from(el.children || []);
          if (interesting(el)) {
            el.setAttribute(ATTR, "e" + (++next));
            for (const kid of kids) walk(kid, depth + 1);
            return;
          }
          for (const kid of kids) walk(kid, depth);
        }
        if (document.body) walk(document.body, 0);
      }

      let el = null;
      if (ref) {
        el = findRef(ref);
        if (!el) {
          restamp();
          el = findRef(ref);
        }
        if (!el) return { ok: false, error: "ref not found: " + ref };
      }

      const raw = await Promise.resolve(ref ? fn(el) : fn());
      let result;
      let resultText;
      try {
        result = JSON.parse(JSON.stringify(raw));
        resultText =
          typeof result === "string" ? result : JSON.stringify(result, null, 2);
      } catch (e) {
        resultText = String(raw);
        result = resultText;
      }
      return { ok: true, result, resultText, url: location.href, title: document.title || "" };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  })()`;
}

module.exports = {
  CAPTURE_AX_SOURCE,
  buildActSource,
  buildEvaluateSource,
};
