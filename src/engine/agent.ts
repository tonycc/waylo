import * as acp from '@agentclientprotocol/sdk';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { AgentInfo, AgentName, ModelInfo } from '../shared/types.ts';
import { version } from '../../package.json' with { type: 'json' };
import { childEnv } from './env.ts';
import type { Picture } from './files.ts';
import { end, run, start, which } from './proc.ts';

const resolver = createRequire(import.meta.url);
/** 打包后，需要单独运行的文件在 app.asar.unpacked 里 */
const real = (p: string) => p.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
const pkgDir = (name: string) => real(dirname(resolver.resolve(name + '/package.json')));

export interface ToolCall { id: string; title: string; kind?: string; status?: string; paths: string[] }
export interface AgentEvents { text(chunk: string): void; tool(call: ToolCall): void }

export interface Launch {
  command: string; args: string[]; env: Record<string, string>;
  /** 按顺序使用第一个可用的模式 */
  modes: string[];
  readOnly?: boolean;
  /** 指定的模型；没有这个模型时用 AI 自己的设置 */
  model?: string;
  meta?: Record<string, unknown>;
}

/** 引擎只通过这个接口使用 agent，不关心背后是不是 ACP */
export interface Agent {
  readonly name: AgentName;
  readonly busy: boolean;
  /** 进程还在，可以接着说 */
  readonly alive: boolean;
  /** 可以选的模型 */
  readonly models: ModelInfo[];
  /** 这次对话用掉了多少容量，0 到 100 */
  onRoom?: (percent: number) => void;
  prompt(text: string, on: AgentEvents, pictures?: Picture[]): Promise<{ text: string; stopped: boolean }>;
  cancel(): Promise<void>;
  close(): Promise<void>;
}
export interface AgentProvider {
  check(name: AgentName): Promise<AgentInfo['status']>;
  open(name: AgentName, cwd: string, o?: OpenAgent): Promise<Agent>;
  /** 运行官方的安装程序 */
  install(name: AgentName, signal: AbortSignal): Promise<void>;
  /** 运行 AI 自己的登录命令，由它打开网页。Waylo 不经手账号和密码。key：用按量付费的 API 账号 */
  login(name: AgentName, key: boolean, signal: AbortSignal): Promise<void>;
}
export interface OpenAgent {
  /** 只看不改，直接在用户的项目里使用 */
  readOnly?: boolean;
  model?: string;
  /** 沿用个人的全局设置 */
  personal?: boolean;
}

export class NeedLogin extends Error {}

const TIMEOUT = 20 * 60_000, OPEN_TIMEOUT = 90_000, SETUP_TIMEOUT = 10 * 60_000;
const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(what + '超时')), ms); })]).finally(() => clearTimeout(t));
};

export class AcpAgent implements Agent {
  busy = false;
  alive = true;
  models: ModelInfo[] = [];
  onRoom?: (percent: number) => void;
  private child: ChildProcess;
  private link: acp.ClientConnection;
  private dead: Promise<never>;
  private err = '';
  private session = '';
  /** 能不能看图片 */
  private sees = false;
  private text = '';
  /** 最后一次动作之后的文字才是回复，之前的是过程中的说明 */
  private cut = 0;
  private on?: AgentEvents;
  private tools = new Map<string, ToolCall>();

  private constructor(readonly name: AgentName, private cwd: string, private launch: Launch) {
    this.child = start(launch.command, launch.args, { cwd, env: childEnv(launch.env), stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr!.on('data', (b: Buffer) => { this.err = (this.err + b).slice(-3000); });
    this.child.stdin!.on('error', () => {});
    this.dead = new Promise<never>((_, no) => {
      this.child.once('error', no);
      this.child.once('exit', () => no(new Error(`${name} 意外退出。${this.err.trim().slice(-500)}`)));
    });
    this.dead.catch(() => { this.alive = false; });
    this.link = acp.client({ name: 'waylo' })
      .onRequest('session/request_permission', ({ params }) => this.permit(params))
      .onNotification('session/update', ({ params }) => this.update(params.update))
      .connect(acp.ndJsonStream(Writable.toWeb(this.child.stdin!), Readable.toWeb(this.child.stdout!) as ReadableStream<Uint8Array>));
  }

  static async open(name: AgentName, cwd: string, launch: Launch): Promise<AcpAgent> {
    const a = new AcpAgent(name, cwd, launch);
    try {
      const hello = await a.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'waylo', title: 'Waylo', version } });
      a.sees = !!hello.agentCapabilities?.promptCapabilities?.image;
      const s = await a.request('session/new', { cwd, mcpServers: [], ...(launch.meta && { _meta: launch.meta }) });
      a.session = s.sessionId;
      await a.setMode(s); await a.setModel(s);
      return a;
    } catch (e) { await a.close(); throw explain(name, e); }
  }

  private async setMode(s: acp.NewSessionResponse): Promise<void> {
    const modes = s.modes?.availableModes.map((m) => m.id) ?? [];
    const direct = this.launch.modes.find((m) => modes.includes(m));
    if (direct) { await this.request('session/set_mode', { sessionId: this.session, modeId: direct }); return; }
    const option = s.configOptions?.find((o) => o.category === 'mode');
    const values = option && 'options' in option ? option.options.flatMap((o) => ('options' in o ? o.options : [o])).map((o) => o.value) : [];
    const wanted = this.launch.modes.find((m) => values.includes(m));
    if (option && wanted) await this.request('session/set_config_option', { sessionId: this.session, configId: option.id, value: wanted });
    else if (this.launch.modes.length) throw new Error(`${this.name} 没有可用的工作模式`);
  }

  private async setModel(s: acp.NewSessionResponse): Promise<void> {
    const option = s.configOptions?.find((o) => o.category === 'model'); if (!option || !('options' in option)) return;
    this.models = option.options.flatMap((o) => ('options' in o ? o.options : [o])).map((o) => ({ id: o.value, name: o.name }));
    const { model } = this.launch; if (!model || model === option.currentValue || !this.models.some((m) => m.id === model)) return;
    await this.request('session/set_config_option', { sessionId: this.session, configId: option.id, value: model });
  }

  private request<M extends acp.AgentRequestMethod>(method: M, params: acp.AgentRequestParamsByMethod[M], ms = OPEN_TIMEOUT): Promise<acp.AgentRequestResponsesByMethod[M]> {
    const p = this.link.agent.request(method, params) as Promise<acp.AgentRequestResponsesByMethod[M]>;
    p.catch(() => {});
    return within(Promise.race([p, this.dead]), ms, `${this.name} 回应`);
  }

  /** 只同意改独立副本里的文件；其他请求一律拒绝，不让用户判断 */
  private permit(params: acp.RequestPermissionRequest): acp.RequestPermissionResponse {
    const call = params.toolCall, known = this.tools.get(call.toolCallId);
    const kind = call.kind ?? known?.kind, paths = call.locations?.map((l) => l.path) ?? known?.paths ?? [];
    const inside = (p: string) => { const r = relative(this.cwd, resolve(this.cwd, p)); return !!r && !r.startsWith('..') && !isAbsolute(r); };
    const yes = !this.launch.readOnly && kind === 'edit' && paths.length > 0 && paths.every(inside);
    const option = params.options.find((o) => o.kind === (yes ? 'allow_once' : 'reject_once'));
    return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
  }

  private update(u: acp.SessionUpdate): void {
    if (u.sessionUpdate === 'usage_update') { if (u.size > 0) this.onRoom?.(Math.min(100, Math.round((u.used / u.size) * 100))); return; }
    if (!this.on) return;
    if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') { this.text += u.content.text; this.on.text(u.content.text); }
    else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const old = this.tools.get(u.toolCallId);
      if (!old) this.cut = this.text.length;
      const call: ToolCall = { id: u.toolCallId, title: u.title ?? old?.title ?? '', kind: u.kind ?? old?.kind, status: u.status ?? old?.status, paths: u.locations?.map((l) => l.path) ?? old?.paths ?? [] };
      this.tools.set(call.id, call); this.on.tool(call);
    }
  }

  async prompt(text: string, on: AgentEvents, pictures: Picture[] = []): Promise<{ text: string; stopped: boolean }> {
    this.busy = true; this.on = on; this.text = ''; this.cut = 0;
    try {
      const r = await this.request('session/prompt', { sessionId: this.session, prompt: [{ type: 'text', text }, ...(this.sees ? pictures : []).map((p) => ({ type: 'image' as const, ...p }))] }, TIMEOUT);
      const reply = this.text.slice(this.cut);
      return { text: reply.trim() ? reply : this.text, stopped: r.stopReason === 'cancelled' };
    } catch (e) { throw explain(this.name, e); } finally { this.busy = false; this.on = undefined; this.tools.clear(); }
  }
  async cancel(): Promise<void> { if (this.busy) await this.link.agent.notify('session/cancel', { sessionId: this.session }); }
  async close(): Promise<void> { this.alive = false; await end(this.child, 3000); }
}

function explain(name: string, e: unknown): Error {
  console.error(`[${name}]`, e); // 原文留在终端里，界面只说大白话
  const code = (e as { code?: number })?.code, text = e instanceof Error ? e.message : String(e);
  return code === -32000 || /auth.?required|not logged in|please run \/login|unauthorized|401/i.test(text) ? new NeedLogin(`${name} 还没有登录`) : new Error(/connection closed|意外退出/i.test(text) ? `${name} 意外退出了` : text);
}

/** 使用用户电脑上的 Claude Code，以及 Codex 适配器自带的 Codex */
export class LocalAgents implements AgentProvider {
  /** bootFile：agent-boot 打包后的位置 */
  constructor(private bootFile: string) {}

  /** 直接使用 Codex 的程序文件。它自带的 codex.js 会用当前的 Node 启动，在 Electron 里会变成再打开一个窗口。 */
  private codexBin(): string {
    const codex = createRequire(createRequire(join(pkgDir('@agentclientprotocol/codex-acp'), 'package.json')).resolve('@openai/codex/package.json'));
    const vendor = join(real(dirname(codex.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`))), 'vendor');
    const file = readdirSync(vendor).map((t) => join(vendor, t, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')).find((f) => existsSync(f));
    if (!file) throw new Error('没有找到 Codex');
    return file;
  }
  private node = (file: string, ...args: string[]) => ({ command: process.execPath, args: [this.bootFile, file, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } });

  async check(name: AgentName): Promise<AgentInfo['status']> {
    if (name === 'Claude') {
      const bin = await which('claude'); if (!bin) return 'missing';
      const r = await run(bin, ['auth', 'status', '--json'], homedir(), { timeout: 15_000 });
      // 只看有没有登录，不读取账号信息
      const logged = r.out.match(/"loggedIn"\s*:\s*(true|false)/)?.[1];
      return logged === 'true' ? 'ready' : logged === 'false' ? 'login' : r.ok ? 'ready' : 'broken';
    }
    let file: string; try { file = this.codexBin(); } catch { return 'missing'; }
    const r = await run(file, ['login', 'status'], homedir(), { timeout: 15_000 });
    return r.ok && !/not logged in/i.test(r.out) ? 'ready' : /not logged in/i.test(r.out) ? 'login' : 'broken';
  }

  async install(name: AgentName, signal: AbortSignal): Promise<void> {
    if (name !== 'Claude') throw new Error('Codex 是 Waylo 自带的，现在却找不到。请重新安装 Waylo。');
    const r = process.platform === 'win32' ? await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; irm https://claude.ai/install.ps1 | iex"], homedir(), { timeout: SETUP_TIMEOUT, signal })
      : await run('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'], homedir(), { timeout: SETUP_TIMEOUT, signal });
    signal.throwIfAborted();
    if (await which('claude')) return;
    console.error('[Claude] 安装', r.out.slice(-1500));
    throw new Error('Claude Code 没有装好。请检查网络后再试一次；所在地区不在 Anthropic 支持范围内时，也会装不上。');
  }
  async login(name: AgentName, key: boolean, signal: AbortSignal): Promise<void> {
    const r = name === 'Claude' ? await run(await which('claude'), ['auth', 'login', ...(key ? ['--console'] : [])], homedir(), { timeout: SETUP_TIMEOUT, signal, hold: true })
      : await run(this.codexBin(), ['login'], homedir(), { timeout: SETUP_TIMEOUT, signal });
    signal.throwIfAborted();
    // 输出里可能有登录网址，不写进日志
    if (!r.ok) throw new Error(r.stopped ? '等了太久，登录没有完成。可以再试一次。' : `${name} 登录没有完成，可以再试一次。`);
  }

  async open(name: AgentName, cwd: string, { readOnly = false, model, personal }: OpenAgent = {}): Promise<Agent> {
    const H = homedir();
    if (name === 'Claude') {
      const n = this.node(join(pkgDir('@agentclientprotocol/claude-agent-acp'), 'dist', 'index.js')), bin = await which('claude');
      return AcpAgent.open(name, cwd, {
        ...n, env: { ...n.env, ...(bin && { CLAUDE_CODE_EXECUTABLE: bin }) }, modes: readOnly ? ['default'] : ['auto', 'acceptEdits'], readOnly, model,
        // 保留项目自己的说明文件。个人全局设置默认不用，可以在设置里打开
        // 不留会话记录，用户自己的 Claude Code 列表里不会出现
        meta: { claudeCode: { options: { persistSession: false, ...(readOnly && { disallowedTools: ['Edit', 'Write', 'NotebookEdit'] }), settingSources: [...(personal ? ['user'] : []), 'project', 'local'], settings: { ...(!personal && { claudeMdExcludes: [join(H, 'CLAUDE.md'), join(H, '.claude/CLAUDE.md')] }), permissions: { blockWritesOutsideWorkingDirectories: true } } } } },
      });
    }
    const n = this.node(join(pkgDir('@agentclientprotocol/codex-acp'), 'dist', 'index.js'));
    return AcpAgent.open(name, cwd, { ...n, env: { ...n.env, CODEX_PATH: this.codexBin() }, modes: readOnly ? ['read-only'] : ['workspace-write', 'agent'], readOnly, model, meta: { codex: { ephemeral: true } } }); // 临时会话：不进用户自己的 Codex 列表
  }
}
