#!/bin/bash
# 守卫（root，常驻）：每 3 秒过一次闸门，不通过就停掉全部交付服务；条件恢复并稳定一段时间后自动再起（人手动 stop 过的不会被拉起）。
# 为什么：同机的主要服务发版 / 激活有内存余量检查，这几个服务只要在跑就可能让余量不够（12-08 #153 的教训）。守卫只做两件事：stop 和 start，写 journal（标签 relay-guard）。
set -uo pipefail
ROLES=${RELAY_ROLES:-"merge deploy test gate"}
GATE=${RELAY_GATE_CHECK:-/opt/relay-bots/current/deploy/relay-gate-check.sh}
FLAG=/run/relay-bots/guard-stopped
HOLD=${RELAY_HOLD_FILE:-/etc/relay-bots/hold}
RESUME_SEC=${RELAY_GUARD_RESUME_SEC:-120}
mkdir -p /run/relay-bots
log() { echo "[$(date +%F\ %T)] $*"; logger -t relay-guard -- "$*" 2>/dev/null || true; }
units=(); for r in $ROLES; do units+=("relay-$r.service"); done
any_active() { for u in "${units[@]}"; do systemctl is-active --quiet "$u" && return 0; done; return 1; }
ok_since=0
while true; do
  if why=$("$GATE" 2>&1); then rc=0; else rc=$?; fi
  if [ "$rc" != 0 ]; then
    ok_since=0
    if any_active; then
      log "闸门不通过，停掉交付服务：${why//$'\n'/ }"
      systemctl stop "${units[@]}" || true
      date +%s > "$FLAG"
    fi
  else
    if [ -e "$FLAG" ] && [ ! -e "$HOLD" ]; then
      [ "$ok_since" = 0 ] && ok_since=$(date +%s)
      if [ $(( $(date +%s) - ok_since )) -ge "$RESUME_SEC" ]; then
        log "闸门已连续通过 ${RESUME_SEC} 秒，重新启动交付服务"
        if "$GATE" start >/dev/null 2>&1; then
          systemctl start "${units[@]}" || true
          if any_active; then rm -f "$FLAG"; else log "启动没成功，下一轮再试"; ok_since=0; fi
        else ok_since=0; fi
      fi
    else
      ok_since=0
    fi
  fi
  sleep 3
done
