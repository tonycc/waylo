import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { resolveGitBinary, resolveGitExecPath } from 'dugite';
import { loadShellPath } from './env.ts';
import { run, which } from './proc.ts';

/**
 * 电脑上没有开发工具时，Waylo 自己备一份，只给 Waylo 和它启动的 AI 用，
 * 放在 Waylo 的数据文件夹里，不改系统设置。电脑上已经有的，总是用用户自己的。
 */
const win = process.platform === 'win32', mac = process.platform === 'darwin';
const paths = () => (process.env.PATH ?? '').split(delimiter).filter(Boolean);
/** 放在最后，不抢在用户自己的前面 */
const last = (dir: string) => { if (!paths().includes(dir)) process.env.PATH = [...paths(), dir].join(delimiter); };

let home = '';
const nodeDir = () => join(home, 'node'), nodeBin = () => (win ? nodeDir() : join(nodeDir(), 'bin'));
const extraDir = () => join(home, 'extra'), extraBin = () => (win ? extraDir() : join(extraDir(), 'bin'));

/** 启动时找齐命令的位置 */
export const toolsFound = () => found;
let found = Promise.resolve();
export function findTools(dir: string): Promise<void> { home = dir; found = look().catch((e) => console.error('[工具]', e)); return found; }
async function look(): Promise<void> {
  await loadShellPath();
  last(join(homedir(), '.local', 'bin')); // Claude Code 安装程序放在这里，新装的还不在 PATH 里
  for (const d of [nodeBin(), extraBin()]) if (existsSync(d)) last(d);
  if (!win && !(await hasGit())) lendGit(join(home, 'git'));
}

/** 没装开发工具的 Mac 上也有 /usr/bin/git，但一运行就会弹窗要求安装，不能算有 */
async function hasGit(): Promise<boolean> {
  const git = await which('git'); if (!git) return false;
  if (!mac || git !== '/usr/bin/git') return true;
  return new Promise((done) => execFile('/usr/bin/xcode-select', ['-p'], (e) => done(!e)));
}
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** 把 Waylo 自带的 Git 借给 AI 和用户项目里的命令用 */
export function lendGit(dir: string): void {
  const bin = resolveGitBinary(), share = join(dirname(dirname(bin)), 'share', 'git-core', 'templates');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nexport GIT_EXEC_PATH=${quote(resolveGitExecPath())} GIT_TEMPLATE_DIR=${quote(share)}\nexec ${quote(bin)} "$@"\n`, { mode: 0o755 });
  process.env.PATH = [dir, ...paths().filter((p) => p !== dir)].join(delimiter);
}

interface Release { version: string; lts: string | false; files: string[] }
export const NODE_SITE = 'https://nodejs.org/dist';
/** 这台电脑要用的文件：官方列表里的名字，和下载时的名字 */
export function nodeFile(platform = process.platform, arch = process.arch): { listed: string; tail: string } {
  if (platform === 'win32') return { listed: `win-${arch}-zip`, tail: `win-${arch}.zip` };
  return platform === 'darwin' ? { listed: `osx-${arch}-tar`, tail: `darwin-${arch}.tar.gz` } : { listed: `linux-${arch}`, tail: `linux-${arch}.tar.gz` };
}
type Fetch = (url: string, o: { signal?: AbortSignal }) => Promise<Response>;
/** Electron 的网络请求会用系统里设置的代理，Node 的不会；先用前者，连不上再用后者 */
let viaSystem: Fetch | undefined;
export function useNetwork(f: Fetch): void { viaSystem = f; }
const ask: Fetch = async (url, o) => { try { if (viaSystem) return await viaSystem(url, o); } catch (e) { o.signal?.throwIfAborted(); console.error('[工具]', url, e); } return fetch(url, o); };
const get = async (url: string, signal?: AbortSignal) => { const r = await ask(url, { signal }); if (!r.ok || !r.body) throw new Error(`${url} ${r.status}`); return r; };

/** 从 Node.js 官网下载长期支持版，核对过再用 */
async function installNode(signal?: AbortSignal): Promise<void> {
  const { listed, tail } = nodeFile(), all = await (await get(`${NODE_SITE}/index.json`, signal)).json() as Release[];
  const v = all.find((r) => r.lts && r.files.includes(listed))?.version; if (!v) throw new Error('没有适合这台电脑的 Node.js');
  const name = `node-${v}-${tail}`, sums = await (await get(`${NODE_SITE}/${v}/SHASUMS256.txt`, signal)).text(), want = sums.split('\n').find((l) => l.endsWith(`  ${name}`))?.split(' ')[0];
  if (!want) throw new Error(`官网没有 ${name} 的校验值`);
  const temp = join(home, 'node-new'), file = join(temp, name); rmSync(temp, { recursive: true, force: true }); mkdirSync(temp, { recursive: true });
  try {
    await pipeline(Readable.fromWeb((await get(`${NODE_SITE}/${v}/${name}`, signal)).body as never), createWriteStream(file), { signal });
    const hash = createHash('sha256'); await pipeline(createReadStream(file), hash, { signal });
    if (hash.digest('hex') !== want) throw new Error('下载的 Node.js 不完整');
    // Windows 10 以后自带的 tar 能解压 zip；Git 带的那个不能
    const r = await run(win ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', file, '-C', temp], temp, { timeout: 180_000, signal }); if (!r.ok) throw new Error(r.out);
    rmSync(nodeDir(), { recursive: true, force: true }); renameSync(join(temp, name.replace(/\.(zip|tar\.gz)$/, '')), nodeDir());
  } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}

let getting: Promise<void> | undefined;
/** 项目要用的安装工具不在时备好。几处同时要用时只装一次 */
export async function needTool(manager: string, signal?: AbortSignal): Promise<void> {
  await found; while (getting) await getting.catch(() => {});
  const has = async (...names: string[]) => (await Promise.all(names.map(which))).every(Boolean);
  if (await has('node', manager)) return;
  getting = (async () => {
    if (!(await has('node', 'npm'))) { await installNode(signal); last(nodeBin()); }
    if (await has(manager)) return;
    const r = await run('npm', ['install', '-g', '--prefix', extraDir(), '--no-audit', '--no-fund', manager], home, { timeout: 180_000, signal }); last(extraBin());
    if (!r.ok || !(await has(manager))) throw new Error(r.out);
  })().finally(() => { getting = undefined; });
  try { await getting; } catch (e) {
    signal?.throwIfAborted(); console.error('[工具]', manager, e);
    throw new Error('这个项目要用 Node.js，电脑上没有，Waylo 也没能下载好。请检查网络后再试一次。');
  }
}
