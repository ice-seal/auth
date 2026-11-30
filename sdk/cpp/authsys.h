// AuthSys C++ 客户端 SDK（Windows，C++17，零第三方依赖）。
//
// 接入：把 authsys.h 和 authsys.cpp 两个文件加进你的工程，然后
//
//     #include "authsys.h"
//
// 传输用 WinHTTP，加密用系统自带的 BCrypt / CNG，JSON / Base64 / 机器码内置；需要的系统库
// （winhttp.lib bcrypt.lib advapi32.lib）authsys.cpp 已用 #pragma comment(lib) 自动链接。
// 本头文件不包含 windows.h。怎么用见同目录的 README.md，照着抄见 example/license.cpp。
//
// 本文件的内容，从上到下：
//   错误码与 Result
//   配置与各接口的结果
//   JSON 值类型
//   Client：全部接口
//   guard：运行环境检测
//   AUTHSYS_STR：常量加密
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

// ====================================================================================================
// 错误码与 Result
// ====================================================================================================

// code > 0：服务端错误码（docs/PROTOCOL.md §5，1001 ~ 1027）；
// code < 0：SDK 本地错误（网络 / 加密 / 响应格式 / 文件）；
// code = 0：成功。

namespace authsys {

namespace err {
constexpr int Ok = 0;

// ---- 本地错误（负数）----
constexpr int Network = -1;           // WinHTTP 失败、超时、非 JSON 的 HTTP 错误
constexpr int Crypto = -2;            // CNG 失败、AES-GCM 认证失败（解密失败）
constexpr int BadResponse = -3;       // 响应 JSON 格式错误或缺字段
constexpr int SignatureVerify = -4;   // 握手签名校验失败（假服务器 / 中间人 / 公钥填错）
constexpr int SeqMismatch = -5;       // 响应 seq 与请求不一致（响应重放）
constexpr int ClockSkew = -6;         // 本地时间与服务端相差超过 5 分钟，请校时
constexpr int InvalidConfig = -7;     // Config 不合法（公钥不是 65 字节、app_id 为空、端口非法）
constexpr int FileError = -8;         // 下载：无法创建 / 写入 / 改名目标文件
constexpr int ChecksumMismatch = -9;  // 下载：MD5 与期望值不一致
constexpr int Cancelled = -10;        // 下载：进度回调返回 false
constexpr int InvalidArgument = -11;  // 调用参数不合法（params_json 不是 JSON、更新 url 为空、url 解析失败…）

// ---- 服务端错误码（PROTOCOL.md §5）----
constexpr int CardNotFound = 1001;     // 卡密不存在
constexpr int CardBanned = 1002;       // 卡密已封禁
constexpr int CardExpired = 1003;      // 卡密已到期
constexpr int HwidMismatch = 1004;     // 机器码不匹配（设备被解绑）
constexpr int CardInUse = 1005;        // 卡密已在其他设备使用（保留）
constexpr int AppDisabled = 1006;      // 应用已停用
constexpr int AppMaintenance = 1007;   // 应用维护中
constexpr int VersionTooLow = 1008;    // 版本过低，需强制更新（data.update 仍返回）
constexpr int SessionInvalid = 1009;   // 会话无效（SDK 默认自动重握手 + 重登）
constexpr int Kicked = 1010;           // 被其他登录踢下线
constexpr int UnbindLimit = 1011;      // 解绑次数已达上限
constexpr int BadParams = 1012;        // 请求参数错误
constexpr int ReplayOrTime = 1013;     // 重放 / 时间戳错误
constexpr int BadSignature = 1014;     // 签名错误（保留）
constexpr int NotLoggedIn = 1015;      // 未登录
constexpr int TooManyRequests = 1016;  // 请求过于频繁；握手时也表示服务端会话数已满
constexpr int CardNotActive = 1017;    // 卡密尚未激活（解绑时）
constexpr int Blacklisted = 1018;      // IP 或机器码已被列入黑名单
constexpr int TrialDisabled = 1019;    // 应用未开启试用
constexpr int TrialEnded = 1020;       // 试用已结束
constexpr int DeviceLimit = 1022;      // 设备数已达上限（用 unbind 释放旧设备）
constexpr int Frozen = 1023;           // 卡密或应用已冻结
constexpr int FuncNotFound = 1024;     // 云函数不存在或已停用
constexpr int FuncError = 1025;        // 云函数执行出错（msg 是泛化的）
constexpr int ResourceNotFound = 1026; // 资源文件不存在或已停用；下载令牌无效或过期
constexpr int IntegrityFailed = 1027;  // 程序校验未通过：上报的文件指纹不在后台登记的列表里
constexpr int FuncLimit = 1028;        // 这个云函数今天的调用次数已用完（后台给函数设了每卡每日上限）
constexpr int PointsExhausted = 1029;  // 点数不足 / 点数已用完（计点卡）；试用会话使用需要扣点的功能
}  // namespace err

// 错误码的中文说明（服务端未带 msg、或本地错误时用作文案）。
const char* ErrorText(int code);

// 所有接口的统一返回值。
struct Result {
    int code = err::Ok;
    std::string msg;  // 中文；服务端错误为服务端原话，本地错误为 SDK 生成的说明

    Result() = default;
    Result(int c, std::string m) : code(c), msg(std::move(m)) {}

    bool ok() const { return code == err::Ok; }
    bool isLocal() const { return code < 0; }   // SDK 本地错误（网络 / 加密 / 文件…）
    bool isServer() const { return code > 0; }  // 服务端业务错误
    // "msg（code）"，可直接显示给用户；msg 为空时用 ErrorText(code)
    std::string text() const;
};

}  // namespace authsys

// ====================================================================================================
// 配置与各接口的结果
// ====================================================================================================

namespace authsys {

struct Config {
    std::string host = "127.0.0.1";    // 主机名或 IP（UTF-8，不带 scheme）
    int port = 8080;
    bool https = false;
    std::string app_id;
    std::string server_sign_pub_b64;   // 内置（pin）的服务端签名公钥：65 字节非压缩 P-256 点的标准 Base64
    // 备用签名公钥（可空，格式同上）。握手签名被上面那把或这一把验过都算通过：服务端换钥（备用密钥转正）后，
    // 内置了两把的客户端不用重新发版。填了但格式不对时 handshake 返回 InvalidConfig（不悄悄忽略）。
    std::string server_sign_pub_backup_b64;
    std::string version = "1.0.0";     // login / trial / update 时上报的客户端版本
    int timeout_ms = 10000;            // WinHTTP 解析 / 连接 / 发送 / 接收的单项超时；一次接口调用的整体上限是它的 3 倍
    std::string hwid;                  // 空 = Client::GetHWID()
    // 收到 1009（会话无效）时自动重新握手并重试一次；heartbeat / vars / notices / update / call / resource / feedback
    // 在重试前会先用记住的卡密重登（上次是 trial() 则重新 trial()）。详见 README.md「你需要知道的几条行为」
    bool auto_rehandshake = true;
    // 登录 / 试用时上报本程序文件（exe）的 SHA-256，供服务端的「程序指纹」校验（后台「防破解」页登记指纹、选择只记录或拒绝登录）。
    // 服务端没开校验时带上也没有影响；不想上报就设为 false。
    bool send_file_hash = true;
    // 仅 HTTPS：接受无效 / 自签名证书。服务端身份仍由 pinned 签名公钥保证，但生产环境尽量保持 false
    bool tls_ignore_cert_errors = false;
};

// 下载进度回调：done = 已下载字节，total = 总字节（未知为 -1）；返回 false 取消下载（err::Cancelled）
using ProgressFn = std::function<bool(long long done, long long total)>;

struct UpdateInfo {
    std::string latest_version;
    bool force = false;
    std::string url;    // 新版本下载地址（任意可直连的 http / https），交给 Client::downloadUpdate
    std::string notes;
    std::string md5;    // 可空；非空时 downloadUpdate 校验
};

struct Notice {
    long long id = 0;
    std::string title, content;
    std::string type;  // info | warning | popup（popup 建议弹窗展示）
};

// login / trial 的结果
struct LoginResult {
    std::string card_key;             // 试用时为空
    std::string card_type;            // 卡种名称快照；试用为「试用」
    std::string note;                 // 卡密备注
    std::vector<Notice> notices;      // 当前有效公告
    long long expire_at = 0;          // Unix ms，0 = 永久
    long long remaining_seconds = 0;  // -1 = 永久 / 未提供
    int heartbeat_interval = 30;      // 秒
    long long server_time = 0;        // Unix ms
    std::map<std::string, std::string> vars;  // 远程变量（非字符串值序列化为 JSON 文本）
    UpdateInfo update;
    int max_devices = 1;              // 该卡允许绑定的设备数
    int devices_used = 0;             // 已绑定设备数
    bool is_trial = false;            // 试用授权
    long long online = 0;             // 该应用当前在线人数（含本会话）
    long long points = -1;            // 剩余点数；-1 = 不计点的卡（纯计时卡）或试用
    std::map<std::string, std::string> card_data;  // 这张卡自己的数据（试用为空）
    // 不含服务端的 vars_version；需要最新变量时直接调用 getVars()
};

// heartbeat 的结果
struct HeartbeatInfo {
    long long remaining_seconds = -1; // -1 = 永久 / 未提供
    long long expire_at = 0;          // Unix ms，0 = 永久
    long long server_time = 0;        // Unix ms
    long long online = 0;             // 该应用当前在线人数
    bool update_available = false;    // 服务端 latest_version 高于登录时上报的版本
    bool ip_changed = false;          // 本次请求 IP 与握手时不同（客户端自行决定是否在意）
    long long points = -1;            // 剩余点数；-1 = 不计点的卡或试用
    long long vars_version = 0;       // 远程变量的版本号：和上次不一样就说明后台改过变量，该重新 getVars 了
};

// query 的结果：不登录、不绑设备
struct CardInfo {
    std::string card_key, card_type, note;
    std::string status;               // unused | active | expired | banned | frozen
    long long activated_at = 0;       // Unix ms，0 = 未激活
    long long expire_at = 0;          // Unix ms，0 = 永久
    long long remaining_seconds = -1; // -1 = 永久；冻结中为冻结时的剩余
    int max_devices = 1;
    int devices_used = 0;
    int unbind_count = 0;
    int max_unbinds = 0;              // -1 = 不限
    long long ban_until = 0;          // 仅 banned 时有意义；0 = 永久封禁
    long long points = -1;            // 剩余点数；-1 = 不计点的卡。点数用完的计点卡 status 为 expired
    long long points_total = -1;      // 总点数；-1 = 不计点的卡
    long long server_time = 0;
};

// 用户留言（客户端视角）
struct FeedbackItem {
    long long id = 0;
    std::string contact, content;
    std::string status;      // pending | replied | closed
    std::string reply;       // 管理员回复，空 = 还没回复
    long long replied_at = 0;
    long long created_at = 0;
    bool from_admin = false; // true = 后台主动发来的消息（content 是管理员的话）
};

// resource 的结果：资源元数据 + 下载地址（相对服务器根；5 分钟有效、最多可用 5 次）
struct ResourceInfo {
    std::string name, filename, md5, content_type, url;
    long long size = 0;
    long long updated_at = 0;
    long long expires_at = 0;
};

// unbind 的结果
struct UnbindInfo {
    int unbind_count = 0;
    int max_unbinds = 0;      // -1 = 不限
    long long expire_at = 0;  // 0 = 永久 / 未提供
    int devices_used = 0;
    int max_devices = 0;
    bool free = false;        // 这次用的是卡种周期免费解绑（不计次、不扣时）
    int free_left = 0;        // 本周期剩余免费次数
};

}  // namespace authsys

// ====================================================================================================
// JSON 值类型
// ====================================================================================================

// SDK 内部用它组装 / 解析协议报文；公开出来是因为 callFunction 的参数与返回值就是 JSON 文本，
// 调用方需要一个现成的小 JSON 库。特性：
//   - 对象保持插入顺序；重复键以后者为准（与 JSON.parse 一致）
//   - 整数存 long long（溢出或带小数 / 指数时存 double），序列化用 std::to_chars 保证往返
//   - 字符串按 UTF-8 原样存放；解析时处理 \uXXXX（含代理对，孤立代理替换为 U+FFFD）
//   - 嵌套深度上限 kMaxDepth，输入长度上限 kMaxInputBytes，超出即解析失败

namespace authsys {

class Json {
public:
    enum class Type { Null, Bool, Number, String, Array, Object };

    static constexpr int kMaxDepth = 128;                       // 最大嵌套深度
    static constexpr size_t kMaxInputBytes = 16u * 1024u * 1024u; // 最大输入长度

    Json() = default;
    Json(std::nullptr_t) {}
    Json(bool b) : t_(Type::Bool), b_(b) {}
    Json(int v) : t_(Type::Number), isInt_(true), i_(v), d_(static_cast<double>(v)) {}
    Json(long long v) : t_(Type::Number), isInt_(true), i_(v), d_(static_cast<double>(v)) {}
    Json(double v) : t_(Type::Number), isInt_(false), d_(v) {}
    Json(const char* s) : t_(Type::String), s_(s ? s : "") {}
    Json(const std::string& s) : t_(Type::String), s_(s) {}
    Json(std::string&& s) : t_(Type::String), s_(std::move(s)) {}

    static Json array();
    static Json object();

    // ---- 类型 ----
    Type type() const { return t_; }
    bool isNull() const { return t_ == Type::Null; }
    bool isBool() const { return t_ == Type::Bool; }
    bool isNumber() const { return t_ == Type::Number; }
    bool isInteger() const { return t_ == Type::Number && isInt_; }
    bool isString() const { return t_ == Type::String; }
    bool isArray() const { return t_ == Type::Array; }
    bool isObject() const { return t_ == Type::Object; }

    // ---- 取值（类型不符返回默认值）----
    bool asBool(bool def = false) const;
    long long asInt(long long def = 0) const;
    double asDouble(double def = 0) const;
    const std::string& asString() const;  // 非字符串返回 ""
    std::string toString() const;         // 字符串原值；null 为 ""；其它类型为 dump()

    // ---- 容器 ----
    size_t size() const;                                   // 数组 / 对象元素数，其它为 0
    const Json& at(size_t i) const;                        // 数组元素（越界返回 null）
    const Json& operator[](const std::string& key) const;  // 对象成员（不存在返回 null）
    bool has(const std::string& key) const;
    const std::vector<std::string>& keys() const { return keys_; }  // 对象键，插入顺序
    const Json& valueAt(size_t i) const;                   // 对象第 i 个值

    Json& set(const std::string& key, Json v);  // 非对象会先变成空对象；已有键则覆盖
    Json& push(Json v);                         // 非数组会先变成空数组

    // ---- 序列化 / 解析 ----
    std::string dump() const;
    // 失败返回 false，error（可空）给出「原因 + 位置」
    static bool parse(const std::string& text, Json& out, std::string* error = nullptr);

private:
    friend class JsonParser;
    void dumpTo(std::string& out) const;

    Type t_ = Type::Null;
    bool b_ = false;
    bool isInt_ = false;
    long long i_ = 0;
    double d_ = 0;
    std::string s_;
    std::vector<Json> arr_;          // 数组元素，或对象的值
    std::vector<std::string> keys_;  // 对象的键（与 arr_ 平行）
};

}  // namespace authsys

// ====================================================================================================
// Client：全部接口
// ====================================================================================================

// 实现 docs/PROTOCOL.md ECDH P-256 握手 + pinned ECDSA 签名校验 + HKDF-SHA256 会话密钥，
// AES-256-GCM 信封（方向 AAD、seq 严格递增），以及全部业务接口。
//
// 线程模型：Client 的每个网络方法都在内部互斥锁下执行，主线程与心跳线程可以同时使用同一个对象。
// isLoggedIn() / remainingSeconds() / expireAtMs() / serverTimeMs() / sessionId() 读的是状态快照，不等这把锁：
// 另一个线程的请求（比如心跳）还没返回时，界面线程每帧调它们也不会卡住；快照在每次网络方法返回时更新。
// startHeartbeat() 的回调在心跳线程里调用，回调里可以安全调用 stopHeartbeat() / logout()。

namespace authsys {

class Client {
public:
    explicit Client(const Config& cfg);
    ~Client();  // 停止心跳线程；不会调用 logout()
    Client(const Client&) = delete;
    Client& operator=(const Client&) = delete;

    // ---- 会话 ----
    // ECDH 临时密钥协商 + 用内置公钥校验服务端签名 + 校验时钟偏差 ≤ 5 分钟 + HKDF 派生会话密钥。
    // 其它加密接口在没有会话时会自动调用它。
    Result handshake();
    bool isLoggedIn() const;
    std::string sessionId() const;
    // 服务端现在的时间（Unix ms）：握手时服务端的时间 + 之后本机单调时钟走过的时间，握手之后改系统时间不影响它；
    // 还没握过手时是本机时间。判断到期请用它，不要用本地时钟。
    long long serverTimeMs() const;
    // 最近一次 login / trial 返回的到期时间（Unix ms）；0 = 永久或未登录
    long long expireAtMs() const;
    // 按 serverTimeMs() 算出的剩余秒数；-1 = 永久或未登录；到期后为 0
    long long remainingSeconds() const;

    // ---- 登录 ----
    // 用 Config::hwid（空则 GetHWID()）登录。返回 1008 时 out.update 仍被填充。
    Result login(const std::string& card_key, LoginResult& out);
    // 登录；设备数已满（1022）时自动按卡密解绑最早绑定的设备再登录一次。
    // 自动解绑会消耗解绑次数并按应用配置扣时，是否启用由产品决定。
    Result loginAutoUnbind(const std::string& card_key, LoginResult& out, UnbindInfo* unbound = nullptr);
    // 试用登录：应用开启试用后每个机器码可免费试用一次（按机器码记录，不产生卡密）。
    // 响应同 login，out.is_trial = true，card_key 为空；到期返回 1020，用户购买卡密后直接 login()。
    Result trial(LoginResult& out);
    // 先停止心跳线程，再注销会话。会话已失效时视为已退出（返回 0）。
    Result logout();

    // ---- 心跳 ----
    Result heartbeat(HeartbeatInfo& out);
    Result heartbeat(long long* remaining_seconds = nullptr);
    // 启动后台线程，每 interval_sec 秒（0 = 登录返回的 heartbeat_interval，默认 30）调一次 heartbeat()。
    // 失败时在心跳线程调用 onLost(Result) 一次，线程退出（调用方应视为授权失效）。
    // 暂时性失败（网络错误 -1、被限流 1016、服务端 5xx）不立即判掉线：约 1/3 个周期后重试，连续第 3 次才 onLost；
    // 其余任何非 0 结果（到期、封禁、被踢、签名 / 解密失败等）立即 onLost。
    // 每次成功：在心跳线程调用 onTick(HeartbeatInfo)（可空）。
    void startHeartbeat(std::function<void(const Result&)> onLost, int interval_sec = 0,
                        std::function<void(const HeartbeatInfo&)> onTick = nullptr);
    void stopHeartbeat();  // 停止并 join 心跳线程；在回调里调用时不会死锁

    // ---- 业务 ----
    // 不登录、不绑设备，只凭卡密查状态 / 到期 / 设备数 / 解绑次数
    Result query(const std::string& card_key, CardInfo& out);
    // 远程变量（需要已登录）。非字符串值序列化为 JSON 文本
    Result getVars(std::map<std::string, std::string>& out);
    Result getVars(const std::vector<std::string>& keys, std::map<std::string, std::string>& out);
    // 重新拉取当前有效公告（登录响应里已带一份）
    Result getNotices(std::vector<Notice>& out);
    // 检查更新（发送 Config::version）
    Result checkUpdate(UpdateInfo& out);
    // 调用后台配置的云函数（需要已登录）。params_json 为任意 JSON 文本（空串 = null），
    // result_json 收到脚本 main() 返回值的 JSON 文本。不存在 → 1024；脚本抛错 / 超时 → 1025。
    Result callFunction(const std::string& name, const std::string& params_json, std::string& result_json);
    // 便捷版：参数为字符串键值对；返回值若是字符串则直接给出，否则给出 JSON 文本
    Result callFunction(const std::string& name, const std::map<std::string, std::string>& params, std::string& result);
    // 按名取资源文件的元数据和下载地址（需要已登录）。不存在或已停用 → 1026
    Result getResource(const std::string& name, ResourceInfo& out);
    // 按名下载资源文件：取元数据 → 流式下载到 dest_path → 按 MD5 校验。错误码同 downloadFile
    Result downloadResource(const std::string& name, const std::wstring& dest_path, ProgressFn onProgress = nullptr,
                            int timeout_ms = 30000, ResourceInfo* info = nullptr);
    // 发一条留言（需要已登录）。内容 1–2000 字，联系方式可空；每张卡每天最多 20 条（超出 1016）
    Result sendFeedback(const std::string& content, const std::string& contact = "", long long* id = nullptr);
    // 本卡（试用按机器码）的留言与管理员回复，最新在前，最多 50 条
    Result listFeedback(std::vector<FeedbackItem>& out);
    // 扣点（需要已登录）。只有计点卡真的扣，remaining 收到剩余点数；计时卡照常成功、remaining 为 -1（不扣）。
    // 点数不够 → 1029（remaining 仍给出当前剩余），一点也不扣；试用会话没有卡 → 1029。
    // 这个调用发生在客户端，改程序的人可以不调它：值钱的功能请用云函数的「每次调用扣点」，那个扣在服务端。
    Result consume(int amount = 1, long long* remaining = nullptr, const std::string& reason = "");
    // 卡密数据（需要已登录）：这张卡自己的一组键值——保存用户的设置，或由后台给某张卡单独开功能。
    // 登录结果的 card_data 里已经带了一份。试用会话没有卡，读到的是空。
    Result getCardData(std::map<std::string, std::string>& out);
    Result getCardData(const std::vector<std::string>& keys, std::map<std::string, std::string>& out);
    // 写一项（键为字母数字 _ . -，最长 64；值最长 4096；每张卡最多 50 项）。后台锁定的条目改不了（1012）
    Result setCardData(const std::string& key, const std::string& value);
    // 删一项。后台锁定的条目删不了（1012）；本来就没有这一项也算成功
    Result deleteCardData(const std::string& key);
    // 按卡密解绑，无需先登录：本机已绑定则解本机，否则释放该卡最早绑定的设备
    Result unbind(const std::string& card_key, UnbindInfo* info = nullptr);
    // 客户端自己检测到被篡改 / 破解时上报：服务端永久封禁当前卡、拉黑本机机器码、销毁会话。
    // 先停心跳线程；之后本地登录态清空，不会自动重登。
    Result report(const std::string& reason = "");
    // 发现了「可疑但不确定」的情况时提醒服务端：只留一条记录，这张卡会出现在后台「风险卡密」里，不封卡、不掉线。
    // 用在会误报的检测上，比如 guard::HookedApi()——破解工具会挂钩系统函数，安全软件也会。需要已登录。
    Result warn(const std::string& reason);

    // ---- 与会话无关 ----
    // 本程序文件（exe）的 SHA-256，64 位小写 hex；读不了返回空串。登录时上报的就是它——发版时把这个值登记到后台的「程序指纹」。
    static std::string FileHash();
    // SHA256(MachineGuid + C: 卷序列号(%08X) + CPUID 厂商 + CPUID 品牌串) → 64 位小写 hex
    static std::string GetHWID();
    // GET url（http / https，跟随重定向）流式写到 dest_path：先写 dest_path + ".part"，完成并校验后改名。
    // 每收到一块调用 onProgress(已下载, 总字节或 -1)，返回 false 取消（-10，删除临时文件）。
    // expected_md5_hex 非空时校验 MD5，不一致 -9；写文件失败 -8。timeout_ms 为单次网络等待上限。
    static Result downloadFile(const std::string& url, const std::wstring& dest_path, const std::string& expected_md5_hex = "",
                               ProgressFn onProgress = nullptr, int timeout_ms = 30000, bool tls_ignore_cert_errors = false);
    // 便捷版：用 checkUpdate / 登录返回的 UpdateInfo（url + md5）下载新版本到 dest_path。
    // 后台没给这个版本填 MD5 时下载照样成功，但内容没有校验过：给了 verified 就能知道（true = 按 MD5 校验通过）。
    // 没校验过的文件不要直接运行，尤其下载地址是 http:// 的时候
    static Result downloadUpdate(const UpdateInfo& info, const std::wstring& dest_path, ProgressFn onProgress = nullptr,
                                 int timeout_ms = 30000, bool* verified = nullptr);

    struct Impl;

private:
    std::shared_ptr<Impl> impl_;
};

}  // namespace authsys

// ====================================================================================================
// guard：运行环境检测
// ====================================================================================================

// 这几个函数只回答「现在有没有不对劲」，不替你做决定——发现之后是悄悄上报、延迟退出还是什么都不做，由你的程序定。
// 典型用法（示例程序 example/license.cpp 里就是这么写的）：
//
//     authsys::guard::SnapshotCode();                 // 程序启动时调一次
//     ...
//     // 心跳回调里顺手查一下（每个心跳周期一次，开销可以忽略）
//     std::string why = authsys::guard::Check();
//     if (!why.empty()) client.report(why);           // 服务端封卡 + 拉黑机器码；本地随即掉线
//     std::string hook = authsys::guard::HookedApi();
//     if (!hook.empty()) client.warn("关键函数被挂钩：" + hook);   // 只留记录，不封卡（安全软件也会挂钩）
//
// 要清楚它的分量：这些都是用户态的常规检测，有经验的人用现成插件就能绕过。它们的作用是
//   1. 拦住直接拿调试器 / 内存修改器上手的人；
//   2. 配合 report()，让「有人在调试你的程序」这件事在后台留下记录。
// 真正让破解没用的是把核心数据和逻辑放到服务端（见 docs/防破解接入指南.md），不是这里。
//
// 你自己调试程序时它当然也会报——调试版不要启用：
//
//     #ifndef _DEBUG
//         ... guard::Check() ...
//     #endif

namespace authsys {
namespace guard {

// 现在是否有调试器附加在本进程上。几种检测方法取并集：
// IsDebuggerPresent、CheckRemoteDebuggerPresent、进程的调试端口 / 调试对象 / 调试标志、当前线程的硬件断点寄存器。
bool DebuggerAttached();

// 记下本程序代码段此刻的 SHA-256。程序启动后尽早调一次（重复调用会重新记）。
void SnapshotCode();
// 内存里的代码段和 SnapshotCode() 那一刻相比有没有被改过（内存补丁、软件断点都会改代码段）。
// 没调过 SnapshotCode() 时恒为 false。
bool CodeModified();

// 把上面两项合起来查一遍：没发现异常返回空串，否则返回一句说明（可以直接交给 Client::report）。
// 这两项几乎不会误报，所以适合配 report（封卡）。
std::string Check();

// 关键系统函数有没有被挂钩。检查的是 SDK 的安全性所依赖的那几个函数：验签与加解密（bcrypt）、网络收发（winhttp）、
// 上面查调试器用到的那几个（kernel32 / ntdll）。两种改法都查：函数入口的指令被改写（和磁盘上的系统文件逐字节比）、
// 本程序的导入表被改指向别处。没发现返回空串，否则返回第一个有问题的函数，如 "bcrypt.dll!BCryptVerifySignature（入口被改写）"。
//
// 隐藏调试器的插件、把「验签」劫持成永远通过的补丁都是这么干的；**但杀毒、监控类的安全软件也会挂钩系统函数**，
// 所以它不在 Check() 里，也不要拿它的结果去 report（会误封正常用户）。配 Client::warn 用：只留记录，由你在后台看过再决定。
std::string HookedApi();

}  // namespace guard
}  // namespace authsys

// ====================================================================================================
// AUTHSYS_STR：常量加密
// ====================================================================================================

// 把字符串常量在编译期加密，运行到这一行时才解开，得到一个 std::string：
//
//     cfg.host = AUTHSYS_STR("auth.example.com");
//     cfg.app_id = AUTHSYS_STR("demo");
//     cfg.server_sign_pub_b64 = AUTHSYS_STR("BKVd...");
//
// 用它包住公钥、服务器地址、应用 ID 这类常量，它们就不会以明文出现在可执行文件里——拿十六进制编辑器或 strings 工具
// 搜不到，也就没法「搜到公钥、原地换成自己的」。每处、每次编译用的密钥都不一样。
//
// 要清楚它的分量：这是混淆，不是加密。解开的方法就在程序里，认真逆向的人看得懂；它挡的是「搜字符串」这种零成本的手段。
// 参数必须是字符串字面量。

namespace authsys {
namespace strenc {

// 编译期：按密钥流逐字节异或（N 含结尾的 '\0'）
template <size_t N>
struct Sealed {
    char d[N];
    unsigned key;
    constexpr Sealed(const char (&s)[N], unsigned k) : d{}, key(k) {
        unsigned x = k;
        for (size_t i = 0; i < N; ++i) {
            x = x * 1664525u + 1013904223u;
            d[i] = static_cast<char>(s[i] ^ static_cast<char>(x >> 24));
        }
    }
};

// 每处、每次编译不同的密钥：由编译时间和计数器算出（不用 __LINE__：MSVC 调试版开着「编辑并继续」时它不是常量）
constexpr unsigned Seed(const char* time, unsigned counter) {
    unsigned h = 2166136261u ^ ((counter + 1u) * 2654435761u);
    for (size_t i = 0; time[i] != '\0'; ++i) h = (h ^ static_cast<unsigned char>(time[i])) * 16777619u;
    return h;
}

// 运行期解开。实现在 authsys.cpp 里，经 volatile 读取，免得优化器在编译时就把明文算回来
std::string Open(const volatile char* data, size_t n, unsigned key);

}  // namespace strenc
}  // namespace authsys

#define AUTHSYS_STR(s)                                                                                                   \
    ([]() -> std::string {                                                                                               \
        static constexpr ::authsys::strenc::Sealed<sizeof(s)> sealed(s, ::authsys::strenc::Seed(__TIME__, __COUNTER__));           \
        return ::authsys::strenc::Open(sealed.d, sizeof(s) - 1, sealed.key);                                             \
    }())
