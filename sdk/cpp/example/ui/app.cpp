// 示例程序「报价计算器」的全部界面代码：主题、各个页面、窗口与入口。
//
// 这个文件只管画界面、开后台线程、把结果显示出来，**和接入验证无关，可以不看**：
//   - 怎么接入 AuthSys（登录、心跳、环境检测）  → ../license.cpp
//   - 怎么让程序离开服务器就缺东西（防破解的关键）→ ../product.cpp
//
// 界面用 Dear ImGui（imgui/ 目录，MIT）即时模式绘制。本文件从上到下三部分：
//   1. theme：配色、字体、统一样式的小部件
//   2. app：登录页 ⇄ 主页面的状态与绘制。网络调用一律放后台线程（std::thread），结果通过 Mutate() 写回 g_data，
//           界面线程每帧拷一份快照来画，所以画的过程不持锁、不会被网络卡住
//   3. 窗口与入口：Win32 + DirectX 11 骨架（与 Dear ImGui 官方示例一致）和 wWinMain
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <d3d11.h>
#include <shellapi.h>

#include <atomic>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "authsys.h"

#include "../license.h"
#include "../product.h"

#include "backends/imgui_impl_dx11.h"
#include "backends/imgui_impl_win32.h"
#include "imgui.h"

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "shell32.lib")

// ====================================================================================================
// 1. theme：配色、字体、统一样式的小部件
// ====================================================================================================

// 浅色风格：浅灰底 + 白色卡片 + 品牌蓝。所有尺寸都经 DPI 缩放（theme::Px）。
// 字体是微软雅黑：正文带完整中文字形，标题和小字只带「常用字 + 补字」——界面里出现了常用字之外的汉字会显示成问号，
// 要把它补进下面 LoadFonts() 里 AddText(...) 的那串字里。

namespace theme {

// ---- 配色 ----
struct Palette {
    ImVec4 bg;             // 窗口底色
    ImVec4 card;           // 卡片底色
    ImVec4 border;         // 卡片 / 分隔线
    ImVec4 text;           // 主文字
    ImVec4 textSecondary;  // 次要文字
    ImVec4 textMuted;      // 弱文字（提示、脚注）
    ImVec4 brand, brandHover, brandActive, brandSoft;
    ImVec4 success, successSoft;
    ImVec4 warning, warningSoft;
    ImVec4 danger, dangerSoft;
    ImVec4 inputBg, inputBorder;
    ImVec4 ghostHover, ghostActive;  // 次要按钮的悬停 / 按下底色
};
const Palette& Colors();

// ---- 字体 ----
struct Fonts {
    ImFont* body = nullptr;   // 正文 15px，完整中文字形
    ImFont* title = nullptr;  // 标题 22px
    ImFont* note = nullptr;   // 说明 12.5px（small 是 Windows 头文件里的宏，不能用作名字）
    ImFont* mono = nullptr;   // 等宽（哈希值），没有 Consolas 时退回正文
};
const Fonts& GetFonts();

// 初始化：按 DPI 缩放加载字体与 Style。scale = 当前 DPI / 96。
void Init(float scale);
float Scale();
inline float Px(float logical) { return logical * Scale(); }
inline ImVec2 Px(float w, float h) { return ImVec2(w * Scale(), h * Scale()); }

// ---- 小部件（统一样式）----
// 主按钮：实心品牌色，白字
bool PrimaryButton(const char* label, const ImVec2& size = ImVec2(0, 0));
// 次要按钮：白底细边框，深色字；可用 textColor 指定文字色（例如危险操作用红字）
bool SecondaryButton(const char* label, const ImVec2& size = ImVec2(0, 0), const ImVec4* textColor = nullptr);
// 卡片：白底、细边框、圆角。宽度 width（0 = 撑满），高度按内容自动
void BeginCard(const char* id, float width = 0.0f, float paddingX = 20.0f, float paddingY = 18.0f);
void EndCard();
// 提示条：浅色底 + 左侧色条 + 文字；closable 时右侧有「×」，点击返回 true
enum class Alert { Info, Success, Warning, Danger };
bool AlertBar(Alert kind, const char* text, bool closable = true);
// 状态点（在线 / 离线）+ 文字
void StatusDot(const ImVec4& color, const char* text);
// 弱色小字
void Muted(const char* text);
void MutedSmall(const char* text);
// 「标签 + 值」竖排（授权信息格子）
void KeyValue(const char* label, const char* value, float width);
// 水平细分隔线
void Divider();
// 垂直留白（逻辑像素）
void VSpace(float logical);
// 在当前行把光标移到右对齐位置（给 width 宽的内容）
void AlignRight(float width);

}  // namespace theme

namespace theme {

namespace {

ImVec4 Hex(unsigned rgb, float a = 1.0f) {
    return ImVec4(((rgb >> 16) & 0xFF) / 255.0f, ((rgb >> 8) & 0xFF) / 255.0f, (rgb & 0xFF) / 255.0f, a);
}

Palette g_colors;
Fonts g_fonts;
float g_scale = 1.0f;
ImVector<ImWchar> g_rangesFull;    // 正文：完整中文
ImVector<ImWchar> g_rangesCommon;  // 标题 / 小字：常用简体 + 本程序用到的字

void BuildPalette() {
    Palette& c = g_colors;
    c.bg = Hex(0xF3F5F9);
    c.card = Hex(0xFFFFFF);
    c.border = Hex(0xE2E7EF);
    c.text = Hex(0x1F2937);
    c.textSecondary = Hex(0x4B5563);
    c.textMuted = Hex(0x9CA3AF);
    c.brand = Hex(0x2563EB);
    c.brandHover = Hex(0x1D4ED8);
    c.brandActive = Hex(0x1E40AF);
    c.brandSoft = Hex(0xEAF1FF);
    c.success = Hex(0x16A34A);
    c.successSoft = Hex(0xECFDF3);
    c.warning = Hex(0xD97706);
    c.warningSoft = Hex(0xFFF7E6);
    c.danger = Hex(0xDC2626);
    c.dangerSoft = Hex(0xFEF2F2);
    c.inputBg = Hex(0xFFFFFF);
    c.inputBorder = Hex(0xD1D5DB);
    c.ghostHover = Hex(0xF3F5F9);
    c.ghostActive = Hex(0xE9EDF3);
}

// 微软雅黑；没有就退回黑体 / 宋体
ImFont* AddCjkFont(float px, const ImWchar* ranges) {
    ImGuiIO& io = ImGui::GetIO();
    ImFontConfig cfg;
    cfg.OversampleH = 1;  // 中文字形多，关掉过采样省显存
    cfg.OversampleV = 1;
    const char* candidates[] = {"C:\\Windows\\Fonts\\msyh.ttc", "C:\\Windows\\Fonts\\simhei.ttf", "C:\\Windows\\Fonts\\simsun.ttc"};
    for (const char* path : candidates)
        if (ImFont* f = io.Fonts->AddFontFromFileTTF(path, px, &cfg, ranges)) return f;
    return io.Fonts->AddFontDefault();
}

ImFont* AddMonoFont(float px, ImFont* fallback) {
    ImGuiIO& io = ImGui::GetIO();
    ImFontConfig cfg;
    static const ImWchar ascii[] = {0x0020, 0x00FF, 0};
    if (ImFont* f = io.Fonts->AddFontFromFileTTF("C:\\Windows\\Fonts\\consola.ttf", px, &cfg, ascii)) return f;
    return fallback;
}

void LoadFonts() {
    ImGuiIO& io = ImGui::GetIO();
    io.Fonts->Clear();
    g_rangesFull.clear();
    g_rangesCommon.clear();
    {
        ImFontGlyphRangesBuilder b;
        b.AddRanges(io.Fonts->GetGlyphRangesChineseFull());
        b.BuildRanges(&g_rangesFull);
    }
    {
        ImFontGlyphRangesBuilder b;
        b.AddRanges(io.Fonts->GetGlyphRangesChineseSimplifiedCommon());
        // 标题 / 小字里出现、但不在常用集里的字加在这里（界面上显示 ? 的字补到此处）
        b.AddText("文件哈希工具网络验证示例机器码卡密剩余到期在线授权解绑登录试用退出检查更新选择拖入窗口格式永久天小时分秒设备提条公告前缀人数上限不大字节本官方算计程序报价的界面与状态这个只管画开后台把结果显来和接无关可以看怎么心跳环境测让离服务就缺东西防破键即模绘制约定调一律放通过写回每帧拷份快照所持锁会被住已非空旁有打下载地址按钮还没信息类几自动消失错误留户掉贝体任跑置灰最近次响应刷三样都是从端拿效清见产品目原因哪保护命令行给启页并了它们也该内存里成交由云函等候经正申请改呈现重败版先点再发布功之才得强能张别参读中未片垂直居高度输始使或免费折扣规则加据包判断进标题说明种演要起运生右边量合核项钥向代法指纹记校拒绝第步否你己底部创建客同段初走停知返五答如案全那者根理签名找转束常便宜办藏深而干活某拦手真两各收远区容抓终值钱逻辑反复做填替话然落盘换对配低旧连叫脚十去翻朝求且道共往立刻场顺补丁决光碰完整取舍南些死符串执混淆确认唯依假骗域系统为编译覆盖默于门匙准趁刚子事协商号间太满隔问吗封禁处顶短暂眼附拉黑随修绕当额够栏闭框诉员差仓库好印需头占位变何副预双击仍身想多");
        b.BuildRanges(&g_rangesCommon);
    }
    g_fonts.body = AddCjkFont(15.0f * g_scale, g_rangesFull.Data);
    g_fonts.title = AddCjkFont(22.0f * g_scale, g_rangesCommon.Data);
    g_fonts.note = AddCjkFont(12.5f * g_scale, g_rangesCommon.Data);
    g_fonts.mono = AddMonoFont(13.5f * g_scale, g_fonts.body);
    io.FontDefault = g_fonts.body;
}

void ApplyStyle() {
    ImGuiStyle& s = ImGui::GetStyle();
    s = ImGuiStyle();  // 回到默认再整体覆盖
    const Palette& c = g_colors;

    s.WindowPadding = ImVec2(28, 24);
    s.FramePadding = ImVec2(12, 8);
    s.CellPadding = ImVec2(8, 6);
    s.ItemSpacing = ImVec2(10, 10);
    s.ItemInnerSpacing = ImVec2(8, 6);
    s.IndentSpacing = 20;
    s.ScrollbarSize = 10;
    s.GrabMinSize = 10;
    s.WindowBorderSize = 0;
    s.ChildBorderSize = 1;
    s.PopupBorderSize = 1;
    s.FrameBorderSize = 1;
    s.WindowRounding = 0;
    s.ChildRounding = 12;
    s.FrameRounding = 8;
    s.PopupRounding = 10;
    s.ScrollbarRounding = 8;
    s.GrabRounding = 8;
    s.TabRounding = 8;
    s.WindowTitleAlign = ImVec2(0.5f, 0.5f);
    s.ButtonTextAlign = ImVec2(0.5f, 0.5f);
    s.AntiAliasedLines = true;
    s.AntiAliasedFill = true;
    s.ScaleAllSizes(g_scale);

    ImVec4* k = s.Colors;
    k[ImGuiCol_Text] = c.text;
    k[ImGuiCol_TextDisabled] = c.textMuted;
    k[ImGuiCol_WindowBg] = c.bg;
    k[ImGuiCol_ChildBg] = c.card;
    k[ImGuiCol_PopupBg] = c.card;
    k[ImGuiCol_Border] = c.border;
    k[ImGuiCol_BorderShadow] = ImVec4(0, 0, 0, 0);
    k[ImGuiCol_FrameBg] = c.inputBg;
    k[ImGuiCol_FrameBgHovered] = c.inputBg;
    k[ImGuiCol_FrameBgActive] = c.inputBg;
    k[ImGuiCol_TitleBg] = c.bg;
    k[ImGuiCol_TitleBgActive] = c.bg;
    k[ImGuiCol_ScrollbarBg] = ImVec4(0, 0, 0, 0);
    k[ImGuiCol_ScrollbarGrab] = Hex(0xCBD2DC);
    k[ImGuiCol_ScrollbarGrabHovered] = Hex(0xB4BDCA);
    k[ImGuiCol_ScrollbarGrabActive] = Hex(0x9AA5B5);
    k[ImGuiCol_CheckMark] = c.brand;
    k[ImGuiCol_SliderGrab] = c.brand;
    k[ImGuiCol_SliderGrabActive] = c.brandActive;
    k[ImGuiCol_Button] = c.card;
    k[ImGuiCol_ButtonHovered] = c.ghostHover;
    k[ImGuiCol_ButtonActive] = c.ghostActive;
    k[ImGuiCol_Header] = c.brandSoft;
    k[ImGuiCol_HeaderHovered] = c.brandSoft;
    k[ImGuiCol_HeaderActive] = c.brandSoft;
    k[ImGuiCol_Separator] = c.border;
    k[ImGuiCol_SeparatorHovered] = c.border;
    k[ImGuiCol_SeparatorActive] = c.border;
    k[ImGuiCol_TextSelectedBg] = Hex(0x2563EB, 0.25f);
    k[ImGuiCol_NavCursor] = Hex(0x2563EB, 0.0f);  // 不画键盘导航高亮框，焦点用边框色表现
    k[ImGuiCol_ModalWindowDimBg] = Hex(0x111827, 0.35f);
}

}  // namespace

const Palette& Colors() { return g_colors; }
const Fonts& GetFonts() { return g_fonts; }
float Scale() { return g_scale; }

void Init(float scale) {
    g_scale = scale > 0 ? scale : 1.0f;
    BuildPalette();
    LoadFonts();
    ApplyStyle();
}

bool PrimaryButton(const char* label, const ImVec2& size) {
    const Palette& c = g_colors;
    ImGui::PushStyleColor(ImGuiCol_Button, c.brand);
    ImGui::PushStyleColor(ImGuiCol_ButtonHovered, c.brandHover);
    ImGui::PushStyleColor(ImGuiCol_ButtonActive, c.brandActive);
    ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 1, 1, 1));
    ImGui::PushStyleColor(ImGuiCol_Border, c.brand);
    bool clicked = ImGui::Button(label, size);
    ImGui::PopStyleColor(5);
    return clicked;
}

bool SecondaryButton(const char* label, const ImVec2& size, const ImVec4* textColor) {
    const Palette& c = g_colors;
    ImGui::PushStyleColor(ImGuiCol_Button, c.card);
    ImGui::PushStyleColor(ImGuiCol_ButtonHovered, c.ghostHover);
    ImGui::PushStyleColor(ImGuiCol_ButtonActive, c.ghostActive);
    ImGui::PushStyleColor(ImGuiCol_Text, textColor ? *textColor : c.textSecondary);
    ImGui::PushStyleColor(ImGuiCol_Border, c.inputBorder);
    bool clicked = ImGui::Button(label, size);
    ImGui::PopStyleColor(5);
    return clicked;
}

void BeginCard(const char* id, float width, float paddingX, float paddingY) {
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, Px(paddingX, paddingY));
    ImGui::PushStyleColor(ImGuiCol_ChildBg, g_colors.card);
    ImGui::PushStyleColor(ImGuiCol_Border, g_colors.border);
    ImGui::BeginChild(id, ImVec2(width, 0), ImGuiChildFlags_Borders | ImGuiChildFlags_AutoResizeY | ImGuiChildFlags_AlwaysUseWindowPadding,
                      ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoScrollWithMouse);
}

void EndCard() {
    ImGui::EndChild();
    ImGui::PopStyleColor(2);
    ImGui::PopStyleVar();
}

bool AlertBar(Alert kind, const char* text, bool closable) {
    const Palette& c = g_colors;
    ImVec4 accent, soft;
    switch (kind) {
    case Alert::Success: accent = c.success; soft = c.successSoft; break;
    case Alert::Warning: accent = c.warning; soft = c.warningSoft; break;
    case Alert::Danger: accent = c.danger; soft = c.dangerSoft; break;
    default: accent = c.brand; soft = c.brandSoft; break;
    }
    ImGui::PushID(text);
    ImGui::PushStyleVar(ImGuiStyleVar_ChildRounding, Px(8));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, Px(14, 10));
    ImGui::PushStyleColor(ImGuiCol_ChildBg, soft);
    ImGui::PushStyleColor(ImGuiCol_Border, ImVec4(accent.x, accent.y, accent.z, 0.35f));
    ImGui::BeginChild("alert", ImVec2(0, 0), ImGuiChildFlags_Borders | ImGuiChildFlags_AutoResizeY | ImGuiChildFlags_AlwaysUseWindowPadding,
                      ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoScrollWithMouse);
    // 左侧色条
    ImVec2 p0 = ImGui::GetWindowPos();
    ImVec2 p1 = ImVec2(p0.x + Px(4), p0.y + ImGui::GetWindowHeight());
    ImGui::GetWindowDrawList()->AddRectFilled(p0, p1, ImGui::ColorConvertFloat4ToU32(accent), Px(8), ImDrawFlags_RoundCornersLeft);
    const float closeW = closable ? Px(22) : 0.0f;
    ImGui::PushStyleColor(ImGuiCol_Text, c.textSecondary);
    ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + ImGui::GetContentRegionAvail().x - closeW);
    ImGui::TextUnformatted(text);
    ImGui::PopTextWrapPos();
    ImGui::PopStyleColor();
    bool closed = false;
    if (closable) {
        ImGui::SameLine(ImGui::GetWindowWidth() - Px(14) - closeW);
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0, 0, 0, 0));
        ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(accent.x, accent.y, accent.z, 0.15f));
        ImGui::PushStyleColor(ImGuiCol_ButtonActive, ImVec4(accent.x, accent.y, accent.z, 0.25f));
        ImGui::PushStyleColor(ImGuiCol_Border, ImVec4(0, 0, 0, 0));
        ImGui::PushStyleColor(ImGuiCol_Text, c.textMuted);
        ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(0, 0));
        closed = ImGui::Button("×", ImVec2(closeW, closeW));
        ImGui::PopStyleVar();
        ImGui::PopStyleColor(5);
    }
    ImGui::EndChild();
    ImGui::PopStyleColor(2);
    ImGui::PopStyleVar(2);
    ImGui::PopID();
    return closed;
}

void StatusDot(const ImVec4& color, const char* text) {
    const float r = Px(4.5f);
    ImVec2 p = ImGui::GetCursorScreenPos();
    const float h = ImGui::GetTextLineHeight();
    ImGui::GetWindowDrawList()->AddCircleFilled(ImVec2(p.x + r, p.y + h * 0.5f), r, ImGui::ColorConvertFloat4ToU32(color));
    ImGui::Dummy(ImVec2(r * 2, h));
    ImGui::SameLine(0, Px(7));
    ImGui::PushStyleColor(ImGuiCol_Text, g_colors.textSecondary);
    ImGui::TextUnformatted(text);
    ImGui::PopStyleColor();
}

void Muted(const char* text) {
    ImGui::PushStyleColor(ImGuiCol_Text, g_colors.textMuted);
    ImGui::TextUnformatted(text);
    ImGui::PopStyleColor();
}

void MutedSmall(const char* text) {
    ImGui::PushFont(g_fonts.note);
    Muted(text);
    ImGui::PopFont();
}

void KeyValue(const char* label, const char* value, float width) {
    ImGui::BeginGroup();
    MutedSmall(label);
    ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + width);
    ImGui::TextUnformatted(value);
    ImGui::PopTextWrapPos();
    ImGui::EndGroup();
}

void Divider() {
    ImGui::PushStyleColor(ImGuiCol_Separator, g_colors.border);
    ImGui::Separator();
    ImGui::PopStyleColor();
}

void VSpace(float logical) { ImGui::Dummy(ImVec2(0, Px(logical))); }

void AlignRight(float width) {
    const float x = ImGui::GetCursorPosX() + ImGui::GetContentRegionAvail().x - width;
    if (x > ImGui::GetCursorPosX()) ImGui::SetCursorPosX(x);
}

}  // namespace theme

// ====================================================================================================
// 2. app：登录页 ⇄ 主页面的状态与绘制
// ====================================================================================================

namespace app {

void Init();                                  // 创建 SDK 客户端
void Frame();                                 // 画整个界面（ImGui 已 NewFrame）
bool WantQuit();                              // 用户关窗或界面要求退出
void RequestQuit();                           // 关窗
void SetStartupCard(const std::string& card); // 命令行 --card <卡密>：启动后自动登录（演示 / 自动化用）
void SetStartupTrial();                       // 命令行 --trial：启动后自动点「免费试用」
std::wstring WindowTitle();                   // 宿主窗口标题（带授权状态）
void Shutdown();                              // 停心跳、通知服务端下线

}  // namespace app

namespace app {

namespace {

// ---- 小工具 ----
std::wstring W(const std::string& utf8) {
    if (utf8.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), static_cast<int>(utf8.size()), nullptr, 0);
    std::wstring w(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), static_cast<int>(utf8.size()), &w[0], n);
    return w;
}
std::string FormatTime(long long ms) {
    if (ms <= 0) return "永久";
    time_t t = static_cast<time_t>(ms / 1000);
    struct tm tmv;
    if (localtime_s(&tmv, &t) != 0) return "—";
    char buf[64];
    strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M", &tmv);
    return buf;
}
std::string FormatRemain(long long sec) {
    if (sec < 0) return "永久";
    if (sec == 0) return "已到期";
    long long d = sec / 86400, h = (sec % 86400) / 3600, m = (sec % 3600) / 60;
    char buf[64];
    if (d > 0) snprintf(buf, sizeof(buf), "%lld 天 %lld 小时", d, h);
    else if (h > 0) snprintf(buf, sizeof(buf), "%lld 小时 %lld 分", h, m);
    else snprintf(buf, sizeof(buf), "%lld 分 %lld 秒", m, sec % 60);
    return buf;
}

// ---- 状态 ----
enum class Page { Login, Main };

struct AlertState {
    bool show = false;
    theme::Alert kind = theme::Alert::Info;
    std::string text;
    std::string url;       // 非空时提示条旁有「打开下载地址」按钮
    double shownAt = -1;   // ImGui::GetTime()；-1 = 还没显示过
    bool autoHide = false; // 信息类提示几秒后自动消失；错误类留到用户关掉
};

// 可拷贝的状态本体：后台线程写，界面线程每帧拷一份快照
struct Data {
    Page page = Page::Login;
    bool busy = false;          // 有网络任务在跑：按钮置灰
    std::string busyText;
    AlertState alert;
    authsys::LoginResult login; // 最近一次登录结果
    long long online = 0;       // 在线人数（登录响应 + 每次心跳刷新）

    // 下面三样都是「从服务端拿来的东西」：授权一失效就清空（见 BackToLogin）
    std::vector<product::Item> catalog;  // 服务端下发的产品目录
    std::string catalogError;            // 没拿到时的原因
    bool hasQuote = false;
    product::Quote quote;                // 最近一次报价
    std::string quoteItem;               // 报的是哪个产品
    std::string quoteError;
    bool quoting = false;
};

std::mutex g_mu;
Data g_data;  // g_mu 保护
std::atomic<bool> g_quit{false};
std::string g_startupCard;  // 命令行 --card 给的卡密：启动后自动登录一次
bool g_startupTrial = false; // 命令行 --trial：启动后自动试用一次

template <class F>
void Mutate(F&& f) {
    std::lock_guard<std::mutex> lk(g_mu);
    f(g_data);
}

// 设置提示条（调用方已持锁）
void SetAlert(Data& d, theme::Alert kind, std::string text, bool autoHide = false, std::string url = "") {
    d.alert.show = true;
    d.alert.kind = kind;
    d.alert.text = std::move(text);
    d.alert.url = std::move(url);
    d.alert.shownAt = -1;
    d.alert.autoHide = autoHide;
}

bool BeginBusy(const char* text) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_data.busy) return false;
    g_data.busy = true;
    g_data.busyText = text;
    g_data.alert.show = false;
    return true;
}

// 回到登录页（退出登录 / 解绑 / 授权失效后）。从服务端拿来的东西一并清掉：授权没了，它们也不该留在内存里
void BackToLogin(Data& d) {
    d.page = Page::Login;
    d.login = authsys::LoginResult();
    d.online = 0;
    d.catalog.clear();
    d.catalogError.clear();
    d.hasQuote = false;
    d.quote = product::Quote();
    d.quoteItem.clear();
    d.quoteError.clear();
    d.quoting = false;
}

// ---- 后台线程：报价 ----
void StartQuote(const product::Item& item, int qty) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_data.quoting) return;
        g_data.quoting = true;
        g_data.quoteError.clear();
    }
    std::thread([item, qty] {
        product::Quote q;
        const authsys::Result r = product::GetQuote(item, qty, q);  // 成交价由服务端的云函数算
        Mutate([&](Data& d) {
            d.quoting = false;
            if (d.page != Page::Main) return;  // 等结果的时候授权已经失效了
            d.hasQuote = r.ok();
            d.quote = q;
            d.quoteItem = item.name;
            d.quoteError = r.ok() ? "" : r.text();
        });
    }).detach();
}

// ---- 后台线程：登录 / 试用 ----
void StartLogin(std::string card, bool trial) {
    if (!BeginBusy(trial ? "正在申请试用…" : "正在登录…")) return;
    std::thread([card, trial] {
        authsys::LoginResult lr;
        const authsys::Result r = license::SignIn(
            card, trial, lr,
            // 授权失效：在心跳线程里被调用。只改状态，由界面线程呈现
            [](const authsys::Result& lost) {
                Mutate([&](Data& d) {
                    BackToLogin(d);
                    SetAlert(d, theme::Alert::Danger, "授权已失效：" + lost.text() + "，请重新登录");
                });
            },
            [](const authsys::HeartbeatInfo& hb) { Mutate([&](Data& d) { d.online = hb.online; }); });
        if (!r.ok()) {
            Mutate([&](Data& d) {
                d.busy = false;
                std::string text = (trial ? "试用失败：" : "登录失败：") + r.text();
                std::string url;
                if (r.code == authsys::err::VersionTooLow) {
                    text += "，请下载最新版本 " + lr.update.latest_version;
                    url = lr.update.url;
                } else if (r.code == authsys::err::DeviceLimit) {
                    text += "。请先在已登录的设备上点「解绑本机」，再回来登录";
                } else if (r.code == authsys::err::IntegrityFailed) {
                    text += "。这个程序文件和官方发布的不一样";
                } else if (r.code == authsys::err::Network) {
                    text += "。服务端启动了吗？这个程序连的是 " + license::ServerAddress();
                }
                SetAlert(d, theme::Alert::Danger, text, false, url);
            });
            return;
        }

        // 登录成功之后才拿得到的东西：产品目录（后台的远程变量）
        std::vector<product::Item> catalog;
        const authsys::Result rc = product::LoadCatalog(catalog);
        Mutate([&](Data& d) {
            d.busy = false;
            d.login = lr;
            d.page = Page::Main;
            d.online = lr.online;
            d.catalog = catalog;
            d.catalogError = rc.ok() ? "" : rc.text();
            if (!lr.update.latest_version.empty() && lr.update.latest_version != license::kVersion)
                SetAlert(d, theme::Alert::Info, "发现新版本 " + lr.update.latest_version + (lr.update.force ? "（强制更新）" : "") +
                                                    (lr.update.notes.empty() ? "" : "：" + lr.update.notes), false, lr.update.url);
        });
        if (rc.ok() && !catalog.empty()) StartQuote(catalog[0], 10);  // 先算一个，打开就能看到效果
    }).detach();
}

// ---- 后台线程：解绑本机 / 退出登录 ----
enum class Action { Unbind, Logout };
void StartAction(Action a) {
    if (!BeginBusy(a == Action::Unbind ? "正在解绑…" : "正在退出…")) return;
    std::string card;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        card = g_data.login.card_key;
    }
    std::thread([a, card] {
        std::string msg;
        theme::Alert kind = theme::Alert::Success;
        if (a == Action::Unbind) {
            authsys::UnbindInfo info;
            const authsys::Result r = license::Client().unbind(card, &info);
            if (!r.ok()) {
                Mutate([&](Data& d) {
                    d.busy = false;
                    SetAlert(d, theme::Alert::Danger, "解绑失败：" + r.text());
                });
                return;
            }
            msg = "已解绑本机，这张卡可以在别的设备上登录了";
        } else {
            msg = "已退出登录";
        }
        license::SignOut();
        Mutate([&](Data& d) {
            d.busy = false;
            BackToLogin(d);
            SetAlert(d, kind, msg, true);
        });
    }).detach();
}

// ---- 界面（参数 s 是本帧的只读快照）----
using theme::Px;

void WrappedNote(const char* text) {
    ImGui::PushFont(theme::GetFonts().note);
    ImGui::PushStyleColor(ImGuiCol_Text, theme::Colors().textMuted);
    ImGui::PushTextWrapPos(0.0f);
    ImGui::TextUnformatted(text);
    ImGui::PopTextWrapPos();
    ImGui::PopStyleColor();
    ImGui::PopFont();
}

void DrawHeader(const Data& s) {
    const theme::Palette& c = theme::Colors();
    const theme::Fonts& f = theme::GetFonts();
    const float top = ImGui::GetCursorPosY();

    ImGui::PushFont(f.title);
    ImGui::TextUnformatted("报价计算器");
    ImGui::PopFont();
    theme::MutedSmall("AuthSys 网络验证 · 防破解接入示例");

    std::string status;
    ImVec4 dot;
    if (s.page == Page::Main) {
        const long long remain = s.login.expire_at > 0 ? license::Client().remainingSeconds() : -1;
        status = (s.login.is_trial ? "试用中 · 剩余 " : "已授权 · 剩余 ") + FormatRemain(remain);
        dot = c.success;
    } else if (s.busy) {
        status = s.busyText;
        dot = c.warning;
    } else {
        status = "未登录";
        dot = c.textMuted;
    }
    const float w = ImGui::CalcTextSize(status.c_str()).x + Px(16);
    ImGui::SetCursorPos(ImVec2(ImGui::GetWindowWidth() - ImGui::GetStyle().WindowPadding.x - w, top + Px(6)));
    theme::StatusDot(dot, status.c_str());

    theme::VSpace(8);
    theme::Divider();
    theme::VSpace(6);
}

void DrawAlert(const Data& s) {
    if (!s.alert.show) return;
    const double now = ImGui::GetTime();
    if (s.alert.shownAt < 0) Mutate([&](Data& d) { d.alert.shownAt = now; });
    if (s.alert.autoHide && s.alert.shownAt >= 0 && now - s.alert.shownAt > 6.0) {
        Mutate([](Data& d) { d.alert.show = false; });
        return;
    }
    if (theme::AlertBar(s.alert.kind, s.alert.text.c_str())) Mutate([](Data& d) { d.alert.show = false; });
    if (!s.alert.url.empty()) {
        if (theme::SecondaryButton("打开下载地址", Px(120, 0)))
            ShellExecuteW(nullptr, L"open", W(s.alert.url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }
    theme::VSpace(4);
}

// 还没配置服务器（第一次运行示例）：不显示登录框，直接告诉用户怎么把示例跑起来
void DrawSetupPage() {
    const theme::Palette& c = theme::Colors();
    const theme::Fonts& f = theme::GetFonts();
    static const char* kCommand = "node sdk/cpp/example/demo-setup.mjs --base http://127.0.0.1:8080 --user admin --pass <管理员密码>";
    static double copiedAt = -10;

    const float cardW = Px(408);
    ImGui::SetCursorPosY(ImGui::GetCursorPosY() + Px(36));
    ImGui::SetCursorPosX((ImGui::GetWindowWidth() - cardW) * 0.5f);
    theme::BeginCard("setup", cardW, 26, 24);
    {
        ImGui::PushFont(f.title);
        ImGui::TextUnformatted("还差一步：准备演示环境");
        ImGui::PopFont();
        ImGui::PushTextWrapPos(0.0f);
        theme::Muted("这个示例要连到你自己的 AuthSys 服务端才能用。");
        theme::Muted(("现在还不行：" + license::SetupProblem() + "。").c_str());
        theme::VSpace(10);

        ImGui::TextUnformatted("1. 启动服务端");
        WrappedNote("在仓库的 server 目录执行 npm start（第一次要先 npm install、npm run build）。");
        theme::VSpace(8);

        ImGui::TextUnformatted("2. 在仓库根目录执行这条命令");
        WrappedNote("它会在后台建好演示应用、云函数和产品目录（远程变量），生成一张测试卡，并把接入参数放到这个程序旁边。");
        theme::VSpace(4);
        ImGui::PushStyleColor(ImGuiCol_Text, c.brand);
        ImGui::TextUnformatted(kCommand);
        ImGui::PopStyleColor();
        theme::VSpace(4);
        const bool justCopied = ImGui::GetTime() - copiedAt < 2.0;
        if (theme::SecondaryButton(justCopied ? "已复制" : "复制命令", Px(110, 34))) {
            ImGui::SetClipboardText(kCommand);
            copiedAt = ImGui::GetTime();
        }
        theme::VSpace(8);

        ImGui::TextUnformatted("3. 重新打开本程序");
        WrappedNote("用上一步打印出来的测试卡登录。");
        ImGui::PopTextWrapPos();
        theme::VSpace(8);
        theme::Divider();
        theme::VSpace(6);
        WrappedNote("你自己的产品不需要这一步：服务器地址和公钥是写死在代码里的（license.cpp 第 1 步）。示例从文件读，只是为了让你不改代码就能跑起来。");
    }
    theme::EndCard();
}

void DrawLoginPage(const Data& s) {
    if (!license::SetupProblem().empty()) {
        DrawSetupPage();
        return;
    }
    static char card[64] = {0};
    const theme::Palette& c = theme::Colors();
    const theme::Fonts& f = theme::GetFonts();

    static float cardH = 0;  // 卡片垂直居中：用上一帧测得的高度
    const float cardW = Px(360);
    const float avail = ImGui::GetContentRegionAvail().y - Px(40);
    if (cardH > 0 && avail > cardH) ImGui::SetCursorPosY(ImGui::GetCursorPosY() + (avail - cardH) * 0.38f);
    ImGui::SetCursorPosX((ImGui::GetWindowWidth() - cardW) * 0.5f);

    theme::BeginCard("login", cardW, 28, 26);
    {
        ImGui::PushFont(f.title);
        ImGui::TextUnformatted("登录");
        ImGui::PopFont();
        theme::Muted("输入卡密开始使用，或先免费试用");
        theme::VSpace(10);

        theme::MutedSmall("卡密");
        ImGui::SetNextItemWidth(-1);
        if (ImGui::IsWindowAppearing()) ImGui::SetKeyboardFocusHere();
        static bool cardFocused = false;
        ImGui::PushStyleColor(ImGuiCol_Border, cardFocused ? c.brand : c.inputBorder);
        ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, Px(12, 10));
        ImGui::PushFont(f.mono);
        const bool enter = ImGui::InputTextWithHint("##card", "XXXX-XXXX-XXXX-XXXX", card, sizeof(card),
                                                    ImGuiInputTextFlags_CharsUppercase | ImGuiInputTextFlags_EnterReturnsTrue);
        cardFocused = ImGui::IsItemActive();
        ImGui::PopFont();
        ImGui::PopStyleVar();
        ImGui::PopStyleColor();
        theme::VSpace(8);

        std::string key = card;
        while (!key.empty() && key.back() == ' ') key.pop_back();
        ImGui::BeginDisabled(s.busy);
        if (theme::PrimaryButton(s.busy ? s.busyText.c_str() : "登录", ImVec2(-1, Px(40))) || (enter && !s.busy)) {
            if (key.empty()) Mutate([](Data& d) { SetAlert(d, theme::Alert::Warning, "请输入卡密", true); });
            else StartLogin(key, false);
        }
        if (theme::SecondaryButton("免费试用", ImVec2(-1, Px(40)))) StartLogin("", true);
        ImGui::EndDisabled();
        theme::VSpace(6);
        WrappedNote("没登录时，这个程序里没有产品目录，也没有折扣规则——它们都在服务端，登录之后才拿得到。"
                    "所以把「登录成功」的判断改掉也没用：进得来，算不出。");
    }
    theme::EndCard();
    cardH = ImGui::GetItemRectSize().y;

    const std::string foot = "本机机器码 " + authsys::Client::GetHWID().substr(0, 16) + "…";
    ImGui::PushFont(f.note);
    const float footW = ImGui::CalcTextSize(foot.c_str()).x;
    ImGui::SetCursorPos(ImVec2((ImGui::GetWindowWidth() - footW) * 0.5f,
                               ImGui::GetWindowHeight() - ImGui::GetStyle().WindowPadding.y - ImGui::GetTextLineHeight()));
    theme::Muted(foot.c_str());
    ImGui::PopFont();
}

// 「这个程序是怎么防破解的」里的一行：状态点 + 标题，下面一行小字说明
void ProtectRow(const ImVec4& dot, const char* title, const std::string& detail) {
    theme::StatusDot(dot, title);
    ImGui::Indent(Px(16));
    WrappedNote(detail.c_str());
    ImGui::Unindent(Px(16));
}

void DrawMainPage(const Data& s) {
    const theme::Palette& c = theme::Colors();
    const theme::Fonts& f = theme::GetFonts();
    const authsys::LoginResult& lr = s.login;

    // ---- 授权信息：一行就够（顶栏已经显示了剩余时间）----
    theme::MutedSmall(((lr.is_trial ? std::string("试用") : lr.card_type) + "，到期 " + FormatTime(lr.expire_at) + "，当前在线 " + std::to_string(s.online) + " 人").c_str());
    theme::VSpace(4);

    // ---- 报价（演示功能）----
    theme::BeginCard("quote", 0.0f, 20.0f, 14.0f);
    {
        ImGui::TextUnformatted("报价");
        static int sel = 0, qty = 10;
        if (s.catalog.empty()) {
            theme::VSpace(4);
            ImGui::PushStyleColor(ImGuiCol_Text, c.danger);
            ImGui::PushTextWrapPos(0.0f);
            ImGui::TextUnformatted(("没有拿到产品目录：" + (s.catalogError.empty() ? std::string("服务端下发的目录是空的") : s.catalogError)).c_str());
            ImGui::PopTextWrapPos();
            ImGui::PopStyleColor();
            WrappedNote("产品目录是后台「远程变量」里的 catalog；对服务端运行一次 example/demo-setup.mjs 会把它建好。");
        } else {
            if (sel >= static_cast<int>(s.catalog.size())) sel = 0;
            const product::Item& cur = s.catalog[static_cast<size_t>(sel)];
            theme::VSpace(4);
            ImGui::PushStyleColor(ImGuiCol_Border, c.inputBorder);
            ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, Px(10, 8));
            ImGui::SetNextItemWidth(ImGui::GetContentRegionAvail().x - Px(110 + 8));
            if (ImGui::BeginCombo("##item", (cur.name + "    ¥" + product::Yuan(cur.price)).c_str())) {
                for (int i = 0; i < static_cast<int>(s.catalog.size()); ++i) {
                    const product::Item& it = s.catalog[static_cast<size_t>(i)];
                    if (ImGui::Selectable((it.name + "    ¥" + product::Yuan(it.price) + "    " + it.spec).c_str(), i == sel)) sel = i;
                }
                ImGui::EndCombo();
            }
            ImGui::SameLine(0, Px(8));
            ImGui::SetNextItemWidth(Px(110));
            ImGui::InputInt("##qty", &qty, 1, 10);
            if (qty < 1) qty = 1;
            if (qty > 9999) qty = 9999;
            ImGui::PopStyleVar();
            ImGui::PopStyleColor();
            WrappedNote((cur.spec + " · 右边是数量").c_str());
            theme::VSpace(2);

            ImGui::BeginDisabled(s.quoting || s.busy);
            if (theme::PrimaryButton(s.quoting ? "正在计算…" : "计算报价", ImVec2(-1, Px(36)))) StartQuote(cur, qty);
            ImGui::EndDisabled();
            theme::VSpace(4);

            if (!s.quoteError.empty()) {
                ImGui::PushStyleColor(ImGuiCol_Text, c.danger);
                ImGui::PushTextWrapPos(0.0f);
                ImGui::TextUnformatted(("算不出来：" + s.quoteError).c_str());
                ImGui::PopTextWrapPos();
                ImGui::PopStyleColor();
            } else if (s.hasQuote) {
                ImGui::PushFont(f.title);
                ImGui::PushStyleColor(ImGuiCol_Text, c.brand);
                ImGui::TextUnformatted(("成交价  ¥" + product::Yuan(s.quote.total)).c_str());
                ImGui::PopStyleColor();
                ImGui::PopFont();
                char line[256];
                snprintf(line, sizeof(line), "%s × %lld，标价合计 ¥%s，%s", s.quoteItem.c_str(), s.quote.qty,
                         product::Yuan(s.quote.unit * s.quote.qty).c_str(), s.quote.note.c_str());
                theme::Muted(line);
            }
        }
    }
    theme::EndCard();
    theme::VSpace(8);

    // ---- 这个程序是怎么防破解的 ----
    theme::BeginCard("protect", 0.0f, 20.0f, 14.0f);
    {
        ImGui::TextUnformatted("这个程序是怎么防破解的");
        theme::VSpace(2);
        ProtectRow(s.catalog.empty() ? c.danger : c.success, "核心数据不在程序里",
                   s.catalog.empty() ? "产品目录在服务端的远程变量里，这次没拿到"
                                     : "产品目录（" + std::to_string(s.catalog.size()) + " 项）是登录后服务端才发下来的 · product.cpp");
        ProtectRow(s.hasQuote ? c.success : c.textMuted, "核心算法不在程序里", "折扣规则在服务端的云函数里，程序只拿得到结果 · product.cpp");
        const std::string fp = authsys::Client::FileHash();
        ProtectRow(fp.empty() ? c.warning : c.success, "程序被改过就登录不了",
                   fp.empty() ? "没能算出本程序文件的指纹" : "登录时上报了本文件的指纹 " + fp.substr(0, 10) + "…，由后台「防破解」页决定拦不拦");
        ProtectRow(license::GuardEnabled() ? c.success : c.textMuted, "被调试时上报并掉线",
                   license::GuardEnabled() ? "每次心跳检查调试器和内存补丁 · license.cpp 第 5 步" : "调试版里已关闭（否则你自己也调试不了），正式版每次心跳检查");
    }
    theme::EndCard();
    theme::VSpace(6);

    // ---- 底部 ----
    ImGui::BeginDisabled(s.busy);
    const float half = (ImGui::GetContentRegionAvail().x - Px(8)) * 0.5f;
    if (!lr.is_trial) {
        if (theme::SecondaryButton("解绑本机", ImVec2(half, Px(36)))) StartAction(Action::Unbind);
        ImGui::SameLine(0, Px(8));
    }
    if (theme::SecondaryButton("退出登录", ImVec2(lr.is_trial ? -1 : half, Px(36)))) StartAction(Action::Logout);
    ImGui::EndDisabled();
}

}  // namespace

void Init() {
    license::Client();  // 创建 SDK 客户端（正式版里同时记下代码段的初始状态）
}

void Frame() {
    if (!g_startupCard.empty()) {  // 命令行给了卡密：第一帧自动登录
        StartLogin(g_startupCard, false);
        g_startupCard.clear();
    } else if (g_startupTrial) {
        StartLogin("", true);
    }
    g_startupTrial = false;
    Data s;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        s = g_data;  // 本帧快照；之后改状态都走 Mutate()
    }
    ImGuiIO& io = ImGui::GetIO();
    ImGui::SetNextWindowPos(ImVec2(0, 0));
    ImGui::SetNextWindowSize(io.DisplaySize);
    ImGui::Begin("##root", nullptr,
                 ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoMove |
                     ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoBringToFrontOnFocus);
    DrawHeader(s);
    DrawAlert(s);
    if (s.page == Page::Login) DrawLoginPage(s);
    else DrawMainPage(s);
    ImGui::End();
}

bool WantQuit() { return g_quit.load(); }
void RequestQuit() { g_quit = true; }

void SetStartupCard(const std::string& card) { g_startupCard = card; }
void SetStartupTrial() { g_startupTrial = true; }

std::wstring WindowTitle() {
    std::string title = "报价计算器";
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_data.page == Page::Main)
            title += " — " + std::string(g_data.login.is_trial ? "试用" : g_data.login.card_type) + "，剩余 " +
                     FormatRemain(g_data.login.expire_at > 0 ? license::Client().remainingSeconds() : -1);
    }
    return W(title);
}

void Shutdown() {
    license::SignOut();  // 停心跳并通知服务端下线（没登录时直接返回）
}

}  // namespace app

// ====================================================================================================
// 3. 窗口与入口：Win32 + DirectX 11 骨架
// ====================================================================================================

//   - Per-Monitor V2 DPI 感知，字体与 Style 按 DPI 放大
//   - 固定尺寸窗口（480 × 740 逻辑像素），不可改大小 / 最大化；ImGui 主窗口无标题栏撑满宿主窗口
//   - 垂直同步 Present，最小化时不渲染

namespace {

constexpr int kClientW = 480;  // 逻辑像素
constexpr int kClientH = 740;

ID3D11Device* g_dev = nullptr;
ID3D11DeviceContext* g_ctx = nullptr;
IDXGISwapChain* g_swap = nullptr;
ID3D11RenderTargetView* g_rtv = nullptr;

void CreateRenderTarget() {
    ID3D11Texture2D* back = nullptr;
    if (SUCCEEDED(g_swap->GetBuffer(0, IID_PPV_ARGS(&back))) && back) {
        g_dev->CreateRenderTargetView(back, nullptr, &g_rtv);
        back->Release();
    }
}
void CleanupRenderTarget() {
    if (g_rtv) {
        g_rtv->Release();
        g_rtv = nullptr;
    }
}
bool CreateDeviceD3D(HWND hwnd) {
    DXGI_SWAP_CHAIN_DESC sd = {};
    sd.BufferCount = 2;
    sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    sd.BufferDesc.RefreshRate.Numerator = 60;
    sd.BufferDesc.RefreshRate.Denominator = 1;
    sd.Flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    sd.OutputWindow = hwnd;
    sd.SampleDesc.Count = 1;
    sd.Windowed = TRUE;
    sd.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
    D3D_FEATURE_LEVEL level;
    const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_0};
    HRESULT hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, levels, 2, D3D11_SDK_VERSION, &sd, &g_swap,
                                               &g_dev, &level, &g_ctx);
    if (hr == DXGI_ERROR_UNSUPPORTED)  // 没有显卡驱动时退回 WARP 软渲染
        hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, levels, 2, D3D11_SDK_VERSION, &sd, &g_swap, &g_dev,
                                           &level, &g_ctx);
    if (FAILED(hr)) return false;
    CreateRenderTarget();
    return true;
}
void CleanupDeviceD3D() {
    CleanupRenderTarget();
    if (g_swap) { g_swap->Release(); g_swap = nullptr; }
    if (g_ctx) { g_ctx->Release(); g_ctx = nullptr; }
    if (g_dev) { g_dev->Release(); g_dev = nullptr; }
}

}  // namespace

extern IMGUI_IMPL_API LRESULT ImGui_ImplWin32_WndProcHandler(HWND, UINT, WPARAM, LPARAM);

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (ImGui_ImplWin32_WndProcHandler(hwnd, msg, wp, lp)) return 1;
    switch (msg) {
    case WM_SIZE:
        if (g_dev && wp != SIZE_MINIMIZED) {
            CleanupRenderTarget();
            g_swap->ResizeBuffers(0, LOWORD(lp), HIWORD(lp), DXGI_FORMAT_UNKNOWN, 0);
            CreateRenderTarget();
        }
        return 0;
    case WM_DPICHANGED: {  // 拖到另一块 DPI 不同的屏幕：按系统建议的矩形调整窗口（字体不重建，示例从简）
        const RECT* r = reinterpret_cast<const RECT*>(lp);
        SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_SYSCOMMAND:
        if ((wp & 0xfff0) == SC_KEYMENU) return 0;  // 屏蔽 Alt 菜单
        break;
    case WM_CLOSE:
        app::RequestQuit();
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, PWSTR, int) {
    // DPI：Per-Monitor V2，之后 GetDpiForSystem() 给的就是真实 DPI
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    const UINT dpi = GetDpiForSystem();
    const float scale = dpi / 96.0f;

    WNDCLASSEXW wc = {sizeof(wc), CS_CLASSDC, WndProc, 0, 0, hInst, nullptr, LoadCursorW(nullptr, IDC_ARROW), nullptr, nullptr,
                      L"AuthSysDemo", nullptr};
    RegisterClassExW(&wc);
    const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;  // 固定尺寸：不可拉伸 / 最大化
    RECT rc = {0, 0, static_cast<LONG>(kClientW * scale), static_cast<LONG>(kClientH * scale)};
    AdjustWindowRectExForDpi(&rc, style, FALSE, 0, dpi);
    const int w = rc.right - rc.left, h = rc.bottom - rc.top;
    HWND hwnd = CreateWindowW(wc.lpszClassName, L"报价计算器", style, (GetSystemMetrics(SM_CXSCREEN) - w) / 2,
                              (GetSystemMetrics(SM_CYSCREEN) - h) / 2, w, h, nullptr, nullptr, hInst, nullptr);
    if (!CreateDeviceD3D(hwnd)) {
        MessageBoxW(nullptr, L"初始化 DirectX 11 失败", L"报价计算器", MB_ICONERROR);
        return 1;
    }
    ShowWindow(hwnd, SW_SHOWDEFAULT);

    IMGUI_CHECKVERSION();
    ImGui::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.IniFilename = nullptr;  // 不写 imgui.ini
    theme::Init(scale);        // 字体（微软雅黑，完整中文）+ Style，都按 DPI 放大
    ImGui_ImplWin32_Init(hwnd);
    ImGui_ImplDX11_Init(g_dev, g_ctx);
    app::Init();
    {  // 命令行 --card <卡密> / --trial：启动后自动登录 / 自动试用（演示、自动化用；平时双击运行，在界面里操作）
        int argc = 0;
        if (LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc)) {
            for (int i = 1; i < argc; ++i) {
                if (wcscmp(argv[i], L"--trial") == 0) app::SetStartupTrial();
                if (wcscmp(argv[i], L"--card") != 0 || i + 1 >= argc) continue;
                char card[128] = {0};
                WideCharToMultiByte(CP_UTF8, 0, argv[i + 1], -1, card, sizeof(card) - 1, nullptr, nullptr);
                app::SetStartupCard(card);
            }
            LocalFree(argv);
        }
    }

    const ImVec4 bg = theme::Colors().bg;
    const float clear[4] = {bg.x, bg.y, bg.z, 1.0f};
    std::wstring lastTitle;
    while (!app::WantQuit()) {
        MSG msg;
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
            if (msg.message == WM_QUIT) app::RequestQuit();
        }
        if (app::WantQuit()) break;
        if (IsIconic(hwnd)) {
            Sleep(50);
            continue;
        }

        ImGui_ImplDX11_NewFrame();
        ImGui_ImplWin32_NewFrame();
        ImGui::NewFrame();
        app::Frame();
        ImGui::Render();
        g_ctx->OMSetRenderTargets(1, &g_rtv, nullptr);
        g_ctx->ClearRenderTargetView(g_rtv, clear);
        ImGui_ImplDX11_RenderDrawData(ImGui::GetDrawData());
        g_swap->Present(1, 0);  // 垂直同步，省 CPU

        std::wstring title = app::WindowTitle();  // 标题栏也显示授权状态
        if (title != lastTitle) {
            lastTitle = title;
            SetWindowTextW(hwnd, title.c_str());
        }
    }

    app::Shutdown();
    ImGui_ImplDX11_Shutdown();
    ImGui_ImplWin32_Shutdown();
    ImGui::DestroyContext();
    CleanupDeviceD3D();
    DestroyWindow(hwnd);
    UnregisterClassW(wc.lpszClassName, hInst);
    return 0;
}
