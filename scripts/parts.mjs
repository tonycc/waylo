// 把这个系统要用的 Codex 和 Git 放进安装包。下载的文件都核对过校验值，所以在一种电脑上也能做另一种的安装包
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const root = join(import.meta.dirname, '..'), cache = process.env.WAYLO_CACHE ?? join(homedir(), '.cache', 'waylo-parts');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** 下载并解压，返回文件夹。hash 形如 sha512-… 或十六进制的 sha256 */
async function fetchTar(url, hash, strip) {
  const dir = join(cache, createHash('sha256').update(url + hash).digest('hex').slice(0, 16)); if (existsSync(dir)) return dir;
  const r = await fetch(url); if (!r.ok) throw new Error(`下载失败：${url} ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer()), [algo, want] = hash.includes('-') ? [hash.slice(0, hash.indexOf('-')), hash.slice(hash.indexOf('-') + 1)] : ['sha256', hash];
  if (createHash(algo).update(data).digest(hash.includes('-') ? 'base64' : 'hex') !== want) throw new Error(`校验没有通过：${url}`);
  const temp = `${dir}.${process.pid}`, file = join(temp, basename(new URL(url).pathname)); mkdirSync(join(temp, 'x'), { recursive: true }); writeFileSync(file, data);
  // Windows 上指明用系统自带的 tar，Git 带的那个会把 C: 当成远程地址
  execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xzf', file, '-C', join(temp, 'x'), `--strip-components=${strip}`]);
  rmSync(file); renameSync(join(temp, 'x'), dir); rmSync(temp, { recursive: true }); return dir;
}

export async function addParts({ electronPlatformName: os, arch, appOutDir, packager }) {
  const cpu = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'][arch], res = os === 'darwin' ? join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : join(appOutDir, 'resources');
  const into = join(res, 'app.asar.unpacked', 'node_modules'), put = (from, to) => { rmSync(to, { recursive: true, force: true }); cpSync(from, to, { recursive: true, verbatimSymlinks: true }); };
  const name = `@openai/codex-${os}-${cpu}`, lock = json(join(root, 'package-lock.json')).packages[`node_modules/${name}`]; if (!lock) throw new Error(`Codex 没有 ${os} ${cpu} 的版本`);
  const git = createRequire(join(root, 'package.json'))('dugite/script/embedded-git.json')[`${os}-${cpu}`]; if (!git) throw new Error(`没有 ${os} ${cpu} 的 Git`);
  const [codex, tree] = await Promise.all([fetchTar(lock.resolved, lock.integrity, 1), fetchTar(git.url, git.checksum, 0)]);
  put(codex, join(into, ...name.split('/'))); put(tree, join(into, 'dugite', 'git'));
}
