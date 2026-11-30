// 「你的产品」这一层：一个报价计算器。功能本身不重要，重要的是它的两样核心东西都不在程序里：
//   产品目录（核心数据）  在后台的远程变量里，登录后服务端才发下来
//   折扣规则（核心算法）  在服务端的云函数里，客户端只拿得到结果
// 实现见 product.cpp。
#pragma once

#include <string>
#include <vector>

#include "authsys.h"

namespace product {

struct Item {
    std::string name;     // 产品名
    std::string spec;     // 规格说明
    long long price = 0;  // 标价（分）
};

struct Quote {
    long long qty = 0;
    long long unit = 0;   // 标价（分）
    long long total = 0;  // 成交价（分）
    double rate = 1.0;    // 折扣（0.9 = 九折）
    std::string note;     // 折扣说明
};

// 核心数据：向服务端取产品目录。必须已登录。
authsys::Result LoadCatalog(std::vector<Item>& out);

// 核心算法：算成交价。必须已登录。
authsys::Result GetQuote(const Item& item, int qty, Quote& out);

// 金额显示：12345 分 → "123.45"
std::string Yuan(long long cents);

}  // namespace product
