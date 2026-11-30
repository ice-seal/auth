#!/usr/bin/env node
/**
 * 打一个发布包，给一键安装脚本用。
 *
 *   node scripts/package.mjs --base-url https://你的下载地址/authsys
 *
 * 产物在 release/ 下：
 *   authsys-<版本>.tar.gz          发布包：构建好的服务端（带运行依赖 node_modules）、后台前端、部署脚本。Linux 和 Windows 通用
 *   authsys-latest.tar.gz          同一个包，安装脚本默认下载这个
 *   *.sha256                       校验值，安装脚本下载后会核对
 *   install.sh / install.ps1       一键安装脚本，--base-url 已经写进去了
 *
 * 把 release/ 里的这些文件原样放到 --base-url 指向的地方（公开的 GitHub Releases、对象存储、自己的网站都行），部署者就可以：
 *   Linux：  curl -fsSL <base-url>/install.sh | bash
 *   Windows：irm <base-url>/install.ps1 -OutFile $env:TEMP\authsys-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\authsys-install.ps1
 *            （管理员 PowerShell。install.ps1 要存成文件再执行，不能接 | iex：它带 BOM，出错时用 exit 返回）
 *
 * 不给 --base-url 也能打包，但安装脚本就只能配合 --package 本地文件使用。
 * 服务端编译到临时目录，不会在检出目录里留下 server/dist。
 * 运行依赖用 npm ci --omit=dev 装进包里，需要本机能访问 npm 源；依赖都是纯 JS，所以一个包各平台通用。
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeTarGz } from './lib/tar.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const baseUrl = (opt('--base-url', '') || '').replace(/\/+$/, '');
const outDir = path.resolve(ROOT, opt('--out', 'release'));

function die(msg) {
  console.error(`✘ ${msg}`);
  process.exit(1);
}
function sh(cmd, cmdArgs, cwd) {
  console.log(`$ ${cmd} ${cmdArgs.join(' ')}   (${path.relative(ROOT, cwd) || '.'})`);
  const r = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) die(`${cmd} ${cmdArgs.join(' ')} 失败`);
}
if (baseUrl && !/^https?:\/\/[^\s'"`$]+$/.test(baseUrl)) die(`--base-url 不像一个地址：${baseUrl}`);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/package.json'), 'utf8')).version;
const stageRoot = path.join(outDir, 'stage');
const stage = path.join(stageRoot, 'authsys');
fs.rmSync(stageRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'server'), { recursive: true });

console.log(`\n== 打包 AuthSys ${version}`);

// 1 服务端：编译到发布目录
sh('npx', ['tsc', '-p', 'tsconfig.json', '--outDir', path.join(stage, 'server', 'dist')], path.join(ROOT, 'server'));
for (const f of ['package.json', 'package-lock.json', '.env.example'])
  fs.copyFileSync(path.join(ROOT, 'server', f), path.join(stage, 'server', f));
fs.cpSync(path.join(ROOT, 'server', 'scripts'), path.join(stage, 'server', 'scripts'), { recursive: true });
sh('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'], path.join(stage, 'server'));

// 2 后台前端
sh('npm', ['run', 'build'], path.join(ROOT, 'admin-web'));
fs.cpSync(path.join(ROOT, 'admin-web', 'dist'), path.join(stage, 'admin-web', 'dist'), { recursive: true });

// 3 部署脚本与文档
fs.cpSync(path.join(ROOT, 'deploy'), path.join(stage, 'deploy'), { recursive: true });
fs.mkdirSync(path.join(stage, 'docs'), { recursive: true });
for (const f of ['DEPLOY.md', 'PROTOCOL.md', 'ADMIN-API.md'])
  fs.copyFileSync(path.join(ROOT, 'docs', f), path.join(stage, 'docs', f));
fs.writeFileSync(path.join(stage, 'VERSION'), version + '\n');

// 4 打成 tar.gz。用自带的写入器（scripts/lib/tar.mjs）而不是系统的 tar：包里的权限、属主固定，不取决于在哪台机器、用哪个 tar 打的
fs.mkdirSync(outDir, { recursive: true });
const pkgName = `authsys-${version}.tar.gz`;
const pkgPath = path.join(outDir, pkgName);
fs.rmSync(pkgPath, { force: true });
console.log(`打包 ${path.relative(ROOT, pkgPath)}`);
const entries = await writeTarGz(fs.createWriteStream(pkgPath), stageRoot, ['authsys']);
console.log(`  ${entries} 个文件和目录`);
fs.copyFileSync(pkgPath, path.join(outDir, 'authsys-latest.tar.gz'));

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sum = sha256(pkgPath);
fs.writeFileSync(`${pkgPath}.sha256`, `${sum}  ${pkgName}\n`);
fs.writeFileSync(path.join(outDir, 'authsys-latest.tar.gz.sha256'), `${sum}  authsys-latest.tar.gz\n`);

// 5 安装脚本：把下载地址写进去
for (const f of ['install.sh', 'install.ps1']) {
  let text = fs.readFileSync(path.join(ROOT, 'deploy', f), 'utf8');
  if (baseUrl) text = text.replace(/__AUTHSYS_BASE_URL__/g, baseUrl);
  // install.sh 必须是 LF；install.ps1 用 CRLF + BOM，Windows PowerShell 5.1 才能正确读中文
  if (f.endsWith('.ps1'))
    text = '﻿' + (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r?\n/g, '\r\n'); // 源文件本身带 BOM，先去掉再加：两个 BOM 的脚本 PowerShell 5.1 解析不了
  else text = text.replace(/\r\n/g, '\n');
  fs.writeFileSync(path.join(outDir, f), text);
}

fs.rmSync(stageRoot, { recursive: true, force: true });
const mb = (fs.statSync(pkgPath).size / 1024 / 1024).toFixed(1);
console.log(`\n✔ ${path.relative(ROOT, pkgPath)}（${mb} MB，sha256 ${sum.slice(0, 16)}…）`);
console.log(
  `  以及 authsys-latest.tar.gz、两个 .sha256、install.sh、install.ps1，都在 ${path.relative(ROOT, outDir)}/`,
);
if (baseUrl) {
  console.log(`\n把这些文件上传到 ${baseUrl}/ 之后，部署者执行：`);
  console.log(`  Linux（root）：        curl -fsSL ${baseUrl}/install.sh | bash`);
  // install.ps1 要存成文件再执行（带 BOM、出错时用 exit 返回），不能接 | iex。和 docs/DEPLOY.md 写的是同一条命令
  console.log(
    `  Windows（管理员 PowerShell）：irm ${baseUrl}/install.ps1 -OutFile $env:TEMP\\authsys-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\\authsys-install.ps1`,
  );
} else {
  console.log('\n没有给 --base-url：安装脚本里没有下载地址，只能和发布包放在一起用：');
  console.log(`  Linux：   bash install.sh --package ${pkgName}`);
  console.log(`  Windows： powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Package .\\${pkgName}`);
}
