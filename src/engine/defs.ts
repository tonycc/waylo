import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentName, FlowDef, FlowInfo, When } from '../shared/types.ts';

/** 做新项目，或者给已有的项目加新功能 */
export type FlowKind = 'new' | 'feature';
const KINDS: FlowKind[] = ['feature', 'new'], AGENTS: AgentName[] = ['Claude', 'Codex'], WHEN: When[] = ['always', 'auto', 'never'];
const PLACE = '.waylo/flows';
const make = (name: string): FlowDef => ({ name, plan: {}, proto: { when: 'auto' }, split: { when: 'auto' }, build: {}, check: { max: 2, review: true, walk: true }, try: 'each', pr: false });
const DEFAULTS: Record<FlowKind, FlowDef> = { feature: make('加新功能'), new: make('做新项目') };
const isKind = (id: string): id is FlowKind => id === 'feature' || id === 'new';
const fallback = (id: string) => (isKind(id) ? DEFAULTS[id] : { ...DEFAULTS.feature, name: '我的流程' });
const fileOf = (dir: string, id: string) => { if (!/^[\w-]{1,40}$/.test(id)) throw new Error('没有找到这套流程'); return join(dir, PLACE, `${id}.json`); };

/** 把文件或界面给的内容整理成一套流程。写得不对时用大白话说明原因 */
export function shapeDef(x: unknown, or: FlowDef): FlowDef {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('文件格式不对');
  const j = x as Record<string, unknown>;
  const part = (k: string, name: string): Record<string, unknown> => { const v = j[k]; if (v === undefined) return {}; if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`“${name}”的写法不对`); return v as Record<string, unknown>; };
  const who = (v: unknown, where: string) => { if (v === undefined || v === null || v === 'auto') return {}; const a = AGENTS.find((n) => n === v); if (!a) throw new Error(`“${where}”只能由 Claude 或 Codex 来做`); return { who: a }; };
  const note = (v: unknown) => (typeof v === 'string' && v.trim() ? { note: v.trim().slice(0, 2000) } : {});
  const when = (v: unknown, where: string, old: When): When => { if (v === undefined) return old; const w = WHEN.find((n) => n === v); if (!w) throw new Error(`“${where}”只能是总是有、需要时才有或不要`); return w; };
  const yes = (v: unknown, where: string, old: boolean) => { if (v === undefined) return old; if (typeof v !== 'boolean') throw new Error(`“${where}”只能是开启或关闭`); return v; };
  const plan = part('plan', '方案'), proto = part('proto', '原型'), split = part('split', '拆任务'), build = part('build', '开发'), check = part('check', '检查');
  const max = check.max ?? or.check.max;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 3) throw new Error('退回次数只能是 1 到 3');
  if (j.try !== undefined && j.try !== 'each' && j.try !== 'end') throw new Error('“试用”只能是每个任务都试，或全部做完再试一次');
  return {
    name: typeof j.name === 'string' && j.name.trim() ? j.name.trim().slice(0, 20) : or.name,
    plan: { ...who(plan.who, '方案'), ...note(plan.note) },
    // 以前的写法：prototype 是 true 或 false
    proto: { when: when(proto.when ?? (typeof j.prototype === 'boolean' ? (j.prototype ? 'always' : 'never') : undefined), '原型', or.proto.when), ...who(proto.who, '原型'), ...note(proto.note) },
    split: { when: when(split.when, '拆任务', or.split.when), ...note(split.note) },
    build: { ...who(build.who, '开发'), ...note(build.note) },
    check: { ...who(check.who, '检查'), ...note(check.note), max, review: yes(check.review, '另一个 AI 的检查', or.check.review), walk: yes(check.walk, '试用前先操作一遍', or.check.walk) },
    try: j.try ?? or.try, pr: yes(j.pr, '提交 PR', or.pr),
  };
}

/** 读出项目自己的流程。写得不对时返回原因，由调用方改用默认流程。 */
export function readDef(dir: string, id: string = 'feature'): { def: FlowDef; problem?: string } {
  const file = fileOf(dir, id), or = fallback(id);
  if (!existsSync(file)) return { def: or };
  try { return { def: shapeDef(JSON.parse(readFileSync(file, 'utf8')), or) }; } catch (e) { return { def: or, problem: e instanceof SyntaxError ? '文件格式不对' : (e as Error).message }; }
}
export function listDefs(dir: string): FlowInfo[] {
  const place = join(dir, PLACE), own = existsSync(place) ? readdirSync(place).filter((f) => /^[\w-]{1,40}\.json$/.test(f)).map((f) => f.slice(0, -5)).filter((id) => !isKind(id)).sort() : [];
  return [...KINDS, ...own].map((id) => { const r = readDef(dir, id); return { id, own: !isKind(id), changed: !!r.problem || JSON.stringify({ ...r.def, name: '' }) !== JSON.stringify({ ...fallback(id), name: '' }), ...r }; });
}
export function writeDef(dir: string, id: string, def: FlowDef): void {
  const file = fileOf(dir, id), clean = shapeDef(def, fallback(id));
  if (isKind(id) && JSON.stringify(clean) === JSON.stringify(DEFAULTS[id])) { rmSync(file, { force: true }); return; }
  mkdirSync(join(dir, PLACE), { recursive: true }); writeFileSync(file, JSON.stringify(clean, null, 2) + '\n');
}
export function copyDef(dir: string, id: string): string {
  const all = listDefs(dir), { def } = readDef(dir, id); let n = 1; while (all.some((f) => f.id === `flow-${n}`)) n++;
  let name = `${def.name.slice(0, 16)} 副本`; for (let i = 2; all.some((f) => f.def.name === name); i++) name = `${def.name.slice(0, 14)} 副本 ${i}`;
  writeDef(dir, `flow-${n}`, { ...def, name }); return `flow-${n}`;
}
export function resetDef(dir: string, id: string, keep: boolean): void {
  const { def } = readDef(dir, id); rmSync(fileOf(dir, id), { force: true });
  if (keep && !isKind(id)) writeDef(dir, id, { ...fallback(id), name: def.name });
}
