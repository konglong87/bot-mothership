#!/bin/bash
# relay-bots 一键安装 / 升级 / 回滚 / 状态（和母舰的 bm-upgrade.sh 同一个思路）。需要 root。
#   bash relay-upgrade.sh install v0.7.0     第一次装：用户、目录、程序、systemd 单元、守卫（不启动业务服务，等配置和令牌就位）
#   bash relay-upgrade.sh upgrade v0.7.1     升级：装新版本 → 检查配置 → 切换 → 逐个重启 → 不对就自动回滚
#   bash relay-upgrade.sh rollback           回到上一个版本
#   bash relay-upgrade.sh status             看状态（只读）
#   bash relay-upgrade.sh check [--online]   检查每个角色的配置 + 令牌文件权限（只检查，不打印令牌）；--online 另外对真实云效做只读检查（读分支 / 合并请求 / 流水线运行）
#   bash relay-upgrade.sh tokens [--suffix v2]  在母舰上给四个服务各发一个服务令牌，直接写进 0600 文件（不打印）；令牌名用过就不能重建（哪怕吊销了），要换名字才用 --suffix
#   bash relay-upgrade.sh codeup-token       提示粘贴云效令牌（不回显），写进 0600 文件并分给合并 / 部署（不打印）
#   bash relay-upgrade.sh browser            下载无头 Chromium 并检查缺的系统库（测试 bot 用）
#   bash relay-upgrade.sh start|stop|restart [角色…]   启停（stop 全部会放 hold 文件：守卫不会再把它们拉起来；start 去掉 hold）
#   bash relay-upgrade.sh hold on|off        发版窗口前后：on = 放 hold 并停掉全部；off = 去掉 hold（守卫在条件通过后自动再起）
# 角色：merge deploy test gate。某个角色只有 /etc/relay-bots/<角色>.json 存在才会被启用。
# 下面这些变量一般不用改（本机演练时用环境变量覆盖）。
set -euo pipefail

APP=${RELAY_APP:-/opt/relay-bots}
ETC=${RELAY_ETC:-/etc/relay-bots}
VAR=${RELAY_VAR:-/var/lib/relay-bots}
UNITDIR=${RELAY_UNITDIR:-/etc/systemd/system}
ROLES=(merge deploy test gate)
REPO=${RELAY_REPO:-konglong87/bot-mothership}
KEEP=${RELAY_KEEP_RELEASES:-3}
MIN_BUILD_MEM=${RELAY_MIN_BUILD_MEM:-600}        # 装依赖时可用内存低于这个（MB）就中止
NPM_REGISTRY=${RELAY_NPM_REGISTRY:-https://registry.npmmirror.com}
PW_HOST=${RELAY_PLAYWRIGHT_DOWNLOAD_HOST:-https://cdn.npmmirror.com/binaries/playwright}
BM_NAME=${BM_NAME:-bot-mothership}               # 母舰容器名
BM_DATA=${BM_DATA:-/var/lib/bot-mothership}
LOGDIR=${RELAY_LOGDIR:-/root}
SKIP_GATE=${RELAY_SKIP_GATE:-0}                  # 本机演练用：1 = 升级时不过闸门

LOG="$LOGDIR/relay-upgrade-$(date +%Y%m%d-%H%M%S).log"
exec > >(tee -a "$LOG") 2>&1
say() { echo "[$(date +%H:%M:%S)] $*"; }
die() { say "❌ $*"; say "日志：$LOG"; exit 1; }
[ "$(id -u)" = 0 ] || die "要用 root 运行"
if command -v flock >/dev/null; then exec 9>/tmp/relay-upgrade.lock; flock -n 9 || die "已经有一个 relay-upgrade 在跑了"; fi

unit() { echo "relay-$1.service"; }
enabled_roles() { local r; for r in "${ROLES[@]}"; do if [ -f "$ETC/$r.json" ]; then echo "$r"; fi; done; return 0; }
current_version() { if [ -L "$APP/current" ]; then basename "$(readlink "$APP/current")"; fi; return 0; }
releases() { ls -1 "$APP/releases" 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V || true; }
avail_mb() { awk '/^MemAvailable:/{printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 99999; }

find_node() {
  local n=${RELAY_NODE:-$(command -v node || true)}
  [ -n "$n" ] && [ -x "$n" ] || die "找不到 node：装 Node 22.19+，或设 RELAY_NODE=/绝对路径/node"
  local v; v=$("$n" -p 'process.versions.node') || die "$n 跑不起来"
  "$n" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)' || die "node $v 太老：要 22.19+"
  echo "$n"
}

ensure_users_dirs() {
  local r
  mkdir -p "$APP/releases" "$ETC" "$VAR"
  chmod 755 "$APP" "$ETC" "$VAR"
  for r in "${ROLES[@]}"; do
    id "relay-$r" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$VAR/$r" --shell /usr/sbin/nologin "relay-$r"
    mkdir -p "$ETC/secrets/$r" "$VAR/$r"
    chown "relay-$r:relay-$r" "$ETC/secrets/$r" "$VAR/$r"
    chmod 700 "$ETC/secrets/$r" "$VAR/$r"
  done
  chmod 711 "$ETC/secrets"   # 只能穿过，不能列
}

fetch_release() {  # $1 = 版本号（不带 v）；结果：$APP/releases/$1
  local v=$1 dir="$APP/releases/$1" tmp
  if [ -d "$dir/node_modules" ]; then say "程序 $v 已经在 $dir，跳过下载"; return 0; fi
  tmp=$(mktemp -d /var/tmp/relay-up.XXXXXX)
  local tgz="relay-bots-$v.tgz" want_sha=${RELAY_SHA256:-}
  if [ -n "${RELAY_TGZ:-}" ]; then
    say "用本地包 $RELAY_TGZ"; cp "$RELAY_TGZ" "$tmp/$tgz"
  else
    local base="https://github.com/$REPO/releases/download/v$v"
    say "下载 $base/$tgz"
    curl -fsSL -m 180 -o "$tmp/$tgz" "$base/$tgz" || die "下载失败：Release v$v 里没有 $tgz，或者网络不通（可以先把包传到主机，设 RELAY_TGZ=…、RELAY_SHA256=…）"
    curl -fsSL -m 60 -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || die "下载不了 SHA256SUMS"
    want_sha=$(awk -v f="$tgz" '$2==f{print $1}' "$tmp/SHA256SUMS")
  fi
  [ -n "$want_sha" ] || die "没有校验值：用 Release 里的 SHA256SUMS，或设 RELAY_SHA256"
  [ "$(sha256sum "$tmp/$tgz" | cut -d' ' -f1)" = "$want_sha" ] || die "$tgz 的 SHA256 对不上，不装"
  mkdir -p "$tmp/x" && tar -xzf "$tmp/$tgz" -C "$tmp/x" --no-same-owner
  [ -f "$tmp/x/package/bin/relay-bot" ] || die "包里没有 bin/relay-bot"
  [ -f "$tmp/x/package/deploy/relay-upgrade.sh" ] || die "包里没有 deploy/（这个版本没带服务化文件）"
  rm -rf "${dir}.partial"; mv "$tmp/x/package" "${dir}.partial"; rm -rf "$tmp"
  say "安装依赖（低优先级；可用内存低于 ${MIN_BUILD_MEM}M 会中止，旧版本照常运行）"
  local io=(); command -v ionice >/dev/null && io=(ionice -c3)
  # 两个坑（12-09 主机实测）：① 私有 Node（RELAY_NODE）不在 PATH 里，`env npm` 找不到 npm → 把它所在目录放进 PATH；
  # ② 包里的 package.json 带 devDependencies（vitest 等），npm 10.9.3 即使 --omit=dev 也先构建含 dev 依赖的依赖树，在 vitest 的 peer 依赖上崩
  #    （Cannot read properties of null (reading 'edgesOut')）→ 装之前先把 devDependencies 删掉（运行只要 playwright-core 和 zod）
  local node_bin; node_bin=$(find_node)
  ( cd "${dir}.partial" && "$node_bin" -e "const f='package.json',p=JSON.parse(require('fs').readFileSync(f));delete p.devDependencies;require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\n')" \
    && PATH="$(dirname "$node_bin"):$PATH" nice -n 10 ${io[@]+"${io[@]}"} env npm_config_registry="$NPM_REGISTRY" npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error ) >"$LOGDIR/relay-npm-$v.log" 2>&1 &
  local bp=$! a
  while kill -0 "$bp" 2>/dev/null; do
    a=$(avail_mb)
    if [ "$a" -lt "$MIN_BUILD_MEM" ]; then kill "$bp" 2>/dev/null || true; wait "$bp" 2>/dev/null || true; rm -rf "${dir}.partial"; die "可用内存只剩 ${a}M，已中止，旧版本没动（日志 $LOGDIR/relay-npm-$v.log）"; fi
    sleep 3
  done
  wait "$bp" || { rm -rf "${dir}.partial"; die "npm install 失败，旧版本没动（日志 $LOGDIR/relay-npm-$v.log）"; }
  chown -R root:root "${dir}.partial"; chmod -R go-w "${dir}.partial"; chmod -R a+rX "${dir}.partial"
  mv "${dir}.partial" "$dir"
}

install_units() {  # $1 = 版本目录
  local d=$1 node r; node=$(find_node)
  for r in "${ROLES[@]}" guard; do
    sed -e "s#@APP@#$APP/current#g" -e "s#@NODE@#$node#g" "$d/deploy/systemd/relay-$r.service" > "$UNITDIR/relay-$r.service.new"
    mv "$UNITDIR/relay-$r.service.new" "$UNITDIR/relay-$r.service"
  done
  [ -f "$ETC/gate.env" ] || install -m 0644 "$d/deploy/config/gate.env.example" "$ETC/gate.env"
  for r in "${ROLES[@]}"; do [ -f "$ETC/$r.example.json" ] || install -m 0644 "$d/deploy/config/$r.example.json" "$ETC/$r.example.json"; done
  systemctl daemon-reload
}

switch_to() {  # $1 = 版本号
  ln -sfn "$APP/releases/$1" "$APP/current.new" && mv -T "$APP/current.new" "$APP/current"
}

gate_ok() {  # $1 = 版本目录（还没有 current 时用它的闸门脚本）  $2 = 按哪个角色的条件过（默认 merge：轻的；下载浏览器用 test）
  [ "$SKIP_GATE" = 1 ] && return 0
  local g="$APP/current/deploy/relay-gate-check.sh"
  [ -x "$g" ] || g="$1/deploy/relay-gate-check.sh"
  "$g" "${2:-merge}" 2>&1
}

run_check() {  # $1 = 版本目录；对每个启用的角色，用它自己的用户跑 relay-bot check
  local d=$1 node r bad=0 out; node=$(find_node)
  for r in $(enabled_roles); do
    local sub=(check); [ "$r" = gate ] && sub=(gate check)
    if [ "${RELAY_ONLINE:-0}" = 1 ] && { [ "$r" = merge ] || [ "$r" = deploy ]; }; then sub=(check --online); fi
    if out=$(runuser -u "relay-$r" -- "$node" "$d/bin/relay-bot" "${sub[@]}" --config "$ETC/$r.json" 2>&1); then say "配置检查 $r：$(echo "$out" | tr '\n' ' ')"; else say "配置检查 $r 失败：$(echo "$out" | tr '\n' ' ')"; bad=1; fi
  done
  return $bad
}

active_summary() { local r s=""; for r in "${ROLES[@]}"; do s="$s $r=$(systemctl is-active "$(unit "$r")" 2>/dev/null || true)"; done; echo "$s"; }

restart_roles() {  # 逐个重启启用的角色，等几秒确认没崩；返回 0 = 全部正常（被闸门挡住的算正常：守卫会再起）
  local r bad=0 st
  for r in $(enabled_roles); do
    systemctl enable "$(unit "$r")" >/dev/null 2>&1 || true
    systemctl reset-failed "$(unit "$r")" 2>/dev/null || true; systemctl restart "$(unit "$r")" 2>/dev/null || true
    sleep 4
    st=$(systemctl is-active "$(unit "$r")" 2>/dev/null || true)
    if [ "$st" = active ]; then say "  $r：active"
    elif journalctl -u "$(unit "$r")" -n 20 --no-pager 2>/dev/null | grep -q '闸门不通过'; then say "  $r：被闸门挡住（hold / 同机忙 / 内存不够），守卫条件通过后会自动再起"
    else say "  $r：${st:-未知} ❌"; journalctl -u "$(unit "$r")" -n 8 --no-pager 2>&1 | sed 's/^/      /' | cut -c1-240; bad=1; fi
  done
  return $bad
}

summary() {
  say "—— 现在的状态 ——"
  say "版本：$(current_version)（已装：$(releases | tr '\n' ' ')）"
  say "服务：$(active_summary)  守卫：$(systemctl is-active relay-guard.service 2>/dev/null || true)  hold：$([ -e "$ETC/hold" ] && echo 有 || echo 无)"
  local r
  for r in "${ROLES[@]}"; do
    if [ "$(systemctl is-active "$(unit "$r")" 2>/dev/null || true)" = active ]; then
      say "  $r：内存 $(systemctl show -p MemoryCurrent --value "$(unit "$r")" 2>/dev/null | awk '{printf "%d MB", $1/1048576}')，重启 $(systemctl show -p NRestarts --value "$(unit "$r")") 次"
    fi
  done
  say "配置：$(enabled_roles | tr '\n' ' ')（有 <角色>.json 的才启用）"
  say "磁盘：$(df -h "$APP" 2>/dev/null | tail -1 | awk '{print "已用 "$3"，可用 "$4"（"$5"）"}')  主机可用内存：$(avail_mb) MB"
  say "日志：$LOG"
}

cleanup_releases() {
  local cur n v; cur=$(current_version); n=$(releases | grep -c . || true)
  [ "$n" -le "$KEEP" ] && return 0
  for v in $(releases | head -n $((n - KEEP))); do
    [ "$v" = "$cur" ] && continue
    [ -n "$v" ] && rm -rf "$APP/releases/$v" && say "删掉旧版本 $v"
  done
}

do_install_or_upgrade() {  # $1 = install|upgrade  $2 = vX.Y.Z
  local mode=$1 want=${2#v} cur; cur=$(current_version)
  [[ "$want" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "版本写成 v0.7.0 这样"
  if [ "$mode" = install ] && [ -n "$cur" ]; then die "已经装过了（现在是 $cur）；升级用 upgrade"; fi
  if [ "$mode" = upgrade ] && [ -z "$cur" ]; then die "还没装过；第一次用 install"; fi
  if [ "$cur" = "$want" ]; then say "已经是 $want 了"; summary; return 0; fi
  find_node >/dev/null
  mkdir -p "$APP"
  local gb; gb=$(df -BG --output=avail "$APP" 2>/dev/null | tail -1 | tr -dc 0-9 || true)
  [ "${gb:-9}" -ge 1 ] || die "磁盘可用不到 1G，什么都没改"
  ensure_users_dirs
  if [ -n "$cur" ]; then gate_ok "$APP/releases/$cur" >/dev/null || die "闸门不通过（同机在发版 / 忙 / 内存紧 / 有 hold），什么都没改。稍后再试"; fi
  fetch_release "$want"
  local nd="$APP/releases/$want"
  if [ -n "$(enabled_roles)" ]; then run_check "$nd" || die "新版本检查不过配置，什么都没改"; fi
  switch_to "$want"; install_units "$nd"
  systemctl enable --now relay-guard.service >/dev/null 2>&1 || true
  if [ -z "$(enabled_roles)" ]; then say "还没有任何角色的配置（$ETC/<角色>.json）：程序和单元已装好，服务没启动。配置样例在 $ETC/*.example.json"; cleanup_releases; summary; return 0; fi
  say "重启服务"
  if restart_roles; then say "✅ $mode 成功：${cur:-（新装）} → $want"; cleanup_releases; summary; return 0; fi
  [ -n "$cur" ] || die "$want 起不来（第一次安装没有旧版本可回）。看上面的日志"
  say "⚠️ 新版本有服务起不来，自动回滚到 $cur"
  switch_to "$cur"; install_units "$APP/releases/$cur"; restart_roles || true
  die "升级失败，已回滚到 $cur"
}

do_rollback() {
  local cur prev; cur=$(current_version); [ -n "$cur" ] || die "没装过"
  prev=$(releases | awk -v c="$cur" 'BEGIN{split(c,C,".")} {split($0,V,"."); if (V[1]*1000000+V[2]*1000+V[3] < C[1]*1000000+C[2]*1000+C[3]) p=$0} END{print p}')
  [ -n "$prev" ] || die "主机上没有比 $cur 更早的版本"
  gate_ok "$APP/releases/$cur" >/dev/null || die "闸门不通过，不回滚（稍后再试）"
  say "回滚：$cur → $prev"
  switch_to "$prev"; install_units "$APP/releases/$prev"
  if restart_roles; then say "✅ 已回滚到 $prev"; summary; else die "回滚后有服务起不来（$prev），请看日志"; fi
}

mothership_cli() { docker exec -w /app "$BM_NAME" node bin/bot-mothership.js "$@"; }

do_tokens() {
  command -v docker >/dev/null || die "没有 docker（母舰是容器）"
  local suffix=""
  if [ "${1:-}" = --suffix ]; then suffix="-${2:?--suffix 后面要给一个后缀，如 v2}"; fi
  # 预检（任何一条不满足就什么都不发：令牌名一旦用过——哪怕吊销了——就不能再建同名的）
  [ "$(docker inspect -f '{{.State.Running}}' "$BM_NAME" 2>/dev/null || true)" = true ] || die "母舰容器 $BM_NAME 没在跑，什么都没发"
  local existing
  existing=$(mothership_cli service token list 2>&1) || die "母舰命令行跑不起来（docker exec $BM_NAME … service token list 失败）：${existing:0:300}"
  ensure_users_dirs
  # 角色:令牌名:能写的产物类型:能领的交接角色
  local specs=(merge:relay-merge:merge:merge deploy:relay-deploy:deploy:deploy test:relay-test:test:test gate:review-gate:review:)
  local spec r base types roles name
  for spec in "${specs[@]}"; do
    IFS=: read -r r base types roles <<<"$spec"
    name="$base$suffix"
    [ -s "$ETC/secrets/$r/mothership.token" ] && continue
    if printf '%s\n' "$existing" | grep -Eq "(^|[[:space:]\"])$name([[:space:]\",]|$)"; then
      die "令牌名 $name 在母舰里已经有了（用过的名字——哪怕吊销了——不能重建），什么都没发。换名字用 --suffix v2（名字会变成 $name 的后缀版；merge 的配置里 serviceName 也要改成同名），或问总监工 / W1"
    fi
  done
  # 令牌只在容器里的 700 临时目录和主机上 root 的 700 临时目录里短暂存在，用完就删
  local cdir="/tmp/relay-tokens.$$.$RANDOM" stage
  stage=$(mktemp -d /var/tmp/relay-tok.XXXXXX); chmod 700 "$stage"
  docker exec "$BM_NAME" sh -c "umask 077 && mkdir -m 700 '$cdir'" || { rm -rf "$stage"; die "容器里建不了临时目录 $cdir（用户 $(docker exec "$BM_NAME" id -un 2>/dev/null || echo '?')），什么都没发"; }
  cleanup_tokens() {
    docker exec "$BM_NAME" rm -rf "$cdir" >/dev/null 2>&1 || true
    if command -v shred >/dev/null; then find "$stage" -type f -exec shred -u {} + 2>/dev/null || true; fi
    rm -rf "$stage"
  }
  local done_list=()
  for spec in "${specs[@]}"; do
    IFS=: read -r r base types roles <<<"$spec"
    name="$base$suffix"
    if [ -s "$ETC/secrets/$r/mothership.token" ]; then say "$r：令牌文件已在，跳过"; continue; fi
    local extra=(); [ -n "$roles" ] && extra=(--roles "$roles")
    if ! mothership_cli service token create --name "$name" --types "$types" ${extra[@]+"${extra[@]}"} --token-file "$cdir/$r.token" >"$stage/out" 2>"$stage/err"; then
      say "❌ $r：发令牌失败（名字 $name）。母舰命令行的输出："
      sed 's/^/    /' "$stage/err" "$stage/out" | head -20
      say "已发完的：${done_list[*]:-无}。⚠️ $name 这条令牌记录**可能已经建立但没有令牌文件**：这个名字不能再建，要换名字（--suffix）或问总监工 / W1；已经发好的角色不会被动。"
      cleanup_tokens
      die "停在 $r，没有继续发后面的"
    fi
    if ! docker cp "$BM_NAME:$cdir/$r.token" "$stage/$r.token" >/dev/null 2>"$stage/err" || [ ! -s "$stage/$r.token" ]; then
      say "❌ $r：令牌记录已建立（$name），但取不到令牌文件：$(head -c 200 "$stage/err")"
      cleanup_tokens
      die "停在 $r：这个名字已被占用，要换名字（--suffix）或问总监工 / W1"
    fi
    install -m 0600 -o "relay-$r" -g "relay-$r" "$stage/$r.token" "$ETC/secrets/$r/mothership.token"
    if command -v shred >/dev/null; then shred -u "$stage/$r.token"; else rm -f "$stage/$r.token"; fi
    docker exec "$BM_NAME" rm -f "$cdir/$r.token" >/dev/null 2>&1 || true
    done_list+=("$r")
    say "$r：已发令牌 $name（类型 $types${roles:+，交接角色 $roles}），写进 $ETC/secrets/$r/mothership.token（0600，未打印）"
  done
  cleanup_tokens
  say "注意：review-gate 要写 review 产物，母舰配置里要有 serviceWriters.review 含 review-gate（改了要重启母舰——别在发版窗口里重启）"
}

do_codeup_token() {
  ensure_users_dirs
  local t r
  printf '粘贴云效个人访问令牌后回车（不回显）：' >&2
  IFS= read -rs t; echo >&2
  t=$(printf '%s' "$t" | tr -d '[:space:]')
  [ -n "$t" ] || die "没有读到内容，什么都没改"
  case "$t" in pt-*) ;; *) say "⚠️ 令牌不是 pt- 开头（云效个人访问令牌一般是）；仍然写入，请自己确认";; esac
  for r in merge deploy; do
    ( umask 077; printf '%s\n' "$t" > "$ETC/secrets/$r/codeup.token.new" )
    chown "relay-$r:relay-$r" "$ETC/secrets/$r/codeup.token.new"; chmod 600 "$ETC/secrets/$r/codeup.token.new"
    mv -f "$ETC/secrets/$r/codeup.token.new" "$ETC/secrets/$r/codeup.token"
    say "$r：云效令牌已写入 $ETC/secrets/$r/codeup.token（0600，${#t} 个字符，未打印）"
  done
  t=""
}

do_browser() {
  local d="$APP/current"; [ -d "$d" ] || die "还没装"
  local node gb exe missing; node=$(find_node)
  gb=$(df -BG --output=avail "$APP" | tail -1 | tr -dc 0-9); [ "${gb:-0}" -ge 2 ] || die "磁盘可用不到 2G"
  gate_ok "$d" test >/dev/null || die "闸门不通过（同机忙 / 内存紧 / 有 hold），先不下载浏览器"
  mkdir -p "$APP/browsers"
  say "下载 Chromium 到 $APP/browsers（镜像 $PW_HOST）"
  PLAYWRIGHT_BROWSERS_PATH="$APP/browsers" PLAYWRIGHT_DOWNLOAD_HOST="$PW_HOST" nice -n 10 "$node" "$d/node_modules/playwright-core/cli.js" install chromium-headless-shell 2>&1 | tail -5 || die "下载失败"
  chmod -R a+rX "$APP/browsers"
  exe=$(find "$APP/browsers" -type f \( -name chrome-headless-shell -o -name headless_shell \) | head -1)
  [ -n "$exe" ] || die "没找到下载好的浏览器可执行文件"
  missing=$(ldd "$exe" 2>/dev/null | awk '/not found/{print $1}' | sort -u | tr '\n' ' ')
  if [ -n "$missing" ]; then say "⚠️ 缺系统库：$missing（Debian / Ubuntu 用 apt-get install，Alibaba Cloud Linux / CentOS 用 yum install 装对应的包；装之前先和负责人确认）"; else say "✅ 浏览器和系统库齐了：$exe"; fi
}

service_ctl() {  # $1 = start|stop|restart，其余是角色
  local op=$1; shift
  local rs=("$@") r us=()
  [ ${#rs[@]} -gt 0 ] || rs=("${ROLES[@]}")
  for r in "${rs[@]}"; do [[ " ${ROLES[*]} " == *" $r "* ]] || die "不认识的角色 $r"; us+=("$(unit "$r")"); done
  case $op in
    stop) if [ ${#rs[@]} -eq ${#ROLES[@]} ]; then touch "$ETC/hold"; fi; systemctl stop "${us[@]}" ;;
    start) rm -f "$ETC/hold"; rm -f /run/relay-bots/guard-stopped.d/*; systemctl reset-failed "${us[@]}" 2>/dev/null || true; systemctl start "${us[@]}" || say "有服务没起来（可能被闸门挡住）：看 journalctl -u relay-<角色>" ;;
    restart) systemctl restart "${us[@]}" || true ;;
  esac
  summary
}

cmd=${1:-}
case "$cmd" in
  status) summary ;;
  check) if [ "${2:-}" = --online ]; then RELAY_ONLINE=1; fi; d="$APP/current"; [ -d "$d" ] || die "还没装"; if run_check "$(readlink -f "$d")"; then say "✅ 全部通过"; else die "有角色的配置不对"; fi ;;
  install|upgrade) [ -n "${2:-}" ] || die "要给版本，如 v0.7.0"; do_install_or_upgrade "$cmd" "$2" ;;
  rollback) do_rollback ;;
  tokens) shift; do_tokens "$@" ;;
  codeup-token) do_codeup_token ;;
  browser) do_browser ;;
  start|stop|restart) shift; service_ctl "$cmd" "$@" ;;
  hold)
    case "${2:-}" in
      on) touch "$ETC/hold"; for r in "${ROLES[@]}"; do systemctl stop "$(unit "$r")" 2>/dev/null || true; done; say "已放 hold 并停掉全部交付服务"; summary ;;
      off) rm -f "$ETC/hold"; say "已去掉 hold；守卫会在闸门连续通过后自动把服务再起（也可以直接 start）"; summary ;;
      *) die "hold on|off" ;;
    esac ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
