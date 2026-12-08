#!/bin/sh
# 构建未签名的 Windows x64 NSIS 安装包：sh sh/build-win.sh [--prod|--dev]
# 默认 --prod（打进正式控制面 / 登录门面）；--dev 打进本机 URL
# 须在 Windows 本机或 windows runner 上执行（不要交叉编译）
#
# runtime 依赖打包注意（见 apps/desktop/electron/pack/pack-runtime-modules.cjs）：
#   win 必须 follow=true（否则 Windows tar 解压 symlink 会大面积失败）；
#   勿把松散 node_modules 打进 NSIS（逐文件解压极慢）——只打 node_modules.tgz
set -eu
cd "$(dirname "$0")/.."

# shellcheck disable=SC1091
. sh/lib/desktop-env.sh

status=0
desktop_env_parse prod "$@" || status=$?
if [ "$status" -eq 2 ]; then
  desktop_env_usage "build-win.sh" "prod"
  exit 0
fi
if [ "$status" -ne 0 ]; then
  desktop_env_usage "build-win.sh" "prod" >&2
  exit 1
fi
desktop_env_apply
desktop_env_write_pack_target
trap desktop_env_clear_pack_target EXIT INT TERM

runtime_deploy="apps/desktop/build/runtime"
out_dir="dist/win"

# Windows：Git Bash `rm -rf` 对长路径 / 被占用目录常删不干净，
# 随后 pnpm deploy 把 staging rename 到 runtime 会 Access is denied (os error 5)。
win_force_rm() {
  target="$1"
  [ -e "$target" ] || [ -L "$target" ] || return 0
  if command -v powershell.exe >/dev/null 2>&1; then
    win_path="$target"
    if command -v cygpath >/dev/null 2>&1; then
      win_path="$(cygpath -w "$target")"
    else
      win_path="$(printf '%s' "$target" | sed -e 's#^/\([a-zA-Z]\)/#\1:\\#' -e 's#/#\\#g')"
    fi
    win_ps="$(printf '%s' "$win_path" | sed "s/'/''/g")"
    powershell.exe -NoProfile -Command \
      "if (Test-Path -LiteralPath '$win_ps') { Remove-Item -LiteralPath '$win_ps' -Recurse -Force -ErrorAction SilentlyContinue }" \
      >/dev/null 2>&1 || true
  fi
  rm -rf "$target" 2>/dev/null || true
  if [ -e "$target" ] || [ -L "$target" ]; then
    aside="${target}.__agentup_rm_$$"
    mv "$target" "$aside" 2>/dev/null || true
    if command -v powershell.exe >/dev/null 2>&1 && { [ -e "$aside" ] || [ -L "$aside" ]; }; then
      aside_win="$aside"
      if command -v cygpath >/dev/null 2>&1; then
        aside_win="$(cygpath -w "$aside")"
      fi
      aside_ps="$(printf '%s' "$aside_win" | sed "s/'/''/g")"
      powershell.exe -NoProfile -Command \
        "if (Test-Path -LiteralPath '$aside_ps') { Remove-Item -LiteralPath '$aside_ps' -Recurse -Force -ErrorAction SilentlyContinue }" \
        >/dev/null 2>&1 || true
    fi
    rm -rf "$aside" 2>/dev/null || true
  fi
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "无法清理 ${target}（Windows 文件锁/权限）。关掉占用该目录的进程后重试。" >&2
    exit 1
  fi
}

echo "→ 构建 runtime"
pnpm --filter @agentup/runtime build

echo "→ 导出 runtime 生产依赖到 ${runtime_deploy}"
mkdir -p apps/desktop/build
# 清目标目录 + pnpm/pacquet 残留 staging，避免 rename Access denied
win_force_rm "${runtime_deploy}"
for stage in apps/desktop/build/runtime_pacquet-stage_* apps/desktop/build/runtime.__agentup_rm_*; do
  [ -e "$stage" ] || continue
  win_force_rm "$stage"
done
pnpm --filter @agentup/runtime deploy --prod "${runtime_deploy}"

echo "→ 裁剪 runtime node_modules（文档 / sourcemap / @types 等）"
node apps/desktop/electron/pack/prune-runtime-modules.cjs "${runtime_deploy}/node_modules"

echo "→ 构建 desktop 界面"
pnpm --filter @agentup/desktop build

echo "→ 准备打包用 npm（afterPack 注入，无系统 Node 也能接入 SDK）"
node apps/desktop/electron/pack/prepare-bundled-npm.cjs

echo "→ 准备预置 local Agent 模板（extraResources → preset-agents）"
node apps/desktop/electron/pack/prepare-preset-agents.cjs

echo "→ electron-builder（win x64 NSIS，未签名）"
pnpm --filter @agentup/desktop pack:win

echo
echo "完成。产物目录：${out_dir}/（桌面环境=${AGENTUP_DESKTOP_ENV}）"
ls -la "${out_dir}" || true
echo
echo "运行日志（Windows）："
echo "  %APPDATA%\\\\AgentUp\\\\logs\\\\main.log"
echo "  %APPDATA%\\\\AgentUp\\\\logs\\\\runtime.log"
