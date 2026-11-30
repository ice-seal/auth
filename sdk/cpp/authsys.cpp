// AuthSys C++ 客户端 SDK 的实现。接口与说明见 authsys.h；这个文件接入方不需要读。
//
// 本文件的内容，从上到下：
//   内部：编码与小工具（Base64 / Hex / UTF-8↔UTF-16 / 时间）
//   内部：密码学原语（系统 CNG）
//   内部：WinHTTP 封装
//   内部：机器码
//   内部：协议里的几条拼接规则
//   实现：编码与小工具（含 AUTHSYS_STR 的运行期解密）
//   实现：密码学原语
//   实现：WinHTTP 封装
//   实现：机器码
//   实现：JSON 解析与序列化
//   实现：错误码中文说明
//   实现：环境检测与程序文件指纹
//   实现：Client（握手、加密信封、1009 自动恢复、全部业务接口、心跳线程）
//   实现：下载（流式写 .part、MD5 校验、进度与取消）
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <bcrypt.h>
#include <intrin.h>
#include <winhttp.h>

#include "authsys.h"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "advapi32.lib")

#ifndef NT_SUCCESS
#define NT_SUCCESS(Status) (((NTSTATUS)(Status)) >= 0)
#endif

// ====================================================================================================
// 内部：编码与小工具（Base64 / Hex / UTF-8↔UTF-16 / 时间）
// ====================================================================================================

namespace authsys {
namespace detail {

using Bytes = std::vector<uint8_t>;

// 标准 Base64（带 = 填充，非 url-safe）
std::string Base64Encode(const uint8_t* data, size_t len);
inline std::string Base64Encode(const Bytes& b) { return Base64Encode(b.data(), b.size()); }
inline std::string Base64Encode(const std::string& s) {
    return Base64Encode(reinterpret_cast<const uint8_t*>(s.data()), s.size());
}
bool Base64Decode(const std::string& in, Bytes& out);  // 严格：长度为 4 的倍数、只接受标准字符

// 小写十六进制
std::string HexEncode(const uint8_t* data, size_t len);
inline std::string HexEncode(const Bytes& b) { return HexEncode(b.data(), b.size()); }
bool HexDecode(const std::string& in, Bytes& out);

// 字符集转换
std::string WideToUtf8(const std::wstring& w);
std::wstring Utf8ToWide(const std::string& s);

// ASCII 小写化（用于 MD5 比较）
std::string ToLowerAscii(std::string s);
// 32 个小写十六进制字符（session_id 格式）
bool IsLowerHex32(const std::string& s);

// std::string → Bytes
inline Bytes ToBytes(const std::string& s) { return Bytes(s.begin(), s.end()); }

// 本地 Unix 时间（毫秒）
long long NowMs();

// 用零覆盖后清空（密钥材料）
void WipeBytes(Bytes& b);

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 内部：密码学原语（系统 CNG）
// ====================================================================================================

// 约定（PROTOCOL.md §1.1）：
//   EC 公钥   65 字节非压缩点 0x04 || X || Y
//   ECDSA 签名 64 字节 raw r || s
//   ECDH 共享密钥 32 字节 X 坐标，大端

namespace authsys {
namespace detail {

// 系统首选 RNG
bool RandomBytes(uint8_t* buf, size_t len);
Bytes RandomBytes(size_t len);  // 失败返回空

// 摘要
bool Sha256(const uint8_t* data, size_t len, Bytes& out32);
inline bool Sha256(const std::string& s, Bytes& out32) {
    return Sha256(reinterpret_cast<const uint8_t*>(s.data()), s.size(), out32);
}
bool HmacSha256(const Bytes& key, const uint8_t* data, size_t len, Bytes& out32);
// RFC 5869 HKDF-SHA256（Extract + Expand），L <= 255 * 32
bool HkdfSha256(const Bytes& ikm, const Bytes& salt, const Bytes& info, size_t L, Bytes& okm);

// AES-256-GCM：key 32 字节、iv 12 字节；ctTag = 密文 || 16 字节 tag
bool AesGcmEncrypt(const Bytes& key, const Bytes& iv, const Bytes& aad, const Bytes& plain, Bytes& ctTag);
bool AesGcmDecrypt(const Bytes& key, const Bytes& iv, const Bytes& aad, const Bytes& ctTag, Bytes& plain);

// ECDSA P-256 + SHA-256 验签
bool EcdsaP256VerifySha256(const Bytes& pub65, const uint8_t* msg, size_t len, const Bytes& sig64);
inline bool EcdsaP256VerifySha256(const Bytes& pub65, const std::string& msg, const Bytes& sig64) {
    return EcdsaP256VerifySha256(pub65, reinterpret_cast<const uint8_t*>(msg.data()), msg.size(), sig64);
}

// 临时 ECDH P-256 密钥对（每次握手新建）
class EcdhP256 {
public:
    EcdhP256() = default;
    ~EcdhP256();
    EcdhP256(const EcdhP256&) = delete;
    EcdhP256& operator=(const EcdhP256&) = delete;

    bool generate();
    bool publicKey(Bytes& pub65) const;
    // 共享密钥 = 大端 X 坐标（BCRYPT_KDF_RAW_SECRET 输出为小端，内部已反转）
    bool derive(const Bytes& peerPub65, Bytes& secret32) const;

private:
    void* alg_ = nullptr;  // BCRYPT_ALG_HANDLE
    void* key_ = nullptr;  // BCRYPT_KEY_HANDLE
};

// 流式 MD5（下载校验用）
class Md5Stream {
public:
    Md5Stream();
    ~Md5Stream();
    Md5Stream(const Md5Stream&) = delete;
    Md5Stream& operator=(const Md5Stream&) = delete;

    bool ok() const { return ok_; }
    void update(const uint8_t* data, size_t len);
    std::string hex();  // 结束并返回 32 位小写 hex；失败返回 ""

private:
    void* alg_ = nullptr;
    void* hash_ = nullptr;
    bool ok_ = false;
};

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 内部：WinHTTP 封装
// ====================================================================================================

//   HttpClient     到固定 host:port 的长连接，POST JSON（握手与加密信封）
//   HttpGetStream  任意 URL 的流式 GET（下载更新 / 资源文件）

namespace authsys {
namespace detail {

struct HttpResponse {
    unsigned status = 0;
    std::string body;
};

struct HttpOptions {
    int timeout_ms = 10000;               // 解析 / 连接 / 发送 / 接收各项超时；信封请求整体上限为它的 3 倍
    bool tls_ignore_cert_errors = false;  // 仅 HTTPS
};

class HttpClient {
public:
    HttpClient(std::string host, int port, bool https, HttpOptions opt);
    ~HttpClient();
    HttpClient(const HttpClient&) = delete;
    HttpClient& operator=(const HttpClient&) = delete;

    // POST path（如 "/api/v1/login"），Content-Type: application/json。禁重定向、禁 Cookie，响应体上限 4 MB。
    // 网络失败 → Result(-1, 中文说明)；收到任何 HTTP 状态都算成功，由调用方看 out.status / out.body。
    Result postJson(const std::string& path, const std::string& body,
                    const std::vector<std::pair<std::wstring, std::wstring>>& extraHeaders, HttpResponse& out);

private:
    bool ensureConnected(Result& err);

    std::wstring host_;
    int port_;
    bool https_;
    HttpOptions opt_;
    void* session_ = nullptr;  // HINTERNET
    void* connect_ = nullptr;  // HINTERNET
};

// 流式 GET：每收到一块调用 sink(data, len)，sink 返回 false 则中止（返回 err::Cancelled）。
// content_length（可空）收到 Content-Length（未知为 -1）。跟随重定向；非 200 → Result(-1, "HTTP xxx")。
Result HttpGetStream(const std::string& url, const HttpOptions& opt, long long* content_length,
                     const std::function<bool(const uint8_t* data, size_t len)>& sink);

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 内部：机器码
// ====================================================================================================

namespace authsys {
namespace detail {

// SHA256(MachineGuid + C: 卷序列号(%08X) + CPUID 厂商 + CPUID 品牌串) → 64 位小写 hex（PROTOCOL.md §6）。
// 失败（CNG 不可用）返回空串。每次调用都重新采集；Client::GetHWID() 负责缓存。
std::string ComputeHwid();

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 内部：协议里的几条拼接规则
// ====================================================================================================

// 集中在这里而不是散在 Client 的实现里：这几条规则必须和服务端逐字节一致（见 docs/PROTOCOL.md），放在一处便于核对。

namespace authsys {
namespace detail {

// 服务端签名覆盖的串：AUTHSYS-HS-V1|app_id|client_pub|client_nonce|server_pub|server_nonce|session_id|ts
// （公钥与 nonce 用握手报文里的 Base64 原文，不是解码后的字节）
inline std::string HandshakeMessage(const std::string& appId, const std::string& clientPubB64, const std::string& clientNonceB64,
                                    const std::string& serverPubB64, const std::string& serverNonceB64, const std::string& sessionId,
                                    long long ts) {
    return "AUTHSYS-HS-V1|" + appId + "|" + clientPubB64 + "|" + clientNonceB64 + "|" + serverPubB64 + "|" + serverNonceB64 + "|" +
           sessionId + "|" + std::to_string(ts);
}

// 会话密钥 = HKDF-SHA256(ikm = ECDH 共享密钥, salt = client_nonce || server_nonce, info = 下面这个串, 32 字节)
inline std::string SessionKeyInfo(const std::string& appId) { return "AUTHSYS-V1-" + appId; }

// 信封的 AAD = session_id|方向|接口名：请求方向 c2s，响应方向 s2c。
// 带方向：把请求密文原样反射回来的「响应」解不开。
// 带接口名：请求被人改发到别的接口时服务端解不开；别的接口的成功响应被换过来时这边解不开——
// 只核对 seq 和 code 的话，把 login 改发到不需要登录的接口，拿回来的「成功」会被当成登录成功。
inline std::string AadC2S(const std::string& sessionId, const std::string& endpoint) { return sessionId + "|c2s|" + endpoint; }
inline std::string AadS2C(const std::string& sessionId, const std::string& endpoint) { return sessionId + "|s2c|" + endpoint; }

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 实现：编码与小工具
// ====================================================================================================

namespace authsys {
namespace detail {

namespace {

const char kB64Chars[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

int B64Val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

int HexVal(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

}  // namespace

std::string Base64Encode(const uint8_t* data, size_t len) {
    std::string out;
    out.reserve((len + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 3 <= len; i += 3) {
        uint32_t v = (uint32_t(data[i]) << 16) | (uint32_t(data[i + 1]) << 8) | data[i + 2];
        out += kB64Chars[(v >> 18) & 63];
        out += kB64Chars[(v >> 12) & 63];
        out += kB64Chars[(v >> 6) & 63];
        out += kB64Chars[v & 63];
    }
    const size_t rem = len - i;
    if (rem == 1) {
        uint32_t v = uint32_t(data[i]) << 16;
        out += kB64Chars[(v >> 18) & 63];
        out += kB64Chars[(v >> 12) & 63];
        out += "==";
    } else if (rem == 2) {
        uint32_t v = (uint32_t(data[i]) << 16) | (uint32_t(data[i + 1]) << 8);
        out += kB64Chars[(v >> 18) & 63];
        out += kB64Chars[(v >> 12) & 63];
        out += kB64Chars[(v >> 6) & 63];
        out += '=';
    }
    return out;
}

bool Base64Decode(const std::string& in, Bytes& out) {
    out.clear();
    if (in.size() % 4 != 0) return false;
    out.reserve(in.size() / 4 * 3);
    for (size_t i = 0; i < in.size(); i += 4) {
        const bool last = (i + 4 == in.size());
        const int a = B64Val(in[i]), b = B64Val(in[i + 1]);
        if (a < 0 || b < 0) return false;
        int pad = 0, c = 0, d = 0;
        if (last && in[i + 2] == '=' && in[i + 3] == '=') {
            pad = 2;
        } else if (last && in[i + 3] == '=') {
            pad = 1;
            c = B64Val(in[i + 2]);
            if (c < 0) return false;
        } else {
            c = B64Val(in[i + 2]);
            d = B64Val(in[i + 3]);
            if (c < 0 || d < 0) return false;
        }
        const uint32_t v = (uint32_t(a) << 18) | (uint32_t(b) << 12) | (uint32_t(c) << 6) | uint32_t(d);
        out.push_back(static_cast<uint8_t>(v >> 16));
        if (pad < 2) out.push_back(static_cast<uint8_t>(v >> 8));
        if (pad < 1) out.push_back(static_cast<uint8_t>(v));
    }
    return true;
}

std::string HexEncode(const uint8_t* data, size_t len) {
    static const char kHex[] = "0123456789abcdef";
    std::string s;
    s.reserve(len * 2);
    for (size_t i = 0; i < len; ++i) {
        s += kHex[data[i] >> 4];
        s += kHex[data[i] & 15];
    }
    return s;
}

bool HexDecode(const std::string& in, Bytes& out) {
    out.clear();
    if (in.size() % 2) return false;
    out.reserve(in.size() / 2);
    for (size_t i = 0; i < in.size(); i += 2) {
        const int h = HexVal(in[i]), l = HexVal(in[i + 1]);
        if (h < 0 || l < 0) return false;
        out.push_back(static_cast<uint8_t>((h << 4) | l));
    }
    return true;
}

std::string WideToUtf8(const std::wstring& w) {
    if (w.empty()) return std::string();
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return std::string();
    std::string s(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), &s[0], n, nullptr, nullptr);
    return s;
}

std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return std::wstring();
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return std::wstring();
    std::wstring w(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), &w[0], n);
    return w;
}

std::string ToLowerAscii(std::string s) {
    for (char& c : s)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return s;
}

bool IsLowerHex32(const std::string& s) {
    if (s.size() != 32) return false;
    for (char c : s)
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    return true;
}

long long NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

void WipeBytes(Bytes& b) {
    if (!b.empty()) SecureZeroMemory(b.data(), b.size());
    b.clear();
}

}  // namespace detail
}  // namespace authsys

// ---------------------------------------------------------------- AUTHSYS_STR 的运行期解密

namespace authsys {
namespace strenc {

// 与 authsys.h 里 Sealed 的编译期加密是同一个密钥流。data 是 volatile：每个字节都真的从内存里读，
// 优化器没法在编译时把明文算出来放进可执行文件（那样这个宏就白做了）。
std::string Open(const volatile char* data, size_t n, unsigned key) {
    std::string out(n, '\0');
    unsigned x = key;
    for (size_t i = 0; i < n; ++i) {
        x = x * 1664525u + 1013904223u;
        out[i] = static_cast<char>(data[i] ^ static_cast<char>(x >> 24));
    }
    return out;
}

}  // namespace strenc
}  // namespace authsys

// ====================================================================================================
// 实现：密码学原语
// ====================================================================================================

namespace authsys {
namespace detail {

namespace {

// ---- RAII 句柄 ----
struct AlgHandle {
    BCRYPT_ALG_HANDLE h = nullptr;
    AlgHandle() = default;
    AlgHandle(const AlgHandle&) = delete;
    AlgHandle& operator=(const AlgHandle&) = delete;
    ~AlgHandle() {
        if (h) BCryptCloseAlgorithmProvider(h, 0);
    }
    bool open(LPCWSTR algId, ULONG flags = 0) { return NT_SUCCESS(BCryptOpenAlgorithmProvider(&h, algId, nullptr, flags)); }
};
struct KeyHandle {
    BCRYPT_KEY_HANDLE h = nullptr;
    KeyHandle() = default;
    KeyHandle(const KeyHandle&) = delete;
    KeyHandle& operator=(const KeyHandle&) = delete;
    ~KeyHandle() {
        if (h) BCryptDestroyKey(h);
    }
};
struct SecretHandle {
    BCRYPT_SECRET_HANDLE h = nullptr;
    SecretHandle() = default;
    SecretHandle(const SecretHandle&) = delete;
    SecretHandle& operator=(const SecretHandle&) = delete;
    ~SecretHandle() {
        if (h) BCryptDestroySecret(h);
    }
};
struct HashHandle {
    BCRYPT_HASH_HANDLE h = nullptr;
    HashHandle() = default;
    HashHandle(const HashHandle&) = delete;
    HashHandle& operator=(const HashHandle&) = delete;
    ~HashHandle() {
        if (h) BCryptDestroyHash(h);
    }
};

uint8_t g_dummyByte = 0;  // CNG 不接受空指针，零长度缓冲区用它占位
PUCHAR Ptr(const uint8_t* p) { return const_cast<PUCHAR>(p ? p : &g_dummyByte); }

constexpr ULONG kEccCoord = 32;  // P-256 坐标长度

bool HashCore(bool hmac, const uint8_t* key, size_t keyLen, const uint8_t* data, size_t len, Bytes& out) {
    AlgHandle alg;
    if (!alg.open(BCRYPT_SHA256_ALGORITHM, hmac ? BCRYPT_ALG_HANDLE_HMAC_FLAG : 0)) return false;
    HashHandle hash;
    if (!NT_SUCCESS(BCryptCreateHash(alg.h, &hash.h, nullptr, 0, hmac ? Ptr(key) : nullptr,
                                     hmac ? static_cast<ULONG>(keyLen) : 0, 0)))
        return false;
    if (len && !NT_SUCCESS(BCryptHashData(hash.h, Ptr(data), static_cast<ULONG>(len), 0))) return false;
    out.assign(32, 0);
    return NT_SUCCESS(BCryptFinishHash(hash.h, out.data(), 32, 0));
}

// 65 字节非压缩点 → BCRYPT_ECCPUBLIC_BLOB（8 字节头 + X + Y）并导入
bool ImportEccPublic(BCRYPT_ALG_HANDLE alg, ULONG magic, const Bytes& pub65, KeyHandle& key) {
    if (pub65.size() != 1 + 2 * kEccCoord || pub65[0] != 0x04) return false;
    Bytes blob(sizeof(BCRYPT_ECCKEY_BLOB) + 2 * kEccCoord);
    BCRYPT_ECCKEY_BLOB hdr;
    hdr.dwMagic = magic;
    hdr.cbKey = kEccCoord;
    memcpy(blob.data(), &hdr, sizeof(hdr));
    memcpy(blob.data() + sizeof(hdr), pub65.data() + 1, 2 * kEccCoord);
    return NT_SUCCESS(BCryptImportKeyPair(alg, nullptr, BCRYPT_ECCPUBLIC_BLOB, &key.h, blob.data(),
                                          static_cast<ULONG>(blob.size()), 0));
}

bool AesGcmKey(const Bytes& key, AlgHandle& alg, KeyHandle& k) {
    if (key.size() != 32) return false;
    if (!alg.open(BCRYPT_AES_ALGORITHM)) return false;
    if (!NT_SUCCESS(BCryptSetProperty(alg.h, BCRYPT_CHAINING_MODE,
                                      reinterpret_cast<PUCHAR>(const_cast<wchar_t*>(BCRYPT_CHAIN_MODE_GCM)),
                                      sizeof(BCRYPT_CHAIN_MODE_GCM), 0)))
        return false;
    return NT_SUCCESS(BCryptGenerateSymmetricKey(alg.h, &k.h, nullptr, 0, Ptr(key.data()),
                                                 static_cast<ULONG>(key.size()), 0));
}

void InitGcmInfo(BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO& info, const Bytes& iv, const Bytes& aad, uint8_t* tag16) {
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = Ptr(iv.data());
    info.cbNonce = static_cast<ULONG>(iv.size());
    info.pbAuthData = aad.empty() ? nullptr : Ptr(aad.data());
    info.cbAuthData = static_cast<ULONG>(aad.size());
    info.pbTag = tag16;
    info.cbTag = 16;
}

}  // namespace

// ---- 随机数 / 摘要 ----
bool RandomBytes(uint8_t* buf, size_t len) {
    if (len == 0) return true;
    return NT_SUCCESS(BCryptGenRandom(nullptr, buf, static_cast<ULONG>(len), BCRYPT_USE_SYSTEM_PREFERRED_RNG));
}

Bytes RandomBytes(size_t len) {
    Bytes b(len);
    if (!RandomBytes(b.data(), len)) b.clear();
    return b;
}

bool Sha256(const uint8_t* data, size_t len, Bytes& out32) { return HashCore(false, nullptr, 0, data, len, out32); }

bool HmacSha256(const Bytes& key, const uint8_t* data, size_t len, Bytes& out32) {
    return HashCore(true, key.data(), key.size(), data, len, out32);
}

bool HkdfSha256(const Bytes& ikm, const Bytes& salt, const Bytes& info, size_t L, Bytes& okm) {
    okm.clear();
    if (L == 0 || L > 255 * 32) return false;
    // Extract：PRK = HMAC(salt, IKM)；salt 为空时用 32 个零字节（RFC 5869 §2.2）
    Bytes prk;
    const Bytes zeroSalt(32, 0);
    if (!HmacSha256(salt.empty() ? zeroSalt : salt, ikm.data(), ikm.size(), prk)) return false;
    // Expand：T(i) = HMAC(PRK, T(i-1) || info || i)
    Bytes t, block;
    bool ok = true;
    for (uint8_t i = 1; okm.size() < L; ++i) {
        block.clear();
        block.insert(block.end(), t.begin(), t.end());
        block.insert(block.end(), info.begin(), info.end());
        block.push_back(i);
        if (!HmacSha256(prk, block.data(), block.size(), t)) {
            ok = false;
            break;
        }
        const size_t take = (std::min)(t.size(), L - okm.size());   // 加括号：外面先包含了没有 NOMINMAX 的 windows.h 时 min 是个宏
        okm.insert(okm.end(), t.begin(), t.begin() + static_cast<std::ptrdiff_t>(take));
    }
    WipeBytes(prk);
    WipeBytes(t);
    if (!ok) okm.clear();
    return ok;
}

// ---- AES-256-GCM ----
bool AesGcmEncrypt(const Bytes& key, const Bytes& iv, const Bytes& aad, const Bytes& plain, Bytes& ctTag) {
    ctTag.clear();
    if (iv.size() != 12) return false;
    AlgHandle alg;
    KeyHandle k;
    if (!AesGcmKey(key, alg, k)) return false;
    uint8_t tag[16] = {0};
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    InitGcmInfo(info, iv, aad, tag);
    Bytes out(plain.size() + 16);  // +16 同时保证输出指针非空
    ULONG written = 0;
    if (!NT_SUCCESS(BCryptEncrypt(k.h, Ptr(plain.data()), static_cast<ULONG>(plain.size()), &info, nullptr, 0,
                                  out.data(), static_cast<ULONG>(plain.size()), &written, 0)) ||
        written != plain.size())
        return false;
    memcpy(out.data() + plain.size(), tag, 16);
    ctTag.swap(out);
    return true;
}

bool AesGcmDecrypt(const Bytes& key, const Bytes& iv, const Bytes& aad, const Bytes& ctTag, Bytes& plain) {
    plain.clear();
    if (iv.size() != 12 || ctTag.size() < 16) return false;
    AlgHandle alg;
    KeyHandle k;
    if (!AesGcmKey(key, alg, k)) return false;
    const size_t ctLen = ctTag.size() - 16;
    uint8_t tag[16];
    memcpy(tag, ctTag.data() + ctLen, 16);
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    InitGcmInfo(info, iv, aad, tag);
    Bytes out(ctLen + 1);  // +1 保证输出指针非空
    ULONG written = 0;
    const NTSTATUS st = BCryptDecrypt(k.h, Ptr(ctTag.data()), static_cast<ULONG>(ctLen), &info, nullptr, 0,
                                      out.data(), static_cast<ULONG>(ctLen), &written, 0);
    if (!NT_SUCCESS(st) || written != ctLen) return false;  // 被篡改时为 STATUS_AUTH_TAG_MISMATCH
    out.resize(ctLen);
    plain.swap(out);
    return true;
}

// ---- ECDSA ----
bool EcdsaP256VerifySha256(const Bytes& pub65, const uint8_t* msg, size_t len, const Bytes& sig64) {
    if (sig64.size() != 64) return false;
    AlgHandle alg;
    if (!alg.open(BCRYPT_ECDSA_P256_ALGORITHM)) return false;
    KeyHandle key;
    if (!ImportEccPublic(alg.h, BCRYPT_ECDSA_PUBLIC_P256_MAGIC, pub65, key)) return false;
    Bytes hash;
    if (!Sha256(msg, len, hash)) return false;
    const NTSTATUS st = BCryptVerifySignature(key.h, nullptr, hash.data(), static_cast<ULONG>(hash.size()),
                                              Ptr(sig64.data()), static_cast<ULONG>(sig64.size()), 0);
    return st == 0;  // STATUS_SUCCESS；签名不对为 STATUS_INVALID_SIGNATURE
}

// ---- ECDH ----
EcdhP256::~EcdhP256() {
    if (key_) BCryptDestroyKey(static_cast<BCRYPT_KEY_HANDLE>(key_));
    if (alg_) BCryptCloseAlgorithmProvider(static_cast<BCRYPT_ALG_HANDLE>(alg_), 0);
}

bool EcdhP256::generate() {
    if (key_) {
        BCryptDestroyKey(static_cast<BCRYPT_KEY_HANDLE>(key_));
        key_ = nullptr;
    }
    if (!alg_) {
        BCRYPT_ALG_HANDLE a = nullptr;
        if (!NT_SUCCESS(BCryptOpenAlgorithmProvider(&a, BCRYPT_ECDH_P256_ALGORITHM, nullptr, 0))) return false;
        alg_ = a;
    }
    BCRYPT_KEY_HANDLE k = nullptr;
    if (!NT_SUCCESS(BCryptGenerateKeyPair(static_cast<BCRYPT_ALG_HANDLE>(alg_), &k, 256, 0))) return false;
    if (!NT_SUCCESS(BCryptFinalizeKeyPair(k, 0))) {
        BCryptDestroyKey(k);
        return false;
    }
    key_ = k;
    return true;
}

bool EcdhP256::publicKey(Bytes& pub65) const {
    pub65.clear();
    if (!key_) return false;
    uint8_t blob[sizeof(BCRYPT_ECCKEY_BLOB) + 2 * kEccCoord];
    ULONG cb = 0;
    if (!NT_SUCCESS(BCryptExportKey(static_cast<BCRYPT_KEY_HANDLE>(key_), nullptr, BCRYPT_ECCPUBLIC_BLOB, blob,
                                    sizeof(blob), &cb, 0)))
        return false;
    BCRYPT_ECCKEY_BLOB hdr;
    memcpy(&hdr, blob, sizeof(hdr));
    if (cb != sizeof(blob) || hdr.dwMagic != BCRYPT_ECDH_PUBLIC_P256_MAGIC || hdr.cbKey != kEccCoord) return false;
    pub65.reserve(65);
    pub65.push_back(0x04);
    pub65.insert(pub65.end(), blob + sizeof(hdr), blob + sizeof(blob));
    return true;
}

bool EcdhP256::derive(const Bytes& peerPub65, Bytes& secret32) const {
    secret32.clear();
    if (!alg_ || !key_) return false;
    KeyHandle peer;
    if (!ImportEccPublic(static_cast<BCRYPT_ALG_HANDLE>(alg_), BCRYPT_ECDH_PUBLIC_P256_MAGIC, peerPub65, peer))
        return false;
    SecretHandle secret;
    if (!NT_SUCCESS(BCryptSecretAgreement(static_cast<BCRYPT_KEY_HANDLE>(key_), peer.h, &secret.h, 0))) return false;
    Bytes buf(kEccCoord);
    ULONG cb = 0;
    if (!NT_SUCCESS(BCryptDeriveKey(secret.h, BCRYPT_KDF_RAW_SECRET, nullptr, buf.data(),
                                    static_cast<ULONG>(buf.size()), &cb, 0)) ||
        cb != kEccCoord)
        return false;
    std::reverse(buf.begin(), buf.end());  // 小端 → 协议要求的大端 X 坐标
    secret32.swap(buf);
    return true;
}

// ---- MD5 ----
Md5Stream::Md5Stream() {
    BCRYPT_ALG_HANDLE a = nullptr;
    BCRYPT_HASH_HANDLE h = nullptr;
    if (NT_SUCCESS(BCryptOpenAlgorithmProvider(&a, BCRYPT_MD5_ALGORITHM, nullptr, 0))) {
        alg_ = a;
        if (NT_SUCCESS(BCryptCreateHash(a, &h, nullptr, 0, nullptr, 0, 0))) {
            hash_ = h;
            ok_ = true;
        }
    }
}

Md5Stream::~Md5Stream() {
    if (hash_) BCryptDestroyHash(static_cast<BCRYPT_HASH_HANDLE>(hash_));
    if (alg_) BCryptCloseAlgorithmProvider(static_cast<BCRYPT_ALG_HANDLE>(alg_), 0);
}

void Md5Stream::update(const uint8_t* data, size_t len) {
    if (ok_ && len && !NT_SUCCESS(BCryptHashData(static_cast<BCRYPT_HASH_HANDLE>(hash_), Ptr(data), static_cast<ULONG>(len), 0)))
        ok_ = false;
}

std::string Md5Stream::hex() {
    uint8_t d[16] = {};
    if (!ok_ || !NT_SUCCESS(BCryptFinishHash(static_cast<BCRYPT_HASH_HANDLE>(hash_), d, 16, 0))) return std::string();
    return HexEncode(d, 16);
}

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 实现：WinHTTP 封装
// ====================================================================================================

namespace authsys {
namespace detail {

namespace {

constexpr wchar_t kUserAgent[] = L"AuthSys-CPP/1.0";
constexpr size_t kMaxJsonBody = 4u * 1024u * 1024u;  // 信封响应体上限
// WinHTTP 的超时是「单次操作」的，服务器每隔几秒滴 1 个字节就能让一次请求永远不结束。
// 信封请求另加整体墙钟上限（单项超时的 3 倍：连接 + 发送 + 接收各一份）；下载按「一段时间内几乎没收到数据」判停滞。
constexpr int kOverallFactor = 3;
constexpr ULONGLONG kStallWindowMs = 30000;   // 下载：30 秒窗口
constexpr size_t kStallMinBytes = 4096;       // 窗口内少于 4 KB 视为停滞

struct HInternet {
    HINTERNET h = nullptr;
    HInternet() = default;
    explicit HInternet(HINTERNET x) : h(x) {}
    HInternet(const HInternet&) = delete;
    HInternet& operator=(const HInternet&) = delete;
    ~HInternet() {
        if (h) WinHttpCloseHandle(h);
    }
};

// WinHTTP 错误码 → 中文
std::string WinHttpError(DWORD e) {
    const char* what = nullptr;
    switch (e) {
    case ERROR_WINHTTP_TIMEOUT: what = "连接或读取超时"; break;
    case ERROR_WINHTTP_CANNOT_CONNECT: what = "无法连接服务器"; break;
    case ERROR_WINHTTP_NAME_NOT_RESOLVED: what = "域名解析失败"; break;
    case ERROR_WINHTTP_CONNECTION_ERROR: what = "连接被中断"; break;
    case ERROR_WINHTTP_SECURE_FAILURE: what = "TLS 证书校验失败"; break;
    case ERROR_WINHTTP_INVALID_SERVER_RESPONSE: what = "服务器响应不合法"; break;
    case ERROR_WINHTTP_INVALID_URL: what = "URL 不合法"; break;
    case ERROR_WINHTTP_UNRECOGNIZED_SCHEME: what = "不支持的 URL 协议"; break;
    default: break;
    }
    std::string s = "网络错误";
    if (what) s += std::string("：") + what;
    s += "（WinHTTP " + std::to_string(e) + "）";
    return s;
}

Result NetFail() { return Result(err::Network, WinHttpError(GetLastError())); }

HINTERNET OpenSession(const HttpOptions& opt) {
    HINTERNET s = WinHttpOpen(kUserAgent, WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!s) return nullptr;
    const int t = opt.timeout_ms > 0 ? opt.timeout_ms : 10000;
    WinHttpSetTimeouts(s, t, t, t, t);
    return s;
}

// 请求级选项：禁 Cookie（可选禁重定向）、TLS 忽略证书
void ApplyRequestOptions(HINTERNET req, bool https, const HttpOptions& opt, bool allowRedirects) {
    DWORD features = WINHTTP_DISABLE_COOKIES | (allowRedirects ? 0u : WINHTTP_DISABLE_REDIRECTS);
    WinHttpSetOption(req, WINHTTP_OPTION_DISABLE_FEATURE, &features, sizeof(features));
    if (https && opt.tls_ignore_cert_errors) {
        DWORD flags = SECURITY_FLAG_IGNORE_UNKNOWN_CA | SECURITY_FLAG_IGNORE_CERT_DATE_INVALID |
                      SECURITY_FLAG_IGNORE_CERT_CN_INVALID | SECURITY_FLAG_IGNORE_CERT_WRONG_USAGE;
        WinHttpSetOption(req, WINHTTP_OPTION_SECURITY_FLAGS, &flags, sizeof(flags));
    }
}

bool QueryStatus(HINTERNET req, DWORD& status) {
    DWORD len = sizeof(status);
    return WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                               &status, &len, WINHTTP_NO_HEADER_INDEX) != FALSE;
}

long long QueryContentLength(HINTERNET req) {
    wchar_t cl[32] = {};
    DWORD cll = sizeof(cl);
    if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, cl, &cll, WINHTTP_NO_HEADER_INDEX))
        return -1;
    return _wtoi64(cl);
}

}  // namespace

// ---- HttpClient ----
HttpClient::HttpClient(std::string host, int port, bool https, HttpOptions opt)
    : host_(Utf8ToWide(host)), port_(port), https_(https), opt_(opt) {}

HttpClient::~HttpClient() {
    if (connect_) WinHttpCloseHandle(static_cast<HINTERNET>(connect_));
    if (session_) WinHttpCloseHandle(static_cast<HINTERNET>(session_));
}

bool HttpClient::ensureConnected(Result& e) {
    if (!session_) {
        session_ = OpenSession(opt_);
        if (!session_) {
            e = NetFail();
            return false;
        }
    }
    if (!connect_) {
        if (port_ <= 0 || port_ > 65535) {
            e = Result(err::InvalidConfig, "端口号不合法");
            return false;
        }
        connect_ = WinHttpConnect(static_cast<HINTERNET>(session_), host_.c_str(), static_cast<INTERNET_PORT>(port_), 0);
        if (!connect_) {
            e = NetFail();
            return false;
        }
    }
    return true;
}

Result HttpClient::postJson(const std::string& path, const std::string& body,
                            const std::vector<std::pair<std::wstring, std::wstring>>& extraHeaders, HttpResponse& out) {
    out = HttpResponse();
    const ULONGLONG started = GetTickCount64();
    Result e;
    if (!ensureConnected(e)) return e;

    const std::wstring wpath = Utf8ToWide(path);
    HInternet req(WinHttpOpenRequest(static_cast<HINTERNET>(connect_), L"POST", wpath.c_str(), nullptr, WINHTTP_NO_REFERER,
                                     WINHTTP_DEFAULT_ACCEPT_TYPES, https_ ? WINHTTP_FLAG_SECURE : 0));
    if (!req.h) return NetFail();
    ApplyRequestOptions(req.h, https_, opt_, /*allowRedirects=*/false);

    std::wstring headers = L"Content-Type: application/json\r\nAccept: application/json\r\n";
    for (const auto& kv : extraHeaders) headers += kv.first + L": " + kv.second + L"\r\n";

    if (!WinHttpSendRequest(req.h, headers.c_str(), static_cast<DWORD>(-1L), const_cast<char*>(body.data()),
                            static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()), 0))
        return NetFail();
    if (!WinHttpReceiveResponse(req.h, nullptr)) return NetFail();

    DWORD status = 0;
    if (!QueryStatus(req.h, status)) return NetFail();
    out.status = status;

    const ULONGLONG deadline = started + static_cast<ULONGLONG>(opt_.timeout_ms > 0 ? opt_.timeout_ms : 10000) * kOverallFactor;
    for (;;) {
        if (GetTickCount64() > deadline) return Result(err::Network, "网络错误：响应超时（服务器迟迟不把响应发完）");
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(req.h, &avail)) return NetFail();
        if (avail == 0) break;
        const size_t old = out.body.size();
        if (old + avail > kMaxJsonBody) return Result(err::BadResponse, "响应体超过 4 MB 上限");
        out.body.resize(old + avail);
        DWORD rd = 0;
        if (!WinHttpReadData(req.h, &out.body[old], avail, &rd)) return NetFail();
        out.body.resize(old + rd);
    }
    return Result();
}

// ---- HttpGetStream ----
Result HttpGetStream(const std::string& url, const HttpOptions& opt, long long* content_length,
                     const std::function<bool(const uint8_t*, size_t)>& sink) {
    if (content_length) *content_length = -1;
    const std::wstring wurl = Utf8ToWide(url);

    URL_COMPONENTS uc = {};
    uc.dwStructSize = sizeof(uc);
    wchar_t host[256] = {}, path[2048] = {};
    uc.lpszHostName = host;
    uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = 2048;
    uc.dwSchemeLength = static_cast<DWORD>(-1);
    uc.dwExtraInfoLength = static_cast<DWORD>(-1);
    if (!WinHttpCrackUrl(wurl.c_str(), static_cast<DWORD>(wurl.size()), 0, &uc))
        return Result(err::InvalidArgument, "URL 不合法：" + url);
    const bool https = uc.nScheme == INTERNET_SCHEME_HTTPS;
    if (!https && uc.nScheme != INTERNET_SCHEME_HTTP) return Result(err::InvalidArgument, "只支持 http / https：" + url);
    std::wstring fullPath = path;
    if (uc.lpszExtraInfo && uc.dwExtraInfoLength) fullPath.append(uc.lpszExtraInfo, uc.dwExtraInfoLength);
    if (fullPath.empty()) fullPath = L"/";

    HInternet session(OpenSession(opt));
    if (!session.h) return NetFail();
    HInternet connect(WinHttpConnect(session.h, host, uc.nPort, 0));
    if (!connect.h) return NetFail();
    HInternet req(WinHttpOpenRequest(connect.h, L"GET", fullPath.c_str(), nullptr, WINHTTP_NO_REFERER,
                                     WINHTTP_DEFAULT_ACCEPT_TYPES, https ? WINHTTP_FLAG_SECURE : 0));
    if (!req.h) return NetFail();
    ApplyRequestOptions(req.h, https, opt, /*allowRedirects=*/true);

    if (!WinHttpSendRequest(req.h, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0)) return NetFail();
    if (!WinHttpReceiveResponse(req.h, nullptr)) return NetFail();
    DWORD status = 0;
    if (!QueryStatus(req.h, status)) return NetFail();
    if (status != 200) return Result(err::Network, "HTTP " + std::to_string(status));
    if (content_length) *content_length = QueryContentLength(req.h);

    std::vector<uint8_t> buf(256 * 1024);
    ULONGLONG windowStart = GetTickCount64();
    size_t windowBytes = 0;
    for (;;) {
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(req.h, &avail)) return NetFail();
        if (avail == 0) break;
        if (avail > buf.size()) avail = static_cast<DWORD>(buf.size());
        DWORD rd = 0;
        if (!WinHttpReadData(req.h, buf.data(), avail, &rd)) return NetFail();
        if (rd == 0) break;
        if (!sink(buf.data(), rd)) return Result(err::Cancelled, "已取消");
        // 停滞检测：每个 30 秒窗口至少要收到 4 KB，否则中止（防止被滴字节无限拖住）
        windowBytes += rd;
        const ULONGLONG now = GetTickCount64();
        if (now - windowStart >= kStallWindowMs) {
            if (windowBytes < kStallMinBytes) return Result(err::Network, "网络错误：下载停滞（30 秒内几乎没有收到数据）");
            windowStart = now;
            windowBytes = 0;
        }
    }
    return Result();
}

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 实现：机器码
// ====================================================================================================

namespace authsys {
namespace detail {

namespace {

// 注册表 HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid（始终读 64 位视图，32 位程序也一样）
std::string ReadMachineGuid() {
    HKEY hk = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Cryptography", 0, KEY_READ | KEY_WOW64_64KEY, &hk) !=
        ERROR_SUCCESS)
        return std::string();
    wchar_t buf[128] = {0};
    DWORD type = 0, cb = sizeof(buf) - sizeof(wchar_t);
    std::string out;
    if (RegQueryValueExW(hk, L"MachineGuid", nullptr, &type, reinterpret_cast<LPBYTE>(buf), &cb) == ERROR_SUCCESS &&
        type == REG_SZ) {
        buf[cb / sizeof(wchar_t)] = 0;
        out = WideToUtf8(buf);
    }
    RegCloseKey(hk);
    return out;
}

// C: 卷序列号，8 位大写 hex
std::string ReadVolumeSerial() {
    DWORD serial = 0;
    if (!GetVolumeInformationW(L"C:\\", nullptr, 0, &serial, nullptr, nullptr, nullptr, 0)) return std::string();
    char sbuf[16];
    snprintf(sbuf, sizeof(sbuf), "%08X", static_cast<unsigned>(serial));
    return sbuf;
}

// CPUID 厂商（leaf 0）+ 品牌串（0x80000002..4，去首尾空格）
std::string ReadCpuId() {
    std::string out;
#if defined(_M_IX86) || defined(_M_X64)
    int regs[4] = {0};
    __cpuid(regs, 0);
    char vendor[13] = {0};
    memcpy(vendor + 0, &regs[1], 4);  // EBX
    memcpy(vendor + 4, &regs[3], 4);  // EDX
    memcpy(vendor + 8, &regs[2], 4);  // ECX
    out += vendor;
    __cpuid(regs, static_cast<int>(0x80000000));
    if (static_cast<unsigned>(regs[0]) >= 0x80000004u) {
        char brand[49] = {0};
        for (int i = 0; i < 3; ++i) {
            __cpuid(regs, static_cast<int>(0x80000002u + static_cast<unsigned>(i)));
            memcpy(brand + i * 16, regs, 16);
        }
        std::string b(brand);
        const size_t s = b.find_first_not_of(' ');
        const size_t e = b.find_last_not_of(' ');
        if (s != std::string::npos) out += b.substr(s, e - s + 1);
    }
#endif
    return out;
}

}  // namespace

std::string ComputeHwid() {
    const std::string material = ReadMachineGuid() + ReadVolumeSerial() + ReadCpuId();
    Bytes h;
    if (!Sha256(material, h)) return std::string();
    return HexEncode(h);
}

}  // namespace detail
}  // namespace authsys

// ====================================================================================================
// 实现：JSON 解析与序列化
// ====================================================================================================

namespace authsys {

namespace {

const Json& NullJson() {
    static const Json n;
    return n;
}
const std::string& EmptyString() {
    static const std::string s;
    return s;
}

void DumpString(const std::string& s, std::string& out) {
    out += '"';
    for (char ch : s) {
        const unsigned char c = static_cast<unsigned char>(ch);
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
                out += buf;
            } else {
                out += ch;  // UTF-8 字节原样输出
            }
        }
    }
    out += '"';
}

}  // namespace

// ---- 值 ----
Json Json::array() {
    Json j;
    j.t_ = Type::Array;
    return j;
}
Json Json::object() {
    Json j;
    j.t_ = Type::Object;
    return j;
}

bool Json::asBool(bool def) const {
    if (t_ == Type::Bool) return b_;
    if (t_ == Type::Number) return isInt_ ? i_ != 0 : d_ != 0;
    return def;
}

long long Json::asInt(long long def) const {
    if (t_ != Type::Number) return def;
    if (isInt_) return i_;
    if (!(d_ >= -9.2e18 && d_ <= 9.2e18)) return def;  // 超范围或 NaN
    return static_cast<long long>(d_);
}

double Json::asDouble(double def) const {
    if (t_ != Type::Number) return def;
    return isInt_ ? static_cast<double>(i_) : d_;
}

const std::string& Json::asString() const { return t_ == Type::String ? s_ : EmptyString(); }

std::string Json::toString() const {
    if (t_ == Type::String) return s_;
    if (t_ == Type::Null) return std::string();
    return dump();
}

size_t Json::size() const { return (t_ == Type::Array || t_ == Type::Object) ? arr_.size() : 0; }

const Json& Json::at(size_t i) const {
    if (t_ == Type::Array && i < arr_.size()) return arr_[i];
    return NullJson();
}

const Json& Json::valueAt(size_t i) const {
    if (t_ == Type::Object && i < arr_.size()) return arr_[i];
    return NullJson();
}

const Json& Json::operator[](const std::string& key) const {
    if (t_ != Type::Object) return NullJson();
    for (size_t i = keys_.size(); i-- > 0;)  // 从后往前：重复键后者胜
        if (keys_[i] == key) return arr_[i];
    return NullJson();
}

bool Json::has(const std::string& key) const {
    return t_ == Type::Object && std::find(keys_.begin(), keys_.end(), key) != keys_.end();
}

Json& Json::set(const std::string& key, Json v) {
    if (t_ != Type::Object) *this = object();
    for (size_t i = keys_.size(); i-- > 0;) {
        if (keys_[i] == key) {
            arr_[i] = std::move(v);
            return *this;
        }
    }
    keys_.push_back(key);
    arr_.push_back(std::move(v));
    return *this;
}

Json& Json::push(Json v) {
    if (t_ != Type::Array) *this = array();
    arr_.push_back(std::move(v));
    return *this;
}

// ---- 序列化 ----
void Json::dumpTo(std::string& out) const {
    switch (t_) {
    case Type::Null: out += "null"; break;
    case Type::Bool: out += b_ ? "true" : "false"; break;
    case Type::Number: {
        char buf[64];
        if (isInt_) {
            auto r = std::to_chars(buf, buf + sizeof(buf), i_);
            out.append(buf, r.ptr);
        } else if (!std::isfinite(d_)) {
            out += "null";  // JSON 没有 Inf / NaN
        } else {
            auto r = std::to_chars(buf, buf + sizeof(buf), d_);
            out.append(buf, r.ptr);
        }
        break;
    }
    case Type::String: DumpString(s_, out); break;
    case Type::Array:
        out += '[';
        for (size_t i = 0; i < arr_.size(); ++i) {
            if (i) out += ',';
            arr_[i].dumpTo(out);
        }
        out += ']';
        break;
    case Type::Object:
        out += '{';
        for (size_t i = 0; i < arr_.size(); ++i) {
            if (i) out += ',';
            DumpString(keys_[i], out);
            out += ':';
            arr_[i].dumpTo(out);
        }
        out += '}';
        break;
    }
}

std::string Json::dump() const {
    std::string s;
    dumpTo(s);
    return s;
}

// ---- 解析器（递归下降）----
class JsonParser {
public:
    explicit JsonParser(const std::string& s) : begin_(s.data()), p_(s.data()), end_(s.data() + s.size()) {}

    bool parseDocument(Json& out) {
        skipWs();
        if (!parseValue(out, 0)) return false;
        skipWs();
        if (p_ != end_) return fail("结尾有多余字符");
        return true;
    }

    std::string error;

private:
    const char* begin_;
    const char* p_;
    const char* end_;

    bool fail(const char* what) {
        error = std::string(what) + "（偏移 " + std::to_string(p_ - begin_) + "）";
        return false;
    }

    void skipWs() {
        while (p_ < end_ && (*p_ == ' ' || *p_ == '\t' || *p_ == '\n' || *p_ == '\r')) ++p_;
    }

    bool literal(const char* lit) {
        const size_t n = strlen(lit);
        if (static_cast<size_t>(end_ - p_) < n || memcmp(p_, lit, n) != 0) return fail("非法字面量");
        p_ += n;
        return true;
    }

    bool parseValue(Json& out, int depth) {
        if (depth > Json::kMaxDepth) return fail("嵌套过深");
        if (p_ >= end_) return fail("输入意外结束");
        switch (*p_) {
        case '{': return parseObject(out, depth);
        case '[': return parseArray(out, depth);
        case '"':
            out = Json(std::string());
            return parseString(out.s_);
        case 't':
            if (!literal("true")) return false;
            out = Json(true);
            return true;
        case 'f':
            if (!literal("false")) return false;
            out = Json(false);
            return true;
        case 'n':
            if (!literal("null")) return false;
            out = Json();
            return true;
        default:
            if (*p_ == '-' || isDigit(*p_)) return parseNumber(out);
            return fail("意外的字符");
        }
    }

    bool parseObject(Json& out, int depth) {
        ++p_;  // '{'
        out = Json::object();
        skipWs();
        if (p_ < end_ && *p_ == '}') {
            ++p_;
            return true;
        }
        for (;;) {
            skipWs();
            if (p_ >= end_ || *p_ != '"') return fail("期望对象的键");
            std::string key;
            if (!parseString(key)) return false;
            skipWs();
            if (p_ >= end_ || *p_ != ':') return fail("期望 ':'");
            ++p_;
            skipWs();
            Json v;
            if (!parseValue(v, depth + 1)) return false;
            // 直接追加保持 O(n)；重复键由 operator[] 从后往前查解决
            out.keys_.push_back(std::move(key));
            out.arr_.push_back(std::move(v));
            skipWs();
            if (p_ >= end_) return fail("对象未闭合");
            if (*p_ == ',') {
                ++p_;
                continue;
            }
            if (*p_ == '}') {
                ++p_;
                return true;
            }
            return fail("期望 ',' 或 '}'");
        }
    }

    bool parseArray(Json& out, int depth) {
        ++p_;  // '['
        out = Json::array();
        skipWs();
        if (p_ < end_ && *p_ == ']') {
            ++p_;
            return true;
        }
        for (;;) {
            skipWs();
            Json v;
            if (!parseValue(v, depth + 1)) return false;
            out.arr_.push_back(std::move(v));
            skipWs();
            if (p_ >= end_) return fail("数组未闭合");
            if (*p_ == ',') {
                ++p_;
                continue;
            }
            if (*p_ == ']') {
                ++p_;
                return true;
            }
            return fail("期望 ',' 或 ']'");
        }
    }

    bool hex4(unsigned& cp) {
        if (end_ - p_ < 4) return fail("\\u 转义不完整");
        cp = 0;
        for (int i = 0; i < 4; ++i) {
            const char c = *p_++;
            cp <<= 4;
            if (c >= '0' && c <= '9') cp |= static_cast<unsigned>(c - '0');
            else if (c >= 'a' && c <= 'f') cp |= static_cast<unsigned>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') cp |= static_cast<unsigned>(c - 'A' + 10);
            else return fail("\\u 转义里有非十六进制字符");
        }
        return true;
    }

    static void appendUtf8(std::string& s, unsigned cp) {
        if (cp < 0x80) {
            s += static_cast<char>(cp);
        } else if (cp < 0x800) {
            s += static_cast<char>(0xC0 | (cp >> 6));
            s += static_cast<char>(0x80 | (cp & 0x3F));
        } else if (cp < 0x10000) {
            s += static_cast<char>(0xE0 | (cp >> 12));
            s += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            s += static_cast<char>(0x80 | (cp & 0x3F));
        } else {
            s += static_cast<char>(0xF0 | (cp >> 18));
            s += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
            s += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            s += static_cast<char>(0x80 | (cp & 0x3F));
        }
    }

    bool parseString(std::string& s) {
        ++p_;  // 开头引号
        for (;;) {
            if (p_ >= end_) return fail("字符串未闭合");
            const char c = *p_++;
            if (c == '"') return true;
            if (c == '\\') {
                if (p_ >= end_) return fail("转义不完整");
                const char e = *p_++;
                switch (e) {
                case '"': s += '"'; break;
                case '\\': s += '\\'; break;
                case '/': s += '/'; break;
                case 'b': s += '\b'; break;
                case 'f': s += '\f'; break;
                case 'n': s += '\n'; break;
                case 'r': s += '\r'; break;
                case 't': s += '\t'; break;
                case 'u': {
                    unsigned cp;
                    if (!hex4(cp)) return false;
                    if (cp >= 0xD800 && cp <= 0xDBFF) {
                        // 高代理：后面必须紧跟 \uDC00-\uDFFF
                        if (end_ - p_ >= 6 && p_[0] == '\\' && p_[1] == 'u') {
                            const char* save = p_;
                            p_ += 2;
                            unsigned lo;
                            if (!hex4(lo)) return false;
                            if (lo >= 0xDC00 && lo <= 0xDFFF) {
                                cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                            } else {
                                p_ = save;  // 不是配对；下一个转义照常处理
                                cp = 0xFFFD;
                            }
                        } else {
                            cp = 0xFFFD;
                        }
                    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                        cp = 0xFFFD;  // 孤立低代理
                    }
                    appendUtf8(s, cp);
                    break;
                }
                default: return fail("非法转义");
                }
            } else if (static_cast<unsigned char>(c) < 0x20) {
                return fail("字符串里有控制字符");
            } else {
                s += c;
            }
        }
    }

    static bool isDigit(char c) { return c >= '0' && c <= '9'; }

    bool parseNumber(Json& out) {
        const char* start = p_;
        if (*p_ == '-') ++p_;
        if (p_ >= end_) return fail("数字不完整");
        if (*p_ == '0') {
            ++p_;
        } else if (*p_ >= '1' && *p_ <= '9') {
            while (p_ < end_ && isDigit(*p_)) ++p_;
        } else {
            return fail("数字不合法");
        }
        bool isFloat = false;
        if (p_ < end_ && *p_ == '.') {
            ++p_;
            if (p_ >= end_ || !isDigit(*p_)) return fail("小数部分不合法");
            while (p_ < end_ && isDigit(*p_)) ++p_;
            isFloat = true;
        }
        if (p_ < end_ && (*p_ == 'e' || *p_ == 'E')) {
            ++p_;
            if (p_ < end_ && (*p_ == '+' || *p_ == '-')) ++p_;
            if (p_ >= end_ || !isDigit(*p_)) return fail("指数部分不合法");
            while (p_ < end_ && isDigit(*p_)) ++p_;
            isFloat = true;
        }
        if (!isFloat) {
            long long v = 0;
            auto r = std::from_chars(start, p_, v);
            if (r.ec == std::errc() && r.ptr == p_) {
                out = Json(v);
                return true;
            }
            // 整数溢出：退回 double
        }
        double d = 0;
        auto r = std::from_chars(start, p_, d);
        if (r.ec != std::errc() || r.ptr != p_) return fail("数字超出范围");
        out = Json(d);
        return true;
    }
};

bool Json::parse(const std::string& text, Json& out, std::string* error) {
    if (text.size() > kMaxInputBytes) {
        if (error) *error = "输入超过 " + std::to_string(kMaxInputBytes / (1024 * 1024)) + " MB 上限";
        return false;
    }
    JsonParser p(text);
    Json tmp;
    if (!p.parseDocument(tmp)) {
        if (error) *error = p.error;
        return false;
    }
    out = std::move(tmp);
    return true;
}

}  // namespace authsys

// ====================================================================================================
// 实现：错误码中文说明
// ====================================================================================================

namespace authsys {

const char* ErrorText(int code) {
    switch (code) {
    case err::Ok: return "成功";
    // 本地
    case err::Network: return "网络错误";
    case err::Crypto: return "加密 / 解密失败";
    case err::BadResponse: return "服务器响应格式错误";
    case err::SignatureVerify: return "服务器签名校验失败（可能是假服务器或公钥不对）";
    case err::SeqMismatch: return "响应序号不匹配（疑似响应重放）";
    case err::ClockSkew: return "本地时间与服务器相差超过 5 分钟，请校准系统时间";
    case err::InvalidConfig: return "SDK 配置不合法";
    case err::FileError: return "文件读写失败";
    case err::ChecksumMismatch: return "文件校验和不一致";
    case err::Cancelled: return "已取消";
    case err::InvalidArgument: return "调用参数不合法";
    // 服务端
    case err::CardNotFound: return "卡密不存在";
    case err::CardBanned: return "卡密已被封禁";
    case err::CardExpired: return "卡密已到期";
    case err::HwidMismatch: return "机器码不匹配";
    case err::CardInUse: return "卡密已在其他设备使用";
    case err::AppDisabled: return "应用已停用";
    case err::AppMaintenance: return "应用维护中";
    case err::VersionTooLow: return "版本过低，请更新";
    case err::SessionInvalid: return "会话无效";
    case err::Kicked: return "已被其他登录踢下线";
    case err::UnbindLimit: return "解绑次数已达上限";
    case err::BadParams: return "请求参数错误";
    case err::ReplayOrTime: return "请求重放或时间戳错误";
    case err::BadSignature: return "签名错误";
    case err::NotLoggedIn: return "未登录";
    case err::TooManyRequests: return "请求过于频繁";
    case err::CardNotActive: return "卡密尚未激活";
    case err::Blacklisted: return "IP 或机器码已被列入黑名单";
    case err::TrialDisabled: return "应用未开启试用";
    case err::TrialEnded: return "试用已结束";
    case err::DeviceLimit: return "设备数已达上限";
    case err::Frozen: return "卡密或应用已冻结";
    case err::FuncNotFound: return "云函数不存在或已停用";
    case err::FuncError: return "云函数执行出错";
    case err::ResourceNotFound: return "资源文件不存在或已停用";
    case err::IntegrityFailed: return "程序校验未通过，请使用官方发布的版本";
    case err::FuncLimit: return "今天的调用次数已用完，请明天再试";
    case err::PointsExhausted: return "点数不足";
    default: return "未知错误";
    }
}

std::string Result::text() const {
    std::string m = msg;
    if (m.empty() || m == "ok") m = ErrorText(code);
    return m + "（" + std::to_string(code) + "）";
}

}  // namespace authsys

// ====================================================================================================
// 实现：环境检测与程序文件指纹
// ====================================================================================================

namespace authsys {

namespace {

// 流式 SHA-256（BCrypt）。用完即弃的小封装：失败后 ok() 为 false，hex() 返回空串
class Sha256Stream {
public:
    Sha256Stream() {
        ok_ = BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&alg_, BCRYPT_SHA256_ALGORITHM, nullptr, 0)) &&
              BCRYPT_SUCCESS(BCryptCreateHash(alg_, &hash_, nullptr, 0, nullptr, 0, 0));
    }
    ~Sha256Stream() {
        if (hash_) BCryptDestroyHash(hash_);
        if (alg_) BCryptCloseAlgorithmProvider(alg_, 0);
    }
    Sha256Stream(const Sha256Stream&) = delete;
    Sha256Stream& operator=(const Sha256Stream&) = delete;

    void update(const uint8_t* data, size_t len) {
        if (ok_ && len) ok_ = BCRYPT_SUCCESS(BCryptHashData(hash_, const_cast<PUCHAR>(data), static_cast<ULONG>(len), 0));
    }
    std::string hex() {
        uint8_t out[32];
        if (!ok_ || !BCRYPT_SUCCESS(BCryptFinishHash(hash_, out, sizeof(out), 0))) return std::string();
        return detail::HexEncode(out, sizeof(out));
    }

private:
    BCRYPT_ALG_HANDLE alg_ = nullptr;
    BCRYPT_HASH_HANDLE hash_ = nullptr;
    bool ok_ = false;
};

std::string Sha256OfFile(const std::wstring& path) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return std::string();
    Sha256Stream sha;
    std::vector<uint8_t> buf(1 << 16);
    bool readOk = true;
    for (;;) {
        DWORD n = 0;
        if (!ReadFile(h, buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr)) {
            readOk = false;
            break;
        }
        if (n == 0) break;
        sha.update(buf.data(), n);
    }
    CloseHandle(h);
    return readOk ? sha.hex() : std::string();
}

// 本进程主模块里「可执行且不可写」的节（通常就是 .text）的 SHA-256
std::string Sha256OfCode() {
    const auto* base = reinterpret_cast<const uint8_t*>(GetModuleHandleW(nullptr));
    if (!base) return std::string();
    const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return std::string();
    const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return std::string();
    Sha256Stream sha;
    const IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    bool any = false;
    for (WORD i = 0; i < nt->FileHeader.NumberOfSections; ++i, ++sec) {
        const DWORD ch = sec->Characteristics;
        if (!(ch & IMAGE_SCN_MEM_EXECUTE) || (ch & IMAGE_SCN_MEM_WRITE) || sec->Misc.VirtualSize == 0) continue;
        sha.update(base + sec->VirtualAddress, sec->Misc.VirtualSize);
        any = true;
    }
    return any ? sha.hex() : std::string();
}

std::mutex g_codeMu;
std::string g_codeBaseline;

// 一个已加载模块在磁盘上的原样映像。用 SEC_IMAGE 方式映射系统文件：布局与加载后的模块相同（同一个 RVA 对得上），
// 内容来自文件本身；进程里对这个模块的改写（挂钩）是写时复制的私有页，不会出现在这份映像里。
class CleanImage {
public:
    explicit CleanImage(HMODULE loaded) {
        std::vector<wchar_t> path(32768);
        const DWORD n = GetModuleFileNameW(loaded, path.data(), static_cast<DWORD>(path.size()));
        if (n == 0 || n >= path.size()) return;
        HANDLE file = CreateFileW(path.data(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
        if (file == INVALID_HANDLE_VALUE) return;
        map_ = CreateFileMappingW(file, nullptr, PAGE_READONLY | SEC_IMAGE, 0, 0, nullptr);
        CloseHandle(file);
        if (!map_) return;
        view_ = static_cast<const uint8_t*>(MapViewOfFile(map_, FILE_MAP_READ, 0, 0, 0));
        if (!view_) return;
        const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(view_);
        if (dos->e_magic != IMAGE_DOS_SIGNATURE) return;
        const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(view_ + dos->e_lfanew);
        if (nt->Signature == IMAGE_NT_SIGNATURE) size_ = nt->OptionalHeader.SizeOfImage;
    }
    ~CleanImage() {
        if (view_) UnmapViewOfFile(view_);
        if (map_) CloseHandle(map_);
    }
    CleanImage(const CleanImage&) = delete;
    CleanImage& operator=(const CleanImage&) = delete;

    // 这个 RVA 起的 len 个字节；映射失败或越界返回 nullptr（查不了就当没问题，不误报）
    const uint8_t* at(size_t rva, size_t len) const { return (size_ != 0 && rva + len <= size_) ? view_ + rva : nullptr; }

private:
    HANDLE map_ = nullptr;
    const uint8_t* view_ = nullptr;
    size_t size_ = 0;
};

struct WatchedApi {
    const char* dll;
    const char* name;
};

// 本程序导入表里 (dll, 函数名) 那一格现在填的地址。本程序没有经导入表引用这个函数、或者导入表被壳处理过认不出来时返回 nullptr。
//
// 不能用 &函数名 当作「导入表里的地址」：那只对声明成 dllimport 的函数成立——bcrypt.h 里的声明没有 dllimport，
// 不开全程序优化（/GL）时 &BCryptVerifySignature 取到的是 exe 里的一个跳转桩，于是在干净的机器上也恒报「导入表被改写」。
// 所以直接去读导入表。
const void* ImportedAddress(const char* dll, const char* name) {
    const auto* base = reinterpret_cast<const uint8_t*>(GetModuleHandleW(nullptr));
    if (!base) return nullptr;
    const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return nullptr;
    const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return nullptr;
    const size_t imageSize = nt->OptionalHeader.SizeOfImage;
    // 表里的每个偏移都先确认落在映像之内再读（加过壳的程序导入表可能是乱的）
    const auto inImage = [imageSize](size_t rva, size_t len) { return rva != 0 && rva < imageSize && len <= imageSize - rva; };
    const IMAGE_DATA_DIRECTORY& dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
    if (!inImage(dir.VirtualAddress, dir.Size)) return nullptr;
    const auto* desc = reinterpret_cast<const IMAGE_IMPORT_DESCRIPTOR*>(base + dir.VirtualAddress);
    const size_t descCount = dir.Size / sizeof(IMAGE_IMPORT_DESCRIPTOR);
    const size_t wantLen = strlen(dll), nameLen = strlen(name);
    for (size_t i = 0; i < descCount && desc[i].Name != 0; ++i) {
        if (!inImage(desc[i].Name, wantLen + 1) || _strnicmp(reinterpret_cast<const char*>(base + desc[i].Name), dll, wantLen + 1) != 0) continue;
        const size_t namesRva = desc[i].OriginalFirstThunk, slotsRva = desc[i].FirstThunk;
        for (size_t k = 0;; ++k) {
            const size_t off = k * sizeof(IMAGE_THUNK_DATA);
            if (!inImage(namesRva + off, sizeof(IMAGE_THUNK_DATA)) || !inImage(slotsRva + off, sizeof(IMAGE_THUNK_DATA))) break;
            const auto* byName = reinterpret_cast<const IMAGE_THUNK_DATA*>(base + namesRva + off);
            if (byName->u1.AddressOfData == 0) break;
            if (IMAGE_SNAP_BY_ORDINAL(byName->u1.Ordinal)) continue;
            const size_t hintRva = static_cast<size_t>(byName->u1.AddressOfData);
            if (!inImage(hintRva, sizeof(WORD) + nameLen + 1)) continue;
            if (memcmp(base + hintRva + sizeof(WORD), name, nameLen + 1) != 0) continue;
            return reinterpret_cast<const void*>(reinterpret_cast<const IMAGE_THUNK_DATA*>(base + slotsRva + off)->u1.Function);
        }
    }
    return nullptr;
}

// 比较函数入口的前几个字节。常见的挂钩（jmp rel32、mov rax + jmp rax、push + ret）都落在前 16 字节里
constexpr size_t kPrologueBytes = 16;

}  // namespace

// ---------------------------------------------------------------- 程序指纹

std::string Client::FileHash() {
    static std::once_flag once;
    static std::string cached;
    std::call_once(once, [] {
        std::vector<wchar_t> path(32768);
        const DWORD n = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
        if (n > 0 && n < path.size()) cached = Sha256OfFile(std::wstring(path.data(), n));
    });
    return cached;
}

// ---------------------------------------------------------------- 环境检测

namespace guard {

bool DebuggerAttached() {
    if (IsDebuggerPresent()) return true;

    BOOL remote = FALSE;
    if (CheckRemoteDebuggerPresent(GetCurrentProcess(), &remote) && remote) return true;

    // 进程的调试端口 / 调试对象 / 调试标志（NtQueryInformationProcess，从 ntdll 里按名字取，免得依赖 DDK 头文件）
    using NtQueryInformationProcessFn = LONG(WINAPI*)(HANDLE, ULONG, PVOID, ULONG, PULONG);
    if (const HMODULE ntdll = GetModuleHandleW(L"ntdll.dll")) {
        if (const auto query = reinterpret_cast<NtQueryInformationProcessFn>(GetProcAddress(ntdll, "NtQueryInformationProcess"))) {
            DWORD_PTR port = 0;  // ProcessDebugPort = 7：非 0 表示有调试器
            if (query(GetCurrentProcess(), 7, &port, sizeof(port), nullptr) >= 0 && port != 0) return true;
            HANDLE object = nullptr;  // ProcessDebugObjectHandle = 0x1E：取得到就是有调试对象
            if (query(GetCurrentProcess(), 0x1E, &object, sizeof(object), nullptr) >= 0 && object != nullptr) {
                CloseHandle(object);
                return true;
            }
            ULONG noDebugInherit = 1;  // ProcessDebugFlags = 0x1F：0 表示正在被调试
            if (query(GetCurrentProcess(), 0x1F, &noDebugInherit, sizeof(noDebugInherit), nullptr) >= 0 && noDebugInherit == 0) return true;
        }
    }

    // 硬件断点：调试寄存器 Dr0–Dr3 里有地址
    CONTEXT ctx{};
    ctx.ContextFlags = CONTEXT_DEBUG_REGISTERS;
    if (GetThreadContext(GetCurrentThread(), &ctx) && (ctx.Dr0 || ctx.Dr1 || ctx.Dr2 || ctx.Dr3)) return true;

    return false;
}

void SnapshotCode() {
    std::string now = Sha256OfCode();
    std::lock_guard<std::mutex> lk(g_codeMu);
    g_codeBaseline = std::move(now);
}

bool CodeModified() {
    std::string baseline;
    {
        std::lock_guard<std::mutex> lk(g_codeMu);
        baseline = g_codeBaseline;
    }
    if (baseline.empty()) return false;
    return Sha256OfCode() != baseline;
}

std::string Check() {
    if (DebuggerAttached()) return "检测到调试器";
    if (CodeModified()) return "程序代码在内存里被修改";
    return std::string();
}

std::string HookedApi() {
    const WatchedApi watched[] = {
        {"bcrypt.dll", "BCryptVerifySignature"}, {"bcrypt.dll", "BCryptDecrypt"},          {"bcrypt.dll", "BCryptSecretAgreement"},
        {"winhttp.dll", "WinHttpSendRequest"},   {"winhttp.dll", "WinHttpReceiveResponse"}, {"winhttp.dll", "WinHttpReadData"},
        {"kernel32.dll", "IsDebuggerPresent"},   {"kernel32.dll", "CheckRemoteDebuggerPresent"}, {"kernel32.dll", "GetThreadContext"},
        {"ntdll.dll", "NtQueryInformationProcess"}, {"ntdll.dll", "NtGetContextThread"},    {"ntdll.dll", "NtSetInformationThread"},
    };
    // 同一个模块只映射一次（kernel32 的导出常常实际落在 kernelbase 里，按函数所在的模块算）
    std::vector<std::pair<HMODULE, std::unique_ptr<CleanImage>>> images;
    for (const WatchedApi& api : watched) {
        const HMODULE dll = GetModuleHandleA(api.dll);
        if (!dll) continue;
        const auto* entry = reinterpret_cast<const uint8_t*>(GetProcAddress(dll, api.name));
        if (!entry) continue;
        const std::string label = std::string(api.dll) + "!" + api.name;
        // 导入表里记的地址和系统库实际导出的地址对不上：导入表被改指向了别处
        const void* imported = ImportedAddress(api.dll, api.name);
        if (imported && imported != entry) return label + "（导入表被改写）";

        HMODULE owner = nullptr;
        if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, reinterpret_cast<LPCWSTR>(entry), &owner) || !owner) {
            return label + "（指向了系统库之外）";
        }
        const CleanImage* clean = nullptr;
        for (const auto& it : images) {
            if (it.first == owner) clean = it.second.get();
        }
        if (!clean) {
            images.emplace_back(owner, std::make_unique<CleanImage>(owner));
            clean = images.back().second.get();
        }
        const size_t rva = static_cast<size_t>(entry - reinterpret_cast<const uint8_t*>(owner));
        const uint8_t* original = clean->at(rva, kPrologueBytes);
        if (original && memcmp(entry, original, kPrologueBytes) != 0) return label + "（入口被改写）";
    }
    return std::string();
}

}  // namespace guard
}  // namespace authsys

// ====================================================================================================
// 实现：Client（握手、加密信封、1009 自动恢复、全部业务接口、心跳线程）
// ====================================================================================================

namespace authsys {

using detail::Bytes;

namespace {

constexpr long long kMaxClockSkewMs = 300000;  // 握手时允许的时钟偏差（PROTOCOL.md §2）
constexpr char kApiPrefix[] = "/api/v1/";

// ---- 响应结构体解析（字段缺失 / 为 null 时取默认值）----
void ParseNotices(const Json& ns, std::vector<Notice>& out) {
    out.clear();
    for (size_t i = 0; i < ns.size() && ns.isArray(); ++i) {
        const Json& n = ns.at(i);
        Notice notice;
        notice.id = n["id"].asInt(0);
        notice.title = n["title"].toString();
        notice.content = n["content"].toString();
        notice.type = n["type"].toString();
        out.push_back(std::move(notice));
    }
}

void ParseUpdate(const Json& u, UpdateInfo& out) {
    out = UpdateInfo();
    if (!u.isObject()) return;
    out.latest_version = u["latest_version"].toString();
    out.force = u["force"].asBool(false);
    out.url = u["url"].toString();
    out.notes = u["notes"].toString();
    out.md5 = u["md5"].toString();
}

void ParseVars(const Json& v, std::map<std::string, std::string>& out) {
    out.clear();
    if (!v.isObject()) return;
    for (size_t i = 0; i < v.size(); ++i) out[v.keys()[i]] = v.valueAt(i).toString();
}

void ParseLogin(const Json& d, LoginResult& out) {
    out = LoginResult();
    if (!d.isObject()) return;
    out.card_key = d["card_key"].toString();
    out.card_type = d["card_type"].toString();
    out.note = d["note"].toString();
    out.expire_at = d["expire_at"].asInt(0);
    out.remaining_seconds = d["remaining_seconds"].asInt(-1);
    out.heartbeat_interval = static_cast<int>(d["heartbeat_interval"].asInt(30));
    if (out.heartbeat_interval <= 0) out.heartbeat_interval = 30;
    out.server_time = d["server_time"].asInt(0);
    ParseVars(d["vars"], out.vars);
    ParseUpdate(d["update"], out.update);
    ParseNotices(d["notices"], out.notices);
    out.max_devices = static_cast<int>(d["max_devices"].asInt(1));
    out.devices_used = static_cast<int>(d["devices_used"].asInt(0));
    out.is_trial = d["is_trial"].asBool(false);
    out.online = d["online"].asInt(0);
    out.points = d["points"].asInt(-1);  // 不计点的卡 / 试用都是 -1
    ParseVars(d["card_data"], out.card_data);
}

void ParseHeartbeat(const Json& d, HeartbeatInfo& out) {
    out = HeartbeatInfo();
    out.remaining_seconds = d["remaining_seconds"].asInt(-1);
    out.expire_at = d["expire_at"].asInt(0);
    out.server_time = d["server_time"].asInt(0);
    out.online = d["online"].asInt(0);
    out.update_available = d["update_available"].asBool(false);
    out.ip_changed = d["ip_changed"].asBool(false);
    out.points = d["points"].asInt(-1);
    out.vars_version = d["vars_version"].asInt(0);
}

void ParseCard(const Json& d, CardInfo& out) {
    out = CardInfo();
    if (!d.isObject()) return;
    out.card_key = d["card_key"].toString();
    out.card_type = d["card_type"].toString();
    out.note = d["note"].toString();
    out.status = d["status"].toString();
    out.activated_at = d["activated_at"].asInt(0);
    out.expire_at = d["expire_at"].asInt(0);
    out.remaining_seconds = d["remaining_seconds"].asInt(-1);
    out.max_devices = static_cast<int>(d["max_devices"].asInt(1));
    out.devices_used = static_cast<int>(d["devices_used"].asInt(0));
    out.unbind_count = static_cast<int>(d["unbind_count"].asInt(0));
    out.max_unbinds = static_cast<int>(d["max_unbinds"].asInt(0));
    out.ban_until = d["ban_until"].asInt(0);
    out.points = d["points"].asInt(-1);
    out.points_total = d["points_total"].asInt(-1);
    out.server_time = d["server_time"].asInt(0);
}

void ParseUnbind(const Json& d, UnbindInfo& out) {
    out = UnbindInfo();
    if (!d.isObject()) return;
    out.unbind_count = static_cast<int>(d["unbind_count"].asInt(0));
    out.max_unbinds = static_cast<int>(d["max_unbinds"].asInt(0));
    out.expire_at = d["expire_at"].asInt(0);
    out.devices_used = static_cast<int>(d["devices_used"].asInt(0));
    out.max_devices = static_cast<int>(d["max_devices"].asInt(0));
    out.free = d["free"].asBool(false);
    out.free_left = static_cast<int>(d["free_left"].asInt(0));
}

void ParseFeedbacks(const Json& items, std::vector<FeedbackItem>& out) {
    out.clear();
    for (size_t i = 0; i < items.size() && items.isArray(); ++i) {
        const Json& m = items.at(i);
        FeedbackItem it;
        it.id = m["id"].asInt(0);
        it.contact = m["contact"].toString();
        it.content = m["content"].toString();
        it.status = m["status"].toString();
        it.reply = m["reply"].toString();
        it.from_admin = m["from_admin"].asBool(false);
        it.replied_at = m["replied_at"].asInt(0);
        it.created_at = m["created_at"].asInt(0);
        out.push_back(std::move(it));
    }
}

void ParseResource(const Json& d, ResourceInfo& out) {
    out = ResourceInfo();
    if (!d.isObject()) return;
    out.name = d["name"].toString();
    out.filename = d["filename"].toString();
    out.md5 = d["md5"].toString();
    out.content_type = d["content_type"].toString();
    out.url = d["url"].toString();
    out.size = d["size"].asInt(0);
    out.updated_at = d["updated_at"].asInt(0);
    out.expires_at = d["expires_at"].asInt(0);
}

// 明文错误体 {"code":..,"msg":..} → Result；否则按 HTTP 状态给泛化错误。
// 明文只可能是「错误」。成功响应一定在加密信封里（只有持会话密钥的真服务器给得出来）；
// 明文的 code 0（或小数 / 越界被截成 0 的值）一律按 BadResponse 处理，绝不返回 ok ——
// 否则把握手转发给真服务器、业务请求全回明文 {"code":0} 的假服务器就能免卡通过。
Result PlainError(unsigned status, const std::string& body) {
    Json j;
    if (Json::parse(body, j) && j.isObject() && j["code"].isNumber()) {
        const int code = static_cast<int>(j["code"].asInt(err::BadResponse));
        if (code == err::Ok || !j["code"].isInteger())
            return Result(err::BadResponse, "服务器返回了未加密的成功响应（假服务器或中间人），已拒绝");
        std::string msg = j["msg"].toString();
        if (msg.empty()) msg = ErrorText(code);
        return Result(code, std::move(msg));
    }
    if (status != 200) return Result(err::Network, "HTTP " + std::to_string(status));
    return Result(err::BadResponse, "服务器返回了无法识别的内容");
}

// 心跳线程里算「暂时性」的失败：网络错误、被限流（1016）、服务端 5xx、会话无效（1009）。连续几次才判掉线。
// 1009 到这里时 call() 已经重握手、重登、重试过一轮还是不行（比如服务端正在反复重启），下个周期再从头来一遍
bool IsTransientCode(int code) {
    return code == err::Network || code == err::TooManyRequests || code == err::SessionInvalid || (code >= 500 && code <= 599);
}
constexpr int kHeartbeatMaxTransient = 3;  // 第 3 次连续的暂时性失败才回调 onLost

// 两个卡号是不是同一张：服务端入库前去首尾空白、转大写，这里按同样的规则比
bool SameCard(const std::string& a, const std::string& b) {
    auto norm = [](const std::string& s) {
        auto blank = [](char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
        size_t i = 0, j = s.size();
        while (i < j && blank(s[i])) ++i;
        while (j > i && blank(s[j - 1])) --j;
        std::string out = s.substr(i, j - i);
        for (char& c : out)
            if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
        return out;
    };
    const std::string x = norm(a);
    return !x.empty() && x == norm(b);
}

// 心跳 / vars 返回这些码时服务端已销毁会话且卡 / 机器已不可用：清除记住的卡密，不再自动重登
bool IsTerminalCode(int code) {
    switch (code) {
    case err::Kicked:
    case err::CardBanned:
    case err::CardExpired:
    case err::CardNotFound:
    case err::HwidMismatch:
    case err::Blacklisted:
    case err::AppDisabled:
    case err::Frozen:
    case err::TrialEnded:
    case err::VersionTooLow:  // 在线期间最低版本被调高
        return true;
    default:
        return false;
    }
}

}  // namespace

// ===========================================================================
// Impl
// ===========================================================================
struct Client::Impl {
    explicit Impl(const Config& c)
        : cfg(c), http(c.host, c.port, c.https, detail::HttpOptions{c.timeout_ms, c.tls_ignore_cert_errors}) {
        pinnedOk = detail::Base64Decode(cfg.server_sign_pub_b64, pinnedPub) && pinnedPub.size() == 65 && pinnedPub[0] == 0x04;
        if (!cfg.server_sign_pub_backup_b64.empty())
            backupOk = detail::Base64Decode(cfg.server_sign_pub_backup_b64, backupPub) && backupPub.size() == 65 && backupPub[0] == 0x04;
    }
    ~Impl() { detail::WipeBytes(key); }

    const Config cfg;
    Bytes pinnedPub;
    bool pinnedOk = false;
    Bytes backupPub;        // 备用签名公钥（没填时为空）
    bool backupOk = true;   // 没填算合法
    detail::HttpClient http;

    // ---- 协议状态（mu 保护）----
    mutable std::mutex mu;
    std::string sessionId;
    Bytes key;                  // 会话密钥
    long long seq = 0;
    long long clockServerBase = 0;                           // 最近一次握手时服务端的时间（ms）；0 = 还没握过手
    std::chrono::steady_clock::time_point clockSteadyBase;   // 那一刻本机的单调时钟
    bool loggedIn = false;
    std::string cardKey;        // 记住的卡密：1009 后自动重登用
    bool trialMode = false;     // 上次是 trial()：1009 后重新 trial 而不是 login
    int hbInterval = 30;
    long long expireAt = 0;     // 最近一次 login / trial / heartbeat 给出的到期（0 = 永久 / 未登录）

    // ---- 只读快照（stMu 保护）----
    // isLoggedIn() / remainingSeconds() 等查询读这份快照，不等 mu：一次网络请求（心跳）进行中时，
    // 界面线程每帧调这些查询也不会被卡住。快照在每次持 mu 的操作结束时由 Locked 的析构更新。
    struct Snapshot {
        bool loggedIn = false;
        long long expireAt = 0;
        long long clockServerBase = 0;
        std::chrono::steady_clock::time_point clockSteadyBase;
        std::string sessionId;
    };
    mutable std::mutex stMu;
    Snapshot snap;
    void publish() {
        std::lock_guard<std::mutex> lk(stMu);
        snap.loggedIn = loggedIn;
        snap.expireAt = expireAt;
        snap.clockServerBase = clockServerBase;
        snap.clockSteadyBase = clockSteadyBase;
        snap.sessionId = sessionId;
    }
    Snapshot snapshot() const {
        std::lock_guard<std::mutex> lk(stMu);
        return snap;
    }
    // 持 mu 的作用域；离开时（仍持 mu）把协议状态发布到快照
    struct Locked {
        Impl& impl;
        std::lock_guard<std::mutex> lk;
        explicit Locked(Impl& i) : impl(i), lk(i.mu) {}
        ~Locked() { impl.publish(); }
    };

    // ---- 心跳线程 ----
    std::mutex hbCtl;  // 保护 hbThread 对象本身
    std::thread hbThread;
    std::mutex hbMu;   // 保护 hbGen
    std::condition_variable hbCv;
    // 心跳「代」：每次 stopHeartbeat() 加一，心跳线程发现自己那一代已经过去就退出、不再回调。
    // 不能只用一个 hbStop 标志：在回调里 stop（线程被 detach）之后别的线程马上又 start，标志被清掉，旧线程接着跑、用的还是旧回调
    unsigned long long hbGen = 0;

    std::string hwid() const { return cfg.hwid.empty() ? Client::GetHWID() : cfg.hwid; }

    // 服务端现在的时间：握手时服务端签过名的时间 + 之后本机单调时钟走过的时间；还没握过手就只能用本机时间。
    // 请求里的 ts、serverTimeMs()、remainingSeconds() 都从这里来。直接用本机系统时间的话：握手之后用户改了系统时间
    // （或系统自动校时跳了一大步），每个请求都被服务端按 1013 拒绝，显示的剩余时间也跟着错
    static long long ServerNow(long long serverBase, std::chrono::steady_clock::time_point steadyBase) {
        if (serverBase == 0) return detail::NowMs();
        return serverBase + std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - steadyBase).count();
    }
    long long serverNow() const { return ServerNow(clockServerBase, clockSteadyBase); }

    void clearSession() {
        sessionId.clear();
        detail::WipeBytes(key);
        seq = 0;
        loggedIn = false;
    }
    void forgetLogin() {
        loggedIn = false;
        cardKey.clear();
        trialMode = false;
        expireAt = 0;
    }

    // ---- 握手 ----
    Result handshakeLocked() {
        clearSession();
        if (!pinnedOk) return Result(err::InvalidConfig, "server_sign_pub_b64 不是合法的 65 字节 P-256 公钥");
        if (!backupOk) return Result(err::InvalidConfig, "server_sign_pub_backup_b64 不是合法的 65 字节 P-256 公钥");
        if (cfg.app_id.empty()) return Result(err::InvalidConfig, "app_id 为空");

        detail::EcdhP256 eph;
        Bytes clientPub;
        if (!eph.generate() || !eph.publicKey(clientPub)) return Result(err::Crypto, "生成 ECDH 临时密钥失败");
        const Bytes clientNonce = detail::RandomBytes(16);
        if (clientNonce.size() != 16) return Result(err::Crypto, "随机数生成失败");

        const std::string clientPubB64 = detail::Base64Encode(clientPub);
        const std::string clientNonceB64 = detail::Base64Encode(clientNonce);
        Json req = Json::object();
        req.set("app_id", cfg.app_id);
        req.set("client_pub", clientPubB64);
        req.set("client_nonce", clientNonceB64);
        req.set("ts", detail::NowMs());

        detail::HttpResponse resp;
        Result r = http.postJson(std::string(kApiPrefix) + "handshake", req.dump(), {}, resp);
        if (!r.ok()) return r;
        if (resp.status != 200) return PlainError(resp.status, resp.body);

        Json j;
        std::string perr;
        if (!Json::parse(resp.body, j, &perr) || !j.isObject()) return Result(err::BadResponse, "握手响应不是合法 JSON：" + perr);
        if (j.has("code") && !j.has("sig")) return PlainError(resp.status, resp.body);

        const std::string sid = j["session_id"].asString();
        const std::string serverPubB64 = j["server_pub"].asString();
        const std::string serverNonceB64 = j["server_nonce"].asString();
        const std::string sigB64 = j["sig"].asString();
        if (!detail::IsLowerHex32(sid) || serverPubB64.empty() || serverNonceB64.empty() || sigB64.empty() || !j["ts"].isInteger())
            return Result(err::BadResponse, "握手响应缺字段或格式不对");
        const long long serverTs = j["ts"].asInt();

        Bytes serverPub, serverNonce, sig;
        if (!detail::Base64Decode(serverPubB64, serverPub) || serverPub.size() != 65 || serverPub[0] != 0x04 ||
            !detail::Base64Decode(serverNonceB64, serverNonce) || serverNonce.size() != 16 ||
            !detail::Base64Decode(sigB64, sig) || sig.size() != 64)
            return Result(err::BadResponse, "握手响应字段编码不对");

        // 服务端若回显了我们的值，必须一致（签名本身也覆盖了它们）
        if (j.has("client_pub") && j["client_pub"].asString() != clientPubB64)
            return Result(err::SignatureVerify, "握手响应回显的 client_pub 不一致");
        if (j.has("client_nonce") && j["client_nonce"].asString() != clientNonceB64)
            return Result(err::SignatureVerify, "握手响应回显的 client_nonce 不一致");

        // 1. 用内置公钥校验服务端签名
        const std::string msg = detail::HandshakeMessage(cfg.app_id, clientPubB64, clientNonceB64, serverPubB64, serverNonceB64, sid, serverTs);
        if (!detail::EcdsaP256VerifySha256(pinnedPub, msg, sig) &&
            (backupPub.empty() || !detail::EcdsaP256VerifySha256(backupPub, msg, sig)))
            return Result(err::SignatureVerify, "服务器签名校验失败（假服务器、中间人或公钥填错）");

        // 2. 时钟校验
        const long long skew = serverTs - detail::NowMs();
        if (skew > kMaxClockSkewMs || skew < -kMaxClockSkewMs)
            return Result(err::ClockSkew, "本地时间与服务器相差 " + std::to_string(skew / 1000) + " 秒，请校准系统时间");

        // 3. 派生会话密钥
        Bytes shared;
        if (!eph.derive(serverPub, shared)) return Result(err::Crypto, "ECDH 密钥协商失败");
        Bytes salt(clientNonce);
        salt.insert(salt.end(), serverNonce.begin(), serverNonce.end());
        Bytes k;
        const bool ok = detail::HkdfSha256(shared, salt, detail::ToBytes(detail::SessionKeyInfo(cfg.app_id)), 32, k);
        detail::WipeBytes(shared);
        if (!ok) return Result(err::Crypto, "HKDF 派生失败");

        sessionId = sid;
        key.swap(k);
        seq = 0;
        clockServerBase = serverTs;
        clockSteadyBase = std::chrono::steady_clock::now();
        loggedIn = false;
        return Result();
    }

    // ---- 加密信封：单次 ----
    Result callOnce(const char* endpoint, const Json& fields, Json& data) {
        data = Json();
        if (sessionId.empty()) {
            Result h = handshakeLocked();
            if (!h.ok()) return h;
        }
        const long long mySeq = ++seq;
        Json req = Json::object();
        req.set("seq", mySeq);
        req.set("ts", serverNow());
        for (size_t i = 0; i < fields.size() && fields.isObject(); ++i) req.set(fields.keys()[i], fields.valueAt(i));

        const Bytes iv = detail::RandomBytes(12);
        if (iv.size() != 12) return Result(err::Crypto, "随机数生成失败");
        // AAD 带方向和接口名：这条请求只在 endpoint 上解得开，也只认 endpoint 的响应
        const Bytes aadReq = detail::ToBytes(detail::AadC2S(sessionId, endpoint));
        const Bytes aadResp = detail::ToBytes(detail::AadS2C(sessionId, endpoint));
        Bytes ct;
        if (!detail::AesGcmEncrypt(key, iv, aadReq, detail::ToBytes(req.dump()), ct)) return Result(err::Crypto, "AES-GCM 加密失败");
        Json env = Json::object();
        env.set("iv", detail::Base64Encode(iv));
        env.set("data", detail::Base64Encode(ct));

        detail::HttpResponse resp;
        Result r = http.postJson(std::string(kApiPrefix) + endpoint, env.dump(), {{L"X-Session", detail::Utf8ToWide(sessionId)}}, resp);
        if (!r.ok()) return r;

        Json outer;
        if (!Json::parse(resp.body, outer) || !outer.isObject()) {
            if (resp.status != 200) return Result(err::Network, "HTTP " + std::to_string(resp.status));
            return Result(err::BadResponse, "响应不是合法 JSON");
        }
        if (!(outer["iv"].isString() && outer["data"].isString())) {
            // 明文错误（例如 HTTP 401 {"code":1009}）
            Result e = PlainError(resp.status, resp.body);
            onCode(e.code, endpoint);
            return e;
        }

        Bytes riv, rct, rpt;
        if (!detail::Base64Decode(outer["iv"].asString(), riv) || !detail::Base64Decode(outer["data"].asString(), rct))
            return Result(err::BadResponse, "信封字段编码不对");
        if (!detail::AesGcmDecrypt(key, riv, aadResp, rct, rpt)) return Result(err::Crypto, "响应解密 / 认证失败");

        Json inner;
        std::string perr;
        if (!Json::parse(std::string(rpt.begin(), rpt.end()), inner, &perr) || !inner.isObject())
            return Result(err::BadResponse, "解密后的响应不是合法 JSON：" + perr);
        if (!inner["seq"].isNumber() || inner["seq"].asInt(-1) != mySeq)
            return Result(err::SeqMismatch, "响应 seq " + inner["seq"].toString() + " 与请求 seq " + std::to_string(mySeq) + " 不一致");
        if (!inner["code"].isNumber()) return Result(err::BadResponse, "响应缺少 code");
        const int code = static_cast<int>(inner["code"].asInt());
        std::string msg = inner["msg"].toString();
        if (msg.empty()) msg = ErrorText(code);
        data = inner["data"];
        onCode(code, endpoint);
        return Result(code, std::move(msg));
    }

    // 按接口与错误码更新本地登录态
    void onCode(int code, const char* endpoint) {
        if (code == err::SessionInvalid) {
            clearSession();
            return;
        }
        // 服务端只在 heartbeat / vars 上销毁会话；对别的卡 login / unbind 失败不能把自己的登录态丢掉
        const bool stateCheck = std::strcmp(endpoint, "heartbeat") == 0 || std::strcmp(endpoint, "vars") == 0;
        if (stateCheck && IsTerminalCode(code)) forgetLogin();
    }

    // 记得登录过（卡密或试用）、但当前会话上没有登录态：重握手（需要的话）并静默重登。没有这回事就什么都不做。
    // 出现这种状态的情形：上一次 1009 恢复走到一半失败了（重握手时网络不通、被握手限流、重登时超时）；
    // 或者 query / unbind / 对别的卡 login 这类不带重登的调用碰上 1009、重握手把登录态带没了。
    Result ensureLogin() {
        if (loggedIn || (cardKey.empty() && !trialMode)) return Result();
        if (sessionId.empty()) {
            Result h = handshakeLocked();
            if (!h.ok()) return h;
        }
        LoginResult lr;
        if (!cardKey.empty()) {
            const std::string card = cardKey;
            return loginLocked(card, lr, /*allowRetry=*/false);
        }
        return trialLocked(lr, /*allowRetry=*/false);
    }

    // ---- 加密信封：1009 时自动重握手（按需重登）并重试一次 ----
    Result call(const char* endpoint, const Json& fields, Json& data, bool relogin) {
        // 先把没走完的恢复补上。不补的话，1009 之后的重握手 / 重登只要失败一次，下一次调用就在一个没登录的
        // 新会话上直接发请求，心跳拿到 1015（不算暂时性失败）→ 立刻 onLost，用户被踢下线
        if (relogin && cfg.auto_rehandshake) {
            Result e = ensureLogin();
            if (!e.ok()) return e;
        }
        Result r = callOnce(endpoint, fields, data);
        if (r.code != err::SessionInvalid || !cfg.auto_rehandshake) return r;
        Result h = handshakeLocked();
        if (!h.ok()) return h;
        if (relogin) {
            Result e = ensureLogin();
            if (!e.ok()) return e;
        }
        return callOnce(endpoint, fields, data);
    }

    // ---- 登录 ----
    void noteLogin(const LoginResult& out, const std::string& card, bool trial) {
        cardKey = card;
        trialMode = trial;
        loggedIn = true;
        hbInterval = out.heartbeat_interval;
        expireAt = out.expire_at;
    }

    // 程序指纹（本程序文件的 SHA-256），供服务端校验「这是不是我发布的那个文件」
    void setFileHash(Json& f) const {
        if (!cfg.send_file_hash) return;
        const std::string h = Client::FileHash();
        if (!h.empty()) f.set("file_hash", h);
    }

    Result loginLocked(const std::string& card, LoginResult& out, bool allowRetry) {
        Json f = Json::object();
        f.set("card_key", card);
        f.set("hwid", hwid());
        f.set("version", cfg.version);
        setFileHash(f);
        Json d;
        Result r = allowRetry ? call("login", f, d, false) : callOnce("login", f, d);
        ParseLogin(d, out);  // 1008 时 out.update 也要给调用方
        if (r.ok()) noteLogin(out, card, false);
        return r;
    }

    Result trialLocked(LoginResult& out, bool allowRetry) {
        Json f = Json::object();
        f.set("hwid", hwid());
        f.set("version", cfg.version);
        setFileHash(f);
        Json d;
        Result r = allowRetry ? call("trial", f, d, false) : callOnce("trial", f, d);
        ParseLogin(d, out);
        if (r.ok()) noteLogin(out, std::string(), true);
        return r;
    }

    // ---- 心跳 ----
    Result heartbeatLocked(HeartbeatInfo& out) {
        Json d;
        Result r = call("heartbeat", Json::object(), d, true);
        if (!r.ok()) return r;
        ParseHeartbeat(d, out);
        if (out.expire_at > 0) expireAt = out.expire_at;
        // 到期以服务端时间为准（PROTOCOL.md §7）
        if (out.expire_at > 0 && out.server_time > 0 && out.server_time >= out.expire_at) {
            onCode(err::CardExpired, "heartbeat");
            return Result(err::CardExpired, ErrorText(err::CardExpired));
        }
        return r;
    }

    void hbLoop(unsigned long long myGen, const std::function<void(const Result&)>& onLost, int intervalOverride,
                const std::function<void(const HeartbeatInfo&)>& onTick) {
        int transient = 0;  // 连续的暂时性失败次数
        for (;;) {
            int iv = intervalOverride;
            if (iv <= 0) {
                std::lock_guard<std::mutex> lk(mu);
                iv = hbInterval > 0 ? hbInterval : 30;
            }
            // 上一次是暂时性失败：缩短等待（约 1/3 个周期，至少 2 秒）尽快补一次，赶在服务端 3 个周期的宽限内
            const int wait = transient > 0 ? (iv / 3 > 2 ? iv / 3 : 2) : iv;
            {
                std::unique_lock<std::mutex> lk(hbMu);
                if (hbCv.wait_for(lk, std::chrono::seconds(wait), [this, myGen] { return hbGen != myGen; })) return;
            }
            Result r;
            HeartbeatInfo hb;
            {
                Locked lk(*this);
                r = heartbeatLocked(hb);
            }
            if (!r.ok()) {
                {
                    std::lock_guard<std::mutex> lk(hbMu);
                    if (hbGen != myGen) return;  // 请求进行中被 stopHeartbeat()，不再回调
                }
                // 瞬时断网、被限流（同一出口 IP 的客户端共用配额）、服务端重启不立即判掉线
                if (IsTransientCode(r.code) && ++transient < kHeartbeatMaxTransient) continue;
                {
                    // 判定掉线了就把本地登录态清掉。不清的话，连续断网 / 1015 这类非终态原因下 isLoggedIn、
                    // remainingSeconds() 还照旧返回「已登录」，轮询它们的程序发现不了授权已经没了
                    Locked lk(*this);
                    forgetLogin();
                }
                if (onLost) onLost(r);
                return;
            }
            transient = 0;
            {
                std::lock_guard<std::mutex> lk(hbMu);
                if (hbGen != myGen) return;  // 请求进行中被 stopHeartbeat()：这一次的结果也不再回调
            }
            if (onTick) onTick(hb);
        }
    }

    void stopHeartbeat() {
        std::thread t;
        {
            std::lock_guard<std::mutex> lk(hbCtl);
            t = std::move(hbThread);
        }
        {
            std::lock_guard<std::mutex> lk(hbMu);
            ++hbGen;
        }
        hbCv.notify_all();
        if (t.joinable()) {
            if (t.get_id() == std::this_thread::get_id())
                t.detach();  // 在 onLost 里（心跳线程自己）调用：不能 join 自己
            else
                t.join();
        }
    }
};

// ===========================================================================
// Client
// ===========================================================================
Client::Client(const Config& cfg) : impl_(std::make_shared<Impl>(cfg)) {}

Client::~Client() { stopHeartbeat(); }

// ---- 会话 ----
Result Client::handshake() {
    Impl::Locked lk(*impl_);
    return impl_->handshakeLocked();
}

bool Client::isLoggedIn() const { return impl_->snapshot().loggedIn; }

std::string Client::sessionId() const { return impl_->snapshot().sessionId; }

long long Client::serverTimeMs() const {
    const Impl::Snapshot s = impl_->snapshot();
    return Impl::ServerNow(s.clockServerBase, s.clockSteadyBase);
}

long long Client::expireAtMs() const {
    const Impl::Snapshot s = impl_->snapshot();
    return s.loggedIn ? s.expireAt : 0;
}

long long Client::remainingSeconds() const {
    const Impl::Snapshot s = impl_->snapshot();
    if (!s.loggedIn || s.expireAt <= 0) return -1;
    const long long left = (s.expireAt - Impl::ServerNow(s.clockServerBase, s.clockSteadyBase)) / 1000;
    return left > 0 ? left : 0;
}

// ---- 登录 ----
Result Client::login(const std::string& card_key, LoginResult& out) {
    Impl::Locked lk(*impl_);
    return impl_->loginLocked(card_key, out, true);
}

Result Client::loginAutoUnbind(const std::string& card_key, LoginResult& out, UnbindInfo* unbound) {
    if (unbound) *unbound = UnbindInfo();
    Result r = login(card_key, out);
    if (r.code != err::DeviceLimit) return r;
    UnbindInfo info;
    Result u = unbind(card_key, &info);
    if (!u.ok()) return u;
    if (unbound) *unbound = info;
    return login(card_key, out);
}

Result Client::trial(LoginResult& out) {
    Impl::Locked lk(*impl_);
    return impl_->trialLocked(out, true);
}

Result Client::logout() {
    stopHeartbeat();
    Impl::Locked lk(*impl_);
    Result r;
    if (impl_->sessionId.empty()) {
        r = Result(err::Ok, "没有活动会话");
    } else {
        Json d;
        r = impl_->callOnce("logout", Json::object(), d);  // 不重试：会话已失效就等于已退出
        if (r.code == err::SessionInvalid) r = Result(err::Ok, "会话已失效");
    }
    impl_->clearSession();
    impl_->forgetLogin();
    return r;
}

// ---- 心跳 ----
Result Client::heartbeat(HeartbeatInfo& out) {
    out = HeartbeatInfo();
    Impl::Locked lk(*impl_);
    return impl_->heartbeatLocked(out);
}

Result Client::heartbeat(long long* remaining_seconds) {
    HeartbeatInfo hb;
    Result r = heartbeat(hb);
    if (remaining_seconds) *remaining_seconds = hb.remaining_seconds;
    return r;
}

void Client::startHeartbeat(std::function<void(const Result&)> onLost, int interval_sec,
                            std::function<void(const HeartbeatInfo&)> onTick) {
    std::shared_ptr<Impl> self = impl_;  // 线程持有 Impl：即使 detach 后 Client 已析构也不悬空
    // 两个线程同时 startHeartbeat（比如 onLost 里自动重登，界面线程也正好在登录）时，如果两边都先 stop 再各自
    // 给 hbThread 赋值，后一个会赋到一个还 joinable 的 std::thread 上 → std::terminate，宿主程序直接崩溃。
    // 所以在锁里确认 hbThread 是空的才放新线程；被别人抢先放了就再 stop 一轮
    for (;;) {
        stopHeartbeat();
        std::lock_guard<std::mutex> lk(self->hbCtl);
        if (self->hbThread.joinable()) continue;
        unsigned long long gen;
        {
            std::lock_guard<std::mutex> g(self->hbMu);
            gen = self->hbGen;
        }
        self->hbThread = std::thread([self, gen, onLost, onTick, interval_sec] { self->hbLoop(gen, onLost, interval_sec, onTick); });
        return;
    }
}

void Client::stopHeartbeat() { impl_->stopHeartbeat(); }

// ---- 业务 ----
Result Client::query(const std::string& card_key, CardInfo& out) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("card_key", card_key);
    Json d;
    Result r = impl_->call("query", f, d, false);
    ParseCard(d, out);
    return r;
}

Result Client::getVars(std::map<std::string, std::string>& out) { return getVars({}, out); }

Result Client::getVars(const std::vector<std::string>& keys, std::map<std::string, std::string>& out) {
    out.clear();
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    if (!keys.empty()) {
        Json arr = Json::array();
        for (const auto& k : keys) arr.push(k);
        f.set("keys", std::move(arr));
    }
    Json d;
    Result r = impl_->call("vars", f, d, true);
    if (r.ok()) ParseVars(d["vars"], out);
    return r;
}

Result Client::getNotices(std::vector<Notice>& out) {
    out.clear();
    Impl::Locked lk(*impl_);
    Json d;
    Result r = impl_->call("notices", Json::object(), d, true);
    if (r.ok()) ParseNotices(d["notices"], out);
    return r;
}

Result Client::checkUpdate(UpdateInfo& out) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("version", impl_->cfg.version);
    Json d;
    Result r = impl_->call("update", f, d, true);
    ParseUpdate(d, out);
    return r;
}

Result Client::callFunction(const std::string& name, const std::string& params_json, std::string& result_json) {
    result_json.clear();
    Json params;
    if (!params_json.empty()) {
        std::string e;
        if (!Json::parse(params_json, params, &e)) return Result(err::InvalidArgument, "params_json 不是合法 JSON：" + e);
    }
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("name", name);
    f.set("params", std::move(params));
    Json d;
    Result r = impl_->call("call", f, d, true);
    if (r.ok() && d.isObject()) result_json = d["result"].dump();
    return r;
}

Result Client::callFunction(const std::string& name, const std::map<std::string, std::string>& params, std::string& result) {
    Json p = Json::object();
    for (const auto& kv : params) p.set(kv.first, kv.second);
    std::string out;
    Result r = callFunction(name, p.dump(), out);
    if (r.ok()) {
        Json v;
        result = (Json::parse(out, v) && v.isString()) ? v.asString() : out;
    }
    return r;
}

Result Client::getResource(const std::string& name, ResourceInfo& out) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("name", name);
    Json d;
    Result r = impl_->call("resource", f, d, true);
    ParseResource(d, out);
    return r;
}

Result Client::downloadResource(const std::string& name, const std::wstring& dest_path, ProgressFn onProgress, int timeout_ms,
                                ResourceInfo* info) {
    ResourceInfo ri;
    Result r = getResource(name, ri);
    if (info) *info = ri;
    if (!r.ok()) return r;
    const Config& cfg = impl_->cfg;
    const std::string url = std::string(cfg.https ? "https://" : "http://") + cfg.host + ":" + std::to_string(cfg.port) + ri.url;
    return downloadFile(url, dest_path, ri.md5, std::move(onProgress), timeout_ms, cfg.tls_ignore_cert_errors);
}

Result Client::sendFeedback(const std::string& content, const std::string& contact, long long* id) {
    if (id) *id = 0;
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("content", content);
    f.set("contact", contact);
    Json d;
    Result r = impl_->call("feedback", f, d, true);
    if (r.ok() && id) *id = d["id"].asInt(0);
    return r;
}

Result Client::listFeedback(std::vector<FeedbackItem>& out) {
    out.clear();
    Impl::Locked lk(*impl_);
    Json d;
    Result r = impl_->call("feedbacks", Json::object(), d, true);
    if (r.ok()) ParseFeedbacks(d["items"], out);
    return r;
}

Result Client::consume(int amount, long long* remaining, const std::string& reason) {
    if (remaining) *remaining = -1;
    if (amount <= 0) return Result(err::InvalidArgument, "扣点数量必须大于 0");
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("amount", amount);
    if (!reason.empty()) f.set("reason", reason);
    Json d;
    Result r = impl_->call("consume", f, d, true);
    // 成功时是扣完之后的剩余；点数不足（1029）时服务端在 data 里带当前剩余
    if (remaining && d.isObject()) *remaining = d["points"].asInt(-1);
    return r;
}

Result Client::getCardData(std::map<std::string, std::string>& out) { return getCardData({}, out); }

Result Client::getCardData(const std::vector<std::string>& keys, std::map<std::string, std::string>& out) {
    out.clear();
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    if (!keys.empty()) {
        Json arr = Json::array();
        for (const auto& k : keys) arr.push(k);
        f.set("keys", std::move(arr));
    }
    Json d;
    Result r = impl_->call("data_get", f, d, true);
    if (r.ok()) ParseVars(d["data"], out);
    return r;
}

Result Client::setCardData(const std::string& key, const std::string& value) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("key", key);
    f.set("value", value);
    Json d;
    return impl_->call("data_set", f, d, true);
}

Result Client::deleteCardData(const std::string& key) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("key", key);
    Json d;
    return impl_->call("data_del", f, d, true);
}

Result Client::unbind(const std::string& card_key, UnbindInfo* info) {
    if (info) *info = UnbindInfo();
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("card_key", card_key);
    f.set("hwid", impl_->hwid());
    Json d;
    Result r = impl_->call("unbind", f, d, false);
    // 卡号按服务端的规则比（去首尾空白、不分大小写）：登录时敲的是小写、解绑时传的是 LoginResult 里的大写卡号，
    // 按字面比会被当成两张卡，记住的卡密没清掉，之后一次 1009 就会自动重登、把刚解绑的设备又绑回去
    if (r.ok() && SameCard(impl_->cardKey, card_key)) {
        // 解绑的是本机当前登录的卡：绝不自动重登（会把设备重新绑回去）
        impl_->loggedIn = false;
        impl_->cardKey.clear();
    }
    if (info) ParseUnbind(d, *info);
    return r;
}

Result Client::report(const std::string& reason) {
    stopHeartbeat();
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("reason", reason);
    Json d;
    Result r = impl_->callOnce("report", f, d);
    // 服务端已销毁会话并封卡拉黑；本地登录态清空，之后绝不自动重登
    impl_->clearSession();
    impl_->forgetLogin();
    return r;
}

Result Client::warn(const std::string& reason) {
    Impl::Locked lk(*impl_);
    Json f = Json::object();
    f.set("reason", reason);
    Json d;
    return impl_->call("warn", f, d, true);
}

// ---- 与会话无关 ----
std::string Client::GetHWID() {
    static const std::string hwid = detail::ComputeHwid();
    return hwid;
}

}  // namespace authsys

// ====================================================================================================
// 实现：下载（流式写 .part、MD5 校验、进度与取消）
// ====================================================================================================

namespace authsys {

namespace {

struct FileHandle {
    HANDLE h = INVALID_HANDLE_VALUE;
    ~FileHandle() {
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
    }
    void close() {
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
        h = INVALID_HANDLE_VALUE;
    }
};

}  // namespace

Result Client::downloadFile(const std::string& url, const std::wstring& dest_path, const std::string& expected_md5_hex,
                            ProgressFn onProgress, int timeout_ms, bool tls_ignore_cert_errors) {
    if (url.empty()) return Result(err::InvalidArgument, "下载地址为空");
    if (dest_path.empty()) return Result(err::InvalidArgument, "目标路径为空");

    const std::wstring part = dest_path + L".part";
    FileHandle f;
    f.h = CreateFileW(part.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f.h == INVALID_HANDLE_VALUE) return Result(err::FileError, "无法创建文件：" + detail::WideToUtf8(part));

    detail::Md5Stream md5;
    long long done = 0, total = -1;
    Result fail;
    detail::HttpOptions opt;
    opt.timeout_ms = timeout_ms > 0 ? timeout_ms : 30000;
    opt.tls_ignore_cert_errors = tls_ignore_cert_errors;
    Result r = detail::HttpGetStream(url, opt, &total, [&](const uint8_t* data, size_t len) {
        DWORD wr = 0;
        if (!WriteFile(f.h, data, static_cast<DWORD>(len), &wr, nullptr) || wr != len) {
            fail = Result(err::FileError, "写入文件失败：" + detail::WideToUtf8(part));
            return false;
        }
        md5.update(data, len);
        done += static_cast<long long>(len);
        return !onProgress || onProgress(done, total);
    });
    f.close();

    if (!fail.ok()) r = fail;  // 写文件失败优先于「已取消」
    if (r.ok() && total >= 0 && done != total)
        r = Result(err::Network, "下载不完整：" + std::to_string(done) + " / " + std::to_string(total) + " 字节");
    if (r.ok() && !expected_md5_hex.empty()) {
        const std::string expect = detail::ToLowerAscii(expected_md5_hex);
        const std::string got = md5.hex();
        if (got != expect) r = Result(err::ChecksumMismatch, "MD5 不一致：期望 " + expect + "，实际 " + got);
    }
    if (!r.ok()) {
        DeleteFileW(part.c_str());
        return r;
    }
    if (!MoveFileExW(part.c_str(), dest_path.c_str(), MOVEFILE_REPLACE_EXISTING)) {
        DeleteFileW(part.c_str());
        return Result(err::FileError, "无法改名为：" + detail::WideToUtf8(dest_path));
    }
    return Result();
}

Result Client::downloadUpdate(const UpdateInfo& info, const std::wstring& dest_path, ProgressFn onProgress, int timeout_ms, bool* verified) {
    if (verified) *verified = false;
    if (info.url.empty()) return Result(err::InvalidArgument, "更新信息里没有下载地址");
    Result r = downloadFile(info.url, dest_path, info.md5, std::move(onProgress), timeout_ms, false);
    if (r.ok() && verified) *verified = !info.md5.empty();
    return r;
}

}  // namespace authsys
