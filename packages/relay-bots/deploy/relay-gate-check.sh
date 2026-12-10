#!/bin/bash
# 启动闸门（fail closed）：这几个服务和同机的别的服务抢内存时，宁可不跑。
# 通过 → 退出码 0；不通过 → 退出码 75（EX_TEMPFAIL，单元里 RestartPreventExitStatus=75，不会被 systemd 反复重启）并把原因写到 stderr。
# 条件在 /etc/relay-bots/gate.env 里配（都是可选的；全不配 = 只看 hold 文件和可用内存）：
#   RELAY_GATE_STATE_URL=http://127.0.0.1:3082/orchestrator/api/state   读得到、"running":0、没暂停才算空闲（读不到 = 不空闲）
#   RELAY_GATE_STATE_HEADER='x-orchestrator-request: 1'
#   RELAY_GATE_REQUIRE_ACTIVE='example-service'                           这些 systemd 单元必须是 active（空格分隔）
#   RELAY_GATE_BUSY_PATTERN='linux-(release|activate)[.]py|bm-upgrade'    有进程命令行匹配这个（pgrep -f）就算忙
#   RELAY_GATE_MIN_MEM_MB=800                                            MemAvailable 低于它就不跑（启动时要 RELAY_GATE_START_MEM_MB，默认 +1200）
# 用法：relay-gate-check.sh [start] [角色]
#   start = 用启动门槛（更高）。角色 = merge / deploy / gate / test；不给角色按最严的（test）算。
# 不同角色的条件不一样：返工那一圈里 merge / deploy 正好要在自动修复忙的时候跑，所以
#   merge / deploy / gate：只在 ① 有 hold 文件 ② 要求在跑的单元没在跑 ③ 有发版 / 升级进程 ④ 暂停接单（发版时会暂停）⑤ 可用内存不够 时不跑；
#   test（Chromium，吃内存）：另外 ⑥ 同机服务正在干活（running≥1）或状态读不到 时也不跑。
set -uo pipefail
CONF=${RELAY_GATE_ENV:-/etc/relay-bots/gate.env}
[ -r "$CONF" ] && . "$CONF"
HOLD=${RELAY_HOLD_FILE:-/etc/relay-bots/hold}
MIN=${RELAY_GATE_MIN_MEM_MB:-800}
START_MIN=${RELAY_GATE_START_MEM_MB:-$((MIN + 1200))}

ROLE=test
for a in "$@"; do case "$a" in start) ;; merge|deploy|gate|test) ROLE=$a;; esac; done
HEAVY=0; [ "$ROLE" = test ] && HEAVY=1

block() { echo "闸门不通过：$*" >&2; exit 75; }

[ -e "$HOLD" ] && block "有 hold 文件 $HOLD（有人要求先别跑，比如发版窗口）"

if [ -n "${RELAY_GATE_STATE_URL:-}" ]; then
  hdr=(); [ -n "${RELAY_GATE_STATE_HEADER:-}" ] && hdr=(-H "$RELAY_GATE_STATE_HEADER")
  s=$(curl -s -m 5 ${hdr[@]+"${hdr[@]}"} "$RELAY_GATE_STATE_URL" || true)
  r=$(echo "$s" | grep -o '"running":[0-9]*' | head -1 | cut -d: -f2 || true)
  p=$(echo "$s" | grep -o '"paused":[a-z]*' | head -1 | cut -d: -f2 || true)
  # 暂停接单 = 发版窗口的信号，所有角色都停
  [ "$p" != true ] || block "同机服务暂停接单（可能在发版）"
  if [ "$HEAVY" = 1 ]; then
    [ -n "$r" ] || block "读不到状态 $RELAY_GATE_STATE_URL"
    [ "$r" = 0 ] || block "同机服务正在干活（running=$r），测试 bot（Chromium）先让路"
  fi
fi

for u in ${RELAY_GATE_REQUIRE_ACTIVE:-}; do
  st=$(systemctl show -p ActiveState --value "$u" 2>/dev/null || true)
  [ "$st" = active ] || block "$u 不是 active（现在是 ${st:-读不到}）"
done

if [ -n "${RELAY_GATE_BUSY_PATTERN:-}" ] && pgrep -f "$RELAY_GATE_BUSY_PATTERN" >/dev/null 2>&1; then
  block "有进程匹配 ${RELAY_GATE_BUSY_PATTERN}（正在发版 / 升级）"
fi

avail=$(awk '/^MemAvailable:/{printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || true)
[ -n "$avail" ] || block "读不到 /proc/meminfo"
need=$MIN
# 启动门槛只对 test（Chromium）要求更高；轻的服务启动不需要额外余量
if [ "$HEAVY" = 1 ] && [ "${1:-}" = start ]; then need=$START_MIN; fi
[ "$avail" -ge "$need" ] || block "可用内存 ${avail} MB，低于门槛 ${need} MB"
exit 0
