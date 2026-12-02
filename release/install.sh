#!/usr/bin/env bash
# 安装 bot-mothership 的 DSH 插件（离线安装包里的脚本，不用连 GitHub）。
# Install the bot-mothership DSH plugins from this folder (no GitHub needed).
#
#   ./install.sh <profile> [--admin]
#     <profile>  你的 DSH profile 名，例如 web / team   (your DSH profile, e.g. web)
#     --admin    同时装「母舰管理面板」插件（给管理员）  (also install the admin-panel plugin)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${1:-}"
ADMIN=false
[ "${2:-}" = "--admin" ] && ADMIN=true
if [ -z "$PROFILE" ] || [ "$PROFILE" = "-h" ] || [ "$PROFILE" = "--help" ]; then
  sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 2
fi

command -v dsh >/dev/null 2>&1 || { echo "找不到 dsh 命令：先安装 DSH（见 INSTALL.md）。 / dsh not found: install DSH first." >&2; exit 1; }

# 1) 校验文件没有损坏 / verify the files
if command -v shasum >/dev/null 2>&1; then
  (cd "$HERE" && shasum -a 256 -c SHA256SUMS) || { echo "校验失败：文件可能损坏或被改过，请重新下载。 / checksum mismatch: download again." >&2; exit 1; }
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "$HERE" && sha256sum -c SHA256SUMS) || { echo "校验失败 / checksum mismatch" >&2; exit 1; }
else
  echo "提示：没有 shasum / sha256sum，跳过校验。 / no checksum tool, skipping verification." >&2
fi

# 2) 把安装包放到一个固定位置：profile 里记的是这个路径，解压目录以后删了也不影响
#    Keep the packages in a stable place: the profile records this path, so deleting this folder later is fine.
DEST="${DSH_HOME:-$HOME/.dsh}/plugin-packages"
mkdir -p "$DEST"
install_one() {
  local file="$1"
  cp "$HERE/$file" "$DEST/$file"
  echo "→ 安装 / installing $file"
  dsh plugin --profile "$PROFILE" add "file:$DEST/$file"
}

install_one "$(cd "$HERE" && ls dsh-plugin-mothership-[0-9]*.tgz | head -1)"
if $ADMIN; then
  install_one "$(cd "$HERE" && ls dsh-plugin-mothership-admin-[0-9]*.tgz | head -1)"
fi

cat <<TXT

✅ 装好了 / done。下一步 / next:
  1. 启动 DSH，在侧栏打开「接入母舰」，粘贴管理员给你的邀请链接（不用改配置文件）
     Start DSH, open "Connect to Mothership" in the sidebar and paste the invite link from your admin (no config file needed).
     （技术人员也可以用 cordis.patch.yml + 设备码登录，见插件 README / or the patch file + device-code login, see the plugin README）
  2. 详细步骤见 INSTALL.md / see INSTALL.md
TXT
