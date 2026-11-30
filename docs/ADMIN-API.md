# 管理后台 / 代理后台 API

本文描述后台接口的行为：管理后台 `/admin/api/*`、代理后台 `/agent/api/*`，以及运维接口和安装向导接口。后台前端（`admin-web/`）和服务端共同遵守它；自己写脚本调后台也看这里。

- 每个接口只在一处说明。跨接口的规则（响应格式、鉴权、角色、限流、代理的计费与权限模型）集中在第 0 节，后面只引用。
- 客户端协议（`/api/v1/*`）见 `docs/PROTOCOL.md`。

目录：

- [0. 通用约定](#0-通用约定)
- [1. 管理后台 `/admin/api`](#1-管理后台-adminapi)
- [2. 代理后台 `/agent/api`](#2-代理后台-agentapi)
- [3. 错误码](#3-错误码)
- [4. 操作日志的 action](#4-操作日志的-action)
- [5. 运维接口](#5-运维接口)
- [6. 安装向导接口 `/install/api`](#6-安装向导接口-installapi)
- [7. 客户端协议接口 `/api/v1`](#7-客户端协议接口-apiv1)

---

## 0. 通用约定

### 0.1 响应格式与 HTTP 状态

接口返回 JSON：

```json
{ "code": 0, "msg": "ok", "data": ... }
```

`code` 为 0 表示成功。失败时 `code` 是 HTTP 状态码或第 3 节的业务码，`msg` 是可以直接展示的中文说明，个别失败带 `data`（登录失败时的 `need_captcha`）。参数校验不通过时 `msg` 形如 `字段: 原因; 字段: 原因`。

| HTTP | `code` | 什么时候 |
|---|---|---|
| 200 | 0 | 成功 |
| 400 | 400，或 2001 / 2002 / 2003 / 2005 | 参数不对，或业务规则不允许（`msg` 是具体原因）。请求体不是合法 JSON 时为 `{ code: 400, msg: "bad request" }` |
| 401 | 401 | 没带令牌、令牌过期或已失效；登录时用户名或密码错误。前端收到后清掉令牌回登录页 |
| 403 | 403，或 2004 / 2006 | 角色无权限；代理已冻结或到期（2004）；代理没有这项能力（2006） |
| 404 | 404 | 对象不存在，或路径不存在（`{ code: 404, msg: "not found" }`） |
| 410 | 410 | 只有安装向导接口会返回：已经安装过了 |
| 413 / 415 | 同 HTTP 状态 | 请求体超过上限 / 不支持的 `Content-Type` |
| 429 | 1016 | 限流（`msg` 为「请求过于频繁」） |
| 429 | 429 | 登录：这个账号失败次数过多，暂时拒绝（见 0.5） |
| 500 | 500 | 服务端自己出错，`{ code: 500, msg: "internal error" }`，细节只进服务端日志 |

所有错误都是这个结构，不会出现 Fastify 默认的 `{ statusCode, error, message }`——默认的错误体会把原始错误信息带给调用方。

不套这层 JSON 的只有：文件下载（卡号导出、日志导出、资源文件下载，失败时仍是上面的 JSON）、`/healthz`、`/metrics`。

### 0.2 鉴权

请求头 `Authorization: Bearer <token>`。管理员和代理是两套独立的登录和令牌，不能互用。令牌由登录接口签发，有效期 12 小时。

不需要令牌的接口：两端的 `login` 与 `captcha`、`/healthz`、`/install/api/*`。`/metrics` 用它自己的令牌（见第 5 节）。

令牌每次请求都和数据库核对，不只看签名和有效期：

- 账号被删除，或令牌签发之后改过 / 被重置过密码 → 401。所以改密码、重置密码之后旧令牌立即失效；自己改密码的接口会返回一枚新令牌，当前会话不掉线。
- 管理员的角色以数据库里的为准：被改角色后，下一个请求就按新角色判断。
- 代理还要求状态为 `enabled` 且没到期，并且所有上级也是如此——上级被冻结、删除或到期时，整棵子树一起停用。不满足时返回 HTTP 403、`code 2004`。

鉴权在解析请求体之前做，没登录的请求不会先被读进几 MB 的请求体。

### 0.3 管理员角色

| 角色 | 能做什么 |
|---|---|
| `super_admin` | 全部 |
| `admin` | 除「仅 super_admin」的接口外全部 |
| `viewer` | 只读，外加对卡密的四种操作：封禁、解封、解绑设备、改备注 |

每个接口要求的角色写在各节表格的「角色」一列：

- **任意**：三种角色都可以（含 `viewer`）。
- **admin 以上**：`admin` 与 `super_admin`，`viewer` 调用返回 403。
- **super_admin**：只有 `super_admin`，其余 403。这一档是管理员账号管理、云函数的增删改与在线测试、签名密钥。云函数代码以服务端进程的权限执行，改它等于改服务端代码；签名密钥转正会让只认旧公钥的客户端全部握手失败。

有几个「任意」档的接口对 `viewer` 再收紧，表格里标成「任意（viewer 受限）」：

- `POST /admin/api/cards/batch`：`viewer` 只能用 `ban`、`unban`、`unbind`、`set_note`，并且 `ban` 不能带 `freeze: true`（那是封禁的同时冻结，冻结不在它的权限里），否则 403。
- `POST /admin/api/cards/rebind`、`POST /admin/api/sessions/kick`、`POST /admin/api/sessions/:id/kick`：`viewer` 一律 403。
- `POST /admin/api/cards/unbind-device`：`viewer` 可以用。

至少保留一个 `super_admin`：最后一个不能被降级或删除（400）。

### 0.4 请求参数

- **请求体**是 JSON（`Content-Type: application/json`），空请求体也接受。请求体里多余的字段被忽略，名为 `__proto__` 的键被丢弃。默认上限 512 KB；导入卡密 4 MB、批量导入变量 12 MB、上传资源文件按 `RESOURCE_MAX_MB`。
- **路径里的数字 id**（`/admin/api/agents/:id`、`/admin/api/card-types/:id` 这一类）必须是正整数，其他写法一律 400。不是数字 id 的路径参数：`:appId` 是应用的 `app_id`；`:key` 是卡号；`:name`、`:dataKey` 是名字；在线会话接口的 `:id` 是 32 位十六进制的会话号。
- **查询参数**都按单个字符串处理；同一个参数出现多次（`?a=1&a=2`）取最后一个。
- **分页**：请求 `page`（从 1 开始）、`page_size`（默认 20，操作日志两个接口默认 50；最大 200），不合法的值按默认处理。响应 `{ total, page, page_size, items }`。
- **时间**是 Unix 毫秒。`null` 表示不限 / 永久。
- **金额**是整数，单位「分」（100 = 1.00 元）。前端展示时除以 100，保留两位小数。
- **卡号**入库即大写；接口收到的卡号先去掉首尾空白再转大写，所以粘贴来的小写卡号也能匹配。
- **模糊搜索**（各列表的 `q`）是「包含」匹配，输入里的 `%`、`_` 按字面处理。
- **布尔字段**：列表接口返回 `true` / `false`。写接口返回的应用、卡种、应用公告对象是库里的那一行，布尔字段在那里是 `0` / `1`。
- 修改类的 `PUT` 接口除非特别说明都是**整体覆盖**：没带的字段取默认值，而不是保持原值。

### 0.5 登录、验证码与限流

管理员登录 `POST /admin/api/login` 和代理登录 `POST /agent/api/login` 走同一套流程，按下面的顺序检查：

| 顺序 | 情况 | HTTP | `code` | `data` |
|---|---|---|---|---|
| 1 | 这个账号失败次数过多，暂时拒绝（不再校验密码） | 429 | 429 | — |
| 2 | 需要验证码，但没带、填错或已过期 | 400 | 400 | `{ need_captcha: true }` |
| 3 | 用户名或密码错误 | 401 | 401 | `{ need_captcha }`：下次是否需要验证码 |
| 4 | （仅代理）账号已冻结 / 到期，或上级已冻结 / 到期 | 403 | 2004 | — |

用户名不存在和密码错误的响应完全一样（耗时也一样），不能用来探测账号是否存在。这种失败记 `admin_login_fail` / `agent_login_fail` 日志。

**验证码**。`GET /admin/api/captcha` 与 `GET /agent/api/captcha` 返回 `{ mode, required, id?, svg? }`：

- `mode` 是 `LOGIN_CAPTCHA` 的值：`off`（不启用，此时不返回 `id` / `svg`）、`auto`（默认）、`always`。
- 每次调用生成一张新的：4 个字符（大写字母和数字，不含 `0 O 1 I`，校验时不分大小写），5 分钟有效，无论对错只能用一次。登录时放在 `captcha_id` / `captcha_code` 里。
- `svg` 是 SVG 源码，前端当图片显示。里面没有文本节点：每一笔是一个 `<path>`，坐标已经做过旋转和抖动，并和干扰线打乱了顺序——有文本节点的话一条正则就读出来了。
- `required` 为 `true`（`always` 模式）时前端一开始就显示验证码；`auto` 模式下前端在登录响应的 `need_captcha` 为真之后再显示。

`auto` 模式下什么时候要验证码（都以「最近一次失败后的 15 分钟」为窗口）：同一 IP 对同一账号连续失败 3 次；或者同一账号不管来自哪个 IP 累计失败 10 次（分布式撞库时按 IP 计数没有用）。

**按账号的失败上限**。同一账号累计失败 30 次（任意来源 IP）后，窗口内的登录直接返回 429，不再校验密码——撞库的速度被压到每账号每 15 分钟 30 次，换 IP 也没用。本次进程运行期间成功登录过这个账号的 IP（每账号记最近 10 个）不受这条限制，否则攻击者可以借此把真正的管理员锁在门外。

登录成功即清零这个账号的失败计数。代理要真的登录进去（没被冻结、没到期）才清。管理员和代理的计数分开记：两张表里可以有同名账号，共用计数的话，代理用同名账号成功登录一次，就把管理员账号的失败计数清掉了。计数都在内存里，重启清零。

**限流**都按 IP、每分钟计，超出返回 HTTP 429、`code 1016`：

| 范围 | 上限 | 白名单 IP 是否豁免 |
|---|---|---|
| 全部接口合计 | `RATE_GLOBAL_PER_MIN`，默认 600 | 豁免 |
| 两端的 `login` | `RATE_LOGIN_PER_MIN`，默认 10 | 不豁免 |
| 两端的 `captcha` | 30 | 不豁免 |
| 要验密码的接口：`POST /admin/api/password`、`POST /agent/api/password`、`POST /admin/api/admins`、`PUT /admin/api/admins/:id`、`POST /admin/api/sign-key/promote` | 10 | 不豁免 |
| `POST /install/api/check`、`POST /install/api/finish` | 10 | 不豁免 |

白名单 IP（1.14）的本意是自己办公室、代理的固定 IP 不被业务接口的限流误伤。登录、验证码和要验密码的接口不跟着豁免：否则白名单 IP 后面的任何人都能不限速地试后台密码。要验密码的接口单独限速，是因为验一次密码是一次几十毫秒的同步计算，拿到令牌的人也不该能借它不限速地试密码。

### 0.6 代理模型

代理是给下游分销商用的账号：自己有余额，用余额制卡，可以发展下级。管理端（1.17）和代理端（第 2 节）的接口都遵守下面这些规则。

**层级与子树**

- 代理组成一棵树。`parent_id` 为 `null` 的是一级代理，由管理员创建；`level` 从 1 起，`path` 形如 `/5/12/`（从一级到自己的 id）。
- 最大层级由 `MAX_AGENT_LEVEL` 决定（默认 3，必须是 1–50 的整数，否则服务端拒绝启动）。
- 「子树」= 自己加全部下级。代理只看得到、操作得了子树里的东西：卡密按生成者（`owner_agent_id`）归属；下级账号只有直属上级能改。

**状态**

- `status` 为 `enabled`、`frozen`、`deleted` 之一。冻结或到期（`expire_at` 已过）的代理不能登录，已有令牌的请求返回 403 / 2004；上级冻结、到期或被删除时整棵子树同样停用。
- 冻结记来源：管理员冻结的代理，上级代理不能解冻（400），也不能删除。管理员对已经被上级冻结的代理再冻结一次，就接管成管理员来源。
- 删除是软删除：要求已冻结、没有未删除的下级、余额为 0。删除后不能登录，列表默认不显示，流水和卡的归属保留。已删除的代理不能再修改、充值、设授权、重置密码（400）。

**计费**

- 每个卡种有一个基础价 `price`。
- 「代理 × 卡种 → 单价」是一张表：有这一行，代理才有这个卡种的制卡权限；这一行的 `price` 为 `null` 表示按卡种基础价。此外卡种本身要启用（`enabled`）并允许代理制卡（`agent_allowed`），应用不能是停用状态。
- 一级代理的授权与单价由管理员定，下级的由直属上级定。
- **有效单价** = 自己这一行的单价与所有上级单价里最大的那个。写入时已经校验「下级单价不低于上级」，但上级后来涨价、或卡种基础价上调，会让下级比上级便宜，所以用的时候沿着上级链实时取最大。
- 制卡按有效单价从自己的余额扣费，卡上的 `cost` 记下这个单价。余额不足返回 2001。
- 上下级之间转余额 1:1。没有折扣、没有返利，上级的利润在线下结算。

**授权与单价的写入规则**（两端的 `PUT .../agents/:id/perms`，以及建代理时带的 `perms`）

- 请求体是 `[{ card_type_id, price }]`（`price` 为 `null` 表示按基础价；最多 1000 条），**全量替换**这个代理的授权。
- 有上级的代理以上级为界，不管是上级自己设还是管理员替他设：只能是上级拥有的卡种（否则 2005）；单价（`null` 按基础价算）不能低于上级的有效单价（400）——否则下级可以用更低的价、甚至 0 元无限制卡，余额这道配额就没用了。一级代理由管理员自由定价。
- 收回某个卡种时，整棵子树的这个卡种一并收回；传空数组就是全部收回，子树也全部收回。
- 卡种重复或不存在返回 400。

**能力开关 `caps`**

`caps` 是字符串数组，决定代理能做哪些操作。没有对应能力时接口返回 HTTP 403、`code 2006`。

| cap | 允许的操作 |
|---|---|
| `ban` | 封禁 / 解封卡密 |
| `unbind` | 解绑全部设备、解绑单台、换绑、给卡加解绑次数 |
| `freeze` | 冻结 / 解冻卡密；封禁时勾选「解封补时间」还需要它 |
| `sub_agents` | 新建、修改、删除下级，重置下级密码，转账，给下级授权与定价（读取下级的授权不需要能力） |
| `recycle` | 回收直属下级未使用的卡密；删除自己子树里未使用的卡 |
| `online` | 查看自己子树的在线会话并踢下线 |

- 管理员创建的一级代理缺省拥有全部能力。有上级的代理缺省等于上级的能力，并且只能是上级能力的子集（否则 400），管理员来改也一样。
- 收窄某个代理的能力时，子树里超出的能力一并去掉。

**其他以上级为界的字段**

- `expire_at`：下级的到期时间晚于上级时，取上级的（不报错）。
- `max_sub_agents`（可发展的直属下级数）：代理建下级时，超过自己名额的取自己的；代理改下级时，不能抬到自己的名额之上，管理员给过更高的保持不动。否则名额只有 1 个的代理可以建一个名额很大的下级，再用它无限建号。管理员设置时不受这条限制。

**对代理隐藏的信息**

- 管理员的账号名不出现在代理端：余额流水和单卡操作记录里，管理员显示为「平台」。
- 代理看单卡操作记录时，不在自己子树里的代理（也就是上级）显示为「上级代理」，不带账号名和来源 IP。
- 代理看不到写给自己的备注 `note`（那是管理员 / 上级自己看的）。

---

## 1. 管理后台 `/admin/api`

### 1.1 登录与当前账号

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| POST | `/admin/api/login` | 公开 | `{ username, password, captcha_id?, captcha_code? }` → `{ token, username, role }`。失败的几种情况见 0.5 |
| GET | `/admin/api/captcha` | 公开 | 登录验证码，见 0.5 |
| GET | `/admin/api/me` | 任意 | → `{ id, username, role }` |
| POST | `/admin/api/password` | 任意 | 改自己的密码：`{ old_password, new_password }`（新密码 6–128 位）→ `{ token }` |

改密码之后旧令牌全部失效，接口返回的新令牌供当前会话继续使用。原密码不对返回 400。成功记 `admin_password` 日志，原密码不对记 `admin_password_fail`。

### 1.2 管理员账号

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/admins` | super_admin | → `[{ id, username, role, created_at, last_login_at }]` |
| POST | `/admin/api/admins` | super_admin | `{ username, password, role, current_password? }` → 新建的账号（字段同上） |
| PUT | `/admin/api/admins/:id` | super_admin | `{ role?, password?, current_password? }`，只改带了的字段 → 改后的账号 |
| DELETE | `/admin/api/admins/:id` | super_admin | 删除 |

- `username` 为 3–32 位字母、数字、下划线，不可重复；`password` 6–128 位；`role` 为 `super_admin`、`admin`、`viewer` 之一。
- 不能修改自己的角色，不能删除自己，不能用 `PUT` 改自己的密码（改自己的密码走 `POST /admin/api/password`，那里要原密码）。
- **要再输一次自己的登录密码的操作**：新建 `super_admin`、把别人提成 `super_admin`、给任何管理员重设密码。请求体带 `current_password`（操作者自己的登录密码）；不带或不对返回 400，并记 `admin_reauth_fail` 日志。原因：这几个操作都会造出一个能登录的超级管理员，只凭令牌就能做的话，拿到令牌的人（没锁屏的电脑、被抓到的明文流量）可以先造一个账号，再用它去做签名密钥转正（1.3）那样本来要求密码的事。
- 被重设密码的管理员，原有令牌立即失效。

### 1.3 服务端信息与签名密钥

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/server-info` | 任意 | 见下 |
| POST | `/admin/api/sign-key/standby` | super_admin | 生成备用签名密钥 → `{ sign_pub, sign_pub_next }` |
| POST | `/admin/api/sign-key/promote` | super_admin | `{ password }` 备用密钥转正 → `{ sign_pub, sign_pub_next: null, retired }` |

`GET /admin/api/server-info` → `{ sign_pub, sign_pub_next, uptime_seconds, node, version, schema_version, warnings, ip_geo }`：

- `sign_pub`：当前签名公钥；`sign_pub_next`：备用签名公钥，没有生成时为 `null`。
- `version`：服务端版本号（如 `1.0.0`），启动横幅和后台「系统设置」页显示的都是它。
- `schema_version`：数据库结构版本。`node`：Node 版本。`uptime_seconds`：进程已运行秒数。
- `warnings`：安全检查结果（字符串数组），空数组表示没有问题。检查的是：有管理员在用弱口令 `admin123`、`ADMIN_JWT_SECRET` 太短、登录验证码关闭、反向代理信任设置不当。只对 `super_admin` 返回内容，其他角色恒为 `[]`——里面会点名哪个账号在用弱口令。结果缓存 60 秒。
- `ip_geo`：是否开启了 IP 归属地（1.21），前端据此决定是否显示归属地列。

**签名密钥**。两个接口都当场生效，不用重启；和在服务器上执行 `npm run sign-key` 做的是同一件事。

- 生成备用密钥只是多放一把钥匙，不影响任何客户端；`server-info` 的 `sign_pub_next` 立刻有值。已经有备用密钥时返回 400，不覆盖。私钥只写进数据目录的 `server_sign_key.next.pem`，不经接口返回。
- 转正之后的握手用新密钥签名：只内置了旧公钥的客户端握手失败（SDK 报签名校验不通过），内置了两把的不受影响，已经建立的会话照常心跳。**撤不回来**，所以除了 `super_admin` 的令牌，还要在 `password` 里再输一次当前账号自己的登录密码。密码不对返回 400，没有备用密钥返回 400。`retired` 是原私钥另存的文件名。
- 日志：`admin_sign_key_standby`、`admin_sign_key_promote`（`detail` 带新旧公钥与 `retired`）、`admin_sign_key_promote_fail`（密码不对）。
- 备用私钥仍然要另存一份到服务器以外，后台不提供下载，见 `docs/DEPLOY.md` 第 8 节。

### 1.4 统计

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/stats?tz_offset=` | 任意 | 概览页的数据 |

```json
{
  "apps": 1, "online": 3, "agents": 5, "trials": 12,
  "cards": { "total": 100, "unused": 50, "activated": 48, "active": 40, "expired": 8, "banned": 2, "frozen": 3 },
  "today_logins": 10, "today_activations": 3, "today_agent_sales": 1200,
  "today_hourly": [0, 0, 1, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "trend": [{ "date": "11/1", "activations": 2, "logins": 9, "made": 20 }],
  "per_app": [{ "app_id": "demo", "name": "演示", "cards": 100, "online": 3 }]
}
```

- `tz_offset` 是浏览器的 `Date.getTimezoneOffset()`（分钟，UTC 减本地，东八区是 `-480`）。「今天」和逐小时的桶按它算，和页面上别处显示的时间一致；不带或不合法时按服务器的时区。`/admin/api/agents/:id/stats` 与 `/agent/api/stats` 同样接受它。
- `agents` 不含已删除的代理；`trials` 是试用记录数（机器码数）。
- `cards.activated`：激活过的卡（`activated_at` 非空，含已到期、冻结、已封禁的）。`cards.active`：使用中（已激活、没到期、没冻结、没封禁）。`cards.expired`：已到期，包括冻结时剩余时长已为 0 的卡。`cards.frozen`：冻结中（任意来源）。冻结中的卡不算 `active`；冻结时还有剩余时长的也不算 `expired`。
- `today_activations`、`today_hourly`、`trend[].activations` 都按卡的 `activated_at` 统计，和代理端、`cards.activated` 同一口径。`today_hourly` 长度 24，下标是小时。
- `today_agent_sales`：今日代理制卡扣费合计（分）。
- `trend`：最近 7 天，`made` 是当天生成的卡数。

### 1.5 应用

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps` | 任意 | → `[App]`，全部应用 |
| POST | `/admin/api/apps` | admin 以上 | 应用的可写字段 → 新建的应用。同时自动生成 7 个默认卡种（小时卡、天卡、周卡、月卡、季卡、年卡、永久卡） |
| PUT | `/admin/api/apps/:appId` | admin 以上 | 可写字段（不含 `app_id`），整体覆盖 → 改后的应用 |
| DELETE | `/admin/api/apps/:appId` | admin 以上 | 删除应用 |
| POST | `/admin/api/apps/:appId/clone` | admin 以上 | 复制应用，见下 |
| GET | `/admin/api/apps/:appId/versions` | 任意 | 版本历史，新的在前 |
| POST | `/admin/api/apps/:appId/versions/:id/restore` | admin 以上 | 把这条历史恢复为当前的更新设置 → 应用 |
| DELETE | `/admin/api/apps/:appId/versions/:id` | admin 以上 | 删除一条历史记录 |
| POST | `/admin/api/apps/:appId/freeze` | admin 以上 | `{ note? }` 冻结整个应用 → `{ cards, sessions }` |
| POST | `/admin/api/apps/:appId/unfreeze` | admin 以上 | 解冻 → `{ cards }` |
| POST | `/admin/api/apps/:appId/unbind-all` | admin 以上 | 清掉这个应用所有卡的设备绑定 → `{ cards, devices }` |

应用对象：

```
id, app_id, name,
status                 -- enabled | disabled | maintenance
maintenance_msg        -- 维护中时给客户端看的话
latest_version, min_version, force_update(bool), update_url, update_notes, update_md5   -- 更新设置
heartbeat_interval     -- 心跳间隔（秒）
allow_multi_login(bool)
max_unbinds            -- 每张卡的自助解绑次数上限，-1 = 不限
unbind_deduct_hours    -- 每次自助解绑扣的小时数
trial_enabled(bool), trial_seconds   -- 试用开关与时长（秒）
integrity_mode         -- 程序指纹校验：off | log | enforce（见 1.16）
frozen_at              -- 应用冻结的时间，null = 没冻结
vars_version           -- 远程变量版本号
created_at
online                 -- 当前在线会话数
trials                 -- 试用记录数
```

可写字段与默认值（`PUT` 是整体覆盖，没带的字段回到默认值，`integrity_mode` 除外）：

| 字段 | 约束 | 默认 |
|---|---|---|
| `app_id` | 1–64 位字母、数字、下划线、横线，不可重复；建好后不能改 | 必填 |
| `name` | 1–100 字 | 必填 |
| `status` | `enabled` / `disabled` / `maintenance` | `enabled` |
| `maintenance_msg` | ≤ 500 | 空 |
| `latest_version`、`min_version` | ≤ 32 | `1.0.0`、空 |
| `force_update` | 布尔 | `false` |
| `update_url`、`update_notes`、`update_md5` | ≤ 1000、≤ 5000、≤ 64 | 空 |
| `heartbeat_interval` | 5–3600 | 30 |
| `allow_multi_login` | 布尔 | `false` |
| `max_unbinds` | -1–10000 | 3 |
| `unbind_deduct_hours` | 0–100000 | 0 |
| `trial_enabled`、`trial_seconds` | 布尔；60–31536000 | `false`、86400 |
| `integrity_mode` | `off` / `log` / `enforce` | 不带时保持原值（新建为 `off`） |

几项设置改了之后对在线客户端的影响（前三项在客户端下一次心跳或取变量时体现）：

- `status` 改成 `disabled` / `maintenance`：客户端收到 1006 / 1007（1007 带 `maintenance_msg`）。
- `min_version`：非空时，版本低于它的客户端登录、试用都被拒绝（1008），已经在线的也会下线——只在登录时检查的话，调高最低版本后旧版本客户端只要不退出就一直在线。版本号按 `.`、`-`、`+` 分段，每段取其中的数字来比，所以 `v2.0.0` 和 `2.0.0` 相等。
- `trial_enabled` 关掉：在线的试用会话下线（1020），不等各自的试用到期。
- `heartbeat_interval`：会话超过 3 倍心跳间隔没有心跳视为离线。已有的会话在下一次登录 / 试用成功时才换成新的间隔。

**删除应用**时，它的卡种、卡密、试用记录、变量、云函数、资源文件、公告、留言、版本历史、程序指纹、只属于它的黑白名单条目一并删除；在线会话立即下线（客户端收到 1006），不再占用在线统计。

**版本历史**。`PUT /admin/api/apps/:appId` 改动了更新设置（最新版本、最低版本、强制更新、下载地址、更新说明、MD5 里任何一项）时自动记一条，同一组值不重复记。每条为 `{ id, version, min_version, force_update, update_url, update_notes, update_md5, created_at, created_by }`。恢复某条历史本身也记一条；要恢复的记录不存在返回 400。

**复制应用**。请求 `{ app_id, name, copy_agent_perms? }`（新应用的 id 与名称）→ `{ app, card_types, vars, functions, resources, agent_perms }`（应用对象与各项复制的数量）。

- 复制：应用设置（含 `integrity_mode`）、卡种、远程变量（含定时生效时间与「试用可见」）、云函数（含每日上限与扣点）、资源文件。
- 不复制：卡密、公告、试用记录、黑白名单。
- `copy_agent_perms` 为 `true` 时，把代理对源应用各卡种的授权与单价，按卡种对应复制到新应用。

**冻结应用**。冻结后所有在线会话下线，客户端的登录、心跳、试用都返回 1023。所有已激活、未单独冻结的卡记下当前剩余时长并停止计时（`frozen_by = 'app'`）。`{ cards, sessions }` 是被冻结的卡数与下线的会话数。已经冻结时再冻结返回 400。

**解冻应用**。被应用冻结的卡恢复为「解冻时间 + 冻结前的剩余时长」；单独冻结的卡保持冻结；封禁中的卡先不恢复，等解封时再恢复。冻结期间试用也不计时：冻结时仍在试用中的记录，到期时间顺延冻结的时长。没冻结时调用返回 400。

冻结期间的几种边界情况（原因都是「谁也登录不了的时候不该继续计时」）：

- 冻结期间解封一张已激活的计时卡（手动解封，或有期限的封禁到期自动解封）：这张卡转为应用冻结，应用解冻时一并恢复。
- 冻结期间解冻一张单独冻结的卡：转为应用冻结，待应用解冻时恢复。
- 冻结期间导入的已激活卡按应用冻结处理。

**清理绑定**。`unbind-all` 解绑该应用所有卡的全部设备，不计入用户的解绑次数、不扣时。在线会话收到 1004，用户下次登录时自动重新绑定。`{ cards, devices }` 是涉及的卡数与解绑的设备数。

### 1.6 试用记录

试用按机器码记录，不产生任何卡密：每台机器在每个应用下一条记录，自带到期时间。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps/:appId/trials?q=&status=&page=&page_size=` | 任意 | 试用记录，分页，新的在前 |
| DELETE | `/admin/api/trials/:id` | admin 以上 | 重置试用 → `{ hwid, kicked }` |

- `q` 匹配机器码。`status` 可选 `trialing`（试用中）、`expired`（已到期）、`blacklisted`（机器码已拉黑）。判断是否拉黑时白名单优先（和登录时的判断一致），所以筛选结果与每行显示的状态对得上。
- 重置试用：删掉这条记录，这台机器可以再次试用；正在试用的会话被踢下线（客户端收到 1020），`kicked` 是被踢的会话数。记录不存在返回 400。

试用记录字段：

```
id, app_id, hwid,
created_at                              -- 试用开始时间
expire_at                               -- 试用到期时间
status                                  -- trialing | expired | blacklisted
last_login_at, last_ip, login_count     -- 最近一次试用登录
online                                  -- 当前是否有试用会话在线
```

### 1.7 卡种

卡种按应用配置，决定生成的卡的时长、设备数、点数和卡号前缀。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/card-types?app_id=` | 任意 | → `[CardType]`，按 `sort`、`id` 排序；不带 `app_id` 返回全部应用的 |
| POST | `/admin/api/card-types` | admin 以上 | 下表的字段 → 新建的卡种 |
| PUT | `/admin/api/card-types/:id` | admin 以上 | 同上（不含 `app_id`），整体覆盖 → 改后的卡种 |
| DELETE | `/admin/api/card-types/:id` | admin 以上 | 删除卡种 |

| 字段 | 约束 | 默认 | 含义 |
|---|---|---|---|
| `app_id` | 已存在的应用 | 必填 | |
| `name` | 1–50 字 | 必填 | 卡种名称，生成卡时作为快照写到卡上 |
| `duration_seconds` | 正整数，最大 100 年；或 `null` | 必填 | 激活后的时长，`null` = 永久 |
| `price` | 0–100000000（分） | 0 | 基础价 |
| `agent_allowed` | 布尔 | `true` | 是否允许代理制卡 |
| `enabled` | 布尔 | `true` | |
| `sort` | ±9999 | 0 | |
| `max_devices` | 1–100 | 1 | 每张卡可绑定的设备数 |
| `prefix` | 0–8 位字母或数字，自动转大写 | 空 | 卡号前缀 |
| `free_unbinds` | 0–100 | 0 | 每个周期免费自助解绑的次数 |
| `free_unbind_period_days` | 0–3650 | 0 | 周期天数 |
| `points` | 0–100000000 | 0 | 每张卡带的点数；0 = 不计点（纯计时卡） |

```json
{ "id": 1, "app_id": "demo", "name": "天卡", "duration_seconds": 86400, "price": 500, "agent_allowed": true, "enabled": true,
  "sort": 0, "max_devices": 1, "prefix": "DAY", "free_unbinds": 0, "free_unbind_period_days": 0, "points": 0, "created_at": 0, "cards_count": 12 }
```

`cards_count`（这个卡种已生成的卡数）只在列表里有。

- **改卡种的名称、时长、设备数、点数不影响已经生成的卡**：这几项在生成时就写到了卡上。周期免费解绑的两项是解绑时现查卡种的，改了对已有的卡也生效。
- **删除卡种**：已生成的卡保留（卡上的 `card_type_id` 变成 `null`，名称快照还在）；代理对这个卡种的授权一并删除。
- **周期免费解绑**：`free_unbinds` 与 `free_unbind_period_days` 都大于 0 时启用。从卡激活算起每个周期内，前 N 次用户自助解绑不计次、不扣时；客户端 `unbind` 响应里的 `free` / `free_left` 告知。
- **计点卡**：`points` 大于 0 的卡种生成的卡带这么多点。时长照常生效——到期或点数用完，任一条满足都登录不了（客户端收到 1003 / 1029）。想做纯计点卡，把时长设为永久。点数怎么扣见 1.10（云函数按次扣点）与 `docs/PROTOCOL.md` 4.13.1。

### 1.8 卡密

#### 1.8.1 查询与导出

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/cards` | 任意 | 卡密列表，分页 |
| POST | `/admin/api/cards/search` | 任意 | 同一个查询，条件放在 JSON 请求体里 |
| GET | `/admin/api/cards/export` | 任意 | 按同样的条件导出卡号（不分页） |
| POST | `/admin/api/cards/export` | 任意 | 同一个导出，条件放在 JSON 请求体里 |

筛选条件（`GET` 放在查询参数里，`POST` 放在请求体里，名字相同，值可以是字符串或数字）：

| 参数 | 含义 |
|---|---|
| `app_id` | 应用 |
| `card_type_id` | 卡种 |
| `status` | 只接受 `unused`、`activated`、`expired`、`banned`、`frozen`，其他值返回 400。含义见下 |
| `q` | 模糊匹配卡号、备注、最近登录 IP、已绑定设备的机器码、设备的最近登录 IP |
| `batch_id` | 生成批次 |
| `keys` | 卡号列表，用逗号、分号、空白或换行分隔，最多 1000 个（多出的忽略）。只返回这些卡，其余条件照常叠加 |
| `owner_agent_id` | 生成者（代理 id）；`-1` = 只看管理员生成的 |
| `include_subs` | `1` = 连同该生成者的全部下级 |
| `from`、`to` | 时间范围（毫秒，含两端） |
| `time_field` | `from` / `to` 比的是哪个时间：`created`（生成时间，默认）或 `activated`（激活时间，此时只含已激活的卡） |
| `exclude_banned` | `1` = 排除已封禁的卡 |
| `sort` | 排序字段：`id`（默认）、`created_at`、`activated_at`、`expire_at`、`last_login_at`、`login_count`、`unbind_count`、`status`、`card_type`、`cost`、`card_key`。其他值返回 400。只对列表有效 |
| `order` | `asc` 或 `desc`（默认）。升序时空值（永久、未激活、没登录过）排在最后；同值按 id 倒序 |
| `page`、`page_size` | 分页，只对列表有效 |

`status` 的含义：

| 值 | 含义 |
|---|---|
| `unused` | 未使用 |
| `activated` | 激活过的卡（`activated_at` 非空），含已到期、冻结、已封禁的，和响应里的 `activated` 计数一致 |
| `expired` | 已到期：已激活、未封禁，并且过了到期时间，或冻结时剩余时长已为 0 |
| `banned` | 封禁中 |
| `frozen` | 冻结中（任意来源） |

列表响应：`{ total, activated, page, page_size, items: [Card] }`。`activated` 是当前筛选条件下激活过的卡数，用于「共 N 张，已激活 M 张」。

导出响应：`text/plain` 下载，一行一个卡号，按 id 升序，文件名 `cards_<批次号或应用 id 或 all>.txt`。每次导出记一条 `cards_export` 日志（`detail` 带张数与用到的筛选条件，粘贴的卡号只记个数）——只读角色也能导出，不记就查不到是谁导走的。

为什么有 `POST` 版：1000 个卡号放在 `GET` 的地址里有两万多字节，超过 Node 的请求头上限（16 KB）和 Nginx 默认的请求行上限（8 KB），直连大约 650 个、经过 Nginx 大约 330 个时就报 431 / 414。带了 `keys` 时用 `POST`，别的情况用哪个都行。

**销量**没有单独的报表接口：按应用、卡种、生成者（含下级）、时间范围（生成或激活）、状态筛选，列表给出总数与已激活数，并可以按同样的条件导出。

#### 1.8.2 卡密对象

```
id, app_id, card_key,
card_type                  -- 卡种名称（生成时的快照）
card_type_id               -- 卡种被删除后为 null
duration_seconds           -- 激活后的时长，null = 永久
status                     -- unused | active | banned（库里存的状态；到期、冻结由下面的字段推出）
activated_at, expire_at    -- expire_at 为 null：永久，或还没激活
note, batch_id, created_at
last_login_at, last_ip, login_count
owner_agent_id, owner_agent_name   -- 生成这张卡的代理，null = 管理员生成
cost                       -- 代理制卡时的单价（分），即平台从该代理收到的金额；管理员生成的为 0
max_devices, device_count,
devices: [{ hwid, bound_at, last_login_at, last_ip, login_count }]
unbind_count               -- 用户已经自助解绑的次数
extra_unbinds              -- 单独给这张卡追加的解绑次数（可为负）
max_unbinds                -- 有效解绑上限 = 应用的 max_unbinds + extra_unbinds（不低于 0）；应用不限时为 -1
period_idx, period_free_used       -- 周期免费解绑：当前周期序号与本周期已用的免费次数
frozen_by                  -- null | 'card'（单独冻结）| 'app'（随应用冻结）；非 null 即冻结中
frozen_at                  -- 冻结时间
frozen_remaining_ms        -- 冻结时的剩余时长；未激活的卡、永久卡为 null
frozen_op                  -- 冻结是谁做的：null | 'admin' | 'agent:<代理 id>' | 'app'
ban_until                  -- 有期限封禁的到期时间；null = 永久封禁或没封禁
banned_by                  -- 封禁是谁做的：null | 'admin' | 'agent:<代理 id>' | 'client'（客户端上报）
ban_reason                 -- 封禁时写的备注，解封后清空
ban_freeze                 -- 1 = 封禁时勾选了「解封补时间」
points, points_total       -- 剩余点数与总点数；不计点的卡两项都是 null
```

#### 1.8.3 生成与导入

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| POST | `/admin/api/cards/generate` | admin 以上 | `{ app_id, card_type_id, count, note? }` → `{ batch_id, keys }` |
| POST | `/admin/api/cards/import` | admin 以上 | 导入已有的卡号（从别的验证系统迁移），见下 |

**生成**。`count` 为 1–5000，`note` 最长 200。卡种必须属于这个应用（否则 400）。卡号前缀、时长、设备数、点数都取自卡种。管理员生成的卡 `owner_agent_id` 为 `null`、`cost` 为 0。

**导入**。请求体（上限 4 MB）：

```
{ app_id, default_card_type_id?, note?,
  items: [{ card_key, card_type?, activated_at?, expire_at?, hwid?, note? }] }    -- 1–5000 条
```

→ `{ batch_id, imported, activated, skipped: [{ index, card_key, reason }] }`。有问题的条目逐条跳过并说明原因，不中断整批。

- 卡号：8–64 位字母、数字、`-`、`_`，以字母或数字开头，转成大写。最短 8 位是因为客户端的 `query` / `login` / `unbind` 都能当「这个卡号存不存在」的探针，太短会被穷举。
- 卡号全系统唯一：系统里已经有的（包括别的应用里的）跳过；本次导入里重复的跳过。
- 卡种：`card_type` 按名称匹配本应用的卡种，没填用 `default_card_type_id`；找不到卡种的条目跳过。`default_card_type_id` 不属于这个应用时整个请求 400。设备数、点数按卡种算。
- 带了 `activated_at` 或 `expire_at` 的按**已激活**导入：`activated_at` 没填用当前时间；`expire_at` 没填时为「激活时间 + 卡种时长」，填 `null` 为永久。两个都没带的按**未使用**导入。
- `hwid`：直接绑定这台设备，导入后这台机器可以直接登录。只对按已激活导入的卡生效。
- 备注取条目的 `note`，没有则取外层的 `note`。
- 应用正处于冻结中时，导入的已激活卡按应用冻结处理，解冻时恢复剩余时间。

#### 1.8.4 批量操作

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| POST | `/admin/api/cards/batch` | 任意（viewer 受限） | 对一批卡做同一个操作 → `{ affected }` |

请求体：`{ keys, action, hours?, note?, max_devices?, unbinds?, points?, freeze?, ban_until? }`。`keys` 是卡号数组，1–5000 个。`viewer` 只能用 `ban`、`unban`、`unbind`、`set_note`，且不能带 `freeze: true`。

| `action` | 用到的参数 | 作用 |
|---|---|---|
| `ban` | `note?`、`ban_until?`、`freeze?` | 封禁，在线会话下线（客户端 1002） |
| `unban` | — | 解封 |
| `unbind` | — | 解绑这张卡的全部设备，不计入用户的解绑次数；在线会话下线（1010） |
| `delete` | — | 删除卡（连同设备绑定与卡密数据）；在线会话下线（1001） |
| `add_time` | `hours`（必填，可为负，±87600） | 补时 / 扣时 |
| `set_note` | `note`（最长 200；不带即清空） | 改备注 |
| `reset` | — | 恢复成一张没用过的卡 |
| `set_devices` | `max_devices`（必填，1–100） | 改这张卡的设备数上限 |
| `freeze` | — | 冻结单张卡，在线会话下线（1023） |
| `unfreeze` | — | 解冻 |
| `add_unbinds` | `unbinds`（必填，非零整数，±1000） | 加到卡的 `extra_unbinds` 上 |
| `add_points` | `points`（必填，非零整数，±100000000） | 给计点卡补点 / 扣点 |

通用规则：

- `affected` 是真正处理了的张数：不存在的卡号、按下面的规则被跳过的卡都不计入。同一个卡号在 `keys` 里出现多次只处理一次（否则补时、加次数会加多遍）。
- 整批在一个事务里：缺少必填参数等错误返回 400，已经处理的部分一并回滚。
- 每次调用记一条 `cards_batch` 日志，挂在第一张真正处理了的卡所在的应用上；请求里只有一个卡号并且处理了它时，日志带 `card_key`。`detail` 记操作、处理数量、参数和前 20 个卡号。

封禁与解封：

- `ban_until` 是到期时间，必须晚于现在；到期自动解封（定时任务每分钟检查一次，访问这张卡时也会检查）。不带或为 `null` 是永久封禁。
- `note` 写入卡的 `ban_reason` 并记入日志，解封时清空。
- 卡上记下封禁是谁做的（`banned_by`）。
- `freeze: true` 是「解封补时间」：已激活的计时卡在封禁的同时冻结（记下剩余时长），解封时自动解冻并顺延，封禁期间不计时。未激活的卡、永久卡、已经冻结的卡只封禁，不另冻结。
- 对已封禁的卡再 `ban` 只是改到期时间和原因，来源改成这次的操作者（管理员对代理封的卡再封一次即接管），原来的「解封补时间」标记保留（否则解封时不会自动解冻）。
- 解封（手动，或到期自动）后状态回到 `active`（激活过）或 `unused`，同时清空 `ban_until`、`banned_by`、`ban_reason`。应用正在冻结中的话，已激活的计时卡转为应用冻结。

冻结与解冻：

- 冻结时记下剩余时长并停止计时；解冻后到期时间 = 解冻时间 + 冻结时的剩余时长。未激活的卡和永久卡也可以冻结（冻结期间不能登录），没有时长可记。
- 封禁中的卡不能冻结也不能解冻（跳过）：封禁期间解冻的话，计时会在封禁中流逝。先解封，再解冻。
- 已经冻结的卡再 `freeze` 被跳过。例外：管理员对代理冻结的卡再冻结一次即接管——剩余时长不动，来源改成管理员，之后代理不能解冻（计入 `affected`）。
- 解冻时应用仍在冻结中：卡转为应用冻结，待应用解冻时一并恢复（计入 `affected`）。

补时（`add_time`，`hours` 可以是小数）：

| 卡的情况 | 效果 |
|---|---|
| 冻结中且记了剩余时长 | 加到剩余时长上（不低于 0），解冻时一并恢复 |
| 未使用的计时卡 | 改激活后的时长（不低于 0） |
| 已激活的计时卡 | 从「到期时间与现在中较晚的那个」起加；已到期的卡补时 = 从现在起再给这么久 |
| 永久卡（未使用或已激活） | 不动，不计入 `affected` |

重置（`reset`）：

- 状态回到未使用，清空激活时间、到期时间、已解绑次数、周期免费解绑的计数、冻结与封禁的全部字段；解绑全部设备；点数恢复到 `points_total`；删除客户端自己写的卡密数据（后台锁定的保留）。在线会话下线（1010）。
- 不动：备注、`extra_unbinds`、设备数上限、时长。

解绑次数（`add_unbinds`）：客户端自助解绑的有效上限 = 应用的 `max_unbinds` + 这张卡的 `extra_unbinds`（不低于 0；应用设为 -1 不限时仍然不限）。卡密对象和客户端 `unbind` 响应里的 `max_unbinds` 都是这个有效上限。

点数（`add_points`）：只处理计点卡，纯计时卡跳过、不计入 `affected`。负数为扣除，最低扣到 0。补进去的点数同时加到 `points_total`，扣掉的不减。

#### 1.8.5 批量补时

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| POST | `/admin/api/cards/add-time` | admin 以上 | 按范围给一批卡补时 → `{ matched, affected }` |

请求体：`{ app_id, scope, hours, card_type_id?, keys?, include_expired? }`。`hours` 不能为 0，范围 ±87600。

| `scope` | 范围 |
|---|---|
| `type` | 某个卡种的卡，要带 `card_type_id` |
| `active` | 这个应用的全部卡 |
| `keys` | `keys` 里的卡号（数组，或逗号 / 换行分隔的字符串；最多 5000 个，不能为空） |

三种范围用同一套筛选：只补本应用里**已激活、未封禁的计时卡**，默认跳过已到期的（冻结中的卡按冻结时的剩余时长判断），`include_expired: true` 才补。永久卡、未使用的卡、别的应用的卡不动。冻结中的卡加到冻结时的剩余时长上。

`affected` 是真正补了的张数。`matched`：`scope` 为 `type` / `active` 时是按上面的筛选找到的张数；为 `keys` 时是给出的卡号个数（去重后），其中不存在或不符合条件的只计入 `matched`。记 `admin_cards_add_time` 日志。

这个接口只有管理员能用，不扣任何人的余额。给单张或几张卡加时间，也可以用批量操作的 `add_time`（它还能改未使用的卡的时长）。

#### 1.8.6 设备：解绑单台与换绑

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| POST | `/admin/api/cards/unbind-device` | 任意 | `{ card_key, hwid }` 解绑某一台设备 → `{ device_count }` |
| POST | `/admin/api/cards/rebind` | 任意（viewer 受限） | `{ card_key, new_hwid, old_hwid? }` 把某台已绑定的设备换成新机器码 → `{ devices }` |

- 两个操作都不计入用户的解绑次数、不扣时。被解绑 / 被换掉的那台设备上的在线会话收到 1004。
- 卡不存在返回 404；这台设备没绑在这张卡上返回 400。
- 换绑：`new_hwid` 为 8–256 个字符。卡只绑了一台设备时 `old_hwid` 可以不带，绑了多台时必填；卡还没绑设备、新机器码已经绑在这张卡上，都返回 400。`devices` 是换绑后的设备列表（字段同卡密对象的 `devices`）。
- 日志：`unbind_device`、`rebind`。

要一次解绑一张卡的全部设备，用批量操作的 `unbind`；要清掉整个应用的绑定，用 1.5 的 `unbind-all`。

#### 1.8.7 卡密数据

每张卡自己的一组键值，客户端可以读写（见 `docs/PROTOCOL.md` 4.13.2）。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/cards/:key/data` | 任意 | 某张卡的全部数据 → `[{ key, value, locked, updated_at }]`，按 `key` 排序 |
| PUT | `/admin/api/cards/:key/data` | admin 以上 | `{ key, value, locked? }` 新增或覆盖一项 → 这一项 |
| DELETE | `/admin/api/cards/:key/data/:dataKey` | admin 以上 | 删一项；不存在返回 404 |

- `key` 为 1–64 位字母、数字或 `_ . -`；`value` 最长 4096。
- `locked` 为 `true` 的条目客户端只读。后台写入时默认 `true`；客户端自己写的条目为 `false`。后台可以把任何一项改成锁定或不锁定。
- 「每张卡最多 50 项」只约束客户端，后台写入不受限。
- 后台的写入和删除记 `admin_card_data_set` / `admin_card_data_delete` 日志；客户端的读写不记（量大）。

### 1.9 远程变量

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps/:appId/vars` | 任意 | → `[{ id, app_id, key, value, remark, start_at, trial_visible }]`，按 `key` 排序 |
| PUT | `/admin/api/apps/:appId/vars` | admin 以上 | `{ key, value, remark?, start_at?, trial_visible? }` 新增或覆盖一个变量 |
| POST | `/admin/api/apps/:appId/vars/import` | admin 以上 | `{ items: [变量], start_at? }` 批量导入 → `{ imported }` |
| DELETE | `/admin/api/apps/:appId/vars/:key` | admin 以上 | 删除；不存在返回 404 |

- `key` 为 1–64 位字母、数字或 `_ . -`；`value` 最长 20000；`remark` 最长 200。
- `start_at`（毫秒）是定时生效：到时间之前客户端拿不到这个变量。不带或 `null` 为立即生效。
- `trial_visible`：是否也发给试用会话。为 `false` 的变量只发给用卡密登录的会话；试用会话在登录响应的 `vars` 里、在 `vars` 接口里都拿不到它，按名字指定去取也一样。**不带这个字段时**：新变量为 `false`，已有变量保持原设置（不带这个字段的脚本覆盖变量时，不会把它悄悄改掉）。
  原因：试用不需要卡密，机器码是客户端自己报的，换一个机器码就能再试用一次，所以发给试用会话的内容等于发给所有人。核心数据放在远程变量里的话，要把它的 `trial_visible` 关掉。
- 云函数里的 `ctx.vars` 不受 `trial_visible` 影响，始终是全部已生效的变量：脚本在服务端运行，给不给试用用户由脚本按 `ctx.is_trial` 决定。
- 批量导入：最多 500 条，请求体上限 12 MB，同名覆盖；条目自己没填 `start_at` 时用外层的。
- 每次写入、删除、导入都让应用的 `vars_version` 加 1（改 `trial_visible` 也算）；定时变量到点时也加 1。客户端在心跳里看到新的 `vars_version` 后重新拉取。

### 1.10 云函数

云函数是存在服务端、由客户端按名字调用的一段 JavaScript。客户端通过协议接口 `call` 调用，见 `docs/PROTOCOL.md` 4.11。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps/:appId/functions` | 任意 | 列表，按名称排序 |
| POST | `/admin/api/apps/:appId/functions` | super_admin | `{ name, code, enabled?, timeout_ms?, daily_limit?, cost?, remark? }` → 新建的函数 |
| PUT | `/admin/api/apps/:appId/functions/:id` | super_admin | 同上，整体覆盖 → 改后的函数 |
| DELETE | `/admin/api/apps/:appId/functions/:id` | super_admin | 删除；客户端再调用收到 1024 |
| POST | `/admin/api/apps/:appId/functions/test` | super_admin | 在线测试，见下 |

函数对象：`{ id, app_id, name, code, enabled, timeout_ms, daily_limit, cost, remark, call_count, last_called_at, last_error, created_at, updated_at }`。`call_count`、`last_called_at`、`last_error` 由客户端的调用更新；`last_error` 是最近一次出错的详情（客户端只收到泛化的 1025，详情只留在这里）。

| 字段 | 约束 | 默认 | 含义 |
|---|---|---|---|
| `name` | 字母、数字、下划线，以字母或下划线开头，最长 64；同一应用内唯一 | 必填 | 客户端按它调用 |
| `code` | ≤ 64 KB | 必填 | 必须定义 `main(params, ctx)`，返回值要能序列化成 JSON |
| `enabled` | 布尔 | `true` | 停用后客户端调用收到 1024 |
| `timeout_ms` | 100–3000 | 1000 | 单次执行的超时。上限压在 3000 是因为脚本同步占用事件循环，跑多久服务端就卡多久 |
| `daily_limit` | 0–1000000 | 0 | 每张卡每天最多调用的次数，0 = 不限；超出的调用客户端收到 1028 |
| `cost` | 0–1000000 | 0 | 每次调用扣多少点，0 = 不扣 |
| `remark` | ≤ 200 | 空 | |

- **每日上限**防的是「有一张真卡的人把各种输入都试一遍，把算法的结果表抄走」。试用会话按 IP 计而不是按机器码：机器码是客户端自己报的，换一个就多一份额度。执行失败的调用也计数。在服务器本地时间 0 点重置。
- **按次扣点**只对计点卡生效：计时卡不扣；试用会话不能调用 `cost > 0` 的函数。先扣点再执行，脚本执行出错会退点。每次扣点记 `points_consume` 日志（`detail.func` 是函数名；客户端用 `consume` 接口直接扣的带 `detail.reason`），退点记 `points_refund`。
- **在线测试**：请求 `{ code, timeout_ms?, params?, card_key?, hwid? }`，用传入的代码直接跑一次（不必先保存），→ `{ ok: true, result, ms }` 或 `{ ok: false, error }`（两种都是 HTTP 200、`code 0`，`error` 是详细的错误信息）。不计入调用统计、不计每日上限、不扣点。`ctx` 是模拟的：`is_trial` 为 `false`，`points` 为 `null`，`card_data` 为空，`card_key` / `hwid` 没给时用占位值。
- **执行环境**：`node:vm` 独立上下文，沙箱与宿主之间只传原始值。`params` 和 `ctx` 以 JSON 进沙箱；`ctx` 上的工具函数（`sha256`、`md5`、`hmacSha256`、`base64Encode`、`base64Decode`、`randomHex`）只接受字符串或数字参数，传对象会得到「ctx 工具函数调用失败」；返回值在沙箱内序列化，其中的 getter / `toJSON` 也计入超时。返回值序列化后最大 256 KB。

### 1.11 资源文件

给客户端按名字下载的文件。客户端通过协议接口 `resource` 取元数据与一次性下载令牌，见 `docs/PROTOCOL.md` 4.12。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps/:appId/resources` | 任意 | 列表（不含文件内容） |
| PUT | `/admin/api/apps/:appId/resources/:name?filename=&remark=&content_type=` | admin 以上 | 上传或替换文件内容 → 资源对象 |
| POST | `/admin/api/apps/:appId/resources/:id/meta` | admin 以上 | `{ name?, enabled?, remark? }` 改元数据，只改带了的字段 → 资源对象 |
| GET | `/admin/api/apps/:appId/resources/:id/download` | 任意 | 下载原文件 |
| DELETE | `/admin/api/apps/:appId/resources/:id` | admin 以上 | 删除；客户端再取收到 1026 |

资源对象：`{ id, app_id, name, filename, size, md5, content_type, enabled, remark, created_at, updated_at }`。

- 上传：请求体是文件的原始字节，`Content-Type: application/octet-stream`（只有这个接口接受它）。文件名、说明、内容类型放在查询参数里。空文件返回 400。单个文件上限 `RESOURCE_MAX_MB`（默认 20 MB）。
- `name` 是客户端取文件用的名字：字母、数字或下划线开头，可含 `. -`，最长 64。同名即替换内容：`id` 不变，没传的 `filename`、`remark`、`content_type` 保持原样。新建时 `filename` 缺省等于 `name`，`content_type` 缺省 `application/octet-stream`。
- 改名时和同应用的其他资源重名返回 400。停用（`enabled: false`）后客户端取它收到 1026。
- 文件内容存在服务器数据目录的 `resources/` 下，数据库里只存元数据；备份脚本一并带走。

### 1.12 应用公告

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/announcements?app_id=` | 任意 | → `[Announcement]`，按 `sort`、新的在前；不带 `app_id` 返回全部应用的 |
| POST | `/admin/api/announcements` | admin 以上 | `{ app_id, title, content?, type?, enabled?, sort?, start_at?, end_at? }` → 新建的公告 |
| PUT | `/admin/api/announcements/:id` | admin 以上 | 同上（不含 `app_id`），整体覆盖 → 改后的公告 |
| DELETE | `/admin/api/announcements/:id` | admin 以上 | 删除 |

公告对象：`{ id, app_id, title, content, type, enabled, sort, start_at, end_at, created_at }`。

- `title` 1–200 字；`content` 最长 20000；`type` 为 `info`（默认）、`warning`、`popup`；`enabled` 默认 `true`；`sort` 为 ±9999，默认 0。
- `start_at` / `end_at` 是生效的时间范围，不带或 `null` 表示不限。
- 客户端登录时收到当前有效（启用、且在时间范围内）的公告列表。

### 1.13 代理端公告

给所有代理看的公告，显示在代理后台概览页顶部；`popup` 类型的，代理每次登录后弹一次。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/agent-notices` | 任意 | → `[{ id, title, content, type, enabled, sort, start_at, end_at, created_at }]` |
| POST | `/admin/api/agent-notices` | admin 以上 | `{ title, content?, type?, enabled?, sort?, start_at?, end_at? }` → 新建的公告 |
| PUT | `/admin/api/agent-notices/:id` | admin 以上 | 同上，整体覆盖 → 改后的公告 |
| DELETE | `/admin/api/agent-notices/:id` | admin 以上 | 删除 |

字段约束与应用公告相同。代理端用 `GET /agent/api/notices` 读取当前有效的（2.1）。

### 1.14 黑白名单

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/blacklist?app_id=&type=&list=&q=&page=&page_size=` | 任意 | 分页，新的在前 |
| POST | `/admin/api/blacklist` | admin 以上 | `{ app_id?, type, value, note?, expire_at?, list? }` → 新建的条目 |
| DELETE | `/admin/api/blacklist/:id` | admin 以上 | 删除 |

条目：`{ id, app_id, type, value, note, expire_at, created_at, list }`。

- `app_id`：不带或 `null` 是全局条目，对所有应用生效。查询时 `app_id` 为空查全部，`app_id=*` 只查全局条目。
- `type`：`ip` 或 `hwid`。`value` 去掉首尾空白后不能为空，最长 256。`note` 最长 200。
- `expire_at`：到期时间，必须晚于现在；不带或 `null` 为永久。
- `list`：`black`（默认，拉黑）或 `white`（白名单）。查询时可用 `list=` 筛选；`q` 匹配值和备注。
- 拉黑的 IP 不能握手，拉黑的机器码不能登录（客户端收到 1018）。
- 白名单：同值的拉黑对它无效（全局的或本应用的白名单条目都算）。白名单 IP 还不受业务接口和全局的限流（0.5）。

### 1.15 用户留言

留言由客户端的协议接口 `feedback` 产生（见 `docs/PROTOCOL.md` 4.13），每张卡（试用用户按机器码）每天最多 20 条。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/messages?app_id=&status=&q=&page=&page_size=` | 任意 | 分页，新的在前 |
| POST | `/admin/api/messages/:id/reply` | admin 以上 | `{ reply }` 回复 → 留言 |
| POST | `/admin/api/messages/:id/status` | admin 以上 | `{ status }` 改状态 → 留言 |
| DELETE | `/admin/api/messages/:id` | admin 以上 | 删除；客户端也看不到了 |
| POST | `/admin/api/messages/send` | admin 以上 | `{ app_id, card_key, content }` 主动给某张卡的用户发消息 → 留言 |

留言对象：`{ id, app_id, card_key, hwid, ip, contact, content, status, reply, replied_at, replied_by, from_admin, created_at }`。试用用户的留言 `card_key` 为 `null`。

- 列表：`status` 为 `pending`、`replied`、`closed` 之一；`q` 匹配卡号、联系方式、内容、IP。响应比普通分页多一个 `pending`：当前筛选的应用下（没选应用则是全部）待处理的条数。
- 回复：`reply` 为 1–2000 字，只有空白返回 400。回复后状态变为 `replied`，客户端在 `feedbacks` 里能看到。
- 主动发消息：`content` 为 1–2000 字；卡必须属于这个应用（否则 400）。产生一条 `from_admin` 为 `true`、状态为 `replied` 的记录，`content` 就是管理员的话，客户端在 `feedbacks` 里能看到。

### 1.16 程序指纹与风险卡密

思路与接入方式见 `docs/防破解接入指南.md`；后台页面是「用户与安全 → 防破解」。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/apps/:appId/fingerprints` | 任意 | 程序指纹列表 → `[{ id, app_id, sha256, version, remark, created_at }]`，新的在前 |
| POST | `/admin/api/apps/:appId/fingerprints` | admin 以上 | `{ sha256, version?, remark? }` 登记指纹 → 这条指纹 |
| DELETE | `/admin/api/apps/:appId/fingerprints/:id` | admin 以上 | 删除指纹 |
| PUT | `/admin/api/apps/:appId/integrity-mode` | admin 以上 | `{ mode }` 设置校验模式 → 应用对象 |
| GET | `/admin/api/risk?app_id=&hours=` | 任意 | 风险卡密 → `{ hours, thresholds, items }` |

**程序指纹**是发布的程序文件的 SHA-256，客户端登录 / 试用时上报。

- `sha256` 是 64 位十六进制，统一存成小写；同一应用重复登记返回 400。`version` 最长 32，`remark` 最长 200。
- `mode`：`off` 不校验；`log` 指纹对不上只记 `integrity_fail` 日志；`enforce` 拒绝登录（客户端收到 1027）。没登记任何指纹时，两种模式都不校验——否则一开「拒绝」就把所有人挡在外面。
- 校验模式也就是应用对象的 `integrity_mode`，`PUT /admin/api/apps/:appId` 的请求体里也可以带它。

**风险卡密**只读服务端自己记的日志，把时间窗内可疑的卡列出来。只列出，不自动处置（网吧、NAT、正常换机都会被误伤）。

- `hours` 是时间窗，默认 24，范围 1–720。`app_id` 不带则看全部应用。
- 满足任一条件即列出：登录 IP 数 ≥ 4、顶号 ≥ 5 次、「设备数已满」被拒 ≥ 3 次、解绑 ≥ 3 次、有程序指纹不符的记录、有客户端上报异常的记录、云函数调用超出过每日上限、客户端提醒过可疑环境。前四个阈值在 `thresholds` 里返回（`{ ips, kicks, deviceLimit, unbinds }`）。
- `items` 每项：`{ card_key, app_id, ips, logins, kicks, device_limit, unbinds, integrity_fails, reports, func_limits, warns, last_at, reasons }`，各项是时间窗内的次数，`reasons` 是给人看的原因（字符串数组）。最多 200 条，最可疑的在前。

### 1.17 代理

计费、授权、能力、上下级边界这些规则见 0.6，这里只列接口。

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/agents?q=&parent_id=&status=&sort=&order=&page=&page_size=` | 任意 | 代理列表，分页 |
| GET | `/admin/api/agents/tree` | 任意 | 全部未删除代理的树 → `[{ ...Agent, children: [] }]` |
| POST | `/admin/api/agents` | admin 以上 | 新建代理 → `Agent` |
| PUT | `/admin/api/agents/:id` | admin 以上 | `{ nickname?, max_sub_agents?, expire_at?, note?, status?, caps? }`，只改带了的字段 → `Agent` |
| DELETE | `/admin/api/agents/:id` | admin 以上 | 软删除 |
| POST | `/admin/api/agents/:id/password` | admin 以上 | `{ password }`（6–128 位）重置密码 |
| POST | `/admin/api/agents/:id/balance` | admin 以上 | `{ amount, note? }` 充值 / 扣回 → `{ balance }` |
| POST | `/admin/api/agents/:id/recycle-cards` | admin 以上 | 回收该代理未使用的卡密 → `{ deleted }` |
| GET | `/admin/api/agents/:id/perms` | 任意 | 该代理可制的卡种与单价 |
| PUT | `/admin/api/agents/:id/perms` | admin 以上 | `[{ card_type_id, price }]` 全量替换授权与单价 → 新的授权列表 |
| GET | `/admin/api/agents/:id/stats?tz_offset=` | 任意 | 该代理的统计 |

```json
{
  "id": 5, "username": "agent01", "nickname": "张三", "status": "enabled",
  "caps": ["ban", "unbind", "freeze", "sub_agents", "recycle", "online"],
  "parent_id": null, "parent_name": null, "path": "/5/", "level": 1,
  "balance": 100000, "max_sub_agents": 10, "sub_count": 2,
  "expire_at": null, "note": "", "created_at": 0, "last_login_at": null, "last_ip": null,
  "cards_total": 120, "activations_30d": 40
}
```

`sub_count` 是未删除的直属下级数；`cards_total`、`activations_30d` 只算该代理本人生成的卡。

**列表**。`q` 匹配用户名和昵称。`parent_id=0` 只看一级代理，给具体的 id 只看它的直属下级，不带则全部。`status` 不带时不含已删除的，`status=deleted` 可以查已删除的。`sort` 可为 `id`、`username`、`balance`、`level`、`expire_at`、`last_login_at`、`created_at`、`cards_total`（其他值 400），`order` 为 `asc` / `desc`，缺省按 id 倒序。

**新建**。请求体：

```
{ username, password, nickname?, parent_id?, max_sub_agents?, expire_at?, note?, caps?, initial_balance?, perms? }
```

- `username` 为 3–32 位字母、数字、下划线，在代理里唯一（和管理员用户名互不相干）；`password` 6–128 位；`nickname` 最长 50；`note` 最长 500；`max_sub_agents` 为 0–10000，默认 0。
- `parent_id` 不带是一级代理。带了的话：上级不存在返回 404；上级已冻结或已删除返回 400；上级已到最大层级返回 2003；上级的直属下级数已到它的 `max_sub_agents` 返回 2002。
- `caps`、`expire_at` 以上级为界（0.6）。
- `initial_balance`（分，≥ 0）：建好后按平台的「初始充值」入账。管理员建号不管有没有上级，都不扣上级的余额。
- `perms`：建好后直接设置授权与单价，规则同 `PUT /admin/api/agents/:id/perms`。
- 任何一步失败，整个创建回滚。

**修改**。`status` 只能是 `enabled` 或 `frozen`。管理员冻结一律记为管理员来源（对已被上级冻结的代理再冻结一次即接管）。有上级的代理，`caps` 不能超出上级（400），`expire_at` 晚于上级时取上级的。收窄 `caps` 时子树一并收窄。

**删除**。要求已冻结、没有未删除的下级、余额为 0，否则 400。

**余额**。`amount` 是非零整数（分），正数充值、负数扣回，范围 ±100000000；扣回不能让余额变成负数（400）。`note` 最长 200。产生一条余额流水（1.18）和 `agent_balance` 日志。

**回收卡密**。删除该代理本人（不含下级）名下所有未使用的卡，不退款。

**授权与单价**。`GET` 返回 `[{ card_type_id, app_id, app_name, card_type_name, base_price, price }]`，`price` 为 `null` 表示按卡种基础价 `base_price`。`PUT` 的规则见 0.6。日志 `agent_perms` 的 `detail` 带条数和 `perms`（`卡种ID:单价`，逗号分隔，`默认` 表示没单独定价；最多记 200 条）——只记条数的话，事后查不出哪个价被改成了多少。

**统计**。→ `{ cards, activations_30d, spent_30d, trend: [{ date, made, activations, spent }] }`。`cards` 的结构同 1.4 的 `cards`，只算该代理本人生成的卡。`trend` 是最近 7 天：`made` / `activations` 是该代理含下级子树的制卡数与激活数；`spent` 只算该代理本人的制卡扣费（下级花的是下级自己的余额）。`spent_30d` 同理。

### 1.18 余额流水

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/balance-logs?agent_id=&type=&page=&page_size=` | 任意 | 分页，新的在前 |

```json
{ "id": 1, "agent_id": 5, "agent_name": "agent01", "type": "make_cards",
  "amount": -500, "balance_before": 1000, "balance_after": 500,
  "operator_type": "agent", "operator_id": 5, "operator_name": "agent01",
  "ref": "批次号或对方代理名", "note": "", "created_at": 0 }
```

| `type` | 含义 | `ref` |
|---|---|---|
| `recharge` | 管理员充值（含建号时的初始充值） | 空 |
| `adjust` | 管理员扣回 | 空 |
| `make_cards` | 制卡扣费，`note` 为「卡种 × 张数」 | 批次号 |
| `transfer_out` / `transfer_in` | 上下级之间转出 / 转入 | 对方的用户名 |

`operator_type` 为 `admin` 或 `agent`。余额流水从不自动清理。

### 1.19 在线会话

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/sessions?app_id=&q=` | 任意 | 在线会话，**不分页**，最近活跃的在前 |
| POST | `/admin/api/sessions/kick` | 任意（viewer 受限） | `{ ids }` 批量踢下线 → `{ kicked }` |
| POST | `/admin/api/sessions/:id/kick` | 任意（viewer 受限） | 踢一个会话下线；会话不存在返回 404 |

列表包含已登录的卡密会话和试用会话。`q` 模糊匹配卡号、机器码、IP。会话字段是 **camelCase**：

```json
{ "id": "32位hex", "appId": "demo", "cardKey": "DAY-XXXX-XXXX-XXXX-XXXX", "trial": false, "hwid": "...", "ip": "1.2.3.4",
  "version": "1.0.0", "createdAt": 0, "lastSeen": 0, "lastSeq": 3, "heartbeatInterval": 30, "kickedCode": null, "kickedAt": null }
```

- 试用会话 `cardKey` 为 `null`、`trial` 为 `true`。
- `kickedCode` 非空表示这个会话已经被踢、被封或到期，客户端下次请求时收到这个错误码；之后会话被回收。
- 踢下线：客户端下次请求收到 1010。批量时 `ids` 为 1–1000 个会话号，`kicked` 是实际踢到的个数。记 `admin_kick` 日志。`viewer` 不能踢（403）。

### 1.20 操作日志

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/logs?app_id=&card_key=&action=&operator_type=&page=&page_size=` | 任意 | 分页（`page_size` 默认 50），新的在前 |
| GET | `/admin/api/logs/export?app_id=&card_key=&action=&operator_type=` | 任意 | 按同样的条件导出 CSV |

日志字段：`{ id, app_id, card_key, action, ip, detail, operator_type, operator_id, operator_name, target_agent_id, created_at }`。`detail` 是 JSON 字符串或 `null`；`operator_type` 为 `admin`、`agent`、`client`、`system` 之一；`target_agent_id` 是被操作的代理（代理相关的日志才有）。`action` 的取值见第 4 节。

- 筛选都是精确匹配。`app_id` 为空查全部；`app_id=*` 只看没有应用的日志（管理员与代理的登录和改密、管理员账号、代理账号 / 余额 / 授权、代理端公告、签名密钥、踢下线等），和黑白名单接口的 `*` 是同一个约定。
- 导出：`text/csv`，带 UTF-8 BOM（表格软件按 UTF-8 打开），列为 `id,time,action,app_id,card_key,operator_type,operator,ip,detail`，`time` 是服务器本地时间，最新的在前，最多 100000 行。响应头 `X-Total-Count` 是符合条件的总数，大于 100000 说明被截断了。
- 日志内容里有客户端可控的字段（机器码、版本号）。以 `=`、`+`、`-`、`@`、制表符或回车开头的单元格前面加一个单引号，表格软件不会把它当公式执行。
- 自动清理：`operator_type` 为 `admin` / `agent` 的保留 `LOG_RETENTION_OP_DAYS` 天（默认 365），其余的保留 `LOG_RETENTION_DAYS` 天（默认 30）；设为 0 表示这一类不清理。

### 1.21 IP 归属地

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/admin/api/ip-geo?ips=a,b` | 任意 | → `{ enabled, items }` |

`ips` 是逗号分隔的 IP，最多 100 个（多出的忽略）。`items` 是 `{ "1.2.3.4": "国家 省 市 · 运营商" }`。

`.env` 里 `IP_GEO=ip-api` 才开启：用 ip-api.com 的免费批量接口查，**会把用户的 IP 发给第三方**（非商业用途免费），所以默认关闭，由部署者决定。结果缓存 7 天。没开启时 `enabled` 为 `false`、`items` 为空。`server-info` 的 `ip_geo` 同步告诉前端是否显示归属地列。

---

## 2. 代理后台 `/agent/api`

代理的计费、授权、能力、上下级边界见 0.6。表格里「能力」一列是调用这个接口需要的 `caps`，「—」表示不需要；没有能力时返回 HTTP 403、`code 2006`。

所有需要登录的接口，在代理（或它的任何一个上级）被冻结、到期时返回 403 / 2004。

### 2.1 登录与当前账号

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| POST | `/agent/api/login` | 公开 | `{ username, password, captcha_id?, captcha_code? }` → `{ token, username, nickname }`。失败的几种情况见 0.5 |
| GET | `/agent/api/captcha` | 公开 | 登录验证码，见 0.5 |
| GET | `/agent/api/me` | — | → 自己的 `Agent`（结构同 1.17，不含 `note`） |
| POST | `/agent/api/password` | — | 改自己的密码：`{ old_password, new_password }`（新密码 6–128 位）→ `{ token }` |
| GET | `/agent/api/notices` | — | 当前有效的代理端公告 → `[{ id, title, content, type, created_at }]` |

改密码的行为和管理端一样：旧令牌失效，返回新令牌；原密码不对返回 400；记 `agent_password` / `agent_password_fail` 日志。

### 2.2 概览与制卡

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| GET | `/agent/api/stats?tz_offset=` | — | 概览 |
| GET | `/agent/api/apps` | — | 我能制卡的应用与卡种 |
| POST | `/agent/api/cards/make` | — | `{ app_id, card_type_id, count, note? }` 制卡 → `{ batch_id, keys, cost, balance }` |

**概览** → `{ balance, today_made, today_spent, today_activations, today_hourly, trend: [{ date, made, activations, spent }] }`。制卡数与激活数（含 `today_hourly`，长度 24）算的是含下级的整棵子树；`today_spent` 与 `trend[].spent` 只算我本人的制卡扣费。`tz_offset` 见 1.4。

**可制卡种** → `[{ app_id, name, card_types: [{ id, name, duration_seconds, price, base_price, prefix, points }] }]`。只含我有授权的、已启用并允许代理制卡的卡种，停用的应用不出现。`price` 是我的有效单价，`base_price` 是卡种基础价，`points` 是每张卡带的点数。

**制卡**。`count` 为 1–1000，`note` 最长 200。按有效单价 × 张数从自己的余额扣费，`cost` 是这次扣的总额，`balance` 是扣完的余额。应用不存在或已停用、卡种不属于这个应用返回 400；没有这个卡种的授权返回 2005；余额不足返回 2001。卡号前缀、时长、点数取自卡种。产生一条 `make_cards` 流水和 `agent_make_cards` 日志。

### 2.3 卡密

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| GET | `/agent/api/cards` | — | 卡密列表，分页 |
| GET | `/agent/api/cards/export` | — | 按同样的条件导出卡号 |
| POST | `/agent/api/cards/batch` | 按操作 | 批量操作 → `{ affected }` |
| POST | `/agent/api/cards/unbind-device` | `unbind` | `{ card_key, hwid }` 解绑某一台设备 → `{ device_count }` |
| POST | `/agent/api/cards/rebind` | `unbind` | `{ card_key, new_hwid, old_hwid? }` 换绑 → `{ devices }` |
| GET | `/agent/api/cards/:key/logs?page=&page_size=` | — | 单卡操作记录，分页 |

**列表与导出**。筛选参数、`status` 的取值、排序、响应结构、卡密对象都和管理端相同（1.8.1、1.8.2），区别只在归属范围：

- `scope`：`self`（默认）只看自己生成的卡，`all` 看自己和全部下级生成的。
- `owner_agent_id`：指定某个生成者，必须是自己或自己的下级，否则 404；`include_subs=1` 时连同它的整棵子树。给了它就不看 `scope`。
- 导出同样是 `text/plain`，同样记 `cards_export` 日志。代理端没有 `POST` 版的查询 / 导出。

**批量操作**。请求体 `{ keys, action, note?, unbinds?, freeze?, ban_until? }`，`keys` 为 1–5000 个卡号。可用的操作和需要的能力：

| `action` | 能力 | 和管理端的区别 |
|---|---|---|
| `ban` | `ban`；带 `freeze: true` 时还要 `freeze` | 对已封禁的卡再封：原来的封禁是自己或子树里的代理做的才生效，否则跳过 |
| `unban` | `ban` | 只能解除自己或子树里的代理做的封禁 |
| `unbind` | `unbind` | — |
| `add_unbinds` | `unbind` | — |
| `freeze` | `freeze` | — |
| `unfreeze` | `freeze` | 只能解除自己或子树里的代理做的单卡冻结 |
| `set_note` | — | — |
| `delete` | `recycle` | 只删未使用的卡，已激活的跳过；不退款 |

代理不能用 `add_time`、`reset`、`set_devices`、`add_points`（400）。各操作的含义、参数和 `affected` 的算法同 1.8.4，另外：

- 不在自己子树里的卡一律跳过，不计入 `affected`，`cards_batch` 日志也不会挂到那些卡上。
- 封禁和冻结都记了来源（卡密对象的 `banned_by`、`frozen_op`）。管理员做的封禁 / 冻结、客户端上报造成的封禁、随应用冻结的卡（`frozen_by = 'app'`），代理都动不了：`unban` / `unfreeze` 跳过它们；对它们再 `ban` 也跳过——否则再封一次就能把别人的封禁改成自己的、带上到期时间，等于解封。

**解绑单台与换绑**。行为同管理端（1.8.6）。卡不在自己子树里返回 404。

**单卡操作记录**。这张卡的全部日志（登录、激活、封禁、解绑等，客户端的和后台的都有），字段同 1.20。卡不在自己子树里返回 404。按 0.6 隐藏信息：

- 管理员做的操作：`operator_name` 显示为「平台」，`operator_id` 与 `ip` 为 `null`。
- 不在自己子树里的代理（上级）做的操作：`operator_name` 显示为「上级代理」，`operator_id` 与 `ip` 为 `null`。
- 用户留言（`feedback`）的记录里不返回联系方式。

### 2.4 在线会话

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| GET | `/agent/api/sessions?app_id=&q=` | `online` | 自己子树的卡的在线会话，不分页 |
| POST | `/agent/api/sessions/kick` | `online` | `{ ids }` 批量踢下线 → `{ kicked }` |
| POST | `/agent/api/sessions/:id/kick` | `online` | 踢一个会话下线 |

字段与 `q` 的匹配同管理端（1.19）。只包含卡属于自己子树的会话，不含试用会话。踢下线只对自己子树内的会话生效：批量时不属于自己的会话号被忽略，单个时返回 404。记 `agent_kick` 日志。

### 2.5 下级代理

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| GET | `/agent/api/agents?scope=&sort=&order=` | — | 直属下级 → `[Agent]`；`scope=all` 为全部下级 |
| GET | `/agent/api/agents/tree` | — | 全部下级的树（不含自己）→ `[{ ...Agent, children: [] }]` |
| POST | `/agent/api/agents` | `sub_agents` | 新建直属下级 → `Agent` |
| PUT | `/agent/api/agents/:id` | `sub_agents` | `{ nickname?, max_sub_agents?, expire_at?, note?, status?, caps? }`，只改带了的字段 → `Agent` |
| DELETE | `/agent/api/agents/:id` | `sub_agents` | 删除直属下级（软删除） |
| POST | `/agent/api/agents/:id/password` | `sub_agents` | `{ password }`（6–128 位）重置直属下级的密码 |
| POST | `/agent/api/agents/:id/transfer` | `sub_agents` | `{ amount, note? }` 和直属下级之间转余额 → `{ balance, sub_balance }` |
| POST | `/agent/api/agents/:id/recycle-cards` | `recycle` | 回收直属下级未使用的卡密 → `{ deleted }` |
| GET | `/agent/api/agents/:id/perms` | — | 直属下级的授权与单价，结构同 1.17 |
| PUT | `/agent/api/agents/:id/perms` | `sub_agents` | `[{ card_type_id, price }]` 全量替换 → 新的授权列表 |

带 `:id` 的接口只对**直属下级**有效：不是自己的直属下级、或已删除，返回 404。`Agent` 的结构同 1.17（含下级的 `note`）。

- **列表**：都不分页、不含已删除的。直属下级可用 `sort` / `order` 排序（字段同 1.17 的列表，其他值 400）。`scope=all` 返回全部下级（不含自己），固定按 `level`、`id` 排序，可以用 `parent_id` 组树。
- **新建**：请求体 `{ username, password, nickname?, max_sub_agents?, expire_at?, note?, initial_balance?, caps?, perms? }`，字段约束同 1.17。受自己的 `max_sub_agents`（超出返回 2002）和最大层级（2003）限制。`caps`、`expire_at`、`max_sub_agents` 以自己为界（0.6）。`initial_balance` 从自己的余额转给下级，余额不够返回 2001。`perms` 的规则同下面的授权。任何一步失败整个创建回滚。
- **修改**：`status` 可以设 `frozen`（冻结）或 `enabled`（解冻）；下级是管理员冻结的时候不能设 `enabled`（400）。`caps`、`expire_at`、`max_sub_agents` 以自己为界；收窄 `caps` 时下级的子树一并收窄。
- **删除**：规则同管理端（已冻结、没有下级、余额为 0）；管理员冻结的下级只能由管理员删除（400）。
- **转账**：`amount` 是非零整数（分），正数转给下级，负数从下级撤回。自己余额不够返回 2001；下级余额不够撤回返回 400。`balance` 是自己转完的余额，`sub_balance` 是下级的。双方各产生一条流水。
- **回收**：删除该下级本人（不含它的下级）名下所有未使用的卡，不退款。
- **授权与单价**：只能授予自己拥有的卡种，单价不能低于自己的有效单价，收回的卡种从下级整棵子树收回（0.6）。日志同 1.17。

### 2.6 余额流水与操作记录

| 方法 | 路径 | 能力 | 说明 |
|---|---|---|---|
| GET | `/agent/api/balance-logs?page=&page_size=` | — | 自己的余额流水，分页，结构同 1.18 |
| GET | `/agent/api/logs?agent_id=&page=&page_size=` | — | 操作记录，分页（`page_size` 默认 50），字段同 1.20 |

- **余额流水**：管理员做的操作，`operator_name` 显示为「平台」，`operator_id` 为 `null`。
- **操作记录**只返回「某个代理自己做的操作」：不带 `agent_id` 是我自己的；带了的话必须是我自己或我的下级，否则 404。管理员的操作一律不出现在这里。会出现的 `action`：`agent_login`、`agent_password`、`agent_password_fail`、`agent_make_cards`、`cards_batch`、`cards_export`、`unbind_device`、`rebind`、`agent_kick`、`agent_create`、`agent_update`、`agent_delete`、`agent_reset_password`、`agent_transfer`、`agent_perms`、`agent_recycle_cards`（含义见第 4 节）；历史数据里还可能有 `renew`、`renew_by_type`。

---

## 3. 错误码

后台接口失败时，`code` 是 HTTP 状态码或下面的业务码。HTTP 状态与 `code` 的对应见 0.1。

| `code` | HTTP | 含义 |
|---|---|---|
| 400 | 400 | 参数错误，或业务规则不允许（`msg` 是具体原因） |
| 401 | 401 | 没登录、令牌过期；令牌签发早于账号最近一次改密码；账号已被删除；登录时用户名或密码错误 |
| 403 | 403 | 无权限：`viewer` 调用写接口、管理员被降级后调用原角色的接口；安装码不对 |
| 404 | 404 | 对象或路径不存在 |
| 410 | 410 | 安装向导接口：已经安装过了 |
| 429 | 429 | 登录：这个账号失败次数过多，15 分钟后再试 |
| 500 | 500 | 服务端内部错误 |
| 1016 | 429 | 请求过于频繁（限流） |
| 2001 | 400 | 余额不足 |
| 2002 | 400 | 超出下级代理数量上限 |
| 2003 | 400 | 超出最大代理层级 |
| 2004 | 403 | 代理（或它的上级）已冻结或已到期 |
| 2005 | 400 | 没有这个应用 / 卡种的制卡权限 |
| 2006 | 403 | 代理没有这项操作的能力（`caps`） |

文中提到的 1001–1029 是客户端协议的错误码（客户端在被踢、被封、被冻结等情况下收到的），见 `docs/PROTOCOL.md` 第 5 节。

---

## 4. 操作日志的 action

管理端 `GET /admin/api/logs` 的 `action` 可以取这些值。除特别说明外，日志的 `operator_*` 是做这件事的人，`ip` 是来源 IP。

**管理员账号与系统**

| action | 什么时候记 |
|---|---|
| `admin_login` / `admin_login_fail` | 管理员登录成功 / 失败 |
| `admin_password` / `admin_password_fail` | 管理员改自己的密码成功 / 原密码不对 |
| `admin_create` / `admin_update` / `admin_delete` | 新建 / 修改 / 删除管理员账号 |
| `admin_reauth_fail` | 需要再输一次登录密码的操作，密码没带或不对（1.2） |
| `admin_sign_key_standby` / `admin_sign_key_promote` / `admin_sign_key_promote_fail` | 生成备用签名密钥 / 转正 / 转正时密码不对 |
| `install_finish` | 安装向导完成（操作者是 `system`「安装向导」） |

**应用**

| action | 什么时候记 |
|---|---|
| `admin_app_create` / `admin_app_update` / `admin_app_delete` / `admin_app_clone` | 新建 / 修改 / 删除 / 复制应用 |
| `admin_app_version_restore` / `admin_app_version_delete` | 恢复 / 删除一条版本历史 |
| `app_freeze` / `app_unfreeze` | 冻结 / 解冻应用 |
| `admin_unbind_all` | 清掉整个应用的设备绑定 |
| `admin_trial_reset` | 重置试用 |
| `admin_integrity_mode`、`admin_fingerprint_add` / `admin_fingerprint_delete` | 改程序指纹校验模式、登记 / 删除指纹 |
| `admin_var_set` / `admin_var_delete` / `admin_vars_import` | 写 / 删 / 批量导入远程变量 |
| `admin_function_create` / `admin_function_update` / `admin_function_delete` | 云函数的增 / 改 / 删 |
| `admin_resource_put` / `admin_resource_update` / `admin_resource_delete` | 资源文件的上传 / 改元数据 / 删除 |
| `admin_announcement_create` / `admin_announcement_update` / `admin_announcement_delete` | 应用公告的增 / 改 / 删 |
| `admin_agent_notice_create` / `admin_agent_notice_update` / `admin_agent_notice_delete` | 代理端公告的增 / 改 / 删 |
| `admin_blacklist_add` / `admin_blacklist_remove` | 黑白名单的增 / 删 |
| `admin_message_reply` / `admin_message_status` / `admin_message_delete` / `admin_message_send` | 留言的回复 / 改状态 / 删除 / 主动发消息 |

**卡种与卡密**

| action | 什么时候记 |
|---|---|
| `admin_card_type_create` / `admin_card_type_update` / `admin_card_type_delete` | 卡种的增 / 改 / 删 |
| `admin_cards_generate` / `admin_cards_import` / `admin_cards_add_time` | 管理员生成 / 导入卡密、批量补时 |
| `cards_batch` | 卡密批量操作（管理员和代理共用；批量补时也会记一条） |
| `cards_export` | 导出卡号（管理员和代理共用） |
| `unbind_device` / `rebind` | 后台解绑单台设备 / 换绑（管理员和代理共用） |
| `admin_card_data_set` / `admin_card_data_delete` | 后台写 / 删卡密数据 |
| `admin_kick` / `agent_kick` | 管理员 / 代理踢会话下线 |

**代理**

| action | 什么时候记 |
|---|---|
| `agent_login` / `agent_login_fail` | 代理登录成功 / 失败 |
| `agent_password` / `agent_password_fail` | 代理改自己的密码成功 / 原密码不对 |
| `agent_create` / `agent_update` / `agent_delete` | 新建 / 修改 / 删除代理（管理员或上级做的） |
| `agent_reset_password` | 重置代理密码 |
| `agent_balance` | 管理员充值 / 扣回 |
| `agent_transfer` | 上下级之间转余额 |
| `agent_perms` | 设置授权与单价 |
| `agent_recycle_cards` | 回收未使用的卡密 |
| `agent_make_cards` | 代理制卡 |

**客户端产生的**（`operator_type` 为 `client`，含义见 `docs/PROTOCOL.md`）：`login`、`activate`、`login_device_bind`、`login_device_limit`、`login_blacklisted`、`kick_other`、`logout`、`trial_start`、`trial_login`、`unbind`、`client_report`、`client_warn`、`integrity_fail`、`func_limit`、`points_consume`、`points_refund`、`feedback`。

---

## 5. 运维接口

不在 `/admin/api` 下，不用后台的令牌，也不套 `{ code, msg, data }`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 给负载均衡 / 监控探活用，不需要登录。进程活着并且数据库可读 → `200 {"status":"ok"}`，否则 `503 {"status":"error"}`。不带版本等信息 |
| GET | `/metrics` | Prometheus 文本格式的指标 |

`/metrics` 只有设置了 `METRICS_TOKEN`（至少 16 个字符）才存在，否则这个地址是 404。请求带 `Authorization: Bearer <METRICS_TOKEN>`，不对返回 401。指标：版本信息、运行时长、会话总数与上限、各应用在线数、内存占用、各应用各状态的卡密数、今天各 `action` 的日志条数、代理数。数据库里的计数缓存 10 秒。

---

## 6. 安装向导接口 `/install/api`

全新部署、库里还没有任何管理员时，部署者在网页上（`/admin/#/install`）设置超级管理员和几项基础设置，取代手改 `.env`。部署步骤见 `docs/DEPLOY.md`「一键安装」。

「已安装」的判断是库里有管理员（安装向导建的，或 `ADMIN_PASS` 无人值守建的）。装好之后 `check` 和 `finish` 一律返回 HTTP 410、`code 410`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/install/api/status` | → `{ installed, version }`。前端据此决定是否跳到安装页 |
| POST | `/install/api/check` | `{ code }` 校验安装码 → 环境信息与建议的设置 |
| POST | `/install/api/finish` | `{ code, admin, settings, app? }` 完成安装 |

**安装码**。还没安装时谁先打开页面谁就能设管理员，所以安装要凭安装码：服务端第一次以未安装状态启动时随机生成（16 位，4 位一组，不含 `0 O 1 I`），写进数据目录的 `install.code`（只有运行账号可读），并打印在启动日志里。校验时不分大小写、忽略分隔符。安装码不对返回 403。装好后这个文件被删除。

**`check`** 的响应：

```
{ version, node, platform, data_dir, listen,
  supervisor                -- 托管这个进程的东西（systemd / Windows 启动器 / pm2），空 = 没有托管
  local_addresses           -- 本机网卡的 IPv4 地址
  via_proxy                 -- 这个请求是不是经本机的反向代理转来的
  remote_address
  suggested_trust_proxy     -- 建议的反代信任设置
  locked                    -- 已经由环境变量 / server/.env 指定的设置项（环境变量名的数组，如 TRUST_PROXY；向导里设了也不生效）
  current: { trust_proxy, login_captcha, ip_geo, log_retention_days, log_retention_op_days, backup_passphrase_set } }
```

**`finish`** 的请求体：

```
{ code,
  admin: { username, password },
  settings: { trust_proxy?, login_captcha?, backup_passphrase?, ip_geo?, log_retention_days?, log_retention_op_days? },
  app?: { app_id, name } }
```

| 字段 | 约束 | 默认 |
|---|---|---|
| `admin.username` | 1–64 位字母、数字或 `_ . @ -` | 必填 |
| `admin.password` | 8–128 位 | 必填 |
| `settings.trust_proxy` | 反向代理的 IP / CIDR，英文逗号分隔；空 = 直接对外，不信任 `X-Forwarded-For`。不接受 `true`（会信任客户端伪造的来源 IP）。格式不对在这里就拒绝，否则服务端按新设置重启后起不来 | 空 |
| `settings.login_captcha` | `off` / `auto` / `always` | `always` |
| `settings.backup_passphrase` | 备份加密口令，至少 8 位，或留空（不加密） | 空 |
| `settings.ip_geo` | `off` / `ip-api` | `off` |
| `settings.log_retention_days`、`settings.log_retention_op_days` | 0–36500 | 30、365 |
| `app` | 顺手建第一个应用（带默认卡种）；`app_id`、`name` 的约束同 1.5。不带就不建 | — |

`settings` 本身必填，里面的项都可以不带。

响应：`{ sign_pub, sign_pub_next, app, restarting, restart_required, locked }`。

- 建一个 `super_admin`；带了 `app` 就建应用。两个人同时提交时只有一个成功，另一个收到 410。
- 设置写进数据目录的 `settings.env`。已经由环境变量或 `server/.env` 指定的项（`locked`）不写、也不生效。
- 除 `trust_proxy` 外的设置当场生效。`trust_proxy` 变了需要重启：有托管时服务端发完响应后自己退出、等托管拉起（`restarting: true`）；没有托管时 `restart_required` 为 `true`，要手动重启。
- `sign_pub` / `sign_pub_next` 是签名公钥，给部署者内置到客户端。
- 记 `install_finish` 日志。

---

## 7. 客户端协议接口 `/api/v1`

握手、加密的业务接口（`POST /api/v1/:endpoint`）、资源下载和两个明文的公开接口都是给客户端 SDK 用的，不属于后台接口，见 `docs/PROTOCOL.md`。
