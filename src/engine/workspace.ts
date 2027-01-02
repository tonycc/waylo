import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { dirname, join, matchesGlob } from 'node:path';
import type { DiffFile } from '../shared/types.ts';
import { PLACE } from './files.ts';
import { GitError, git, names, tryGit } from './git.ts';
import { run } from './proc.ts';
import type { Recipe } from './detect.ts';

/** 不进版本的文件。只写到 .git/info/exclude，不改用户的 .gitignore。 */
const EXCLUDE = ['.env', '.env.*', '!.env.example', '.DS_Store'];
const EXCLUDE_NEW = ['node_modules/', 'dist/', 'build/', 'out/', '.next/', '.nuxt/', '.expo/', 'coverage/', '*.log'];

/** 动手之前还差什么：建立存档、保存用户自己的改动、安装组件 */
export interface Needs { archive: boolean; unsaved: string[]; install: boolean }

export async function needsOf(dir: string, recipe: Recipe): Promise<Needs> {
  const needs: Needs = { archive: false, unsaved: [], install: recipe.hasDeps && !existsSync(join(dir, 'node_modules')) };
  const top = await tryGit(dir, 'rev-parse', '--show-prefix');
  if (!top.ok) needs.archive = true;
  else if (top.out.trim()) throw new Error('这个文件夹是另一个项目的一部分，请选择项目最外层的文件夹。');
  else if (!(await tryGit(dir, 'rev-parse', '--verify', 'HEAD')).ok) needs.archive = true;
  else {
    // -z 的每一项是“两个状态字符、空格、路径”。没进过版本的 .env 不会存，也就不用提
    // 只是看一眼，不占 index.lock，否则正好在合并时会让合并失败
    const list = names((await tryGit(dir, '--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames')).out);
    needs.unsaved = list.filter((l) => !l.slice(3).startsWith('.waylo/')).filter((l) => !l.startsWith('??') || !/(^|\/)\.env(\.(?!example$)[^/]*)?$|(^|\/)\.DS_Store$/.test(l.slice(3))).map((l) => l.slice(3));
  }
  return needs;
}

/** 把项目现在的样子存成一个版本。没有用过 Git 的项目会先建立存档。 */
export async function archive(dir: string, name = '保存之前的改动'): Promise<void> {
  const fresh = !(await tryGit(dir, 'rev-parse', '--git-dir')).ok;
  if (fresh) await git(dir, 'init', '-q', '-b', 'main');
  exclude(join(dir, '.git'), fresh && !existsSync(join(dir, '.gitignore')) ? [...EXCLUDE, ...EXCLUDE_NEW] : EXCLUDE);
  await git(dir, 'add', '-A');
  const first = !(await tryGit(dir, 'rev-parse', '--verify', 'HEAD')).ok;
  if (first || await git(dir, 'status', '--porcelain')) await git(dir, 'commit', '-q', '--allow-empty', '-m', first ? '开始使用 Waylo' : name);
}
/** 建一个空项目，存下第一个版本。忽略清单写在项目里，AI 不能改它，所以先写全。 */
export async function begin(dir: string): Promise<void> {
  writeFileSync(join(dir, '.gitignore'), [...EXCLUDE, ...EXCLUDE_NEW].join('\n') + '\n');
  await git(dir, 'init', '-q', '-b', 'main'); await git(dir, 'add', '-A'); await git(dir, 'commit', '-q', '-m', '新建项目');
}
/** 除了隐藏文件和说明，还什么都没有 */
export const blank = (dir: string): boolean => readdirSync(dir).every((f) => f.startsWith('.') || /^(readme|license|claude|agents)(\.\w+)?$/i.test(f));

function exclude(gitDir: string, lines: string[]): void {
  if (!existsSync(gitDir)) return;
  const file = join(gitDir, 'info', 'exclude'), old = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const add = lines.filter((l) => !old.split(/\r?\n/).includes(l));
  if (!add.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${old && !old.endsWith('\n') ? '\n' : ''}# Waylo\n${add.join('\n')}\n`);
}

/** 界面小改时不采用的文件：这些改动会影响配置、密钥或其他工具，和界面无关 */
const NEVER = ['.env*', '**/.env*', '.git*', '.github/**', '.claude/**', '.codex/**', '.waylo/**', 'CLAUDE.md', 'AGENTS.md', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
/** 开发新功能时可以加组件，所以锁定文件不算 */
export const FLOW_NEVER = NEVER.filter((f) => !/lock|bun\./.test(f));
/** 动到这些地方时，不能当作小改动直接用上 */
const CAREFUL = /(^|[/._-])(auth|login|signin|signup|session|password|permission|payment|pay|checkout|billing|order|migrations?|schema|database|db|prisma|supabase|security|middleware)([/._-]|$)|(^|\/)(package\.json|Dockerfile|[^/]+\.config\.[cm]?[jt]s)$/i;

/** 新增的代码里有删除数据的操作。数据删掉后，回退也找不回来。 */
const DELETES = /\b(DROP\s+(TABLE|COLUMN|DATABASE)|TRUNCATE\s+TABLE|DELETE\s+FROM|deleteMany|deleteAll|dropDatabase|localStorage\.clear|deleteDatabase)\b/i;

/**
 * 一个任务的独立副本。agent 只在 dir 里工作；引擎的 Git 数据在副本之外，
 * agent 自己建分支、提交或改 hooks 都不影响检查和合并。
 */
export class Workspace {
  readonly dir: string;
  private readonly store: string;
  base = '';
  /** 最近一次确认过范围的版本 */
  saved = '';

  constructor(readonly root: string, readonly project: string, private never = NEVER) { this.dir = join(root, 'ws'); this.store = join(root, 'engine.git'); }

  private eng(...args: string[]): Promise<string> { return git(this.dir, '--git-dir=' + this.store, '--work-tree=' + this.dir, ...args); }

  /** 建好副本，只有代码。运行需要的依赖再用 carry 带过来。 */
  async create(): Promise<void> {
    await this.remove(); mkdirSync(this.root, { recursive: true });
    this.base = this.saved = await git(this.project, 'rev-parse', 'HEAD');
    await Promise.all([
      git(this.root, 'clone', '-q', '--bare', '--no-hardlinks', this.project, this.store),
      git(this.root, 'clone', '-q', '--no-hardlinks', this.project, this.dir),
    ]);
    await git(this.dir, 'remote', 'remove', 'origin');
    const own = join(this.project, '.git', 'info', 'exclude');
    const lines = [...EXCLUDE, PLACE + '/', 'node_modules/', ...(existsSync(own) ? readFileSync(own, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')) : [])];
    exclude(this.store, lines); exclude(join(this.dir, '.git'), lines);
    await this.eng('read-tree', this.base);
  }

  exists(): boolean { return existsSync(this.dir) && existsSync(this.store); }

  /** 重新打开 Waylo 后，接上原来的副本。副本不在了就返回 false。 */
  attach(base: string, saved: string): boolean {
    if (!this.exists()) return false;
    this.base = base; this.saved = saved; return true;
  }

  /** 项目在别处有了新版本时，把它合进副本。合不进去时抛出 Conflict，副本不变。 */
  async sync(): Promise<boolean> {
    const head = await git(this.project, 'rev-parse', 'HEAD'); if (head === this.base) return false;
    await git(this.store, 'fetch', '-q', '--no-tags', this.project, 'HEAD');
    const tree = await mergeTree(this.store, this.base, head, this.saved), same = tree === await this.eng('rev-parse', head + '^{tree}');
    const saved = same ? head : await this.eng('commit-tree', tree, '-p', head, '-m', '同步项目的新版本');
    await this.eng('add', '-A'); await this.eng('read-tree', '-u', '--reset', saved); await this.eng('update-ref', '--no-deref', 'HEAD', saved);
    this.base = head; this.saved = saved; return true;
  }
  /** 到现在为止的全部改动，给检查的 AI 看 */
  async patch(): Promise<string> { return this.eng('diff', '--no-ext-diff', '--no-renames', this.base, this.saved, '--', '.', ':(exclude)*lock*'); }

  /** 带上没有进版本、但运行需要的内容：依赖和 .env 文件 */
  async carry(signal?: AbortSignal): Promise<void> {
    const ignored = names(await git(this.project, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'));
    for (const raw of ignored) {
      const path = raw.replace(/\/$/, ''), last = path.split('/').at(-1)!;
      if (last !== 'node_modules' && !last.startsWith('.env')) continue;
      signal?.throwIfAborted();
      const from = join(this.project, path), to = join(this.dir, path);
      mkdirSync(dirname(to), { recursive: true });
      // macOS 和部分 Linux 文件系统支持写时复制，几乎不占空间
      const how = process.platform === 'darwin' ? ['-c', '-R'] : process.platform === 'linux' ? ['--reflink=auto', '-R'] : null;
      if (how && (await run('cp', [...how, from, to], this.root, { signal })).ok) continue;
      signal?.throwIfAborted();
      rmSync(to, { recursive: true, force: true });
      await cp(from, to, { recursive: true, verbatimSymlinks: true });
    }
  }

  /** 正在做的这一步已经动了哪些文件，只看不记 */
  async touched(): Promise<string[]> {
    // 不加锁，避免和后面的检查抢着写索引
    const look = (...a: string[]) => tryGit(this.dir, '--no-optional-locks', '--git-dir=' + this.store, '--work-tree=' + this.dir, ...a);
    const r = await Promise.all([look('diff', '--name-only', '--no-renames', '-z', this.saved), look('ls-files', '-z', '--others', '--exclude-standard')]);
    return r.flatMap((x) => (x.ok ? names(x.out) : []));
  }

  /** 找出这一步的改动，还原不允许的部分。allow 为 false 时全部还原。 */
  async enforce(allow: boolean): Promise<{ kept: string[]; reverted: string[] }> {
    await this.eng('add', '-A');
    const all = names(await this.eng('diff', '--cached', '--name-only', '--no-renames', '-z', this.saved));
    const bad = all.filter((f) => !allow || this.never.some((g) => matchesGlob(f, g)));
    for (const f of bad) {
      const old = (await tryGit(this.dir, '--git-dir=' + this.store, 'cat-file', '-e', `${this.saved}:${f}`)).ok;
      if (old) await this.eng('checkout', this.saved, '--', f);
      else { await this.eng('rm', '-q', '--cached', '--', f); rmSync(join(this.dir, f), { force: true }); }
    }
    return { kept: all.filter((f) => !bad.includes(f)), reverted: bad };
  }

  async save(message: string): Promise<void> {
    const commit = await this.eng('commit-tree', await this.eng('write-tree'), '-p', this.saved, '-m', message);
    await this.eng('update-ref', '--no-deref', 'HEAD', commit); this.saved = commit;
  }

  async changed(): Promise<string[]> { return names(await this.eng('diff', '--name-only', '--no-renames', '-z', this.base, this.saved)); }

  /** 改动比“小改”大时，说明原因，由用户决定 */
  async risk(anySize = false): Promise<string | undefined> {
    const stat = (await this.eng('diff', '--numstat', '--no-renames', this.base, this.saved)).split('\n').filter(Boolean).map((l) => l.split('\t'));
    const careful = stat.filter((s) => CAREFUL.test(s[2]!)).map((s) => s[2]!);
    const lines = stat.reduce((n, s) => n + (Number(s[0]) || 0) + (Number(s[1]) || 0), 0);
    if (careful.length) return `动到了比较重要的文件：${careful.slice(0, 3).join('、')}`;
    const added = (await this.eng('diff', '-U0', '--no-ext-diff', '--no-renames', this.base, this.saved)).split('\n').filter((l) => /^\+(?!\+\+ )/.test(l));
    if (added.some((l) => DELETES.test(l))) return '新代码里有删除数据的操作，数据删掉后不能靠回退找回';
    if (!anySize && (stat.length > 8 || lines > 300)) return `一共动了 ${stat.length} 个文件、${lines} 行代码`;
    return undefined;
  }

  /** 临时回到改之前的样子做一件事，用来区分“原来就有的问题” */
  async atBase<T>(fn: () => Promise<T>): Promise<T> {
    await this.eng('read-tree', '-u', '--reset', this.base);
    try { return await fn(); } finally { await this.eng('add', '-A'); await this.eng('read-tree', '-u', '--reset', this.saved); }
  }

  /** 合并成一个版本，放进正式项目。返回新的提交号。 */
  async merge(title: string): Promise<string> {
    const head = await clean(this.project);
    let tree = await this.eng('rev-parse', this.saved + '^{tree}');
    const one = await this.eng('commit-tree', tree, '-p', this.base, '-m', title);
    await this.eng('update-ref', 'refs/waylo/result', one);
    await git(this.project, 'fetch', '-q', '--no-tags', this.store, 'refs/waylo/result');
    if (head !== this.base) tree = await mergeTree(this.project, this.base, head, one);
    return advance(this.project, head, tree, title);
  }

  /** Windows 上文件刚用完时还删不掉，要等一会再试。等的时候不能卡住，占着文件的可能就是自己 */
  async remove(): Promise<void> { await rm(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

export class Conflict extends Error {}
export class Unsaved extends Error {}

const OWN = '.waylo/flows';
/** 流程设置由 Waylo 写在项目里。它自己存成一个版本，不和别的改动混在一起，也不用问用户 */
async function settle(project: string): Promise<void> {
  if (!(await git(project, 'status', '--porcelain', '--', OWN))) return;
  await git(project, 'add', '-A', '--', OWN);
  await git(project, 'commit', '-q', '-m', '调整 Waylo 的工作方式', '--', OWN);
}
async function clean(project: string): Promise<string> {
  exclude(join(project, '.git'), EXCLUDE); await settle(project);
  if (await git(project, 'status', '--porcelain')) throw new Unsaved('项目里有还没有存档的改动');
  if (!(await tryGit(project, 'symbolic-ref', '-q', 'HEAD')).ok) throw new GitError('项目现在没有停在任何分支上');
  return git(project, 'rev-parse', 'HEAD');
}
async function mergeTree(project: string, base: string, ours: string, theirs: string): Promise<string> {
  const r = await tryGit(project, 'merge-tree', '--write-tree', '--no-messages', `--merge-base=${base}`, ours, theirs);
  if (!r.ok) throw new Conflict('后来的改动动到了同样的地方');
  return r.out.trim().split('\n')[0]!;
}
/** 在 head 之后加一个版本。只快进，不改写历史。 */
async function advance(project: string, head: string, tree: string, title: string): Promise<string> {
  const commit = await git(project, 'commit-tree', tree, '-p', head, '-m', title);
  await git(project, 'merge', '-q', '--ff-only', commit);
  return commit;
}

/** 某次改动之后又有哪些改动，新的在前 */
export async function since(project: string, commit: string): Promise<string[]> {
  if (!(await tryGit(project, 'merge-base', '--is-ancestor', commit, 'HEAD')).ok) throw new GitError('项目现在的代码里没有这次改动，不能从这里回退。');
  return (await git(project, 'log', '--format=%s', `${commit}..HEAD`, '--', '.', `:(exclude)${OWN}`)).split('\n').filter(Boolean);
}
/** 回到某次改动之前的样子，存成一个新版本，不改写历史 */
export async function goBack(project: string, commit: string, title: string): Promise<string> {
  const head = await clean(project), at = join(project, OWN);
  // 流程设置不跟着回退
  const own = existsSync(at) ? readdirSync(at, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(join(at, f.name))] as const) : [];
  const now = await advance(project, head, await git(project, 'rev-parse', commit + '^^{tree}'), title);
  rmSync(at, { recursive: true, force: true });
  if (own.length) { mkdirSync(at, { recursive: true }); for (const [name, data] of own) writeFileSync(join(at, name), data); }
  return now;
}

export async function diffOf(dir: string, from: string, to: string): Promise<DiffFile[]> {
  const out = await git(dir, 'diff', '--no-renames', '--no-ext-diff', '-U2', from, to);
  return out.split(/^diff --git /m).slice(1).map((part) => {
    const lines = part.split('\n'), at = lines.findIndex((l) => l.startsWith('@@'));
    return { file: lines[0]!.replace(/^"?a\/(.+?)"? "?b\/.*$/, '$1'), lines: at < 0 ? ['（不是文字文件）'] : lines.slice(at).filter((l) => !l.startsWith('\\')).slice(0, 400) };
  });
}
