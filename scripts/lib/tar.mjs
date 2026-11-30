/**
 * 一个只管「打包」的 tar.gz 写入器，给 scripts/package.mjs 和 scripts/deploy.mjs 用。
 *
 * 为什么不调系统的 tar：
 *   - 打出来的包取决于 PATH 里先找到哪个 tar。Windows 自带的 tar.exe（bsdtar）把文件记成 666、目录记成 777，
 *     root 解包时会照着设权限，服务器上任何本地账号都能改程序文件；在有的 Windows 版本上它遇到这棵目录树还会直接崩溃。
 *   - 这里权限、属主写死：目录 755，文件 644（原来有执行位的、以及 .sh 是 755），属主 root（uid / gid 0）。
 *     在哪台机器上打包，出来的包都一样安全。
 *
 * 格式：ustar 头；路径超过 100 字节时前面加一条 GNU 的长名记录（类型 L，链接目标用 K）。
 * GNU tar、bsdtar 和 deploy/install.ps1 里自带的解包脚本都认这种写法。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BLOCK = 512;

function header({ name, mode, size, mtime, type, linkname = '' }) {
  const h = Buffer.alloc(BLOCK);
  const put = (s, off, len) => {
    Buffer.from(s, 'utf8').copy(h, off, 0, len);
  };
  const oct = (n, off, len) => {
    h.write(n.toString(8).padStart(len - 1, '0') + '\0', off, len, 'ascii');
  };
  put(name, 0, 100);
  oct(mode, 100, 8);
  oct(0, 108, 8); // uid
  oct(0, 116, 8); // gid
  oct(size, 124, 12);
  oct(Math.max(0, Math.floor(mtime)), 136, 12);
  h.fill(0x20, 148, 156); // 校验和字段先按 8 个空格算
  h.write(type, 156, 1, 'ascii');
  put(linkname, 157, 100);
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write('root', 265, 'ascii'); // uname
  h.write('root', 297, 'ascii'); // gname
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

const pad = (n) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK);

/** 名字放不进 100 字节的头字段时，先写一条 GNU 长名记录 */
function longRecord(type, value) {
  const data = Buffer.from(value + '\0', 'utf8');
  return [header({ name: '././@LongLink', mode: 0o644, size: data.length, mtime: 0, type }), data, pad(data.length)];
}

function* walk(baseDir, rel) {
  const abs = path.join(baseDir, rel);
  const st = fs.lstatSync(abs);
  const name = rel.split(path.sep).join('/');
  if (st.isSymbolicLink()) {
    yield { name, st, kind: 'link', target: fs.readlinkSync(abs).split(path.sep).join('/') };
  } else if (st.isDirectory()) {
    yield { name: name + '/', st, kind: 'dir' };
    for (const child of fs.readdirSync(abs).sort()) yield* walk(baseDir, path.join(rel, child));
  } else if (st.isFile()) {
    yield { name, st, kind: 'file', abs };
  }
  // 设备、管道之类的不打进包
}

/**
 * 把 baseDir 下的 relPaths（文件或目录，相对路径）打成 tar.gz 写进 out（可写流）。返回写了多少条。
 * 调用方负责 out 的收尾之外的事；这里会在最后结束 out。
 */
export async function writeTarGz(out, baseDir, relPaths) {
  const gzip = zlib.createGzip({ level: 9 });
  const done = new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    gzip.on('error', reject);
  });
  gzip.pipe(out);
  const write = async (buf) => {
    if (buf.length && !gzip.write(buf)) await new Promise((r) => gzip.once('drain', r));
  };

  let count = 0;
  for (const rel of relPaths) {
    for (const e of walk(baseDir, rel)) {
      const nameBytes = Buffer.byteLength(e.name, 'utf8');
      if (nameBytes > 100) for (const part of longRecord('L', e.name)) await write(part);
      const mtime = e.st.mtimeMs / 1000;
      if (e.kind === 'dir') {
        await write(header({ name: e.name, mode: 0o755, size: 0, mtime, type: '5' }));
      } else if (e.kind === 'link') {
        if (Buffer.byteLength(e.target, 'utf8') > 100) for (const part of longRecord('K', e.target)) await write(part);
        await write(header({ name: e.name, mode: 0o777, size: 0, mtime, type: '2', linkname: e.target }));
      } else {
        // Windows 上看不出执行位：.sh 给上；别的平台照属主的执行位
        const exec = process.platform === 'win32' ? /\.sh$/.test(e.name) : (e.st.mode & 0o100) !== 0;
        const data = fs.readFileSync(e.abs);
        await write(header({ name: e.name, mode: exec ? 0o755 : 0o644, size: data.length, mtime, type: '0' }));
        await write(data);
        await write(pad(data.length));
      }
      count++;
    }
  }
  await write(Buffer.alloc(BLOCK * 2)); // 结尾：两个全零块
  gzip.end();
  await done;
  return count;
}
