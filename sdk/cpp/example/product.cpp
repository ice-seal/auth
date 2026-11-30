// ============================================================================
//  第 6 步：让程序离开服务器就缺东西
// ============================================================================
//
// license.cpp 的五步只回答「用户有没有授权」。如果程序拿到答案之后是
//
//     if (登录成功) { 全部功能都在本地，直接运行 }
//
// 那破解者根本不用理会前面的加密、签名、心跳——找到这个 if，改一条跳转指令，结束。
// 这是网络验证被破解最常见的方式，也是最便宜的方式。
//
// 防住它的办法不是把 if 藏得更深，而是**让这个 if 不存在**：程序要干活，就得用到某样只有服务端
// 才给得出的东西。没登录的程序不是「被拦住了」，而是手里真的没有这样东西。下面两个函数各演示一种：
//
//   LoadCatalog  核心数据放在后台的「远程变量」里，登录成功后服务端才发下来
//   GetQuote     核心算法放在后台的「云函数」里，客户端发参数、收结果，代码永远不在用户机器上
//
// 两样都只需要在后台填，不用往程序里打包任何东西；以后要改，在后台改完立刻生效，不用重新发版。
//
// 两种的区别：远程变量发下来之后内容就在内存里了，有一张真卡的人能把它抓出来；云函数的代码始终在服务端，
// 抓不走。所以最值钱的那部分逻辑放云函数，程序要反复用的数据放远程变量。
//
#include "product.h"

#include <cstdio>
#include <map>

#include "license.h"

namespace product {

// ----------------------------------------------------------------------------
// 核心数据：远程变量
// ----------------------------------------------------------------------------
// 后台「远程变量」里有一个叫 catalog 的变量，值是一段 JSON（示例里是 demo-setup.mjs 填进去的）。
// 程序里没有这份目录的任何副本：getVars 只有登录成功的会话调得通，没登录返回 1015。
//
// 变量走的是和登录同一条加密通道，抓包看不到内容。授权失效时（掉线回调里）把它从内存里清掉——见 ui/app.cpp 的 BackToLogin。
authsys::Result LoadCatalog(std::vector<Item>& out) {
    out.clear();
    std::map<std::string, std::string> vars;
    authsys::Result r = license::Client().getVars({"catalog"}, vars);
    if (!r.ok()) return r;  // 没登录 1015；卡被封、到期等同心跳的错误码
    const auto it = vars.find("catalog");
    if (it == vars.end()) return authsys::Result(authsys::err::BadResponse, "后台还没有配置远程变量 catalog");

    authsys::Json j;
    if (!authsys::Json::parse(it->second, j) || !j["items"].isArray())
        return authsys::Result(authsys::err::BadResponse, "远程变量 catalog 的内容不是预期的格式");
    for (size_t i = 0; i < j["items"].size(); ++i) {
        const authsys::Json& item = j["items"].at(i);
        Item one;
        one.name = item["name"].asString();
        one.spec = item["spec"].asString();
        one.price = item["price"].asInt();
        out.push_back(one);
    }
    return authsys::Result();
}

// ----------------------------------------------------------------------------
// 核心算法：云函数
// ----------------------------------------------------------------------------
// 折扣规则写在后台「云函数」里，名字叫 quote（脚本见 example/demo-setup.mjs，十来行 JS）。
// 客户端这边只有一次调用：把标价和数量发过去，拿回成交价。规则怎么写的、以后怎么改，程序里一个字都没有——
// 破解者把这个程序翻个底朝天，也找不到折扣是怎么算的。
//
// 云函数同样要求已登录，并且和心跳走的是同一条加密通道：录下一次结果重放给别的会话是解不开的。
authsys::Result GetQuote(const Item& item, int qty, Quote& out) {
    char params[128];
    snprintf(params, sizeof(params), "{\"unit\":%lld,\"qty\":%d}", item.price, qty);

    std::string result;
    authsys::Result r = license::Client().callFunction("quote", params, result);
    if (!r.ok()) return r;  // 没登录 1015；函数不存在 1024；脚本出错 1025

    authsys::Json j;
    if (!authsys::Json::parse(result, j) || !j.isObject()) return authsys::Result(authsys::err::BadResponse, "报价结果的格式不对");
    out.qty = j["qty"].asInt();
    out.unit = item.price;
    out.total = j["total"].asInt();
    out.rate = j["rate"].asDouble(1.0);
    out.note = j["note"].asString();
    return authsys::Result();
}

std::string Yuan(long long cents) {
    char buf[48];
    snprintf(buf, sizeof(buf), "%lld.%02lld", cents / 100, cents % 100);
    return buf;
}

}  // namespace product
