import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PageResult } from '../shared/types.ts';
import HOOK from './app-hook.cjs?raw';
import { scriptArgs, type Recipe } from './detect.ts';
import { childEnv } from './env.ts';
import type { Preview } from './preview.ts';
import { end, run, start } from './proc.ts';

const diag = (...a: unknown[]) => { if (process.env.WAYLO_DIAG) appendFileSync(process.env.WAYLO_DIAG, `${new Date().toISOString().slice(14, 23)} ${a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 400)}\n`); };
/** 应用告诉 Waylo 的事 */
interface News { key?: string; window?: boolean; error?: string; failed?: string; done?: { opened: boolean; shot?: string } }
interface Launch { dir: string; recipe: Recipe; /** 放辅助脚本的位置 */ home: string; /** 单独的数据文件夹；没有时用应用自己平时的 */ data?: string; check?: boolean; signal: AbortSignal }
/** 连上之前，和连上之后等窗口出现，各等多久 */
const FIRST = 90_000, WINDOW = 25_000, AGAIN = 2000;

/** 启动要用的端口被占着，现在启动会看到别的应用的内容 */
export class Busy extends Error {}

const taken = (port: number) => new Promise<boolean>((done) => { const s = connect({ port, host: 'localhost' }); const say = (x: boolean) => { s.destroy(); done(x); }; s.once('connect', () => say(true)).once('error', () => say(false)).setTimeout(1000, () => say(false)); });
/** NODE_OPTIONS 里带空格和反斜杠的路径要加引号 */
const quoted = (path: string) => `"${path.replace(/[\\"]/g, '\\$&')}"`;

/** electron 这个组件装好后，还要再下载程序本身。没有下载过就先下载 */
export async function fetchElectron(dir: string, signal?: AbortSignal): Promise<string | undefined> {
  let at: string; try { at = dirname(createRequire(join(dir, 'package.json')).resolve('electron/package.json')); } catch { return undefined; }
  if (existsSync(join(at, 'path.txt')) || !existsSync(join(at, 'install.js'))) return undefined;
  const r = await run('node', [join(at, 'install.js')], at, { timeout: 10 * 60_000, signal });
  signal?.throwIfAborted(); return r.ok ? undefined : `Electron 没有下载成功：\n${r.out.trim().slice(-800)}`;
}

/** 启动应用，接上它的主进程。onNews 收到应用说的每一件事 */
async function launch(o: Launch, onNews: (n: News) => void, onGone: (code: number | null, out: string) => void) {
  const { dir, recipe, signal } = o, { app } = recipe; if (!app) throw new Error('没有找到启动方式');
  const bad = await fetchElectron(dir, signal); if (bad) throw new Error(bad);
  for (const port of app.ports) if (await taken(port)) throw new Busy(`启动要用的 ${port} 端口被别的程序占着。先关掉正在运行的应用，再试一次。`);
  signal.throwIfAborted();
  const hook = join(o.home, 'app-hook.cjs'); mkdirSync(o.home, { recursive: true }); writeFileSync(hook, HOOK);
  const key = randomUUID(); let line: Socket | undefined, out = '', gone = false, late: NodeJS.Timeout | undefined;
  const server = createServer((s) => {
    let rest = '', known = false; s.on('error', () => {});
    s.on('data', (b) => {
      const all = (rest + b).split('\n'); rest = all.pop()!;
      for (const l of all) {
        let n: News; try { n = JSON.parse(l) as News; } catch { s.destroy(); return; }
        if (!known) { if (n.key !== key) { s.destroy(); return; } known = true; line = s; clearTimeout(late); }
        diag('news', n); onNews(n);
      }
    });
    // 应用退了，但启动它的工具可能还在。有的工具会自动重新启动应用，所以等一下
    s.on('close', () => { if (line === s) { line = undefined; late = setTimeout(() => void over(0), AGAIN); } });
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const at = server.address(), old = process.env.NODE_OPTIONS;
  const env = childEnv({
    NODE_OPTIONS: `${old ? `${old} ` : ''}--require ${quoted(hook)}`, WAYLO_APP_PORT: String(typeof at === 'object' && at ? at.port : 0), WAYLO_APP_KEY: key, WAYLO_APP_MODE: o.check ? 'check' : 'use',
    ...(old && { WAYLO_APP_OPTIONS: old }), ...(o.data && { WAYLO_APP_DATA: o.data }), BROWSER: 'none', FORCE_COLOR: '0', NO_COLOR: '1',
  });
  const child = app.script ? start(recipe.manager, scriptArgs(recipe.manager, app.script, []), { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env })
    : start(join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron'), ['.'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env });
  const add = (b: Buffer) => { out = (out + b).slice(-6000); }; child.stdout?.on('data', add); child.stderr?.on('data', add);
  diag('spawned', child.pid);
  async function over(code: number | null) { if (gone) return; gone = true; clearTimeout(late); server.close(); diag('over', code, out); await end(child); diag('ended'); line?.destroy(); onGone(code, clean(out)); }
  child.once('error', (e) => { out += e.message; void over(1); }); child.once('exit', (code) => void over(code));
  return {
    say: (what: 'front' | 'quit') => { line?.write(what + '\n'); },
    /** 先请应用自己退出，让它有机会保存；不肯退就结束它 */
    stop: async () => {
      if (gone) return;
      if (line) { line.write('quit\n'); const until = Date.now() + 1500; while (line && !gone && Date.now() < until) await new Promise((r) => setTimeout(r, 50)); }
      await over(0);
    },
  };
}
/** 去掉系统组件的日志，只留和应用有关的 */
const clean = (out: string) => out.split('\n').filter((l) => !/^\[\d+:\d+\/[\d.]+:(ERROR|WARNING|INFO):|^> /.test(l)).join('\n').trim().slice(-1500);
/** 位置和端口每次都不同，不参与比较，否则改之前后的同一个错误会被当成两个 */
const tidy = (s: string, dir: string) => s.replaceAll(dir, '').replace(/(localhost|127\.0\.0\.1):\d+/g, '').replace(/[?&][tv]=\w+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

/** 让用户在应用自己的窗口里用。窗口出现后才返回 */
export async function openApp(o: Launch): Promise<Preview> {
  let gone: { bad?: string } | undefined, open = false, crash = ''; const exits: ((bad?: string) => void)[] = []; let wake = () => {};
  const opened = new Promise<void>((r) => { wake = r; });
  const app = await launch(o, (n) => { if (n.error) { crash ||= n.error; if (!open) setTimeout(() => wake(), 3000).unref(); } if (n.window) { open = true; wake(); } }, (code, out) => { gone = { bad: (open && !code ? '' : crash) || (code ? out || `应用退出了（${code}）` : open ? undefined : out || '应用启动后马上就退出了') || undefined }; wake(); for (const f of exits) f(gone.bad); });
  let timer: NodeJS.Timeout | undefined; const halt = () => wake(); o.signal.addEventListener('abort', halt, { once: true });
  await Promise.race([opened, new Promise((r) => { timer = setTimeout(r, FIRST + WINDOW); })]); clearTimeout(timer); o.signal.removeEventListener('abort', halt);
  if (o.signal.aborted || !open || gone) { const why = gone?.bad; await app.stop(); o.signal.throwIfAborted(); throw new Error(why || crash || '等了很久，应用的窗口一直没有出现'); }
  return { url: '', stop: app.stop, front: () => app.say('front'), onExit: (f) => { exits.push(f); if (gone) f(gone.bad); } };
}

/** 在后台启动一次，窗口不显示：能不能打开、有没有报错，并截一张图。用全新的临时数据 */
export async function checkApp(o: Omit<Launch, 'data' | 'check'>): Promise<PageResult> {
  const data = mkdtempSync(join(tmpdir(), 'waylo-app-')), errors = new Set<string>(); let failed = '', seen = false, done: News['done'], timer: NodeJS.Timeout | undefined, finish = () => {};
  const over = new Promise<void>((r) => { finish = r; }), soon = (ms: number, why: string) => { clearTimeout(timer); timer = setTimeout(() => { failed ||= why; finish(); }, ms); };
  let app: Awaited<ReturnType<typeof launch>> | undefined; o.signal.addEventListener('abort', finish, { once: true });
  diag('check', o.dir);
  try {
    soon(FIRST, '等了很久，应用一直没有启动');
    app = await launch({ ...o, data, check: true }, (n) => {
      if (n.key) soon(WINDOW, '应用启动了，但是一直没有出现窗口');
      if (n.error) { errors.add(tidy(n.error, o.dir)); if (!seen) soon(5000, '应用启动时出错了，没有出现窗口'); } // 已经出错，不用等那么久
      if (n.window) { if (!seen) soon(WINDOW, '应用的窗口里一直没有内容'); seen = true; } if (n.failed) failed = tidy(n.failed, o.dir);
      if (n.done) { done = n.done; finish(); }
    }, (_code, out) => { if (!done) failed = out || failed || '应用启动后马上就退出了'; finish(); });
    await over; o.signal.throwIfAborted();
  } catch (e) { if (o.signal.aborted || e instanceof Busy) throw e; failed = e instanceof Error ? e.message : String(e); } finally {
    clearTimeout(timer); o.signal.removeEventListener('abort', finish); await app?.stop();
    diag('stopped', failed, [...errors]); await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
  // 端口是应用自己的设置里写死的，事先看不出来。这不是代码改坏了
  if (!done?.opened && /EADDRINUSE|port \d+ is (already )?in use/i.test([failed, ...errors].join('\n'))) throw new Busy('启动要用的端口被别的程序占着。先关掉正在运行的应用，再试一次。');
  return { opened: !!done?.opened, errors: [...errors], overflow: false, shot: done?.shot, ...(!done?.opened && failed && { detail: failed }) };
}
