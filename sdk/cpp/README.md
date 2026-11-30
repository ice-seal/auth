# AuthSys C++ 客户端 SDK（Windows）

把卡密验证接进你的 Windows 程序：登录、心跳、远程变量、云函数、更新。C++17，**不依赖任何第三方库**（网络用系统的 WinHTTP，加密用系统的 CNG），需要 Windows 10 及以上。

SDK 本体只有两个文件：`authsys.h` 和 `authsys.cpp`。

```
sdk/cpp/
├── authsys.h          SDK 的全部接口——你的代码只 #include 它
├── authsys.cpp        SDK 的实现——加进工程一起编译，不用读
├── example/           示例程序「报价计算器」：怎么接、怎么防破解。先读 example/README.md
├── vs/                Visual Studio 2022 工程（AuthSys.sln，项目 authsys_demo）：编译示例程序用
└── build/             编译输出（自动生成，不进仓库）
```

## 接入

### 1. 把 SDK 加进你的工程

把 `authsys.h` 和 `authsys.cpp` 复制到你的工程里，把 `authsys.cpp` 加进「源文件」一起编译。就这一步。

编译选项要求：C++17、`/utf-8`、Unicode 字符集。需要的系统库（`winhttp` `bcrypt` `advapi32`）`authsys.cpp` 里已经自动链接。`authsys.h` 不包含 `windows.h`，不会影响你工程里的宏。

### 2. 最少的代码

```cpp
#include "authsys.h"

authsys::Config cfg;
cfg.host = "auth.example.com";      // 你的服务器
cfg.port = 443;
cfg.https = true;
cfg.app_id = "demo";                // 后台「应用管理」里的应用 ID
cfg.server_sign_pub_b64 = "B...";   // 后台「系统设置」页的签名公钥
cfg.version = "1.0.0";              // 你的程序版本

authsys::Client client(cfg);

authsys::LoginResult info;
authsys::Result r = client.login(cardKey, info);
if (!r.ok()) {
    // r.text() 是可以直接给用户看的中文说明，如「卡密已到期（1003）」
    return;
}

// 授权失效（到期、被封、被顶号、断网太久……）时在心跳线程里回调一次
client.startHeartbeat([](const authsys::Result& lost) {
    ExitProcess(1);
});

// ……程序运行……

client.logout();
```

这段代码只解决「知道用户有没有授权」。**光有它是防不住破解的**：把 `if (!r.ok())` 这个判断改掉就绕过去了。怎么写才不容易被破解，见第 4 节和 [example/](example/README.md)。

### 3. 公钥必须写死在程序里

`server_sign_pub_b64` 是客户端确认「对面是真服务器」的唯一依据，必须写在代码里，不能运行时从网络取。值在后台「系统设置」页复制（88 个字符，以 `B` 开头）。

后台如果显示了**备用公钥**，一并填进 `cfg.server_sign_pub_backup_b64`。这样服务端更换签名密钥时，你不用重新发版。

发布版不要让公钥、服务器地址、应用 ID 以明文字符串出现在可执行文件里（见第 7 节）。

## 4. 防破解

完整的道理和取舍见 [docs/防破解接入指南.md](../../docs/防破解接入指南.md)，这里只列 SDK 里对应的东西。

| 要做的事 | 用什么 |
|---|---|
| 核心数据不放在程序里 | 填进后台「远程变量」，登录后用 `getVars` 取（`LoginResult::vars` 里也有一份；试用登录只拿得到后台标了「试用可见」的变量） |
| 核心算法不放在程序里 | 写成后台「云函数」，用 `callFunction` 调，程序只拿到结果 |
| 改过的程序登录不了 | 登录时默认上报本文件的指纹（`Config::send_file_hash`），后台「防破解」页登记指纹并开启校验 |
| 发现调试器和内存补丁 | `authsys::guard`：`guard::SnapshotCode()`、`guard::Check()` |
| 发现异常后封卡 | `report(原因)`：服务端永久封禁这张卡并拉黑本机 |
| 发现关键系统函数被挂钩 | `guard::HookedApi()`，配 `warn(原因)`：只在后台留记录，不封卡 |
| 公钥等常量不留明文 | `AUTHSYS_STR("...")`：编译期加密，运行时才解开 |

`guard` 只负责发现，发现之后怎么处置由你决定；它是常规的用户态检测，是警报而不是防线。调试版不要启用。

`Check()` 查的两项几乎不会误报，适合配 `report`。`HookedApi()` 不一样：杀毒、监控类的安全软件也会挂钩系统函数，**不要拿它的结果去 `report`**，配 `warn` 用。

后台可以给云函数设「每卡每日上限」，超出时 `callFunction` 返回 `err::FuncLimit`（1028），提示用户明天再试即可，登录态不受影响。

## 5. 接口一览

所有网络方法返回 `Result`：`ok()` 是否成功，`code` 错误码，`text()` 可直接显示的中文说明。

**登录与会话**

| 方法 | 说明 |
|---|---|
| `login(卡密, LoginResult&)` | 登录。版本过低（1008）时 `out.update` 里仍有更新信息 |
| `loginAutoUnbind(卡密, LoginResult&, UnbindInfo*)` | 登录；设备数已满时自动解绑最早绑定的设备再登录一次（会消耗解绑次数） |
| `trial(LoginResult&)` | 免费试用（应用开启试用后每台机器一次） |
| `logout()` | 退出登录，同时停止心跳 |
| `query(卡密, CardInfo&)` | 不登录，只查这张卡的状态、到期时间、设备数 |
| `unbind(卡密, UnbindInfo*)` | 按卡密解绑，不需要先登录 |
| `isLoggedIn()` / `remainingSeconds()` / `expireAtMs()` / `serverTimeMs()` | 当前状态。判断到期请用这几个，不要用本机时钟 |

**心跳**

| 方法 | 说明 |
|---|---|
| `startHeartbeat(onLost, 间隔秒 = 0, onTick = nullptr)` | 启动后台心跳。授权失效时回调 `onLost` 一次；短暂断网会先重试，连续三次才判掉线 |
| `stopHeartbeat()` | 停止心跳，可以在回调里调用 |
| `heartbeat(HeartbeatInfo&)` | 手动心跳一次，带回剩余时间、在线人数、是否有新版本 |

**服务端下发的内容**

| 方法 | 说明 |
|---|---|
| `getVars(map&)` / `getVars(keys, map&)` | 远程变量 |
| `consume(点数, &剩余, 原因)` | 扣点：计点卡扣点，`剩余` 收到扣完之后的点数；计时卡不扣，`剩余` 为 -1；点数不够返回 `err::PointsExhausted`（1029），`剩余` 仍给出当前值 |
| `getCardData(map&)` / `setCardData(键, 值)` / `deleteCardData(键)` | 卡密数据：这张卡自己的一组键值。`LoginResult::card_data` 里带了一份；后台锁定的条目只能读（改 / 删返回 1012） |
| `callFunction(名字, 参数 JSON, 结果 JSON&)` | 调用云函数。另有参数为键值对的便捷版 |
| `getNotices(vector<Notice>&)` | 当前有效的公告（登录结果里已经带了一份） |
| `checkUpdate(UpdateInfo&)` / `downloadUpdate(...)` | 检查更新 / 下载新版本。后台给这个版本填了 MD5 才会校验；最后一个参数 `bool* verified` 告诉你校验了没有，没校验过的文件不要直接运行 |
| `getResource(名字, ResourceInfo&)` / `downloadResource(名字, 保存路径, ...)` | 资源文件：取信息 / 下载到本地并校验 |
| `sendFeedback(内容, 联系方式)` / `listFeedback(...)` | 用户留言与后台回复 |

**其它**

| 方法 | 说明 |
|---|---|
| `report(原因)` | 上报异常：服务端封卡、拉黑本机，之后不再自动登录 |
| `warn(原因)` | 提醒服务端有可疑情况：只留记录、进后台「风险卡密」，不封卡不掉线 |
| `guard::HookedApi()` | 关键系统函数有没有被挂钩；返回被挂钩的函数，没有则为空 |
| `AUTHSYS_STR("...")` | 编译期加密的字符串常量，得到 `std::string` |
| `Client::GetHWID()` | 本机机器码 |
| `Client::FileHash()` | 本程序文件的指纹（SHA-256），发版时登记到后台 |
| `Client::downloadFile(...)` | 通用的文件下载（断点临时文件、MD5 校验、进度回调） |
| `ErrorText(code)` | 错误码的中文说明 |

每个方法的完整参数和注意事项写在 [authsys.h](authsys.h) 的注释里。`authsys::Json` 是一个现成的小 JSON 库，处理云函数的参数和返回值时可以直接用。

### 你需要知道的几条行为

- **可以多线程用**。同一个 `Client` 上的网络调用在内部排队执行；`isLoggedIn()` / `remainingSeconds()` 这几个查状态的不等网络，界面线程每帧调用也不会卡。
- **回调在心跳线程里**。`onLost` / `onTick` 不在你的界面线程里执行；在回调里调用 `stopHeartbeat()` / `logout()` 是安全的。
- **超时**。`timeout_ms` 是一次网络等待（解析、连接、发送、等响应头各算一次）的上限，不是整次调用的上限：一次请求最坏大约是它的 4 倍；碰上会话失效要重握手、重登、重试时还会更长。下载在 30 秒内收不到 4 KB 时按停滞中止。
- **服务端重启不掉线**。会话失效（1009）时 SDK 自动重新握手、用记住的卡密重新登录并重试（`Config::auto_rehandshake`，默认开）。心跳遇到网络错误、被限流、服务端 5xx、会话失效后没恢复成功，会先重试，连续第 3 次才回调 `onLost`；恢复走到一半失败（重握手时断网、重登超时）的，下一次调用会接着把登录补上。`onLost` 被回调之后 `isLoggedIn()` 返回 false。
- **这些情况不会自动重登**：心跳或取变量时收到被踢（1010）、封禁（1002）、到期（1003）、卡不存在（1001）、机器码不匹配（1004）、黑名单（1018）、应用停用（1006）、冻结（1023）、试用结束（1020）、版本过低（1008）。此时 SDK 清掉记住的卡密，`onLost` 被回调。

## 6. 错误码

`0` 成功。正数是服务端返回的（1001 卡不存在、1002 已封禁、1003 已到期、1008 版本过低、1022 设备数已满、1027 程序校验未通过、1028 云函数今天的次数用完……完整列表见 [docs/PROTOCOL.md](../../docs/PROTOCOL.md) 第 5 节，常量在 `authsys::err` 里）。负数是 SDK 本地的：

| code | 常量 | 含义 |
|---|---|---|
| -1 | `err::Network` | 网络错误或超时 |
| -2 | `err::Crypto` | 加解密失败 |
| -3 | `err::BadResponse` | 服务器返回的内容不对 |
| -4 | `err::SignatureVerify` | 服务器身份校验失败：假服务器、中间人，或公钥填错 |
| -5 | `err::SeqMismatch` | 响应与请求对不上（有人在重放） |
| -6 | `err::ClockSkew` | 本机时间与服务器相差超过 5 分钟 |
| -7 | `err::InvalidConfig` | 配置不对（公钥格式、应用 ID 为空等） |
| -8 | `err::FileError` | 下载时写不了文件 |
| -9 | `err::ChecksumMismatch` | 下载的文件校验不一致 |
| -10 | `err::Cancelled` | 下载被进度回调取消 |
| -11 | `err::InvalidArgument` | 调用参数不合法 |

## 7. 发布前检查

1. **程序离开服务器缺东西**。至少有一样核心数据在远程变量里，或一段核心逻辑在云函数里。
2. **掉线就收场**。`onLost` 里立刻退出或回到登录页，并清掉内存里从服务端拿来的数据，不要弹框等用户点。
3. **常量不留明文**。公钥、服务器地址、应用 ID 用 `AUTHSYS_STR("...")` 包起来，不要让人在可执行文件里一搜就找到。
4. **用服务端时间**。判断到期用 `remainingSeconds()` / `serverTimeMs()`。
5. **不要开 `tls_ignore_cert_errors`**，除非是开发环境的自签名证书。
6. **登记程序指纹**。登记最终发布的那个文件；加了壳就登记加壳之后的。
7. **加壳**。SDK 不做代码虚拟化，发布前用商业壳处理一遍。

## 8. 示例与编译

- **示例**：[example/](example/README.md) 是一个报价计算器，专门用来演示怎么接、怎么防破解。它要连你自己的服务端，怎么跑起来见那里的 README。
- **编译**：打开 `vs\AuthSys.sln`，选 x64，生成解决方案。成品是 `build\bin\<配置>\authsys_demo.exe`。解决方案里只有示例这一个项目（`authsys_demo`），SDK 的两个源文件直接编在里面。
