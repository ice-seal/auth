#!/usr/bin/env bash
# AuthSys 远端升级脚本。由 scripts/deploy.mjs 通过 ssh 在服务器上以 root 执行，一般不用手动运行。
#
# 约定：发布包已经解到本脚本的上一级目录（里面有 server/dist、server/package*.json、server/scripts、admin-web/dist、deploy）。
# 只做「升级一台已经部署好的服务器」；首次部署见 docs/DEPLOY.md。
#
# 顺序是为了让失败尽量发生在动线上文件之前：
#   1 检查 → 2 在发布包里装好依赖 → 3 停服务 → 4 备份数据目录 → 5 换文件（旧文件挪走留着）→ 6 启动并等健康检查
#
# 出错时按「停在哪一步」分别处理（各步的恢复办法不一样，照着别的步骤的办法做可能丢数据）：
#   第 3 步之前        线上完全没动。
#   第 3、4 步         文件和数据都没动 → 脚本自己把旧版本重新启动。
#   第 5 步            文件换了一半、数据没动（新版本还没启动过）→ 打印怎么把旧文件挪回去，不需要恢复数据。
#   第 6 步            新版本已经启动过，可能已经改了数据库结构 → 打印完整的回退步骤（先停服务，再挪回文件、恢复数据）。
#
# 全部输出同时写到 $KEEP_DIR/authsys-upgrade-<时间>.log。ssh 连接中途断了脚本也会跑完，回头看这个文件就知道结果。
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/authsys}"
SERVICE="${SERVICE:-authsys}"
RUN_USER="${RUN_USER:-authsys}"
KEEP_DIR="${KEEP_DIR:-/root}"          # 升级前的备份、旧程序文件、日志放在这里
REL="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
OLD="$KEEP_DIR/authsys-old-$STAMP"
BACKUP="$KEEP_DIR/authsys-data-before-upgrade-$STAMP.tgz"
LOG="$KEEP_DIR/authsys-upgrade-$STAMP.log"
PHASE=check                            # check → stopped → swapping → started → done

# 输出只写日志文件，再由 tail 转给 ssh：连接断了，死的是 tail，脚本本身不受影响
: > "$LOG"; chmod 600 "$LOG"
tail -n +1 -f "$LOG" --pid=$$ 2>/dev/null &
exec >>"$LOG" 2>&1
trap '' HUP PIPE

step() { echo; echo "== $*"; }
on_error() {
  set +e
  trap - ERR
  echo
  echo "✘ 升级中断（上面是出错的那一步）。"
  case "$PHASE" in
    check)
      echo "  线上文件还没有动，服务仍在运行旧版本。" ;;
    stopped)
      rm -f "$BACKUP"
      echo "  程序文件和数据目录都没有动过。正在把旧版本重新启动……"
      if systemctl start "$SERVICE"; then echo "  旧版本已重新启动，线上和升级前一样。"
      else echo "  旧版本没能启动：systemctl status $SERVICE 看原因。数据目录没有动过，不要去恢复它。"; fi ;;
    swapping)
      echo "  服务现在是停着的，程序文件换了一半；数据目录没有动过（新版本还没启动过），不需要恢复数据。回到升级前："
      echo "    1) $OLD 里有 dist / node_modules 的话，挪回 $APP_DIR/server/（先删掉那里的同名目录）；"
      echo "       $OLD/admin-web-dist 挪回 $APP_DIR/admin-web/dist"
      echo "    2) systemctl start $SERVICE" ;;
    started)
      echo "  新版本已经启动过，它现在可能还在运行或在反复重启，并且可能已经改了数据库结构。回到升级前："
      echo "    1) systemctl stop $SERVICE            ← 先停，不要在服务运行时动数据目录"
      echo "    2) 把 $OLD 里的 dist、node_modules 挪回 $APP_DIR/server/（先删掉那里的同名目录）；"
      echo "       $OLD/admin-web-dist 挪回 $APP_DIR/admin-web/dist"
      echo "    3) 恢复数据目录（旧版本程序打不开新结构的库）：升级前的备份是 $BACKUP，已校验过完整"
      echo "         mv $APP_DIR/server/data $APP_DIR/server/data.failed-$STAMP"
      echo "         tar xzf $BACKUP -C $APP_DIR/server"
      echo "    4) systemctl start $SERVICE" ;;
  esac
  echo "  这次的完整输出在 $LOG"
  exit 1
}
trap on_error ERR
trap on_error INT TERM

# 一键安装脚本装的机器没有全局的 node / npm，用安装目录里自带的那一份（服务跑的也是它）
if [ -x "$APP_DIR/runtime/bin/node" ]; then export PATH="$APP_DIR/runtime/bin:$PATH"; fi

# 程序文件一律归 root、别人只读：目录 755，文件 644（属主原来有执行位的 755）。运行账号只能写数据目录，改不了程序。
# 不管包是怎么打的都收一遍：Windows 自带的 tar 打出来的包里，文件是 666、目录是 777
lock_program_files() {
  local p
  for p in "$@"; do
    [ -e "$p" ] || continue
    chown -R root:root "$p"
    find "$p" -type d -exec chmod 755 {} +
    find "$p" -type f -perm -100 -exec chmod 755 {} +
    find "$p" -type f ! -perm -100 -exec chmod 644 {} +
  done
}

step "1/6 检查"
[ -d "$APP_DIR/server" ] || { echo "找不到 $APP_DIR/server：这个脚本只做升级，首次安装用 deploy/install.sh"; false; }
command -v node >/dev/null || { echo "找不到 node：PATH 里没有，$APP_DIR/runtime/bin 里也没有"; false; }
[ -f "$REL/server/dist/index.js" ] || { echo "发布包里没有 server/dist/index.js"; false; }
[ -f "$REL/admin-web/dist/index.html" ] || { echo "发布包里没有 admin-web/dist/index.html"; false; }
id "$RUN_USER" >/dev/null
systemctl cat "$SERVICE" >/dev/null
PORT="$(grep -E '^PORT=' "$APP_DIR/server/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d " \"'\r" || true)"
PORT="${PORT:-8080}"
NEW_VER="$(node -p "require('$REL/server/package.json').version")"
OLD_VER="$(node -p "require('$APP_DIR/server/package.json').version" 2>/dev/null || echo '?')"
echo "node $(node -v)；$APP_DIR：$OLD_VER → $NEW_VER；服务 $SERVICE（端口 $PORT），运行用户 $RUN_USER"
# 备份要放得下：数据目录（不含 backups）有多大，$KEEP_DIR 就至少要剩这么多。放不下就停在这里，不停服务
# du 在服务运行中可能因为某个文件刚好消失而返回非 0（数字照样给了）：不能让它在 pipefail 下把脚本带走，也不能再拼一个 0 上去
NEED_KB="$({ du -sk --exclude=backups "$APP_DIR/server/data" 2>/dev/null || true; } | tail -1 | cut -f1)"
FREE_KB="$(df -Pk "$KEEP_DIR" | awk 'NR==2 {print $4}')"
if [ "${FREE_KB:-0}" -lt "$(( ${NEED_KB:-0} + 51200 ))" ]; then
  echo "$KEEP_DIR 剩余空间不够放升级前的备份：数据目录约 $(( NEED_KB / 1024 )) MB，剩余 $(( FREE_KB / 1024 )) MB。"
  echo "以前升级留下的备份和旧程序文件（确认不需要的可以删掉）："
  ls -dlh "$KEEP_DIR"/authsys-old-* "$KEEP_DIR"/authsys-data-before-upgrade-*.tgz 2>/dev/null || echo "  （没有）"
  false
fi

step "2/6 在发布包里装好依赖（失败就停在这里，线上不受影响）"
# scripts/package.mjs 打的发布包已经带了 node_modules（一键安装脚本用）；deploy.mjs 传过来的包没带，在这里装
if [ -d "$REL/server/node_modules" ]; then echo "发布包里已经带了依赖，跳过 npm ci"
else (cd "$REL/server" && npm ci --omit=dev --no-audit --no-fund); fi

step "3/6 停服务"
systemctl stop "$SERVICE"
PHASE=stopped

step "4/6 备份数据目录（升级会改数据库结构，旧版本程序打不开新库，回退要靠这一份）"
tar czf "$BACKUP" -C "$APP_DIR/server" --exclude=data/backups data
chmod 600 "$BACKUP"
tar tzf "$BACKUP" >/dev/null            # 读一遍，确认这份备份是完整的
if [ -f "$APP_DIR/server/.env" ]; then cp -a "$APP_DIR/server/.env" "$KEEP_DIR/authsys-env-before-upgrade-$STAMP"; fi
ls -lh "$BACKUP"

step "5/6 换文件（旧的挪到 $OLD）"
PHASE=swapping
mkdir -p "$OLD" "$APP_DIR/admin-web" "$APP_DIR/deploy" "$APP_DIR/server/scripts"
for d in dist node_modules; do
  if [ -e "$APP_DIR/server/$d" ]; then mv "$APP_DIR/server/$d" "$OLD/$d"; fi
done
if [ -e "$APP_DIR/admin-web/dist" ]; then mv "$APP_DIR/admin-web/dist" "$OLD/admin-web-dist"; fi
cp -a "$REL/server/dist" "$REL/server/node_modules" "$REL/server/package.json" "$REL/server/package-lock.json" "$APP_DIR/server/"
cp -a "$REL/server/scripts/." "$APP_DIR/server/scripts/"
cp -a "$REL/admin-web/dist" "$APP_DIR/admin-web/"
cp -a "$REL/deploy/." "$APP_DIR/deploy/"
# 记下现在装的是哪一版：下次升级时显示「从哪一版升到哪一版」用。发布包里有 VERSION 就用它，
# scripts/deploy.mjs 传上来的包里没有，就从 package.json 里取
NEW_VERSION="$(cat "$REL/VERSION" 2>/dev/null || sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$REL/server/package.json" | head -1 || true)"
if [ -n "$NEW_VERSION" ]; then echo "$NEW_VERSION" > "$APP_DIR/VERSION"; fi
lock_program_files "$APP_DIR/server/dist" "$APP_DIR/server/node_modules" "$APP_DIR/server/scripts" \
  "$APP_DIR/server/package.json" "$APP_DIR/server/package-lock.json" "$APP_DIR/admin-web/dist" "$APP_DIR/deploy" "$APP_DIR/VERSION"

step "6/6 启动并等健康检查"
PHASE=started
systemctl start "$SERVICE"
OK=0
for _ in $(seq 1 90); do                # 最多等 90 秒：数据库大的时候迁移要花时间
  if node -e "fetch('http://127.0.0.1:$PORT/healthz',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; then OK=1; break; fi
  if ! systemctl is-active --quiet "$SERVICE"; then break; fi
  sleep 1
done
journalctl -u "$SERVICE" -n 30 --no-pager || true
if [ "$OK" != 1 ]; then
  echo "服务没有通过健康检查（http://127.0.0.1:$PORT/healthz），看上面的日志。"
  false
fi
PHASE=done
trap - ERR INT TERM

echo
echo "✔ 升级完成：$OLD_VER → $NEW_VER，健康检查通过。"
echo "  升级前的数据目录备份：$BACKUP"
echo "  升级前的程序文件：$OLD（确认新版本没问题后可以删掉）"
echo "  发布包：$REL（可以删掉）"
echo "  这次的输出：$LOG"
KEPT="$(ls -d "$KEEP_DIR"/authsys-old-* "$KEEP_DIR"/authsys-data-before-upgrade-*.tgz 2>/dev/null | wc -l)"
if [ "$KEPT" -gt 6 ]; then
  echo "  $KEEP_DIR 下已经攒了 $KEPT 份历次升级留下的备份和旧程序文件（共 $(du -sch "$KEEP_DIR"/authsys-old-* "$KEEP_DIR"/authsys-data-before-upgrade-*.tgz 2>/dev/null | tail -1 | cut -f1)），"
  echo "  脚本不会自动删。确认不需要的请手动清理，否则迟早把磁盘占满。"
fi
