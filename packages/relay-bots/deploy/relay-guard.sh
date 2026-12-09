#!/bin/bash
# 守卫（root，常驻）：每 3 秒过一次闸门，不通过就停掉全部交付服务；条件恢复并稳定一段时间后自动再起（人手动 stop 过的不会被拉起）。
# 为什么：同机的主要服务发版 / 激活有内存余量检查，这几个服务只要在跑就可能让余量不够（12-08 #153 的教训）。守卫只做两件事：stop 和 start，写 journal（标签 relay-guard）。
set -uo pipefail
ROLES=${RELAY_ROLES:-"merge deploy test gate"}
GATE=${RELAY_GATE_CHECK:-/opt/relay-bots/current/deploy/relay-gate-check.sh}
HOLD=${RELAY_HOLD_FILE:-/etc/relay-bots/hold}
RESUME_SEC=${RELAY_GUARD_RESUME_SEC:-120}
mkdir -p /run/relay-bots
log() { echo "[$(date +%F\ %T)] $*"; logger -t relay-guard -- "$*" 2>/dev/null || true; }
unit() { echo "relay-$1.service"; }
any_active() { local r; for r in $ROLES; do systemctl is-active --quiet "$(unit "$r")" && return 0; done; return 1; }
# 每个角色单独过闸门（条件不同：test 在自动修复忙时也要让路，merge / deploy / gate 不用）。
# FLAG 目录里每个被守卫停掉的角色一个文件；条件恢复并连续通过 RESUME_SEC 秒后只把这个角色再起起来。
FLAGDIR=/run/relay-bots/guard-stopped.d
mkdir -p "$FLAGDIR"
declare -A ok_since
while true; do
  for r in $ROLES; do
    if why=$("$GATE" "$r" 2>&1); then rc=0; else rc=$?; fi
    if [ "$rc" != 0 ]; then
      ok_since[$r]=0
      if systemctl is-active --quiet "$(unit "$r")"; then
        log "闸门不通过，停掉 $r：${why//$'\n'/ }"
        systemctl stop --no-block "$(unit "$r")" || true
        date +%s > "$FLAGDIR/$r"
      fi
    elif [ -e "$FLAGDIR/$r" ] && [ ! -e "$HOLD" ]; then
      [ "${ok_since[$r]:-0}" = 0 ] && ok_since[$r]=$(date +%s)
      if [ $(( $(date +%s) - ok_since[$r] )) -ge "$RESUME_SEC" ]; then
        log "闸门已连续通过 ${RESUME_SEC} 秒，重新启动 $r"
        if "$GATE" start "$r" >/dev/null 2>&1; then
          systemctl reset-failed "$(unit "$r")" 2>/dev/null; systemctl start "$(unit "$r")" || true
          if systemctl is-active --quiet "$(unit "$r")"; then rm -f "$FLAGDIR/$r"; else log "$r 启动没成功，下一轮再试"; ok_since[$r]=0; fi
        else ok_since[$r]=0; fi
      fi
    else
      ok_since[$r]=0
    fi
  done
  sleep 3
done
