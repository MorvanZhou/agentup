/**
 * 关光所有窗口后是否退出进程。
 * macOS：⌘W / 红灯走隐藏，窗口通常不会被关光；若仍关光则不退出，留在 Dock。
 * Windows / Linux：关光即退。
 *
 * @param {string} [platform]
 */
function shouldQuitWhenAllWindowsClosed(platform = process.platform) {
  return platform !== "darwin";
}

/**
 * 用户关窗是否改为 hide（保留渲染进程），而非 destroy。
 * macOS：⌘W / 红灯 → hide，再点 Dock 瞬间回来；⌘Q（isQuitting）才真关。
 * Windows / Linux：关窗即销毁。
 *
 * @param {string} [platform]
 * @param {boolean} [isQuitting]
 */
function shouldHideInsteadOfClose(platform = process.platform, isQuitting = false) {
  return platform === "darwin" && !isQuitting;
}

module.exports = { shouldHideInsteadOfClose, shouldQuitWhenAllWindowsClosed };
