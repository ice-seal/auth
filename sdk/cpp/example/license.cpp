// ============================================================================
//  授权接入 —— 读这一个文件就知道怎么把 AuthSys 接进自己的程序
// ============================================================================
//
// 一共五步，本文件从上往下就是这五步：
//
//   第 1 步  接入参数      服务器地址、应用 ID、服务端签名公钥
//   第 2 步  创建客户端    authsys::Client
//   第 3 步  登录          client.login(卡密) / client.trial()
//   第 4 步  心跳          client.startHeartbeat(掉线回调)，授权失效时程序要立刻收场
//   第 5 步  环境检测      心跳里顺手查调试器和内存补丁（可选）
//
// 这五步只解决「知道用户有没有授权」。光有它们是防不住破解的：如果程序接下来写的是
//
//     if (登录成功) { 运行全部功能 }
//
// 破解者把这个判断改掉就行了，上面五步一行都不用碰。所以还有第 6 步，在 product.cpp：
// 让程序的核心数据和核心算法**来自服务端**，没登录就不是「不让用」，而是「缺东西、算不出来」。
// 完整的道理和取舍见 docs/防破解接入指南.md。
//
#include "license.h"

#include <windows.h>

#include <cstdio>
#include <memory>
#include <string>
#include <mutex>
#include <vector>

namespace license {

const char* const kVersion = "1.0.0";

// ----------------------------------------------------------------------------
// 第 1 步：接入参数。换成你自己的。
// ----------------------------------------------------------------------------
// 正式产品里这些值要写死在程序里，并且不要以明文字符串出现在可执行文件中：
// 公钥是客户端确认「对面是真服务器」的唯一依据，被人换成自己的公钥，就能用假服务器骗过你的程序。
// 所以下面每个字符串都用 AUTHSYS_STR(...) 包着——编译时加密，运行到这一行才解开，在 exe 里搜不到明文。
namespace {

// 示例默认连本机的服务端（http://127.0.0.1:8080），公钥留空。没有域名和 HTTPS 时用明文 HTTP 也可以：
// 通信内容仍然是加密的，服务器身份由下面的公钥保证。
const int kPort = 8080;     // 正式环境用 443
const bool kHttps = false;  // 正式环境用 true

// 让示例连上你的服务端：对它执行一次 example/demo-setup.mjs，exe 旁边会多出 authsys-demo.json，
// 这里读到它就用里面的值覆盖下面的默认值，不用改代码重新编译。**你的产品不要这么做**——
// 能从文件里改服务器地址和公钥，等于把门钥匙放在门口。
authsys::Config MakeConfig() {
    authsys::Config cfg;
    cfg.host = AUTHSYS_STR("127.0.0.1");  // 你的服务器域名
    cfg.port = kPort;
    cfg.https = kHttps;
    cfg.app_id = AUTHSYS_STR("demo");  // 后台「应用管理」里的应用 ID
    // 后台「系统设置」页的签名公钥。备用公钥（有的话）也填上，服务端换密钥时就不用重新发版
    cfg.server_sign_pub_b64 = AUTHSYS_STR("");
    cfg.server_sign_pub_backup_b64 = AUTHSYS_STR("");
    cfg.version = kVersion;

    std::string text;
    FILE* fp = nullptr;
    if (_wfopen_s(&fp, (ExeDir() + L"authsys-demo.json").c_str(), L"rb") == 0 && fp) {
        char buf[4096];
        size_t n;
        while ((n = fread(buf, 1, sizeof(buf), fp)) > 0) text.append(buf, n);
        fclose(fp);
    }
    authsys::Json j;
    if (!text.empty() && authsys::Json::parse(text, j) && j.isObject()) {
        if (!j["host"].asString().empty()) cfg.host = j["host"].asString();
        if (j["port"].asInt() > 0) cfg.port = static_cast<int>(j["port"].asInt());
        if (j.has("https")) cfg.https = j["https"].asBool();
        if (!j["app_id"].asString().empty()) cfg.app_id = j["app_id"].asString();
        if (!j["sign_pub"].asString().empty()) cfg.server_sign_pub_b64 = j["sign_pub"].asString();
        cfg.server_sign_pub_backup_b64 = j["sign_pub_backup"].asString();
    }
    return cfg;
}

std::once_flag g_once;
std::unique_ptr<authsys::Client> g_client;
authsys::Config g_cfg;  // 创建客户端时用的那份参数（界面上显示地址、判断有没有配好用）

}  // namespace

// ----------------------------------------------------------------------------
// 第 2 步：创建客户端。整个程序用同一个。
// ----------------------------------------------------------------------------
authsys::Client& Client() {
    std::call_once(g_once, [] {
        g_cfg = MakeConfig();
        g_client = std::make_unique<authsys::Client>(g_cfg);
#ifndef _DEBUG
        // 第 5 步的准备：趁程序刚启动、还没人动过，记下代码段现在的样子
        authsys::guard::SnapshotCode();
#endif
    });
    return *g_client;
}

// ----------------------------------------------------------------------------
// 第 3 步：登录。   第 4 步：心跳。   第 5 步：环境检测。
// ----------------------------------------------------------------------------
authsys::Result SignIn(const std::string& card, bool trial, authsys::LoginResult& out,
                       std::function<void(const authsys::Result&)> onLost, std::function<void(const authsys::HeartbeatInfo&)> onTick) {
    authsys::Client& client = Client();

    // 第 3 步。login 做了这些事：和服务器协商密钥（并用上面的公钥确认它是真的）→ 把卡密、本机机器码、
    // 版本号、本程序文件的指纹加密发过去 → 服务器检查卡密、绑定设备、检查版本和指纹 → 返回到期时间等信息。
    // 失败时 r.code 是错误码（1001 卡不存在、1003 已到期、1008 版本太低、1022 设备数已满、1027 程序被改过……），
    // r.text() 是可以直接给用户看的中文说明。
    authsys::Result r = trial ? client.trial(out) : client.login(card, out);
    if (!r.ok()) return r;

    // 第 4 步。心跳线程每隔一段时间（服务端给的间隔，默认 30 秒）问一次服务器「这张卡还有效吗」。
    // 回答「无效」时 SDK 调用 onLost——到期、被后台封禁、在别处登录被顶掉、版本被要求更新，都从这里通知你。
    // 这个回调里你要做的是：让程序立刻收场（示例里是清掉从服务端拿来的数据、回到登录页）。
    // 短暂断网不会立刻判掉线，SDK 会重试几次。
    client.startHeartbeat(
        std::move(onLost), 0,
        [onTick](const authsys::HeartbeatInfo& hb) {
#ifndef _DEBUG
            // 第 5 步。每次心跳顺手看一眼：有没有调试器附加上来、内存里的代码有没有被改。
            // 发现了就上报——服务端会封掉这张卡、拉黑这台机器，本地随即掉线（onLost 不会再被调用，所以这里直接退出进程）。
            // 这一步只能拦住直接上调试器 / 内存修改器的人，有经验的人绕得过；它的价值是配合上报留下记录。
            // 你自己调试程序时它当然也会报，所以只在正式版里做。
            const std::string why = authsys::guard::Check();
            if (!why.empty()) {
                Client().report(why);
                ExitProcess(0);
            }
            // 再看一眼关键的系统函数有没有被挂钩（隐藏调试器的插件、把「验签」劫持成永远通过的补丁都靠这个）。
            // 安全软件也会挂钩系统函数，所以这一项不封卡，只提醒服务端留一条记录——这张卡会出现在后台「风险卡密」里。
            // 同样的内容只提醒一次，免得每个心跳都发。
            static std::string lastHook;
            const std::string hook = authsys::guard::HookedApi();
            if (!hook.empty() && hook != lastHook) {
                lastHook = hook;
                Client().warn("关键函数被挂钩：" + hook);
            }
#endif
            if (onTick) onTick(hb);
        });
    return r;
}

void SignOut() {
    if (!g_client) return;
    g_client->stopHeartbeat();
    g_client->logout();  // 让服务端的在线会话立刻结束，把设备的「在线」名额让出来
}

std::string SetupProblem() {
    Client();
    // 合法的公钥是 65 字节的 Base64：88 个字符，以 B 开头。上面第 1 步的占位文字显然不是
    const std::string& pub = g_cfg.server_sign_pub_b64;
    if (pub.size() == 88 && pub[0] == 'B') return std::string();
    return "程序旁边没有 authsys-demo.json，代码里也还没有填服务端公钥";
}

std::string ServerAddress() {
    Client();
    return std::string(g_cfg.https ? "https://" : "http://") + g_cfg.host + ":" + std::to_string(g_cfg.port);
}

bool GuardEnabled() {
#ifndef _DEBUG
    return true;
#else
    return false;
#endif
}

std::wstring ExeDir() {
    std::vector<wchar_t> path(32768);
    const DWORD n = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    std::wstring s(path.data(), n);
    const size_t slash = s.find_last_of(L"\\/");
    return slash == std::wstring::npos ? std::wstring() : s.substr(0, slash + 1);
}

}  // namespace license
