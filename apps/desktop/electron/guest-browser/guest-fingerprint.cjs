/**
 * Guest 表面指纹（易改项）：去 Electron UA、对齐 Chrome Client Hints / Accept-Language、
 * 轻量 navigator 补丁。不承诺过强反爬；TLS/CDP 痕迹仍在。
 */

const DEFAULT_CHROME = "134.0.0.0";

/**
 * @param {string | undefined} chromeVersion process.versions.chrome
 */
function resolveChromeVersion(chromeVersion) {
  const raw = typeof chromeVersion === "string" ? chromeVersion.trim() : "";
  if (/^\d+(\.\d+){1,3}$/.test(raw)) return raw;
  return DEFAULT_CHROME;
}

/**
 * @param {string} chromeVersion
 */
function chromeMajor(chromeVersion) {
  const major = String(chromeVersion).split(".")[0];
  return /^\d+$/.test(major) ? major : "134";
}

/**
 * 零售 Chrome 风格 UA（不含 Electron / AgentUp）。
 * @param {{ platform?: NodeJS.Platform, chromeVersion?: string }} [opts]
 */
function resolveGuestChromeUserAgent(opts = {}) {
  const chrome = resolveChromeVersion(opts.chromeVersion);
  const platform = opts.platform || process.platform;
  if (platform === "darwin") {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  if (platform === "win32") {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

/**
 * @param {string | undefined} locale app.getLocale() / BCP47
 */
function resolveAcceptLanguage(locale) {
  const raw = typeof locale === "string" ? locale.trim().toLowerCase() : "";
  if (raw.startsWith("zh")) {
    return "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7";
  }
  if (raw.startsWith("ja")) {
    return "ja,en-US;q=0.9,en;q=0.8";
  }
  if (raw.startsWith("ko")) {
    return "ko,en-US;q=0.9,en;q=0.8";
  }
  return "en-US,en;q=0.9";
}

/**
 * @param {{ platform?: NodeJS.Platform, chromeVersion?: string }} [opts]
 */
function resolveSecChUa(opts = {}) {
  const major = chromeMajor(resolveChromeVersion(opts.chromeVersion));
  // 顺序贴近近期 Chrome：Not-A-Brand / Chromium / Google Chrome
  return `"Not:A-Brand";v="99", "Google Chrome";v="${major}", "Chromium";v="${major}"`;
}

/**
 * @param {NodeJS.Platform | undefined} platform
 */
function resolveSecChUaPlatform(platform) {
  const p = platform || process.platform;
  if (p === "darwin") return '"macOS"';
  if (p === "win32") return '"Windows"';
  return '"Linux"';
}

/**
 * 页内轻量补丁（与 UA / hints 对齐）；不做 canvas/WebGL 等重伪装。
 * @param {{ locale?: string, platform?: NodeJS.Platform }} [opts]
 */
function guestFingerprintInitSource(opts = {}) {
  const locale = typeof opts.locale === "string" ? opts.locale.trim() : "en-US";
  const languages =
    locale.toLowerCase().startsWith("zh")
      ? ["zh-CN", "zh", "en-US", "en"]
      : locale.toLowerCase().startsWith("ja")
        ? ["ja", "en-US", "en"]
        : ["en-US", "en"];
  const platform =
    opts.platform === "darwin"
      ? "MacIntel"
      : opts.platform === "win32"
        ? "Win32"
        : "Linux x86_64";
  return (
    `(function(){try{` +
    `if(window.__agentupGuestFingerprint)return;window.__agentupGuestFingerprint=1;` +
    `Object.defineProperty(Navigator.prototype,"webdriver",{get:function(){return undefined},configurable:true});` +
    `Object.defineProperty(navigator,"languages",{get:function(){return ${JSON.stringify(languages)}},configurable:true});` +
    `Object.defineProperty(navigator,"language",{get:function(){return ${JSON.stringify(languages[0])}},configurable:true});` +
    `Object.defineProperty(navigator,"platform",{get:function(){return ${JSON.stringify(platform)}},configurable:true});` +
    `}catch(e){}})();\n`
  );
}

/**
 * @param {import('electron').Session} electronSession
 * @param {{
 *   platform?: NodeJS.Platform,
 *   chromeVersion?: string,
 *   locale?: string,
 * }} [opts]
 */
function applyGuestSessionFingerprint(electronSession, opts = {}) {
  if (!electronSession) return { userAgent: "" };
  const userAgent = resolveGuestChromeUserAgent(opts);
  const acceptLanguage = resolveAcceptLanguage(opts.locale);
  const secChUa = resolveSecChUa(opts);
  const secChUaPlatform = resolveSecChUaPlatform(opts.platform);
  try {
    electronSession.setUserAgent(userAgent);
  } catch {
    // ignore
  }
  try {
    electronSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...(details.requestHeaders || {}) };
      headers["User-Agent"] = userAgent;
      headers["Accept-Language"] = acceptLanguage;
      headers["sec-ch-ua"] = secChUa;
      headers["sec-ch-ua-mobile"] = "?0";
      headers["sec-ch-ua-platform"] = secChUaPlatform;
      callback({ requestHeaders: headers });
    });
  } catch {
    // webRequest 不可用时仍保留 setUserAgent
  }
  return { userAgent, acceptLanguage, secChUa, secChUaPlatform };
}

module.exports = {
  DEFAULT_CHROME,
  resolveChromeVersion,
  chromeMajor,
  resolveGuestChromeUserAgent,
  resolveAcceptLanguage,
  resolveSecChUa,
  resolveSecChUaPlatform,
  guestFingerprintInitSource,
  applyGuestSessionFingerprint,
};
