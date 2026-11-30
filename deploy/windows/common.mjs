// service.mjs 和 ctl.mjs 共用：控制管道名、数据目录
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 每个安装目录一个管道名，同一台机器装两份也不冲突 */
export function pipeName(serverDir) {
  const h = crypto.createHash('sha256').update(path.resolve(serverDir).toLowerCase()).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\authsys-${h}`;
}

/** 与服务端相同的规则：环境变量 DATA_DIR > server/.env 里的 DATA_DIR > ./data */
export function dataDirOf(serverDir) {
  let v = process.env.DATA_DIR || '';
  if (!v) {
    try {
      for (const raw of fs.readFileSync(path.join(serverDir, '.env'), 'utf8').split(/\r?\n/)) {
        const m = /^\s*DATA_DIR\s*=\s*(.*?)\s*$/.exec(raw);
        if (m) v = m[1].replace(/^(['"])(.*)\1$/, '$2');
      }
    } catch {
      /* 没有 .env */
    }
  }
  return path.resolve(serverDir, v || './data');
}
