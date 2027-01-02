import { net } from 'electron';
import type { FromEngine, ToEngine } from '../shared/rpc.ts';
import type { PageCheck, PageResult, WalkCheck, WalkResult } from '../shared/types.ts';
import { AcpAgent, LocalAgents, type AgentProvider } from './agent.ts';
import { Engine } from './engine.ts';
import { forgetLauncher } from './env.ts';
import { endAll } from './proc.ts';
import { findTools, toolsFound, useNetwork } from './tools.ts';

/** 引擎进程的入口。界面卡住或关闭都不影响这里。 */
const port = process.parentPort, post = (m: FromEngine) => port.postMessage(m);
const METHODS = ['init', 'refreshAgents', 'setupAgent', 'cancelSetup', 'openProject', 'openFree', 'placeTask', 'createProject', 'removeProject', 'messages', 'send', 'stop', 'resume', 'drop', 'answer', 'goBack', 'diff', 'openPreview', 'closePreview', 'openApp', 'closeApp', 'library', 'openLook', 'readDoc', 'removeLater', 'where', 'renameTask', 'removeTask', 'saveSettings', 'models', 'flowDefs', 'saveFlowDef', 'copyFlowDef', 'resetFlowDef', 'fileAt'] as const;
const pages = new Map<number, { done(r: PageResult | WalkResult): void; fail(e: Error): void }>();
let engine: Engine | undefined, nextPage = 0;
const inPage = <T extends PageResult | WalkResult>(check: PageCheck | WalkCheck) => new Promise<T>((done, fail) => { const id = ++nextPage; pages.set(id, { done: done as (r: PageResult | WalkResult) => void, fail }); post({ type: 'page', id, check }); });

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
process.on('exit', endAll);
process.once('SIGTERM', () => process.exit());
process.on('unhandledRejection', (e) => console.error('[engine]', e));

async function handle(m: ToEngine) {
  if (m.type === 'start') {
    forgetLauncher();
    // 读登录 shell 可能要几秒，不让界面等它；用到命令的地方会等
    useNetwork((url, o) => net.fetch(url, o)); void findTools(m.toolsDir);
    // 端到端测试用假 agent 代替真实的 agent；打包后的程序会忽略这个变量
    const fake = process.env.WAYLO_TEST_AGENT, state: Record<string, 'ready' | 'login' | 'missing'> = { Claude: process.env.WAYLO_TEST_NEW ? 'missing' : 'ready', Codex: process.env.WAYLO_TEST_NEW ? 'login' : process.env.WAYLO_TEST_BOTH ? 'ready' : 'missing' };
    const provider: AgentProvider = fake
      ? { check: async (n) => state[n]!, install: async (n) => { await pause(2500); state[n] = 'login'; }, login: async (n, _key, signal) => { await pause(2500); signal.throwIfAborted(); if (n === 'Codex') throw new Error('Codex 登录没有完成，可以再试一次。'); state[n] = 'ready'; }, open: (n, cwd, o) => AcpAgent.open(n, cwd, { command: 'node', args: [fake], env: {}, modes: [], ...o }) }
      : new LocalAgents(m.bootFile);
    // 命令的位置找齐以后再用
    const after = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A) => { await toolsFound(); return fn(...a); };
    engine = new Engine(m.dataDir, { check: after(provider.check.bind(provider)), open: after(provider.open.bind(provider)), install: after(provider.install.bind(provider)), login: after(provider.login.bind(provider)) }, {
      emit: (event) => post({ type: 'event', event }),
      checkPage: (check) => inPage<PageResult>(check), walkPage: (check) => inPage<WalkResult>(check),
    });
    post({ type: 'ready' }); post({ type: 'event', event: { type: 'settings', settings: engine.store.settings() } });
  } else if (m.type === 'page') {
    const p = pages.get(m.id); pages.delete(m.id);
    if (m.result) p?.done(m.result); else p?.fail(new Error(m.error));
  } else if (m.type === 'close') { await engine?.close().catch(() => {}); endAll(); post({ type: 'closed' }); }
  else {
    try {
      const name = METHODS.find((x) => x === m.method); if (!engine || !name) throw new Error('不支持的操作');
      const fn = engine[name] as (...a: unknown[]) => Promise<unknown>;
      post({ type: 'reply', id: m.id, result: await fn.apply(engine, m.args) });
    } catch (e) { post({ type: 'reply', id: m.id, error: e instanceof Error ? e.message : String(e) }); }
  }
}
port.on('message', (e) => void handle(e.data as ToEngine));
