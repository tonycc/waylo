// 第 6 阶段：自带工具、日志和更新
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { AgentProvider } from '../src/engine/agent.ts';
import { Engine } from '../src/engine/engine.ts';
import { run, which } from '../src/engine/proc.ts';
import { lendGit, nodeFile } from '../src/engine/tools.ts';
import { clean } from '../src/main/log.ts';
import { Updates } from '../src/main/update.ts';
import type { AgentInfo, Update } from '../src/shared/types.ts';
import { temp } from './fixture.ts';

const fake = vi.hoisted(() => ({ updater: undefined as unknown }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('electron-updater', () => ({ default: { get autoUpdater() { return fake.updater; } } }));

test('日志里去掉用户名、邮箱和密钥，正常内容不变', () => {
  const c = (s: string) => clean(s, '/Users/max');
  expect(c('/Users/max/a.ts 出错')).toBe('~/a.ts 出错'); expect(clean('C:\\Users\\max\\a C:/Users/max/b', 'C:\\Users\\max')).toBe('~\\a ~/b');
  expect(c('me@example.com sk-ant-abc123456789 Bearer abcdefgh12345')).toBe('<邮箱> <密钥> Bearer <密钥>');
  expect(c('"access_token": "abcdef123"')).toBe('"access_token": "<密钥>"'); expect(c('http://x/cb?code=abc&state=de&a=1')).toBe('http://x/cb?code=<密钥>&state=<密钥>&a=1'); expect(c('https://me:pw@host/x')).toBe('https://<密钥>@host/x');
  expect(c('{ code: -32000, state: running } tokens 12')).toBe('{ code: -32000, state: running } tokens 12');
});

test('每种电脑都能对上官网的 Node.js 文件名', () => {
  expect(nodeFile('darwin', 'arm64')).toEqual({ listed: 'osx-arm64-tar', tail: 'darwin-arm64.tar.gz' });
  expect(nodeFile('win32', 'x64')).toEqual({ listed: 'win-x64-zip', tail: 'win-x64.zip' });
});

test.skipIf(process.platform === 'win32')('把自带的 Git 借给别的命令用', async () => {
  const root = temp(), old = process.env.PATH;
  try { lendGit(join(root, "a 'b'")); expect(await which('git')).toBe(join(root, "a 'b'", 'git')); execFileSync('git', ['init', '-q', join(root, 'x')]); expect(execFileSync('git', ['-C', join(root, 'x'), 'status', '--porcelain'], { encoding: 'utf8' })).toBe(''); } finally { process.env.PATH = old; }
});

test('命令的参数原样传过去，不经过 shell', async () => {
  const odd = ['a b', '"引号"', '%PATH%', '&& echo x', "it's", '$HOME', 'a\\']; const r = await run('node', ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...odd], temp());
  expect(JSON.parse(r.out)).toEqual(odd); expect((await run('npm', ['--version'], temp())).out.trim()).toMatch(/^\d+\./);
});

test('安装后直接接着登录；出错时说明原因；可以取消', async () => {
  let status: AgentInfo['status'] = 'missing', list: AgentInfo[] = [], bad = true, aborted = false; const did: string[] = [];
  const provider: AgentProvider = { check: async (n) => (n === 'Claude' ? status : 'login'), open: async () => { throw new Error('不该打开'); },
    install: async () => { did.push('install'); if (bad) throw new Error('没有装好'); status = 'login'; },
    login: async (n, key, signal) => { did.push(`login ${n} ${key}`); if (n === 'Codex') await new Promise((_, no) => signal.addEventListener('abort', () => { aborted = true; no(new Error('x')); })); status = 'ready'; } };
  const e = new Engine(join(temp(), 'data'), provider, { emit: (x) => { if (x.type === 'agents') list = x.agents; }, checkPage: async () => ({ opened: true, errors: [], overflow: false }), walkPage: async () => ({ steps: [], page: '', errors: [] }) }), of = (n: string) => list.find((a) => a.name === n)!;
  await e.refreshAgents(); await e.setupAgent('Claude'); expect(of('Claude')).toMatchObject({ status: 'missing', said: '没有装好', doing: undefined }); expect(did).toEqual(['install']);
  bad = false; await e.setupAgent('Claude', true); expect(of('Claude')).toMatchObject({ status: 'ready', said: undefined, doing: undefined }); expect(did.at(-1)).toBe('login Claude true');
  const go = e.setupAgent('Codex'); await vi.waitFor(() => expect(of('Codex').doing).toBe('login')); await e.cancelSetup('Codex'); await go; expect(aborted).toBe(true); expect(of('Codex')).toMatchObject({ status: 'login', doing: undefined, said: undefined }); await e.close();
});

afterEach(() => { vi.useRealTimers(); });
const updates = async (idle: () => boolean) => {
  const u = Object.assign(new EventEmitter(), { checkForUpdates: vi.fn(async () => {}), quitAndInstall: vi.fn(), autoDownload: false, autoInstallOnAppQuit: false, logger: null }); fake.updater = u;
  const seen: Update[] = [], left = vi.fn(async () => {}), up = new Updates((x) => seen.push(x), idle, left); vi.useFakeTimers(); await up.start(); return { u, seen, left, up };
};
test.skipIf(process.platform === 'darwin')('新版本下载好后，等没有会话在进行才重启', async () => {
  let idle = false; const { u, up, left } = await updates(() => idle); expect(u.autoDownload).toBe(true);
  await vi.advanceTimersByTimeAsync(16_000); expect(u.checkForUpdates).toHaveBeenCalledOnce();
  u.emit('update-available', { version: '0.2.0' }); u.emit('download-progress', { percent: 51 }); expect(up.state).toEqual({ state: 'loading', version: '0.2.0', percent: 50 });
  u.emit('update-downloaded', { version: '0.2.0' }); await vi.advanceTimersByTimeAsync(60_000); expect(left).not.toHaveBeenCalled(); // 没有点就不重启
  up.install(true); expect(up.state.waiting).toBe(true); await vi.advanceTimersByTimeAsync(60_000); expect(left).not.toHaveBeenCalled();
  idle = true; up.settle(); await vi.advanceTimersByTimeAsync(1000); idle = false; up.settle(); await vi.advanceTimersByTimeAsync(5000); expect(left).not.toHaveBeenCalled(); // 排队的下一个又开始了
  up.install(false); idle = true; up.settle(); await vi.advanceTimersByTimeAsync(5000); expect(left).not.toHaveBeenCalled(); // 改了主意
  up.install(true); await vi.advanceTimersByTimeAsync(5000); expect(left).toHaveBeenCalledOnce(); expect(u.quitAndInstall).toHaveBeenCalledWith(true, true);
});
test.skipIf(process.platform === 'darwin')('连不上更新服务时不打扰，以后再试', async () => {
  const { u, up } = await updates(() => true); u.checkForUpdates.mockRejectedValue(new Error('404')); await up.check(); expect(up.state.state).toBe('failed'); await vi.advanceTimersByTimeAsync(6 * 3600_000); expect(u.checkForUpdates.mock.calls.length).toBeGreaterThan(1);
});
