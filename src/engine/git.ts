import { exec } from 'dugite';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Where } from '../shared/types.ts';

let noHooks = '';
/** 引擎的 Git 操作不触发用户项目里的 hooks */
export function setupGit(dataDir: string): void { noHooks = join(dataDir, 'no-hooks'); mkdirSync(noHooks, { recursive: true }); }

export class GitError extends Error {}

/** 文件夹不在时说明白，不让用户看到系统的英文报错 */
export function here(dir: string): void { if (!existsSync(dir)) throw new GitError(`找不到文件夹“${basename(dir)}”，它可能被移动、重命名或删除了。放回原来的位置后，可以再试一次。`); }

export async function tryGit(cwd: string, ...args: string[]): Promise<{ ok: boolean; out: string }> {
  const base = ['-c', 'user.name=Waylo', '-c', 'user.email=waylo@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=false', '-c', 'gc.auto=0', ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []), '-c', `core.hooksPath=${noHooks}`];
  const r = await exec([...base, ...args], cwd, { env: { GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined } }).catch((e: Error) => {
    // 这里出错说明 Git 没能运行，原文是给开发者看的英文
    console.error('[git]', args[0], cwd, e.message); here(cwd); throw new GitError('Waylo 自带的存档工具没能运行。可以再试一次；还是不行的话，请重新安装 Waylo。');
  });
  return { ok: r.exitCode === 0, out: r.exitCode === 0 ? r.stdout : r.stdout + r.stderr };
}
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await tryGit(cwd, ...args);
  if (!r.ok) { console.error('[git]', args[0], cwd, r.out.trim().slice(-600)); throw new GitError('存取版本时出了问题，可以再试一次。'); }
  return r.out.trim();
}
/** 用 -z 输出的文件列表 */
export const names = (out: string): string[] => out.split('\0').filter(Boolean);
/** 现在在哪个分支上。刚建好、还没有版本的分支也算 */
export async function branchOf(dir: string): Promise<Pick<Where, 'state' | 'branch'>> {
  if (!existsSync(dir) || !(await tryGit(dir, 'rev-parse', '--git-dir')).ok) return { state: 'none' };
  const r = await tryGit(dir, 'symbolic-ref', '--short', '-q', 'HEAD');
  return r.ok ? { state: 'branch', branch: r.out.trim() } : { state: 'loose' };
}
