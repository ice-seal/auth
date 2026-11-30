#!/usr/bin/env node
/**
 * 把本机的构建产物升级到一台已经部署好 AuthSys 的服务器。一条命令：
 *
 *   node scripts/deploy.mjs root@你的服务器 [--build] [--port 22] [--app /opt/authsys] [--service authsys] [--user authsys]
 *
 * 它做的事：把 server/dist、server/package*.json、server/scripts、admin-web/dist、deploy 打成一个包，
 * 通过一条 ssh 连接传过去并执行 deploy/remote-upgrade.sh（装依赖 → 停服务 → 备份数据目录 → 换文件 → 启动 → 健康检查）。
 *
 * - **密码由 ssh 自己向你要**（或者用你配好的密钥），这个脚本不经手、不保存。整个过程只连一次，所以只问一次。
 * - 升级会改数据库结构，旧版本程序打不开新库。远端脚本会先把数据目录整个备份到 /root 下，回退靠它。
 * - 加 --build 会先在本机重新构建服务端和前端；不加就用现成的 dist（请确认它是最新的）。
 * - 加 --dry-run 只打印要传哪些文件、远端要执行什么，不连接服务器。
 * - 需要本机有 ssh 和 tar（Windows 10 及以上自带，装了 Git 也有）。
 *
 * 首次部署不是这个脚本的事，见 docs/DEPLOY.md。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeTarGz } from './lib/tar.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const opt = (name, def) => {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v ?? def;
};
const build = flag('--build'),
  dryRun = flag('--dry-run');
const port = opt('--port', '22'),
  appDir = opt('--app', '/opt/authsys'),
  service = opt('--service', 'authsys'),
  runUser = opt('--user', 'authsys');
const target = args[0];

function die(msg) {
  console.error(msg);
  process.exit(1);
}
if (!target || target.startsWith('-'))
  die(
    '用法：node scripts/deploy.mjs root@你的服务器 [--build] [--port 22] [--app /opt/authsys] [--service authsys] [--user authsys] [--dry-run]',
  );
for (const [k, v] of [
  ['--app', appDir],
  ['--service', service],
  ['--user', runUser],
  ['--port', port],
]) {
  if (!/^[A-Za-z0-9_./-]+$/.test(v)) die(`${k} 的值里有不该出现的字符：${v}`);
}

if (build) {
  for (const dir of ['server', 'admin-web']) {
    console.log(`\n== 构建 ${dir}`);
    const r = spawnSync('npm', ['run', 'build'], { cwd: path.join(ROOT, dir), stdio: 'inherit', shell: true });
    if (r.status !== 0) die(`${dir} 构建失败`);
  }
}

const FILES = [
  'server/dist',
  'server/package.json',
  'server/package-lock.json',
  'server/scripts',
  'admin-web/dist',
  'deploy',
];
for (const f of ['server/dist/index.js', 'admin-web/dist/index.html', 'deploy/remote-upgrade.sh']) {
  if (!fs.existsSync(path.join(ROOT, f)))
    die(`缺少 ${f}。先构建：加 --build，或手动在 server 和 admin-web 目录执行 npm run build`);
}
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'package.json'), 'utf8')).version;
const distAge = Math.round((Date.now() - fs.statSync(path.join(ROOT, 'server/dist/index.js')).mtimeMs) / 60000);

// 远端：收包 → 解开 → 执行升级脚本。脚本可能是在 Windows 上检出的，先把行尾的 \r 去掉
const REL = '/root/authsys-release';
const remote = [
  'set -e',
  `rm -rf ${REL}`,
  `mkdir -p ${REL}`,
  `tar xzf - -C ${REL} --no-same-owner`,
  `sed -i 's/\\r$//' ${REL}/deploy/remote-upgrade.sh`,
  `APP_DIR=${appDir} SERVICE=${service} RUN_USER=${runUser} bash ${REL}/deploy/remote-upgrade.sh`,
].join('; ');

console.log(`\n要部署的版本：${version}（server/dist 是 ${distAge} 分钟前构建的）`);
console.log(`目标：${target}（ssh 端口 ${port}），应用目录 ${appDir}，服务 ${service}`);
if (dryRun) {
  console.log(`\n[dry-run] 打包这些路径：${FILES.join('  ')}`);
  console.log(`[dry-run] 远端执行：${remote}`);
  process.exit(0);
}
console.log('接下来 ssh 会向你要密码（用密钥的话不会问）。升级期间服务会停几秒到几十秒。\n');

// 在仓库根目录用相对路径打包，直接写进 ssh 的标准输入：不落临时文件，只建一条连接。
// 用自带的写入器（scripts/lib/tar.mjs）而不是系统的 tar：包里的权限、属主固定，Windows 自带的 tar 打出来的是 666 / 777
const ssh = spawn('ssh', ['-p', port, '-o', 'ServerAliveInterval=15', target, remote], {
  stdio: ['pipe', 'inherit', 'inherit'],
});
let tarFailed = false;
ssh.on('error', (e) => die(`启动 ssh 失败：${e.message}（本机装了 OpenSSH 客户端吗？）`));
writeTarGz(ssh.stdin, ROOT, FILES).catch((e) => {
  // ssh 先退出时（连不上、密码不对）这里会收到管道已关闭，真正的原因在 ssh 自己的输出里
  tarFailed = true;
  if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_DESTROYED') console.error(`打包失败：${e.message}`);
  ssh.kill();
});
ssh.on('exit', (code) => {
  if (code === 0 && !tarFailed) {
    console.log(
      `\n部署完成。可以用 curl http://<服务器地址>/healthz 再确认一次，或打开后台「系统设置」页看版本号是不是 ${version}。`,
    );
    process.exit(0);
  }
  console.error(`\n部署没有成功（ssh 退出码 ${code}）。远端脚本的输出在上面，里面写了线上现在是什么状态、怎么恢复。`);
  process.exit(code || 1);
});
