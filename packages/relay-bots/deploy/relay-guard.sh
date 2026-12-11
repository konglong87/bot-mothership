#!/bin/bash
# 守卫（root，常驻）：每 3 秒过一次闸门，不通过就停掉全部交付服务；条件恢复并稳定一段时间后自动再起（人手动 stop 过的不会被拉起）。
# 重启只由守卫负责（单元里 RestartPreventExitStatus=75，systemd 不会和守卫抢）：除了自己停掉的，还有两种也算「守卫停掉的」、同样写标记并按条件恢复——
#   服务自己以 75 退出（启动闸门挡住）后停在 failed；撞到 systemd 启动次数上限（Result=start-limit-hit）。
#   人手动 stop 的单元是 inactive，不是 failed，不会被拉起。
# 为什么：同机的主要服务发版 / 激活有内存余量检查，这几个服务只要在跑就可能让余量不够（12-08 #153 的教训）。守卫只做两件事：stop 和 start，写 journal（标签 relay-guard）。
set -uo pipefail
ROLES=${RELAY_ROLES:-"merge deploy test gate"}
GATE=${RELAY_GATE_CHECK:-/opt/relay-bots/current/deploy/relay-gate-check.sh}
HOLD=${RELAY_HOLD_FILE:-/etc/relay-bots/hold}
RESUME_SEC=${RELAY_GUARD_RESUME_SEC:-120}
RUN_DIR=${RELAY_RUN_DIR:-/run/relay-bots}
INTERVAL=${RELAY_GUARD_INTERVAL:-3}
mkdir -p "$RUN_DIR"
log() { echo "[$(date +%F\ %T)] $*"; logger -t relay-guard -- "$*" 2>/dev/null || true; }
unit() { echo "relay-$1.service"; }
any_active() { local r; for r in $ROLES; do systemctl is-active --quiet "$(unit "$r")" && return 0; done; return 1; }
# 每个角色单独过闸门（条件不同：test 在自动修复忙时也要让路，merge / deploy / gate 不用）。
# FLAG 目录里每个被守卫停掉的角色一个文件；条件恢复并连续通过 RESUME_SEC 秒后只把这个角色再起起来。
FLAGDIR=$RUN_DIR/guard-stopped.d
mkdir -p "$FLAGDIR"
# 每个角色连续通过闸门的起点（不用关联数组，macOS 自带的 bash 3.2 也能跑）
get_ok() { local v="ok_since_${1//[^a-zA-Z0-9_]/_}"; echo "${!v:-0}"; }
set_ok() { printf -v "ok_since_${1//[^a-zA-Z0-9_]/_}" %s "$2"; }
while true; do
  for r in $ROLES; do
    if [ ! -e "$FLAGDIR/$r" ] && [ "$(systemctl is-active "$(unit "$r")" 2>/dev/null)" = failed ]; then
      xs=$(systemctl show -p ExecMainStatus --value "$(unit "$r")" 2>/dev/null); res=$(systemctl show -p Result --value "$(unit "$r")" 2>/dev/null)
      # 老版本单元把闸门放在 ExecStartPre：被拒时主进程根本没跑，75 记在 ExecStartPre 的 status= 里
      pre=$(systemctl show -p ExecStartPre --value "$(unit "$r")" 2>/dev/null)
      if [ "$xs" = 75 ] || [ "$res" = start-limit-hit ] || [[ "$pre" == *"status=75"* ]]; then
        log "$r 停在 failed（退出码 ${xs:-?}，结果 ${res:-?}），交给守卫按闸门恢复"
        date +%s > "$FLAGDIR/$r"
      fi
    fi
    if why=$("$GATE" "$r" 2>&1); then rc=0; else rc=$?; fi
    if [ "$rc" != 0 ]; then
      set_ok "$r" 0
      if systemctl is-active --quiet "$(unit "$r")"; then
        log "闸门不通过，停掉 $r：${why//$'\n'/ }"
        systemctl stop --no-block "$(unit "$r")" || true
        date +%s > "$FLAGDIR/$r"
      fi
    elif [ -e "$FLAGDIR/$r" ] && [ ! -e "$HOLD" ]; then
      [ "$(get_ok "$r")" = 0 ] && set_ok "$r" "$(date +%s)"
      if [ $(( $(date +%s) - $(get_ok "$r") )) -ge "$RESUME_SEC" ]; then
        log "闸门已连续通过 ${RESUME_SEC} 秒，重新启动 $r"
        if "$GATE" start "$r" >/dev/null 2>&1; then
          systemctl reset-failed "$(unit "$r")" 2>/dev/null; systemctl start "$(unit "$r")" || true
          if systemctl is-active --quiet "$(unit "$r")"; then rm -f "$FLAGDIR/$r"; else log "$r 启动没成功，下一轮再试"; set_ok "$r" 0; fi
        else set_ok "$r" 0; fi
      fi
    else
      set_ok "$r" 0
    fi
  done
  [ "${RELAY_GUARD_ONCE:-0}" = 1 ] && exit 0   # 只跑一轮（测试用）
  sleep "$INTERVAL"
done
