/**
 * 控制 Windows 上运行的服务端：node ctl.mjs stop | restart | status
 * 通过命名管道连到 service.mjs。需要管理员权限（要读数据目录里的 control.token）。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeName, dataDirOf } from './common.mjs';

const cmd = process.argv[2];
if (!['stop', 'restart', 'status'].includes(cmd)) {
  console.error('用法：node ctl.mjs stop | restart | status');
  process.exit(2);
}
const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server');
let token;
try {
  token = fs.readFileSync(path.join(dataDirOf(serverDir), 'control.token'), 'utf8').trim();
} catch (e) {
  if (e.code === 'ENOENT') {
    console.log('服务没有在运行');
    process.exit(cmd === 'stop' ? 0 : 3);
  }
  console.error(`读不到 control.token（${e.code}）：请用管理员身份运行`);
  process.exit(1);
}

const sock = net.connect(pipeName(serverDir));
let out = '';
sock.setEncoding('utf8');
sock.on('connect', () => sock.write(`${token} ${cmd}\n`));
sock.on('data', (d) => {
  out += d;
});
sock.on('error', () => {
  console.log('服务没有在运行');
  process.exit(cmd === 'stop' ? 0 : 3);
});
sock.on('end', async () => {
  const line = out.trim();
  console.log(line.replace(/^(OK|ERR) /, ''));
  if (!line.startsWith('OK')) process.exit(1);
  if (cmd !== 'stop') process.exit(0);
  // 等启动器退出（它退出时删掉 control.token），最多 20 秒
  const tp = path.join(dataDirOf(serverDir), 'control.token');
  for (let i = 0; i < 40 && fs.existsSync(tp); i++) await new Promise((r) => setTimeout(r, 500));
  console.log(fs.existsSync(tp) ? '20 秒内没有停下来，请查看 data\\logs\\server.log' : '已停止');
  process.exit(0);
});
