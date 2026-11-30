// 「授权」这一层。示例里所有和 AuthSys SDK 打交道的代码都在 license.cpp 一个文件里——
// 想知道怎么接入，读那一个文件就够了（200 行左右，从上往下读）。
#pragma once

#include <functional>
#include <string>

#include "authsys.h"

namespace license {

// 全局唯一的 SDK 客户端。第一次用到时按接入参数创建。
authsys::Client& Client();

// 登录（trial = true 时是免费试用，card 留空）。成功后：
//   - 启动心跳线程：授权失效（到期、被封、被踢、断网太久……）时在心跳线程里调用 onLost，只调一次；
//   - 每次心跳成功调用 onTick（顺带把在线人数等信息带出来）；
//   - 正式版里每次心跳顺手做一次环境检测，发现调试器 / 代码被改就上报并掉线（调试版不做）。
authsys::Result SignIn(const std::string& card, bool trial, authsys::LoginResult& out,
                       std::function<void(const authsys::Result&)> onLost, std::function<void(const authsys::HeartbeatInfo&)> onTick);

// 退出登录：停心跳、通知服务端下线。没登录时调用也没关系。
void SignOut();

// 接入参数配好了没有。配好了返回空串；没配好（第一次运行示例、还没执行 demo-setup.mjs）返回一句原因，
// 界面据此显示「怎么把示例跑起来」而不是让用户去撞一个看不懂的报错。你的产品里参数是写死的，不需要这个。
std::string SetupProblem();
// 这个程序连的服务器地址，如 http://127.0.0.1:8080（报错时告诉用户连的是哪）
std::string ServerAddress();

// 环境检测有没有启用（界面上显示用）。调试版恒为 false。
bool GuardEnabled();

// exe 所在目录（末尾带反斜杠）。可选的 authsys-demo.json 放在这里。
std::wstring ExeDir();

// 本程序的版本号（登录时上报；后台的「最低可用版本」拿它来比）
extern const char* const kVersion;

}  // namespace license
