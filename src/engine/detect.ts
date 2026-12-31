import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AppKind } from '../shared/types.ts';

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';
/** 一个项目怎么安装、启动和测试 */
export interface Recipe {
  kind: AppKind;
  name: string;
  manager: Manager;
  /** 有依赖需要安装 */
  hasDeps: boolean;
  /** 网页类项目的启动方式；static 表示只有静态文件，由 Waylo 直接提供 */
  dev?: { script: string; args: (port: number) => string[] } | 'static';
  test?: string;
}

interface Pkg { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const has = (dir: string, ...files: string[]) => files.some((f) => existsSync(join(dir, f)));

const PORT_ARGS: [RegExp, (port: number) => string[]][] = [
  [/^(vite|vite dev|vite serve|svelte-kit dev|solid-start dev|remix vite:dev|react-router dev)\b/, (p) => ['--host', '127.0.0.1', '--port', String(p), '--strictPort']],
  [/^next( dev)?\b/, (p) => ['-H', '127.0.0.1', '-p', String(p)]],
  [/^(astro( dev)?|nuxt( dev)?|nuxi dev|ng serve|vue-cli-service serve|webpack(-dev-server| serve))\b/, (p) => ['--host', '127.0.0.1', '--port', String(p)]],
];
/** 启动命令是能认出来的单个工具时，直接指定端口；否则只给 PORT 变量，再从输出里找地址。 */
export function portArgs(command: string): (port: number) => string[] {
  const c = command.trim().replace(/^(cross-env\s+)?([A-Z_]+=\S+\s+)*/, '');
  if (/[&|;]/.test(c) || /(^|\s)(--port|-p)[\s=]/.test(c)) return () => [];
  return PORT_ARGS.find(([re]) => re.test(c))?.[1] ?? (() => []);
}

export function detect(dir: string): Recipe {
  const manager: Manager = has(dir, 'pnpm-lock.yaml') ? 'pnpm' : has(dir, 'yarn.lock') ? 'yarn' : has(dir, 'bun.lock', 'bun.lockb') ? 'bun' : 'npm';
  const base = { name: basename(dir), manager };
  if (has(dir, 'pubspec.yaml')) return { ...base, kind: 'phone', hasDeps: false };
  if (!has(dir, 'package.json')) {
    if (has(dir, 'index.html')) return { ...base, kind: 'web', hasDeps: false, dev: 'static' };
    const files = readdirSync(dir);
    const phone = files.some((f) => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace')) || has(dir, 'settings.gradle', 'settings.gradle.kts');
    return { ...base, kind: phone ? 'phone' : 'other', hasDeps: false };
  }
  let pkg: Pkg = {};
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg; } catch { /* 写坏的 package.json 按没有内容处理 */ }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }, scripts = pkg.scripts ?? {};
  const test = scripts.test && !/no test specified/.test(scripts.test) ? scripts.test : undefined;
  const common = { ...base, hasDeps: Object.keys(deps).length > 0, test };
  if (deps['react-native'] || deps.expo || has(dir, 'capacitor.config.ts', 'capacitor.config.json')) return { ...common, kind: 'phone' };
  if (deps.electron || deps['@tauri-apps/cli'] || has(dir, 'src-tauri')) return { ...common, kind: 'desktop' };
  const script = ['dev', 'start', 'serve'].find((s) => scripts[s]);
  if (script) return { ...common, kind: 'web', dev: { script, args: portArgs(scripts[script]!) } };
  if (has(dir, 'index.html')) return { ...common, kind: 'web', dev: 'static' };
  return { ...common, kind: 'other' };
}

/** 先按锁定的版本安装，不改动项目文件；锁定文件缺失或过期时再用普通安装 */
export const installArgs = (dir: string, m: Manager): string[][] => {
  const plain = m === 'npm' ? ['install', '--no-audit', '--no-fund'] : ['install'];
  if (m === 'npm') return has(dir, 'package-lock.json', 'npm-shrinkwrap.json') ? [['ci', '--no-audit', '--no-fund'], plain] : [plain];
  return [['install', '--frozen-lockfile'], plain];
};
/** 给脚本传参数时，npm 需要多一个 -- */
export const scriptArgs = (m: Manager, script: string, args: string[]): string[] => ['run', script, ...(args.length && m === 'npm' ? ['--'] : []), ...args];
