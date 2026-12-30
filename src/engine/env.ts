import { execFile } from 'node:child_process';
import { delimiter } from 'node:path';

/**
 * 从访达或程序坞打开的应用拿不到终端里的 PATH，会找不到 node、npm 和 claude。
 * 这里用用户的登录 shell 读一次。
 */
export async function loadShellPath(): Promise<void> {
  if (process.platform === 'win32') return;
  const shell = process.env.SHELL || '/bin/sh';
  const out = await new Promise<string>((done) => {
    execFile(shell, ['-ilc', 'printf "<<%s>>" "$PATH"'], { timeout: 5000 }, (_err, stdout) => done(String(stdout ?? '')));
  });
  const found = out.match(/<<(.+)>>/s)?.[1];
  if (!found) return;
  const all = [...found.split(delimiter), ...(process.env.PATH ?? '').split(delimiter)].filter(Boolean);
  process.env.PATH = [...new Set(all)].join(delimiter);
}

/**
 * 给子进程用的环境变量。去掉 Electron 自己的变量，以及从另一个 Claude 会话里启动时带来的会话变量；
 * CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO 是宿主加的限制，必须保留。
 */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = 'CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO';
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'ELECTRON_RUN_AS_NODE' || k === 'ELECTRON_RENDERER_URL' || k === 'NODE_ENV' || k === 'NODE_ENV_ELECTRON_VITE') continue;
    if (k !== keep && (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_AGENT_SDK_VERSION')) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}
