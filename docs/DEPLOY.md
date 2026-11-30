# AuthSys 上线手册

> 适用版本：1.0.0。目标：一台 Linux 或 Windows 服务器，服务端单实例。

## 一键安装（推荐）

一条命令装好，再在浏览器里点几步，不用手改配置文件。

**Linux**（x86_64 或 arm64，带 systemd，glibc 2.28 及以上：Ubuntu 20.04+、Debian 10+、CentOS / RHEL / Rocky / AlmaLinux 8+。CentOS 7、Ubuntu 18.04、Debian 9 和 Alpine 上自带的 Node.js 24 运行不了，脚本一开始就会说明并退出。root 执行）：

```bash
curl -fsSL https://<下载地址>/install.sh | bash
# 带参数：curl -fsSL https://<下载地址>/install.sh | bash -s -- --port 8080
```

**Windows Server**（2016 及以上，「以管理员身份运行」的 PowerShell）：

```powershell
irm https://<下载地址>/install.ps1 -OutFile $env:TEMP\authsys-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\authsys-install.ps1
```

脚本做的事：

| | Linux（`install.sh`） | Windows（`install.ps1`） |
|---|---|---|
| Node.js | 自带一份放在 `/opt/authsys/runtime`，不动系统里的 node | 同上，`C:\AuthSys\runtime` |
| 程序 | `/opt/authsys`，运行账号 `authsys`；程序文件归 root，运行账号只能写数据目录 `server/data` | `C:\AuthSys`，以低权限的 LOCAL SERVICE 账号运行；目录只有管理员能改、数据目录别人读不到 |
| 托管 | systemd 服务 `authsys`（开机自启、崩溃自动重启、沙箱） | 开机启动的计划任务 `AuthSys`，由 `deploy\windows\service.mjs` 拉起服务端（崩溃自动重启、正常停止时保存在线会话） |
| 备份 | 每天 3 点（systemd 定时器 `authsys-backup.timer`） | 每天 3 点（计划任务 `AuthSys Backup`） |
| 防火墙 | ufw / firewalld 开着就放行端口 | Windows 防火墙放行端口 |
| 端口 | 默认 80（`--port` 改） | 默认 80（`-Port` 改） |

最后打印一个带安装码的地址，例如 `http://1.2.3.4/admin/#/install?code=ABCD-EFGH-JKLM-NPQR`。打开它，在**安装向导**里设置：

1. 超级管理员的用户名和密码（系统没有默认账号）；
2. 客户端怎么连过来：直接连，或经过反向代理（填反代的 IP，对应 `TRUST_PROXY`）；
3. 后台登录验证码（默认每次都要）、备份口令（可选，对应 `BACKUP_PASSPHRASE`）；更多设置里有 IP 归属地和日志保留天数；
4. 顺手建第一个应用（可跳过）。

完成页给出服务器地址、应用 ID 和**服务端签名公钥**，接入客户端就用这三样（第 9 节）。

- **安装码**防止别人抢在你前面打开安装页、设上他自己的管理员。它在安装脚本的输出里，也在服务端启动日志里，或者看数据目录下的 `install.code`；装好后自动删除。
- 安装向导的设置保存在 `server/data/settings.env`。`server/.env` 或环境变量里写了（非空）的同名项优先，向导里会显示为不可改。以后要改：编辑 `settings.env` 后重启。
- 改了反代设置需要重启才生效：有托管（上面两种脚本装的都有）时服务端自己重启，页面会等它回来。
- 装好后安装接口一律返回 410。要重新安装，清空数据目录后重启。
- 云服务器还要在控制台的**安全组**里放行端口，脚本管不到这一层。
- 端口以后要改：改 `server/.env` 里的 `PORT` 再重启。Linux 上的服务有监听 1024 以下端口的权限，从 8080 改成 80 不用动别的；防火墙和安全组里的端口要自己跟着改。
- Linux 的安装目录用 `--dir` 改，要写绝对路径，不能放在 `/home`、`/root` 下面（服务的沙箱看不到这些目录）。

**升级**：再执行一次同样的安装命令。Linux 走和 `scripts/deploy.mjs` 相同的升级流程（第 7 节：先备份数据目录到 `/root`、换文件、健康检查，每一步失败都说怎么回退）；Windows 先停服务、把数据目录备份到 `C:\AuthSys\upgrade-backups\<时间>`，再换文件（旧程序挪到同一个目录的 `old` 下）、启动、健康检查。Windows 上换文件的过程中出错（新版本还没启动过），脚本会把旧程序放回去、重新启动旧版本，并说明原因；新版本启动后没通过健康检查的，可能已经改了数据库结构，脚本不自动回退，打印回退步骤。

**日常管理**：

```bash
# Linux
systemctl status authsys      # 状态
systemctl restart authsys     # 重启（在线会话保存并恢复）
journalctl -u authsys -f      # 日志
```

```powershell
# Windows（管理员身份）
C:\AuthSys\authsys.cmd status     # 也可以 restart / stop / start / log
```

一键安装的机器上**没有全局的 `node` / `npm`**（Node.js 在安装目录的 `runtime` 里）。下文手动部署的章节里写的 `npm run backup`、`npm run sign-key -- <命令>`、`node scripts/...`，在这样的机器上换成：

```bash
# Linux（root）
systemctl start authsys-backup                          # 马上备份一次：和每天 3 点那次一样，以运行账号执行；结果看 journalctl -u authsys-backup -n 20
cd /opt/authsys/server
../runtime/bin/node scripts/backup.mjs                  # 即 npm run backup。用 root 执行也行，脚本会把备份文件交还给运行账号
../runtime/bin/node scripts/backup.mjs --decrypt data/backups/<文件名>.db.enc    # 解密一份加密的备份
../runtime/bin/node scripts/sign-key.mjs show           # 即 npm run sign-key -- show；standby / promote 同理
```

```powershell
# Windows（管理员身份）
Start-ScheduledTask -TaskName 'AuthSys Backup'          # 马上备份一次
cd C:\AuthSys\server
..\runtime\node.exe scripts\backup.mjs                  # 即 npm run backup
..\runtime\node.exe scripts\backup.mjs --decrypt data\backups\<文件名>.db.enc
..\runtime\node.exe scripts\sign-key.mjs show           # standby / promote 同理
```

重启服务：Linux `systemctl restart authsys`，Windows `C:\AuthSys\authsys.cmd restart`。

Windows 卸载：`... -File $env:TEMP\authsys-install.ps1 -Uninstall`（保留数据目录 `server\data`、`server\.env` 和历次升级前的数据副本 `upgrade-backups`；加 `-RemoveData` 连数据一起删）。`-Dir` 指的不是 AuthSys 的安装目录时，脚本什么都不动、直接退出。

**国内服务器**下载 Node.js 慢：Linux 加 `--node-mirror https://npmmirror.com/mirrors/node`，Windows 加 `-NodeMirror https://npmmirror.com/mirrors/node`。

**HTTPS**：一键安装出来的是 HTTP。客户端和服务端之间的通信本身是加密的、握手有签名，不受影响；但登录管理后台时密码是明文传输的。正式使用前建议按第 5 节在前面加 Nginx / Caddy 配 HTTPS，把端口改成只监听本机（`server/.env` 里 `HOST=127.0.0.1`、`PORT=8080`），并把反代设置改成 `TRUST_PROXY=127.0.0.1`。

### 发布安装包（给部署者用）

一键安装脚本从一个下载地址取发布包。在开发机上打包：

```bash
node scripts/package.mjs --base-url https://<下载地址>
```

产物在 `release/`：`authsys-<版本>.tar.gz` 与 `authsys-latest.tar.gz`（构建好的服务端带运行依赖、后台前端、部署脚本，Linux 和 Windows 通用，约 5 MB）、两个 `.sha256`、写好了下载地址的 `install.sh` 与 `install.ps1`。把这些文件原样放到 `--base-url` 指向的地方（公开的 GitHub Releases、对象存储、自己的网站都行）。安装脚本下载发布包后会核对 sha256，对不上就停；下载地址上没有 `authsys-latest.tar.gz.sha256` 也会停（多半是文件没传全）。确认发布包来源可靠、就是不想校验时，Linux 加 `--skip-checksum`，Windows 加 `-SkipChecksum`。

不想放到网上：把 `release/` 里的发布包和安装脚本一起拷到服务器，`bash install.sh --package authsys-1.0.0.tar.gz`（Windows：`powershell -ExecutionPolicy Bypass -File .\install.ps1 -Package .\authsys-1.0.0.tar.gz`）。

---

下面是手动部署的完整步骤（自己装 Node、写 `.env`、配 systemd 和 Nginx），也是上线前该核对的清单。用一键安装的话，第 1–4 节脚本已经做了；后面章节里的 `npm run ...`、`node scripts/...` 在一键安装的机器上怎么写，见上面「日常管理」。Windows 服务器的手动部署见文末。

## 0. 上线前检查清单

| 项目 | 要求 | 怎么确认 |
|---|---|---|
| Node 版本 | ≥ 22.13（推荐 24 LTS 或更新；`node:sqlite` 内置） | `node -v` |
| 管理员密码 | 系统没有默认账号：超级管理员在安装向导里设，或由 `ADMIN_PASS` 建。用的必须是强密码，不能是 `admin123` 这类人人都会试的 | 「系统设置」页安全检查为绿色；要改：登录后台 → 右上角「修改密码」 |
| 登录验证码 | `LOGIN_CAPTCHA=auto`（默认）或 `always` | `.env` |
| 反向代理信任 | 在 Nginx 之后：`TRUST_PROXY=127.0.0.1`（反代的 IP / CIDR 列表，**不要用 true**，true 会信任客户端伪造的 X-Forwarded-For）；直接暴露：留空 | `.env`，启动日志与「系统设置」页没有 TRUST_PROXY 相关警告 |
| 监听地址 | 在反代之后只监听本机：`HOST=127.0.0.1` | `.env` |
| HTTPS | 由 Nginx / Caddy 终止 TLS | 浏览器打开 `https://域名/admin/` |
| 签名私钥 | `server/data/server_sign_key.pem` 已备份到别处 | 这把钥匙丢了，所有已发布的客户端都无法再握手 |
| 备份 | `npm run backup` 可执行，且加入了定时任务 | `ls server/data/backups/` |
| 客户端 | 硬编码的是**生产服务端**的签名公钥与域名 | 「系统设置」页复制公钥 |
| 防破解 | 程序至少有一样核心数据或逻辑来自服务端；登记了最终发布文件的指纹 | `docs/防破解接入指南.md` 第 9 节的清单；后台「防破解」页 |
| 备用签名密钥 | 已生成备用密钥，客户端内置了「当前 + 备用」两把公钥；备用私钥另存了一份到服务器以外 | 「系统设置」页有备用公钥（没有就点「生成备用密钥」）。见第 8 节 |
| 备份口令 | 备份要拷到别的机器时设了 `BACKUP_PASSPHRASE`，口令另外记在别处 | `ls server/data/backups/` 里是 `.db.enc` |
| IP 白名单 | 白名单只豁免业务接口的限流；后台登录、验证码、握手对白名单 IP 照常限流 | 后台「黑名单」页的白名单；不要把反代或公共出口 IP 加进去 |

## 1. 服务器准备

```bash
# Ubuntu / Debian
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs nginx git
sudo useradd -r -m -s /usr/sbin/nologin authsys
sudo mkdir -p /opt/authsys && sudo chown authsys:authsys /opt/authsys
```

## 2. 拉取与构建

```bash
sudo -u authsys -H bash
cd /opt/authsys
git clone <你的仓库地址> .
cd admin-web && npm ci && npm run build     # 产物 admin-web/dist，服务端启动时托管到 /admin/
cd ../server && npm ci && npm run build     # 产物 server/dist
```

> 也可以在本机构建后把整个目录（含 `admin-web/dist`、`server/dist`、`server/node_modules`）打包上传；服务器上不需要 TypeScript。

## 3. 配置 `server/.env`

从 `server/.env.example` 复制后至少改这些：

```ini
HOST=127.0.0.1            # 只给本机的 Nginx 访问
PORT=8080
DATA_DIR=./data           # SQLite、签名私钥、JWT 密钥、备份都在这里
# ADMIN_USER / ADMIN_PASS 可以不写：不写就在第一次打开后台时进安装向导设置管理员。
# 写了就在空库上直接建这个管理员、跳过向导（无人值守部署用），之后改这里不会改密码
TRUST_PROXY=127.0.0.1     # 在 Nginx 之后必须设置：填反代的 IP，不要填 true
LOGIN_CAPTCHA=always      # 对外部署建议一律要求验证码；auto = 连续失败 3 次后要求
LOG_LEVEL=info
```

可选的几项：`BACKUP_PASSPHRASE` 备份加密口令（第 6 节）；`METRICS_TOKEN` 开放 Prometheus 指标（第 10 节）；`LOG_RETENTION_DAYS` / `LOG_RETENTION_OP_DAYS` 操作日志保留天数（默认 30 / 365）。

其余限流参数按默认即可；只有客户端量很大时才调 `RATE_*`。`ADMIN_JWT_SECRET` 留空会在首次启动自动生成到 `data/jwt.secret`，不需要手填。

两个需要自己拿主意的开关：`IP_GEO=ip-api` 会把在线用户 / 日志里的 IP 发给 ip-api.com 查归属地（默认 off，且 ip-api 免费接口只有明文 HTTP）；`RESOURCE_MAX_MB`（默认 20）是资源文件单个上限，Nginx 的 `client_max_body_size` 要比它大（示例配置已设 25m）。`TRIAL_PER_IP_PER_DAY`（默认 50）限制同一 IP 每天新建多少条试用记录，网吧 / 校园网这类共享出口多的场景可以调大。

云函数代码以服务端进程的权限执行，只有 `super_admin` 能写；给别人开 `admin` 账号不等于给他服务器。

## 4. 托管进程

### systemd（推荐）

```bash
sudo cp /opt/authsys/deploy/authsys.service /etc/systemd/system/authsys.service
# 按需修改 User / WorkingDirectory / node 路径（which node）
sudo systemctl daemon-reload
sudo systemctl enable --now authsys
sudo journalctl -u authsys -f          # 看启动日志：签名公钥、安全检查
```

### pm2（备选）

```bash
npm i -g pm2
cd /opt/authsys/server && pm2 start ../deploy/ecosystem.config.cjs && pm2 save && pm2 startup
```

无论哪种方式都**只能单实例**：在线会话保存在进程内存里，多实例会互相看不见对方的会话。

### 停止与重启时的在线会话

正常停止服务端时，它会先处理完在途请求，再把在线会话存进数据库，下次启动恢复——重启、升级时在线客户端不会掉线（启动横幅会打印「恢复会话: N 个」）。前提是进程收到的是「请退出」而不是被直接杀掉：

| 托管方式 | 是否满足 |
|---|---|
| systemd | 满足：`systemctl restart / stop` 发 `SIGTERM`，示例单元里 `TimeoutStopSec=15` |
| pm2 | 用仓库里的示例配置即可：`shutdown_with_message: true`（发 `shutdown` 消息，Windows 上也有效）、`kill_timeout: 10000` |
| 控制台直接运行 | `Ctrl+C` 满足；直接关窗口、`kill -9`、任务管理器结束进程不满足 |
| NSSM | 默认先发 `Ctrl+C`，满足；把「超时后强杀」的等待时间留到 10 秒以上 |

进程崩溃或被强杀时没有保存，客户端会收到「会话无效」并自动重新登录。停机超过 10 分钟的不恢复。

## 5. Nginx + HTTPS

```bash
sudo cp /opt/authsys/deploy/nginx.conf.example /etc/nginx/sites-available/authsys
sudo ln -s /etc/nginx/sites-available/authsys /etc/nginx/sites-enabled/
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d auth.example.com      # 自动签发并改写 ssl_certificate
sudo nginx -t && sudo systemctl reload nginx
```

验证：

```bash
curl https://auth.example.com/api/v1/time          # {"ts":...}
curl https://auth.example.com/api/v1/public-key    # 与「系统设置」页的公钥一致
curl https://auth.example.com/healthz              # {"status":"ok"}
```

浏览器打开 `https://auth.example.com/admin/`：第一次会进入安装向导（安装码在服务端启动日志里，或看数据目录下的 `install.code`），在里面设置超级管理员；`.env` 里写了 `ADMIN_PASS` 的，用它登录后**立刻修改密码**。然后看「系统设置」页的安全检查是否为绿色。

## 6. 备份与恢复

`server/data/` 里有全部卡密明文、管理员与代理的口令哈希、签名私钥。服务端启动时会把数据目录收紧到 700、数据库文件 600，systemd 单元里也设了 `UMask=0077`；自己用别的方式托管时请确认同机的其他账号读不到这个目录，备份拷到别处后同样注意权限。

需要备份的是 `server/data/` 和 `server/.env`：

| 文件 | 作用 | 丢失后果 |
|---|---|---|
| `authsys.db`（及 `-wal` / `-shm`） | 全部业务数据 | 卡密、代理、余额全部丢失 |
| `server_sign_key.pem` | 服务端签名私钥 | 只内置了这一把公钥的客户端无法握手，必须重新发版；内置了备用公钥的可以换钥（第 8 节） |
| `server_sign_key.next.pem` | 备用签名私钥（有的话） | 失去换钥的后路；重新生成后要再发一版客户端 |
| `resources/` | 资源文件的内容（不在数据库里） | 资源文件下载返回 404，需要重新上传 |
| `jwt.secret` | 后台 token 密钥 | 只是所有人需要重新登录 |
| `settings.env` | 安装向导里的设置（反代信任、登录验证码、备份口令等，有的话） | 这些设置回到默认值：反代后面看到的全是反代的 IP，备份不再加密 |
| `server/.env` | 配置（可能含 `ADMIN_JWT_SECRET`、反代与限流设置） | 换机器时要重新配置 |

`npm run backup`（在 `server` 目录）用 `VACUUM INTO` 在线生成一份一致的数据库副本到 `data/backups/authsys-日期-时间.db`，保留最近 14 份（`--keep N` 可改），并把密钥文件和 `.env`（备份目录里叫 `env`）复制到备份目录，内容变了会覆盖；资源文件复制到备份目录的 `resources/`（只复制还没有的，所有保留着的备份都不再用到的会被清掉）。服务运行中可以执行。

一键安装的机器没有全局的 `npm`：`systemctl start authsys-backup`（Windows：`Start-ScheduledTask -TaskName 'AuthSys Backup'`）马上备份一次，或者在 `server` 目录执行 `../runtime/bin/node scripts/backup.mjs`（Windows：`..\runtime\node.exe scripts\backup.mjs`）。用 root 手动执行也可以：脚本结束时会把备份目录里的文件交还给数据目录的属主，不影响运行账号每天的自动备份。

**加密**：在 `server/.env` 里设 `BACKUP_PASSPHRASE=一段口令` 后，数据库备份、密钥、`env` 都以 AES-256-GCM 加密落盘（文件名多 `.enc`），备份文件单独泄露不等于卡密泄露。口令要另外记在别处——和备份放在一起等于没加密，忘了口令备份就解不开。资源文件不加密（本来就是发给客户端的内容）。换口令之后，新的数据库备份和密钥文件都用新口令（密钥文件每次备份都重新加密）；换之前的旧数据库备份仍然要用旧口令解。

定时任务（每天 3 点，并把备份目录同步到别的机器 / 对象存储）：

```cron
# 放在 authsys 用户的 crontab 里（sudo -u authsys crontab -e），避免备份文件归 root 所有
0 3 * * * cd /opt/authsys/server && /usr/bin/node scripts/backup.mjs >> data/backups/backup.log 2>&1 && rsync -a data/backups/ backup-host:/backups/authsys/
```

恢复：

```bash
sudo systemctl stop authsys
cd /opt/authsys/server/data
rm -f authsys.db-wal authsys.db-shm
# 备份是加密的（.db.enc）就先解密，得到同名的 .db；密钥、settings.env 和 env 同理（各自的 .enc 解一次）：
#   (cd .. && node scripts/backup.mjs --decrypt data/backups/authsys-20261105-030000.db.enc)
#   一键安装的机器没有全局的 node，把上面的 node 换成 /opt/authsys/runtime/bin/node
cp backups/authsys-20261105-030000.db authsys.db
rm -rf resources && cp -r backups/resources resources   # 资源文件的内容；里面的 manifest.json 可以删
rm -f backups/authsys-20261105-030000.db                # 解密出来的明文库用完就删
# 下面四行是换机器恢复时才需要的（原机器恢复时这些文件本来就在）
cp backups/server_sign_key.pem backups/jwt.secret .
if [ -f backups/server_sign_key.next.pem ]; then cp backups/server_sign_key.next.pem .; fi   # 备用签名私钥：客户端内置了它的公钥，丢了就没有换钥的后路
if [ -f backups/settings.env ]; then cp backups/settings.env .; fi   # 安装向导里的设置：漏了它，反代信任、验证码、备份口令会悄悄回到默认值
cp backups/env ../.env
sudo chown -R authsys:authsys /opt/authsys/server/data /opt/authsys/server/.env   # 以 root 操作后把属主还给服务用户
sudo systemctl start authsys
```

## 7. 升级

**从本机一条命令升级**（本机构建、打包、通过一条 ssh 连接传过去并执行）：

```bash
node scripts/deploy.mjs root@你的服务器 --build
```

密码由 ssh 自己向你要（配了密钥就不问），脚本不经手。远端按「检查（含 `/root` 剩余空间够不够放备份）→ 装依赖 → 停服务 → 备份数据目录到 `/root` → 换文件（旧文件挪到 `/root/authsys-old-<时间>`）→ 启动 → 等健康检查」执行。出错时按停在哪一步分别处理：停服务之前出错，线上完全没动；停了服务、还没换文件时出错（比如备份没打完），脚本自己把旧版本重新启动；文件换到一半出错，打印怎么把旧文件挪回去（数据没动过，不用恢复）；新版本启动后没通过健康检查，打印完整的回退步骤（先停服务，再挪回文件、恢复数据目录）。全部输出同时写到 `/root/authsys-upgrade-<时间>.log`，ssh 中途断了脚本也会跑完，回头看这个文件。每次升级留下的备份和旧程序文件不会自动删，攒多了脚本会提醒你清理。服务器上不需要 git 和 TypeScript。应用目录、服务名、运行用户不是默认值时用 `--app` / `--service` / `--user` 指定；`--dry-run` 只看不做。

一键安装脚本装的服务器也可以这样升级：远端脚本用安装目录里自带的 Node.js（`/opt/authsys/runtime/bin`），不要求服务器上另外装 node / npm。换上去的程序文件（`server/dist`、`server/node_modules`、`server/scripts`、`admin-web/dist`、`deploy`）一律归 root、别人只读，运行账号改不了程序；所以用过这个脚本之后，不要再以运行账号在这些目录里 `git pull` / `npm ci`。

**或者在服务器上手动升级**：

```bash
cd /opt/authsys && git pull
cd admin-web && npm ci && npm run build
cd ../server && npm ci && npm run build
npm run backup                 # 升级前先备份
sudo systemctl restart authsys
```

`systemctl restart` 是正常停止，在线会话会保存并在启动后恢复，客户端不掉线。

数据库结构变更在启动时自动迁移，不需要手动执行 SQL：库里记着结构版本（「系统设置」页的「数据库结构：第 N 版」），每条迁移只跑一次，失败会回滚并拒绝启动。升级后看一眼启动日志（`[迁移] 数据库升到第 N 版`）有没有报错，再打开后台「系统设置」页。

**回退**：库升级之后旧版本的程序不认识新结构，会拒绝启动并说明原因。要回退版本，先把数据库从升级前的那份备份恢复（所以升级前那一步 `npm run backup` 不要省）。

## 8. 签名密钥轮换

客户端靠内置的服务端签名公钥确认「对面是真服务器」。只内置一把时，私钥丢了或泄露了，所有客户端都得重新发版。客户端可以内置两把——当前的和备用的，握手签名被任何一把验过都算通过。

**在后台做**：超级管理员打开「系统设置」页，在「备用公钥」下点「生成备用密钥」，备用公钥当场显示，不用重启。

**在服务器上做**（效果相同，后台登不上时用这个）：

```bash
cd /opt/authsys/server
npm run sign-key -- show        # 看当前公钥与备用公钥
npm run sign-key -- standby     # 生成备用密钥 data/server_sign_key.next.pem，打印它的公钥
sudo systemctl restart authsys  # 脚本改的是文件，要重启服务端才生效
```

一键安装的机器没有全局的 `npm`：把这一节的 `npm run sign-key --` 换成 `../runtime/bin/node scripts/sign-key.mjs`（同样在 `/opt/authsys/server` 目录）；Windows 在 `C:\AuthSys\server` 目录用 `..\runtime\node.exe scripts\sign-key.mjs`，重启用 `C:\AuthSys\authsys.cmd restart`。

不管用哪种办法生成：

1. 把 `data/server_sign_key.next.pem` 另存一份到这台服务器以外的地方。它和当前私钥放在同一个目录时，目录整个丢了或泄露了，两把是一起没的。
2. 把「当前公钥 + 备用公钥」都内置进客户端发版：`cfg.server_sign_pub_b64 = 当前`，`cfg.server_sign_pub_backup_b64 = 备用`。
3. 需要换钥时（当前私钥泄露或丢失），等内置了两把公钥的客户端版本铺开之后转正。在后台：「系统设置」页点「备用密钥转正…」，输入自己的登录密码确认，当场生效，在线用户不掉线；然后再点一次「生成备用密钥」。在服务器上：

```bash
npm run sign-key -- promote     # 备用密钥转正；原来的当前密钥另存为 server_sign_key.retired-<时间>.pem
sudo systemctl restart authsys
npm run sign-key -- standby     # 生成新的备用密钥，随下一个客户端版本发出去
```

转正之后，只内置了旧公钥的客户端握手失败，而且撤不回来；配合应用的「最低可用版本」可以让它们看到更新提示。原来的私钥会另存为 `data/server_sign_key.retired-<时间>.pem`，泄露的旧私钥文件请到服务器上直接删掉。

后台的转正除了要超级管理员，还要再输一次密码：后台没有走 HTTPS、或者管理员密码太弱的时候，别人拿到登录状态就能点这个按钮。这两项先处理掉（第 0 节）。

## 9. 客户端接入

1. 后台「系统设置」页复制**服务端签名公钥**（Base64），连同生产域名硬编码进客户端。
2. C++：把 `sdk/cpp/authsys.h` 和 `sdk/cpp/authsys.cpp` 两个文件加进工程，`#include "authsys.h"`；接入方式照着示例程序写：`sdk/cpp/example/license.cpp`（登录、心跳、环境检测）和 `product.cpp`（核心数据与算法来自服务端），先读 `sdk/cpp/example/README.md`；`sdk/cpp/README.md` 有 API 说明。
3. 客户端流程：`login(卡密)` → 后台心跳线程（`heartbeat`）→ 心跳返回任何错误码（1002 封禁 / 1003 到期 / 1010 被踢 / 1023 冻结 …）立即退出 → 需要时 `getVars` 取远程变量、`checkUpdate` 检查更新。
4. 换域名 = 必须重新发版客户端。换签名密钥：客户端内置了备用公钥就不用发版（第 8 节），否则也要。`server_sign_key.pem` 一定要备份。
5. 修了客户端里的安全问题之后，给新客户端提一个版本号，在应用设置里把「最低可用版本」设成它：旧版本登录不了，已经在线的也会在下一次心跳被要求更新。
6. 发版前用测试应用跑通：试用、登录、心跳被踢、封禁、到期、解绑、后台补时后重新登录。

## 10. 日常运维

- 日志：`journalctl -u authsys`（或 `pm2 logs authsys`）；后台「操作日志」自动清理：客户端日志保留 `LOG_RETENTION_DAYS` 天（默认 30），管理员与代理的操作记录保留 `LOG_RETENTION_OP_DAYS` 天（默认 365）；日志页可以按筛选条件导出 CSV。
- 监控：`GET /healthz` 作为存活探针（进程活着且数据库可读返回 200，否则 503）；在 `.env` 设 `METRICS_TOKEN`（至少 16 个字符）后，`GET /metrics`（带 `Authorization: Bearer <令牌>`）给出 Prometheus 指标：版本、运行时长、内存、会话数与上限、各应用在线数、各状态卡数、今天各类日志条数。示例 Nginx 配置只允许本机访问 `/metrics`。
- 限流命中会返回 HTTP 429 / `code 1016`；客户端量大时按 IP 调整 `RATE_API_PER_MIN`。
- 遇到问题先 `npm run backup`（一键安装的机器：`systemctl start authsys-backup`，Windows：`Start-ScheduledTask -TaskName 'AuthSys Backup'`），再操作。

## 11. Windows 服务器

- 构建步骤相同（PowerShell 下 `npm ci && npm run build`）。
- 托管：`pm2`（`npm i -g pm2 pm2-windows-startup`）或 NSSM 把 `node dist/index.js` 注册成服务，工作目录设为 `server`。
- 反向代理：IIS ARR 或 Caddy（`caddy reverse-proxy --from auth.example.com --to 127.0.0.1:8080`，自动 HTTPS），同样设置 `TRUST_PROXY=127.0.0.1`、`HOST=127.0.0.1`。
- 备份：任务计划程序每天执行 `node scripts\backup.mjs`。
- 停止服务时让进程正常退出（pm2 用仓库里的示例配置；NSSM 默认先发 Ctrl+C），在线会话才会保存，见第 4 节。Windows 上文件权限靠目录的 ACL，脚本里的 chmod 不起作用。
