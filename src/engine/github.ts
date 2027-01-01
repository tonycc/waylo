import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, tryGit } from './git.ts';
import { run, which } from './proc.ts';

/** 从远程地址认出 GitHub 上的仓库；不是 GitHub 时返回 undefined */
export const repoOf = (url: string): string | undefined => url.trim().match(/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];

export type Publishable = { repo: string; base: string; commits: string[] } | { why: string };
/** 能不能交到 GitHub，会带上哪些改动。只看这台电脑上已有的记录，不联网 */
export async function readyToPublish(dir: string): Promise<Publishable> {
  const url = await tryGit(dir, 'config', '--get', 'remote.origin.url'), repo = url.ok ? repoOf(url.out) : undefined;
  if (!repo) return { why: '这个项目还没有和 GitHub 上的仓库连起来' };
  const head = await tryGit(dir, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'), have = async (b: string) => (await tryGit(dir, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`)).ok;
  const base = head.ok ? head.out.trim().replace(/^origin\//, '') : await have('main') ? 'main' : await have('master') ? 'master' : undefined;
  if (!base) return { why: '还没有从 GitHub 取过这个项目，不知道要合并到哪里' };
  const commits = (await git(dir, 'log', '--format=%s', `origin/${base}..HEAD`)).split('\n').filter(Boolean);
  return commits.length ? { repo, base, commits } : { why: 'GitHub 上已经有这些改动了' };
}

/** 用用户自己的 Git 和登录信息推送到一个新分支，再提交 PR。没有 gh 时返回提交 PR 的网页 */
export async function publish(dir: string, title: string, body: string): Promise<{ url: string; open: boolean }> {
  const r = await readyToPublish(dir); if ('why' in r) throw new Error(r.why + '。');
  if (!await which('git')) throw new Error('这台电脑上没有安装 Git，不能传到 GitHub。');
  const branch = `waylo/${randomBytes(4).toString('hex')}`, env = { GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes' };
  const push = await run('git', ['push', 'origin', `HEAD:refs/heads/${branch}`], dir, { timeout: 120_000, env });
  if (!push.ok) { console.error('[github]', push.out.slice(-800)); throw new Error(/denied|authentication|could not read|permission|403/i.test(push.out) ? '这台电脑上的 Git 还没有登录 GitHub，或者没有这个仓库的权限。' : `没有传上去：${push.out.trim().slice(-300)}`); }
  const page = `https://github.com/${r.repo}/compare/${r.base}...${branch}?expand=1&title=${encodeURIComponent(title)}`, gh = await which('gh');
  if (!gh) return { url: page, open: false };
  // 说明有好几行，Windows 上经过 .cmd 启动时不能放在参数里
  const temp = mkdtempSync(join(tmpdir(), 'waylo-pr-')), file = join(temp, 'body.md'); writeFileSync(file, body);
  const pr = await run(gh, ['pr', 'create', '--repo', r.repo, '--base', r.base, '--head', branch, '--title', title, '--body-file', file], dir, { timeout: 60_000, env }).finally(() => rmSync(temp, { recursive: true, force: true }));
  const url = pr.ok ? pr.out.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0] : undefined;
  if (!url) console.error('[github]', pr.out.slice(-800));
  return url ? { url, open: true } : { url: page, open: false };
}
