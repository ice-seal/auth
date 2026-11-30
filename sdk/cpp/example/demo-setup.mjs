#!/usr/bin/env node
/**
 * 一条命令把示例程序需要的东西在服务端准备好（不依赖任何第三方库）：
 *
 *   node sdk/cpp/example/demo-setup.mjs --base http://127.0.0.1:8080 --user admin
 *
 * 它做的事情，就是接入一个真实产品时你要在后台手动做的那几步：
 *   1. 建应用 demo（已有就跳过），开启试用
 *   2. 建云函数 quote —— 折扣规则，「核心算法」，只存在服务端
 *   3. 建远程变量 catalog —— 产品目录，「核心数据」，内容是下面的 CATALOG，登录后才下发
 *   4. 生成一张测试卡
 *   5. 把服务器地址、应用 ID、签名公钥写到 exe 旁边的 authsys-demo.json，示例启动时读到它就改连这台服务端
 *      （默认目录 sdk/cpp/build/bin/Release，可用 --out 指定；加 --no-config 不写这个文件）
 *
 * 密码：不给 --pass 时在终端里问，输入不回显；也可以放在环境变量 AUTHSYS_ADMIN_PASS 里。云函数需要 super_admin 账号。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const base = opt('--base', 'http://127.0.0.1:8080').replace(/\/+$/, '');
const user = opt('--user', 'admin');
let pass = opt('--pass', process.env.AUTHSYS_ADMIN_PASS ?? '');
const writeConfig = !args.includes('--no-config');
const outDir = path.resolve(opt('--out', path.join(here, '..', 'build', 'bin', 'Release')));
const APP = 'demo';

// 没给密码就在终端里问，输入不回显（不会留在命令历史和屏幕上）
function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(buf);
        }
        if (c === '\u0003') { stdin.setRawMode(false); process.stdout.write('\n'); process.exit(130); }   // Ctrl+C
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}
if (!pass) {
  if (!process.stdin.isTTY) { console.error('需要管理员密码：在终端里直接运行（会提示输入），或用 --pass <密码> / 环境变量 AUTHSYS_ADMIN_PASS'); process.exit(1); }
  pass = await askHidden(`${base} 的管理员「${user}」的密码（输入不显示）：`);
  if (!pass) { console.error('没有输入密码'); process.exit(1); }
}

let token = '';
async function api(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({ code: -1, msg: `HTTP ${res.status}` }));
  if (j.code !== 0) throw new Error(`${method} ${p} → ${j.msg}`);
  return j.data;
}

// 示例的「核心数据」：产品目录。它只写进后台的远程变量，程序登录后才拿得到，不随程序发布。price 的单位是分。
const CATALOG = {
  items: [
    { name: '标准版授权', spec: '单机 1 年', price: 19900 },
    { name: '专业版授权', spec: '单机 1 年，含全部插件', price: 49900 },
    { name: '企业版授权', spec: '10 台设备 1 年，含技术支持', price: 299900 },
    { name: '加急技术服务', spec: '按次计费', price: 30000 },
  ],
};

// 示例的「核心算法」：折扣规则。这段代码只存在服务端：客户端发来标价和数量，拿回成交价；规则本身用户永远看不到，改规则也不用发版。
// （这是个计算器所以相信客户端发来的标价；真要下单收钱，价格也应该只放在服务端。）
const QUOTE_FN = `function main(params, ctx) {
  var unit = Math.max(0, Math.floor(Number(params.unit) || 0));          // 标价（分）
  var qty = Math.max(1, Math.min(9999, Math.floor(Number(params.qty) || 1)));
  var rate = 1, note = '不满 5 件，无折扣';
  if (qty >= 100) { rate = 0.8; note = '满 100 件 8 折'; }
  else if (qty >= 20) { rate = 0.9; note = '满 20 件 9 折'; }
  else if (qty >= 5) { rate = 0.95; note = '满 5 件 95 折'; }
  if (ctx.is_trial) { rate = 1; note = '试用期间不参与折扣'; }       // 服务端知道这是不是试用，客户端改不了
  return { qty: qty, rate: rate, total: Math.round(unit * qty * rate), note: note };
}`;

try {
  token = (await api('POST', '/admin/api/login', { username: user, password: pass })).token;
  const pub = (await (await fetch(base + '/api/v1/public-key')).json()).sign_pub;
  const info = await api('GET', '/admin/api/server-info');

  // 1. 应用（开启试用：示例登录页的「免费试用」按钮不用卡密就能看到全部效果）
  let apps = await api('GET', '/admin/api/apps');
  if (!apps.some((a) => a.app_id === APP)) {
    await api('POST', '/admin/api/apps', { app_id: APP, name: '演示应用' });
    console.log(`✔ 已创建应用 ${APP}`);
    apps = await api('GET', '/admin/api/apps');
  } else console.log(`✔ 应用 ${APP} 已存在`);
  const app = apps.find((a) => a.app_id === APP);
  if (!app.trial_enabled) {
    await api('PUT', `/admin/api/apps/${APP}`, { ...app, trial_enabled: true, trial_seconds: app.trial_seconds || 86400 });
    console.log('✔ 已开启试用（每台机器免费试用一次）');
  }

  // 2. 云函数（核心算法）
  const fns = await api('GET', `/admin/api/apps/${APP}/functions`);
  const old = fns.find((f) => f.name === 'quote');
  const fnBody = { name: 'quote', code: QUOTE_FN, enabled: true, timeout_ms: 1000, remark: '示例：折扣规则（核心算法只在服务端）' };
  if (old) await api('PUT', `/admin/api/apps/${APP}/functions/${old.id}`, fnBody);
  else await api('POST', `/admin/api/apps/${APP}/functions`, fnBody);
  console.log(`✔ 云函数 quote 已${old ? '更新' : '创建'}`);

  // 3. 远程变量（核心数据）：和在后台「远程变量」页新建一个 catalog、把 JSON 粘进去是同一件事
  // trial_visible: true 只是为了让示例的「免费试用」也能看到目录。正式产品的核心数据不要对试用开放（试用不要卡密，等于公开）
  await api('PUT', `/admin/api/apps/${APP}/vars`, { key: 'catalog', value: JSON.stringify(CATALOG), remark: '示例：产品目录（核心数据登录后才下发）', trial_visible: true });
  console.log(`✔ 远程变量 catalog 已写入（${CATALOG.items.length} 项产品）`);

  // 4. 测试卡
  const types = await api('GET', `/admin/api/card-types?app_id=${APP}`);
  const type = types.find((t) => t.enabled && t.name === '月卡') ?? types.find((t) => t.enabled);
  const card = (await api('POST', '/admin/api/cards/generate', { app_id: APP, card_type_id: type.id, count: 1, note: '示例程序测试卡' })).keys[0];

  // 5. 接入参数
  const u = new URL(base);
  const https = u.protocol === 'https:';
  const cfg = { host: u.hostname, port: Number(u.port) || (https ? 443 : 80), https, app_id: APP, sign_pub: pub, sign_pub_backup: info.sign_pub_next ?? '' };
  if (writeConfig) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'authsys-demo.json'), JSON.stringify(cfg, null, 2) + '\n');
    console.log(`✔ 接入参数已写入：${path.join(outDir, 'authsys-demo.json')}`);
  } else {
    console.log(`✔ 这台服务器的接入参数（应与 license.cpp 第 1 步里写的一致）：${JSON.stringify(cfg)}`);
  }

  console.log(`\n测试卡（${type.name}）：${card}`);
  console.log(`现在运行 authsys_demo.exe，输入上面的卡密登录，或者点「免费试用」；也可以直接：authsys_demo.exe --card ${card}`);
  console.log('想看「程序被改过就登录不了」：后台「防破解」页登记这个 exe 的指纹，把模式切到「拒绝登录」，再随便改 exe 一个字节试试。');
} catch (e) {
  console.error('失败：' + e.message);
  process.exit(1);
}
