import type { ChildProcess } from 'node:child_process';
import { createReadStream, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { pipeline } from 'node:stream';
import { extname, join, normalize, sep } from 'node:path';
import { scriptArgs, type Recipe } from './detect.ts';
import { childEnv } from './env.ts';
import { end, start } from './proc.ts';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const file = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

function serve(dir: string, port: number): Promise<Server> {
  const server = createServer((req, res) => {
    let path = '/';
    try { path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { /* 按首页处理 */ }
    const full = normalize(join(dir, path));
    // 隐藏文件（.env、.git）不对外提供
    const inside = (full === normalize(dir) || full.startsWith(normalize(dir) + sep)) && !path.split('/').some((s) => s.startsWith('.'));
    const hit = inside ? [full, join(full, 'index.html'), full + '.html'].find(file) : undefined;
    if (!hit) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('没有这个页面'); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(hit).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    pipeline(createReadStream(hit), res, () => {}); // 页面中途关掉时也要放开文件
  });
  return new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', () => done(server)));
}

const free = (port: number) => new Promise<number>((done) => {
  const s = createSocket().once('error', () => done(0)).listen(port, '127.0.0.1', () => { const a = s.address(); s.close(() => done(typeof a === 'object' && a ? a.port : 0)); });
});
/** 同一个项目尽量一直用同一个端口，网页存在浏览器里的数据才不会丢 */
async function pickPort(seed: string, offset: number): Promise<number> {
  let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (await free(21000 + (h % 12000) * 2 + offset)) || free(0);
}
const answers = async (url: string) => { try { await (await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'manual' })).body?.cancel(); return true; } catch { return false; } };

/** front：把应用自己的窗口切到最前面，网页没有。onExit 的 bad 是出错的原因，正常关闭时没有 */
export interface Preview { url: string; stop(): Promise<void>; front?(): void; onExit(fn: (bad?: string) => void): void }

/** 启动网页预览。只监听本机地址。 */
export async function startPreview(dir: string, recipe: Recipe, seed: string, offset: number, signal: AbortSignal): Promise<Preview> {
  if (!recipe.dev) throw new Error('没有找到启动方式');
  const port = await pickPort(seed, offset);
  if (recipe.dev === 'static') {
    const server = await serve(dir, port);
    return { url: `http://127.0.0.1:${port}`, onExit: () => {}, stop: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
  }
  const child: ChildProcess = start(recipe.manager, scriptArgs(recipe.manager, recipe.dev.script, recipe.dev.args(port)), {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none', FORCE_COLOR: '0', NO_COLOR: '1', NEXT_TELEMETRY_DISABLED: '1' }),
  });
  let out = '', dead = false; const exits: ((bad?: string) => void)[] = [];
  const add = (b: Buffer) => { out = (out + b).slice(-6000); };
  child.stdout?.on('data', add); child.stderr?.on('data', add);
  child.once('error', (e) => { out += e.message; dead = true; });
  child.once('exit', () => { dead = true; exits.forEach((f) => f('应用自己停止了')); });
  const fixed = recipe.dev.args(port).length > 0, until = Date.now() + 60_000;
  while (Date.now() < until && !dead && !signal.aborted) {
    // 认不出启动工具时，以它自己打印的地址为准
    const said = out.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)/)?.[1];
    for (const url of fixed ? [`http://127.0.0.1:${port}`] : [...(said ? [`http://localhost:${said}`] : []), `http://127.0.0.1:${port}`]) {
      if (await answers(url)) return { url, stop: () => end(child), onExit: (f) => { exits.push(f); } };
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  await end(child);
  signal.throwIfAborted();
  throw new Error(out.trim().slice(-1500) || '启动超时');
}
