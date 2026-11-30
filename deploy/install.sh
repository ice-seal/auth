#!/usr/bin/env bash
# AuthSys 一键安装（Linux）。用 root 执行：
#
#   curl -fsSL __AUTHSYS_BASE_URL__/install.sh | bash
#   curl -fsSL __AUTHSYS_BASE_URL__/install.sh | bash -s -- --port 8080      # 带参数
#   bash install.sh --package authsys-1.0.0.tar.gz                           # 用本地的发布包，不联网下载
#
# 它做的事：装一份独立的 Node.js 到 <安装目录>/runtime（不动系统里的 node）→ 建运行账号 → 放好程序 →
# 注册 systemd 服务（开机自启、崩溃自动重启）和每天 3 点的自动备份 → 开防火墙端口 → 启动 → 打印安装向导的地址。
# 剩下的（管理员账号、反向代理、验证码、备份口令、第一个应用）在浏览器里的安装向导设置。
#
# 已经装过的机器再执行一次就是升级：自动备份数据目录、换程序、启动、健康检查，失败会告诉你怎么回退。
#
# 参数：
#   --dir <目录>          安装目录，默认 /opt/authsys（写绝对路径；不能放在 /home、/root 下面）
#   --port <端口>         服务端口，默认 80（只在首次安装时生效；之后改 <安装目录>/server/.env 里的 PORT）
#   --package <文件>      用本地的发布包（authsys-<版本>.tar.gz），不下载
#   --node-mirror <地址>  Node.js 下载源，默认 https://nodejs.org/dist；国内服务器可用 https://npmmirror.com/mirrors/node
#   --user <账号>         运行账号，默认 authsys
#   --service <名字>      systemd 服务名，默认 authsys
#   --skip-checksum       下载地址上没有 .sha256 校验文件时也继续装（默认会停下来；用 --package 本地文件时不校验）
#
# 系统要求：x86_64 或 arm64，带 systemd，glibc 2.28 及以上——Ubuntu 20.04+、Debian 10+、CentOS / RHEL / Rocky / AlmaLinux 8+。
set -euo pipefail
umask 022   # root 的 umask 是 027 / 077 的机器上，不这样的话建出来的安装目录运行账号进不去

BASE_URL="${AUTHSYS_BASE_URL:-__AUTHSYS_BASE_URL__}"
APP_DIR=/opt/authsys
PORT=80
PACKAGE=""
NODE_MIRROR="${NODE_MIRROR:-https://nodejs.org/dist}"
NODE_MAJOR=24
NODE_MIN="22.13.0"
RUN_USER=authsys
SERVICE=authsys
SKIP_CHECKSUM=0
SUPPORTED_OS="Ubuntu 20.04+、Debian 10+、CentOS / RHEL / Rocky / AlmaLinux 8+"

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) APP_DIR="${2:?--dir 后面要跟目录}"; shift 2 ;;
    --port) PORT="${2:?--port 后面要跟端口}"; shift 2 ;;
    --package) PACKAGE="${2:?--package 后面要跟文件}"; shift 2 ;;
    --node-mirror) NODE_MIRROR="${2:?--node-mirror 后面要跟地址}"; shift 2 ;;
    --user) RUN_USER="${2:?}"; shift 2 ;;
    --service) SERVICE="${2:?}"; shift 2 ;;
    --skip-checksum) SKIP_CHECKSUM=1; shift ;;
    -h|--help) sed -n '2,23p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "不认识的参数：$1（--help 看用法）"; exit 1 ;;
  esac
done

say() { printf '\n\033[1;34m==\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

# Node.js 24 的官方包要求 glibc 2.28 及以上，也没有 musl（Alpine）的版本。在动磁盘之前查清楚，
# 不然要等 Node.js 下载、解包完才发现它根本运行不了。查不出版本就不拦：装完 Node.js 还会实际运行一次
check_libc() {
  local ver="" out="" maj min
  if command -v getconf >/dev/null 2>&1; then ver="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)"; fi
  if [ -z "$ver" ]; then
    if command -v ldd >/dev/null 2>&1; then out="$(ldd --version 2>&1 || true)"; fi
    case "$out" in
      *musl*) die "这台机器用的是 musl libc（Alpine 之类），Node.js $NODE_MAJOR 的官方包在上面运行不了。请换成 $SUPPORTED_OS" ;;
      *GLIBC*|*"GNU libc"*) ver="$(printf '%s\n' "$out" | awk 'NR==1 {print $NF}')" ;;
    esac
  fi
  [[ "$ver" =~ ^([0-9]+)\.([0-9]+) ]] || return 0
  maj="${BASH_REMATCH[1]}"; min="${BASH_REMATCH[2]}"
  if [ "$maj" -lt 2 ] || { [ "$maj" -eq 2 ] && [ "$min" -lt 28 ]; }; then
    die "这台机器的 glibc 是 $ver，Node.js $NODE_MAJOR 需要 2.28 及以上，装上也运行不了。最低要求：$SUPPORTED_OS（CentOS 7、Ubuntu 18.04、Debian 9 都不行）"
  fi
}

# 程序文件一律归 root、别人只读：目录 755，文件 644（属主原来有执行位的 755）。运行账号只能写数据目录，改不了程序。
# 不管发布包是怎么打的都收一遍：Windows 自带的 tar 打出来的包里，文件是 666、目录是 777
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

# ---------------------------------------------------------------- 检查
[ "$(id -u)" = 0 ] || die "请用 root 执行（sudo -i 之后再运行，或者 curl ... | sudo bash）"
[ "$(uname -s)" = Linux ] || die "这个脚本只支持 Linux。Windows 服务器请用 install.ps1"
check_libc
[ -d /run/systemd/system ] && command -v systemctl >/dev/null || die "需要 systemd（$SUPPORTED_OS 都有）"
for v in "$APP_DIR" "$RUN_USER" "$SERVICE"; do
  [[ "$v" =~ ^[A-Za-z0-9_./-]+$ ]] || die "参数里有不该出现的字符：$v"
done
case "$APP_DIR" in /*) ;; *) die "--dir 要写绝对路径（以 / 开头）：$APP_DIR" ;; esac
# 服务以 ProtectHome=true 运行，看不到这几个目录下面的东西
case "$(readlink -m "$APP_DIR" 2>/dev/null || echo "$APP_DIR")/" in
  /home/*|/root/*|/run/user/*) die "安装目录不能放在 /home、/root、/run/user 下面（服务的沙箱看不到这些目录）：$APP_DIR。换一个，比如默认的 /opt/authsys" ;;
esac
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "端口不对：$PORT"
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) die "不支持的 CPU 架构：$(uname -m)（支持 x86_64 和 arm64）" ;;
esac
for t in tar gzip sha256sum; do command -v "$t" >/dev/null || die "缺少命令 $t，请先用系统的包管理器装上"; done
if command -v curl >/dev/null; then fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif command -v wget >/dev/null; then fetch() { wget -q -O "$2" "$1"; }
else die "需要 curl 或 wget"; fi

UPGRADE=0
if [ -f "$APP_DIR/server/dist/index.js" ] && systemctl cat "$SERVICE" >/dev/null 2>&1; then UPGRADE=1; fi

WORK="$(mktemp -d /tmp/authsys-install.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------- 发布包
say "准备发布包"
if [ -n "$PACKAGE" ]; then
  [ -f "$PACKAGE" ] || die "找不到发布包 $PACKAGE"
  cp "$PACKAGE" "$WORK/authsys.tar.gz"
  echo "用本地文件 $PACKAGE"
else
  case "$BASE_URL" in __AUTHSYS_BASE_URL*|"") die "这个脚本里没有下载地址。请用 --package 指定发布包，或设置环境变量 AUTHSYS_BASE_URL" ;; esac
  echo "下载 $BASE_URL/authsys-latest.tar.gz"
  fetch "$BASE_URL/authsys-latest.tar.gz" "$WORK/authsys.tar.gz" || die "下载发布包失败"
  if [ "$SKIP_CHECKSUM" = 1 ]; then
    echo "（--skip-checksum：不核对发布包的 sha256）"
  else
    # scripts/package.mjs 每次都会生成 .sha256，下载地址上没有它说明文件没传全，不能当成「不用校验」
    fetch "$BASE_URL/authsys-latest.tar.gz.sha256" "$WORK/pkg.sha256" \
      || die "下载不到校验文件 $BASE_URL/authsys-latest.tar.gz.sha256，没法确认发布包是完整的。请把 release/ 里的 .sha256 一起传上去；确认发布包来源可靠、就是不想校验的话，加 --skip-checksum"
    WANT="$(awk 'NR==1 {print tolower($1)}' "$WORK/pkg.sha256")"
    [[ "$WANT" =~ ^[0-9a-f]{64}$ ]] || die "校验文件 $BASE_URL/authsys-latest.tar.gz.sha256 的内容不是 sha256 值。请重新上传 release/ 里的 .sha256"
    GOT="$(sha256sum "$WORK/authsys.tar.gz" | awk '{print $1}')"
    [ "$WANT" = "$GOT" ] || die "发布包校验失败（sha256 不一致），可能下载不完整或被篡改。请重试"
    echo "sha256 校验通过"
  fi
fi
REL="$WORK/release"
mkdir -p "$REL"
# 以 root 解包时 tar 默认保留包里记的属主（Windows 上打的包是开发机的用户 ID），统一归 root，后面再按需 chown
tar xzf "$WORK/authsys.tar.gz" -C "$REL" --strip-components=1 --no-same-owner || die "发布包解不开"
[ -f "$REL/server/dist/index.js" ] && [ -f "$REL/admin-web/dist/index.html" ] && [ -d "$REL/server/node_modules" ] \
  || die "发布包不完整（缺 server/dist、admin-web/dist 或 server/node_modules）。请用 node scripts/package.mjs 打包"
lock_program_files "$REL"
NEW_VER="$(cat "$REL/VERSION" 2>/dev/null || echo '?')"
echo "版本 $NEW_VER"

# ---------------------------------------------------------------- Node.js
NODE="$APP_DIR/runtime/bin/node"
node_ok() { "$1" -e "const [a,b,c]=process.versions.node.split('.').map(Number),[x,y,z]='$NODE_MIN'.split('.').map(Number);process.exit(a>x||(a===x&&(b>y||(b===y&&c>=z)))?0:1)" 2>/dev/null; }
install_node() {
  say "安装 Node.js $NODE_MAJOR（放在 $APP_DIR/runtime，不影响系统）"
  fetch "$NODE_MIRROR/latest-v$NODE_MAJOR.x/SHASUMS256.txt" "$WORK/SHASUMS256.txt" || die "下载 Node.js 版本列表失败（$NODE_MIRROR）。国内服务器可以加 --node-mirror https://npmmirror.com/mirrors/node"
  local line file sum
  # grep 没找到时退出码是 1，在 set -e + pipefail 下会让脚本不声不响地退出，轮不到下一行报错
  line="$(grep -E " node-v$NODE_MAJOR\.[0-9]+\.[0-9]+-linux-$ARCH\.tar\.gz$" "$WORK/SHASUMS256.txt" | head -1 || true)"
  [ -n "$line" ] || die "版本列表里没有 linux-$ARCH 的 Node.js $NODE_MAJOR"
  sum="${line%% *}"; file="${line##* }"
  echo "下载 $file"
  fetch "$NODE_MIRROR/latest-v$NODE_MAJOR.x/$file" "$WORK/$file" || die "下载 Node.js 失败"
  [ "$(sha256sum "$WORK/$file" | awk '{print $1}')" = "$sum" ] || die "Node.js 安装包校验失败，请重试"
  rm -rf "$APP_DIR/runtime.new"
  mkdir -p "$APP_DIR/runtime.new"
  # Node 官方包里的属主是 uid 1000：保留的话，系统里第一个普通用户（Debian 上正好是 1000）就能替换服务运行的 node
  tar xzf "$WORK/$file" -C "$APP_DIR/runtime.new" --strip-components=1 --no-same-owner || die "Node.js 安装包解不开"
  chown -R root:root "$APP_DIR/runtime.new"
  chmod -R go-w "$APP_DIR/runtime.new"
  # 先确认新的这份真的能运行，再换掉原来的（系统太旧时 node 一运行就报缺 GLIBC 版本）
  local ver
  ver="$("$APP_DIR/runtime.new/bin/node" -v 2>&1)" || {
    rm -rf "$APP_DIR/runtime.new"
    die "刚下载的 Node.js 在这台机器上运行不了：${ver:-没有输出}。多半是系统太旧，最低要求：$SUPPORTED_OS"
  }
  rm -rf "$APP_DIR/runtime"
  mv "$APP_DIR/runtime.new" "$APP_DIR/runtime"
  echo "Node.js $ver"
}

# ---------------------------------------------------------------- 升级
if [ "$UPGRADE" = 1 ]; then
  OLD_VER="$(cat "$APP_DIR/VERSION" 2>/dev/null || grep -o '"version": *"[^"]*"' "$APP_DIR/server/package.json" | grep -o '[0-9][^"]*' || echo '?')"
  say "检测到 $APP_DIR 已经安装（$OLD_VER），升级到 $NEW_VER"
  # 用安装脚本装的机器有自己的 runtime；更早手动部署的用系统里的 node
  if [ -x "$NODE" ]; then
    node_ok "$NODE" || install_node
    export PATH="$APP_DIR/runtime/bin:$PATH"
  fi
  command -v node >/dev/null || die "找不到 node"
  # remote-upgrade.sh：检查 → 停服务 → 备份数据目录到 /root → 换文件 → 启动 → 健康检查；每一步失败都会说怎么回退
  mkdir -p /root
  rm -rf /root/authsys-release && cp -a "$REL" /root/authsys-release
  APP_DIR="$APP_DIR" SERVICE="$SERVICE" RUN_USER="$RUN_USER" bash /root/authsys-release/deploy/remote-upgrade.sh
  cp "$REL/VERSION" "$APP_DIR/VERSION" 2>/dev/null || true
  if [ -d "$REL/docs" ]; then rm -rf "$APP_DIR/docs"; cp -a "$REL/docs" "$APP_DIR/"; fi
  lock_program_files "$APP_DIR/VERSION" "$APP_DIR/docs" "$APP_DIR/server/.env.example"
  exit 0
fi

# ---------------------------------------------------------------- 首次安装
say "首次安装到 $APP_DIR（端口 $PORT）"
if [ -e "$APP_DIR/server" ]; then die "$APP_DIR/server 已经存在但不像是装好的 AuthSys（或者没有 $SERVICE 服务）。换个 --dir，或者确认里面没用后删掉再装"; fi
if command -v ss >/dev/null && ss -Hltn "sport = :$PORT" 2>/dev/null | grep -q .; then
  die "端口 $PORT 已经被占用（ss -ltnp 'sport = :$PORT' 看是谁）。换一个：加 --port 8080"
fi

mkdir -p "$APP_DIR"
node_ok "$NODE" || install_node

if ! id "$RUN_USER" >/dev/null 2>&1; then
  NOLOGIN="$(command -v nologin || echo /usr/sbin/nologin)"
  useradd --system --home-dir "$APP_DIR" --no-create-home --shell "$NOLOGIN" "$RUN_USER"
  echo "已建运行账号 $RUN_USER"
fi

cp -a "$REL/server" "$REL/admin-web" "$REL/deploy" "$APP_DIR/"
[ -d "$REL/docs" ] && cp -a "$REL/docs" "$APP_DIR/"
cp "$REL/VERSION" "$APP_DIR/VERSION"
mkdir -p "$APP_DIR/server/data"
cat > "$APP_DIR/server/.env" <<EOF
# 由安装脚本生成。完整的可选项见同目录的 .env.example；改了以后 systemctl restart $SERVICE
# 管理员、反向代理、验证码、备份口令在第一次打开后台时的安装向导里设置（保存在 data/settings.env）
HOST=0.0.0.0
PORT=$PORT
EOF
# 程序文件解包时已经收成 root 所有、别人只读（lock_program_files），cp -a 原样带过来。运行账号只拿数据目录；
# .env 它要读（服务和每日备份都读），但不能改，别的账号也看不到
RUN_GROUP="$(id -gn "$RUN_USER")"
chown -R "$RUN_USER:$RUN_GROUP" "$APP_DIR/server/data"
chmod 700 "$APP_DIR/server/data"
chown "root:$RUN_GROUP" "$APP_DIR/server/.env"
chmod 640 "$APP_DIR/server/.env"

say "注册 systemd 服务 $SERVICE"
cat > "/etc/systemd/system/$SERVICE.service" <<EOF
# 由 AuthSys 安装脚本生成
[Unit]
Description=AuthSys 网络验证服务端
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR/server
Environment=NODE_ENV=production
Environment=AUTHSYS_SUPERVISOR=systemd
ExecStart=$NODE dist/index.js
Restart=always
RestartSec=3
# 停止时发 SIGTERM：服务端处理完在途请求，把在线会话存进数据库，下次启动恢复，客户端不掉线
KillSignal=SIGTERM
TimeoutStopSec=15
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP_DIR/server/data
NoNewPrivileges=true
UMask=0077
PrivateTmp=true
# 普通账号监听 1024 以下的端口需要这个能力；只给这一项。不管现在的端口是多少都给：端口以后可以在 .env 里改成 80
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF

cat > "/etc/systemd/system/$SERVICE-backup.service" <<EOF
# 由 AuthSys 安装脚本生成：备份数据库和密钥到 $APP_DIR/server/data/backups（保留最近 14 份）
[Unit]
Description=AuthSys 每日备份

[Service]
Type=oneshot
User=$RUN_USER
WorkingDirectory=$APP_DIR/server
ExecStart=$NODE scripts/backup.mjs
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP_DIR/server/data
NoNewPrivileges=true
UMask=0077
PrivateTmp=true
EOF

cat > "/etc/systemd/system/$SERVICE-backup.timer" <<EOF
# 由 AuthSys 安装脚本生成
[Unit]
Description=AuthSys 每天 3 点备份

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now "$SERVICE.service" >/dev/null
systemctl enable --now "$SERVICE-backup.timer" >/dev/null

# ---------------------------------------------------------------- 防火墙
# LC_ALL=C：ufw 的输出会跟着系统语言翻译，不固定成英文就认不出 "Status: active"
if command -v ufw >/dev/null && LC_ALL=C ufw status 2>/dev/null | grep -q '^Status: active'; then
  ufw allow "$PORT/tcp" >/dev/null && echo "ufw：已放行 $PORT/tcp"
elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null && firewall-cmd --reload >/dev/null && echo "firewalld：已放行 $PORT/tcp"
fi

say "启动并等待服务就绪"
OK=0
for _ in $(seq 1 60); do
  if "$NODE" -e "fetch('http://127.0.0.1:$PORT/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then OK=1; break; fi
  sleep 1
done
if [ "$OK" != 1 ]; then
  journalctl -u "$SERVICE" -n 40 --no-pager || true
  die "服务没有启动起来，上面是日志。修好后 systemctl restart $SERVICE"
fi

CODE="$(cat "$APP_DIR/server/data/install.code" 2>/dev/null | tr -d '[:space:]' || true)"
# || true：有的精简系统没有 hostname -I，在 set -e + pipefail 下不能让它把脚本带走（地址和安装码还没打印）
IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
HOSTPART="${IP:-<服务器IP>}"
[ "$PORT" = 80 ] || HOSTPART="$HOSTPART:$PORT"

printf '\n\033[1;32m✔ AuthSys %s 已安装并启动\033[0m\n\n' "$NEW_VER"
echo "  下一步：用浏览器打开下面的地址，在安装向导里设置管理员账号等（几分钟就好）"
echo
printf '    \033[1mhttp://%s/admin/#/install?code=%s\033[0m\n' "$HOSTPART" "$CODE"
echo
echo "  安装码：$CODE"
case "$IP" in
  10.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|192.168.*|"")
    echo "  上面的 IP 是内网地址：云服务器请换成控制台里的公网 IP。" ;;
esac
echo "  打不开的话，检查云服务器控制台的安全组有没有放行 TCP $PORT 端口。"
echo
echo "  常用命令："
echo "    systemctl status $SERVICE         查看状态"
echo "    systemctl restart $SERVICE        重启"
echo "    journalctl -u $SERVICE -f         看日志"
echo "    再执行一次安装命令               升级到最新版本（自动备份）"
echo "  程序在 $APP_DIR，数据在 $APP_DIR/server/data（每天 3 点自动备份到 data/backups）"
