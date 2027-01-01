import spawn from 'cross-spawn';
import { execFile, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { childEnv } from './env.ts';

const win = process.platform === 'win32';
const groups = new Set<ChildProcess>();
let over = false;

/** 启动一个子进程，并保证它和它的子进程都能一起结束。cross-spawn 让 Windows 上的 npm.cmd 等命令也能直接启动，参数不经过 shell。 */
export function start(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (over) throw new Error('Waylo 正在退出');
  const child = spawn(command, args, { detached: !win, windowsHide: true, ...options });
  groups.add(child);
  child.once('exit', () => { if (win) groups.delete(child); });
  child.once('error', () => groups.delete(child));
  return child;
}

function signal(child: ChildProcess, name: NodeJS.Signals): void {
  if (!child.pid) return;
  if (win) { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); return; }
  try { process.kill(-child.pid, name); } catch { /* 已经结束 */ }
}

export async function end(child: ChildProcess, grace = 1500): Promise<void> {
  signal(child, 'SIGTERM');
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((r) => child.once('exit', r)), new Promise((r) => setTimeout(r, grace))]);
  }
  if (!win) signal(child, 'SIGKILL');
  groups.delete(child);
}

/** 引擎退出时的最后一道保证：结束剩下的进程，也不再启动新的 */
export function endAll(): void {
  over = true; for (const c of groups) signal(c, 'SIGKILL'); groups.clear(); }

export interface RunResult { ok: boolean; out: string; stopped: boolean }

/** 运行一条命令到结束。输出只保留末尾。 */
export function run(command: string, args: string[], cwd: string, o: { timeout?: number; signal?: AbortSignal; env?: Record<string, string>; /** 让输入一直开着。有的登录命令读到结尾就退出 */ hold?: boolean } = {}): Promise<RunResult> {
  return new Promise((done) => {
    const child = start(command, args, { cwd, env: childEnv(o.env), stdio: [o.hold ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = '', stopped = false;
    const add = (b: Buffer) => { out = (out + b).slice(-8000); };
    child.stdout?.on('data', add); child.stderr?.on('data', add);
    const halt = () => { stopped = true; void end(child); };
    const timer = setTimeout(halt, o.timeout ?? 300_000);
    if (o.signal?.aborted) halt(); else o.signal?.addEventListener('abort', halt, { once: true });
    const finish = (ok: boolean) => { clearTimeout(timer); o.signal?.removeEventListener('abort', halt); groups.delete(child); done({ ok, out, stopped }); };
    child.once('error', (e) => { out += e.message; finish(false); });
    child.once('close', (code) => finish(code === 0 && !stopped));
  });
}

export function which(name: string): Promise<string> {
  return new Promise((done) => execFile(win ? 'where' : 'which', [name], { windowsHide: true }, (_e, out) => {
    const all = String(out ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    // npm 在 Windows 上会同时放一个没有扩展名的脚本，它不能直接启动
    done((win && (all.find((f) => /\.exe$/i.test(f)) ?? all.find((f) => /\.(cmd|bat)$/i.test(f)))) || all[0] || '');
  }));
}
