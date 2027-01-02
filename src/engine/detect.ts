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
  /** 桌面应用的启动方式。没有 script 时直接用 electron 打开项目；ports 是启动命令写死的端口，被占着就不能启动 */
  app?: { script?: string; ports: number[] };
  test?: string;
}

interface Pkg { name?: string; main?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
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

/** 把脚本里“再运行另一个脚本”的部分展开，才看得出最后启动的是什么 */
function expand(scripts: Record<string, string>, name: string, depth = 0): string {
  const own = scripts[name] ?? ''; if (depth > 4) return own;
  return own + [...own.matchAll(/(?:npm run|pnpm run|pnpm|yarn run|yarn|bun run|npm:)\s*([\w:.-]+)|(?:run-[ps]|npm-run-all)((?:\s+[\w:.-]+)+)/g)]
    .flatMap((m) => (m[1] ?? m[2]!).trim().split(/\s+/)).filter((x) => x !== name && scripts[x]).map((x) => ` & ${expand(scripts, x, depth + 1)}`).join('');
}
const ELECTRON = /(^|[\s/"'\\&;])(electron(\.cmd)?(?=\s+[^\s&|;])|electronmon|electron-vite(?!\s+(build|preview))|electron-forge(\s+|-)start)/;
/** Electron Forge 的 webpack 插件总是用固定的两个端口，可以在它的设置里改 */
function forgePorts(dir: string): number[] {
  const file = ['js', 'ts', 'cjs', 'mjs'].map((x) => join(dir, `forge.config.${x}`)).find((f) => existsSync(f)), text = file ? readFileSync(file, 'utf8') : '';
  return [Number(text.match(/\bport:\s*(\d+)/)?.[1] ?? 3000), Number(text.match(/\bloggerPort:\s*(\d+)/)?.[1] ?? 9000)];
}
/** 哪个命令会打开应用的窗口。目前支持 Electron */
function appOf(dir: string, pkg: Pkg, deps: Record<string, string>): Recipe['app'] {
  const scripts = pkg.scripts ?? {}, first = ['dev', 'start', 'electron:dev', 'electron-dev', 'dev:electron', 'electron:start', 'start:electron', 'electron', 'serve'];
  for (const s of [...first, ...Object.keys(scripts).filter((x) => !first.includes(x) && !/build|pack|dist|make|publish|release|test|lint|install|preview/i.test(x))]) {
    if (!scripts[s]) continue;
    const all = expand(scripts, s); if (!ELECTRON.test(all) && !(deps['vite-plugin-electron'] && /(^|\s)vite(\s|$)/.test(all))) continue;
    // 同时启动网页服务和窗口时，窗口只会去找固定的端口
    const said = [...all.matchAll(/(?:localhost|127\.0\.0\.1|tcp|--port|-p|PORT)[:=\s]+(\d{4,5})\b/g)].map((m) => Number(m[1])), pair = /concurrently|npm-run-all|run-p|(^|[^&])&([^&]|$)/.test(all);
    const usual = !pair ? [] : /(^|\s|")vite\b/.test(all) ? [5173] : /react-scripts|next/.test(all) ? [3000] : [];
    return { script: s, ports: [...new Set(said.length ? said : deps['@electron-forge/plugin-webpack'] ? forgePorts(dir) : usual)] };
  }
  return pkg.main && has(dir, pkg.main) || has(dir, 'index.js') ? { ports: [] } : undefined;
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
  if (deps.electron || deps['@tauri-apps/cli'] || has(dir, 'src-tauri')) return { ...common, kind: 'desktop', app: deps.electron ? appOf(dir, pkg, deps) : undefined };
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
