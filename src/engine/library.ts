import { type Dirent, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Plan } from '../shared/types.ts';

/** 不会有设计文档的文件夹：装的组件和生成出来的内容 */
const SKIP = /^(\..*|node_modules|bower_components|vendor|dist|build|out|output|target|coverage|venv|__pycache__|Pods|DerivedData)$/i;
/** 名字或所在的文件夹说明它是原型 */
const LOOK = /prototype|wireframe|mock-?up|原型|线框|设计稿/i;
const DEEP = 6, MOST = 6000, KEEP = 200;

/** 在项目里找文档（Markdown）和原型（网页）。只看文件名，不读内容；不跟着快捷方式走 */
export function scan(root: string): { docs: string[]; looks: string[] } {
  const docs: string[] = [], looks: string[] = []; let level = [''], seen = 0;
  // 一层一层找，太大的项目也先看到靠外面的文件
  for (let deep = 0; deep < DEEP && level.length; deep++) {
    const next: string[] = [];
    for (const dir of level) {
      let list: Dirent[]; try { list = readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh')); } catch { continue; }
      for (const e of list) {
        if (++seen > MOST) return { docs: docs.slice(0, KEEP), looks: looks.slice(0, KEEP) };
        const path = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!SKIP.test(e.name)) next.push(path); }
        else if (!e.isFile() || e.name.startsWith('.')) continue;
        else if (isDoc(path)) docs.push(path);
        else if (isLook(path)) looks.push(path);
      }
    }
    level = next;
  }
  return { docs: docs.slice(0, KEEP), looks: looks.slice(0, KEEP) };
}
export const isDoc = (file: string) => /^\.(md|markdown)$/i.test(extname(file));
export const isLook = (file: string) => /^\.html?$/i.test(extname(file)) && LOOK.test(file);
export const changedAt = (file: string) => { try { return Math.round(statSync(file).mtimeMs); } catch { return 0; } };

/** 把方案写成一篇文档 */
export function planText(p: Plan): string {
  const part = (title: string, list?: string[]) => (list?.length ? `## ${title}\n\n${list.map((x) => `- ${x}`).join('\n')}` : '');
  return [`# ${p.title}`, part('做什么', p.do), part('这次不做', p.not), part('数据规则', p.rules),
    `## ${p.items.length > 1 ? `分 ${p.items.length} 个任务` : '一次做完'}\n\n${p.items.map((x, i) => `### ${i + 1}. ${x.title}\n\n${x.do.map((d) => `- ${d}`).join('\n')}${x.try ? `\n\n怎么试：${x.try}` : ''}`).join('\n\n')}`].filter(Boolean).join('\n\n');
}
