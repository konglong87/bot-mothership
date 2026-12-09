#!/bin/bash
# systemd 单元的入口：先过启动闸门；不通过就以退出码 75 退出（单元里 RestartPreventExitStatus=75，systemd 不会反复重启它，
# 条件恢复后由守卫 reset-failed + start）；通过就 exec 真正的 bot。
# 用法：relay-run.sh <角色>；环境变量 RELAY_NODE_BIN（node 的绝对路径）、RELAY_APP（程序目录，默认 current）
set -u
role=${1:?角色}
app=${RELAY_APP:-/opt/relay-bots/current}
"$app/deploy/relay-gate-check.sh" start "$role" || exit 75
sub=(run); [ "$role" = gate ] && sub=(gate run)
exec "${RELAY_NODE_BIN:?}" "$app/bin/relay-bot" "${sub[@]}" --config "/etc/relay-bots/$role.json"
