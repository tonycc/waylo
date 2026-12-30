import { exec } from 'dugite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

let noHooks = '';
/** 引擎的 Git 操作不触发用户项目里的 hooks */
export function setupGit(dataDir: string): void { noHooks = join(dataDir, 'no-hooks'); mkdirSync(noHooks, { recursive: true }); }

export class GitError extends Error {}

export async function tryGit(cwd: string, ...args: string[]): Promise<{ ok: boolean; out: string }> {
  const base = ['-c', 'user.name=Waylo', '-c', 'user.email=waylo@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=false', '-c', 'gc.auto=0', '-c', `core.hooksPath=${noHooks}`];
  const r = await exec([...base, ...args], cwd, { env: { GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined } });
  return { ok: r.exitCode === 0, out: r.exitCode === 0 ? r.stdout : r.stdout + r.stderr };
}
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await tryGit(cwd, ...args);
  if (!r.ok) throw new GitError(`git ${args[0]}: ${r.out.trim().slice(-600)}`);
  return r.out.trim();
}
/** 用 -z 输出的文件列表 */
export const names = (out: string): string[] => out.split('\0').filter(Boolean);
