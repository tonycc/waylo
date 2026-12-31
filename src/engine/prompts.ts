import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from './files.ts';
import type { AgentName, Attached, Message, Picked, Plan, PlanItem } from '../shared/types.ts';

const KINDS = ['small', 'question', 'feature', 'unclear', 'plan', 'adjust', 'replan', 'built', 'review'] as const;
export type Kind = (typeof KINDS)[number];
export interface Answer {
  kind?: Kind; title?: string; did: string[]; text: string;
  plan?: Plan;
  /** 怎么试用；不同意检查意见的理由 */
  how?: string; disagree?: string;
  /** 检查结论 */
  pass?: boolean; issues?: string[];
  /** 少见的情况：告诉用户，但不退回修改 */
  rare?: string[];
}

const RULES = `请先判断这句话属于哪一种，再按对应的方式做：
- small（小改动）：调整现有界面的文字、颜色、大小、间距、顺序、显示或隐藏；或者修一个小问题，例如报错、显示不对、点了没反应。直接改好。
- question（提问）：先看项目文件，再直接回答，不要修改任何文件。
- feature（新功能，或其他更大的改动，例如增加页面、保存新数据、改变操作方式、改登录或付款）：不要修改任何文件，用一两句话说明为什么这不是小改动。
- unclear（看不出要改哪里）：不要修改任何文件，只问一个最关键的问题。

做小改动时：
- 修问题时先找到原因，再用最小的改动修好。如果发现要大改，就按 feature 处理。
- 只改和这句话有关的地方，不要顺手改别的。
- did 里写清楚改的是界面上哪个部分，例如“报名按钮里的文字”，不要写“上面的字”这种有歧义的话。
- 不要安装依赖，不要提交代码或建立分支，也不需要启动应用。改完后 Waylo 会打开应用检查。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写这个 JSON：
{"kind":"small","title":"不超过 12 个字的任务名","did":["用大白话写改了什么，每条一句"]}`;

const CHAT = (big: string) => `这一步只看不改：不要修改任何文件，也不要运行会改动项目的命令。
用户说的默认就是当前文件夹里的这个项目。没有点明时，也先到项目文件里找，不要反问是哪个项目。
请先判断这句话属于哪一种：
- question（提问或讨论）：先看项目里相关的文件，再给出答案或建议。必须写出答案本身，不要只说明这是一个提问。用户说“先别动手”时也属于这一种。
- small（小改动）：想马上调整现有界面的文字、颜色、大小、间距、顺序、显示或隐藏；或者说出一个小问题，希望修好，例如报错、显示不对、点了没反应。不用细看代码，也不用回答，马上只写下面的 JSON，Waylo 会另外安排修改。
${big}
- unclear（看不出想要什么）：只问一个最关键的问题。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后只写一个 JSON。plan 用它自己的格式，其他用：
{"kind":"question","title":"不超过 12 个字的任务名"}`;
const PLAN = `- plan（新功能，或其他更大的改动，例如增加页面、保存新数据、改变操作方式、改登录或付款）：先看相关的文件和之前的对话。
  还有会影响做法的关键问题时，先按 unclear 只问一个；已经清楚，或者用户让你来定时，给出方案。已经有方案、用户又提了意见时，给出改好的完整方案。
  方案只写用户要的，不要自己加功能；你觉得有用但用户没提的，写进 not。内容少就只分一个任务，最多 5 个；每个任务做完都能单独打开试用，后面的任务可以用到前面的。
  正文最多写一句话，然后写这个 JSON：
  {"kind":"plan","plan":{"title":"不超过 12 个字的功能名","do":["做什么，用户能看懂"],"not":["这次不做什么"],"items":[{"title":"任务名","do":["这个任务具体要做到什么"],"try":"做好后怎么试：打开哪里、点什么、应该看到什么"}]}}`;
const FEATURE = (doing: string) => `- feature（新功能，或其他更大的改动，例如增加页面、保存新数据、改变操作方式、改登录或付款）：用一两句话说明要做什么、为什么不是小改动。现在正在做“${doing}”，这件事会先记下来。`;
export const PLAN_AGAIN = `这是一个新功能或较大的改动，请不要动手，按下面的方式回答：\n${PLAN}\n还需要问用户时，正文只写一个问题，最后写 {"kind":"unclear"}。`;

export const ANSWER = '你还没有回答用户。请查看项目文件，用简短的大白话直接回答用户刚才说的话，最后一行照旧写 JSON。';

/** Codex 只读 AGENTS.md，Claude Code 只读 CLAUDE.md。项目只写了其中一个时，把内容转给另一个。 */
function conventions(dir: string, agent: AgentName): string {
  const [own, other] = agent === 'Claude' ? ['CLAUDE.md', 'AGENTS.md'] : ['AGENTS.md', 'CLAUDE.md'];
  if (existsSync(join(dir, own)) || !existsSync(join(dir, other))) return '';
  return `这个项目的约定（来自 ${other}）：\n${readFileSync(join(dir, other), 'utf8').slice(0, 8000)}\n\n`;
}

function history(messages: Message[]): string {
  const lines = messages.flatMap((m) => m.kind === 'me' ? [`用户：${m.text}${m.files?.length ? `（附了 ${m.files.map((f) => f.name).join('、')}）` : ''}`] : m.kind === 'say' ? [`回复：${m.text}`] : m.kind === 'plan' ? [`给出的方案：${JSON.stringify(m.plan)}`] : m.kind === 'ask' ? [`问用户：${m.title}`] : m.kind === 'done' ? [`已完成：${m.title}`] : []).slice(-12);
  return lines.length ? `这个任务之前的对话：\n${lines.join('\n').slice(-6000)}\n\n` : '';
}

interface Said { text: string; picked?: Picked; page: string; files?: Attached[]; /** 文件已经放进副本 */ placed?: boolean }
interface First extends Said { dir: string; agent: AgentName; before: Message[] }
export const firstPrompt = (o: First): string => conventions(o.dir, o.agent) + history(o.before) + nextPrompt(o);
export const chatPrompt = (o: First & { big?: boolean; busy?: string }): string => conventions(o.dir, o.agent) + history(o.before) + said(o) + CHAT(o.busy ? FEATURE(o.busy) : PLAN) + (o.big ? '\n\n已经确认这不是小改动，请按 plan 或 unclear 来回答，不要用 small。' : '');
export const nextPrompt = (o: Said): string => said(o) + RULES;
function said(o: Said): string {
  const seen = o.page && o.page !== '/' ? `用户正在看的页面：${o.page}\n` : '';
  const pick = o.picked ? `用户在页面上点选了这个位置：${o.picked.selector}\n${o.picked.html}\n` : '';
  return `用户说：\n“${o.text}”\n\n${seen}${pick}${seen || pick ? '\n' : ''}${describe(o.files ?? [], !!o.placed)}`;
}
export const fixPrompt = (issues: string[]): string =>
  `Waylo 打开应用检查后发现：\n- ${issues.join('\n- ')}\n\n请修好这些问题，仍然只改和用户要求有关的地方。最后一行照旧写 JSON。`;

// ---------- 开发流程 ----------
const list = (a: string[]) => a.map((x) => `- ${x}`).join('\n');
function planText(plan: Plan, at: number): string {
  const item = plan.items[at]!, mark = (i: number) => (i < at ? '（已经做好并用上）' : i === at ? '（现在做这个）' : '（以后做，现在不要做）');
  return `用户已经确认的方案：${plan.title}
做什么：
${list(plan.do)}
${plan.not.length ? `这次不做：\n${list(plan.not)}\n` : ''}${plan.items.length > 1 ? `分成这些任务：\n${plan.items.map((x, i) => `${i + 1}. ${x.title}${mark(i)}`).join('\n')}\n` : ''}
当前任务：${item.title}
${list(item.do)}
做好后用户会这样试：${item.try}
`;
}

interface Doing { dir: string; agent: AgentName; plan: Plan; at: number; before: Message[]; extra?: string; files: Attached[] }
export function buildPrompt(o: Doing & { first: boolean; issues: string[]; notes: string[]; started: boolean }): string {
  const head = (o.first ? conventions(o.dir, o.agent) + history(o.before) : '') + planText(o.plan, o.at) + (o.first && o.started ? '\n这个任务已经做了一部分，请先看现在的代码，在它的基础上接着做。\n' : '');
  const fix = o.issues.length ? `\n检查后发现这些问题，请修好：\n${list(o.issues)}\n如果你确定某个问题不成立，就不要为它改代码，在 disagree 里用大白话写明理由。\n` : '';
  const more = o.notes.length ? `\n用户又补充了：\n${list(o.notes)}\n` : '';
  return `${head}${describe(o.files, true)}${fix}${more}${o.extra ? `\n用户对开发的特别要求：${o.extra}\n` : ''}
请开发当前任务：
- 只做当前任务，不要做方案里没有的，也不要提前做后面的任务。
- 沿用项目现有的写法和样子。确实需要新组件时才加，写进 package.json 就行，Waylo 会安装。
- 不要提交代码或建立分支，不需要启动应用。做完后 Waylo 会打开应用检查，再对照方案检查一遍。
- 有一件事不问清楚就没法做对时，才停下来问用户。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写 JSON：
{"kind":"built","did":["做了什么，每条一句，写清是界面上哪个部分"],"how":"请用户怎么试：打开哪里、点什么、应该看到什么","disagree":""}
要问用户时，正文写问题，JSON 写 {"kind":"unclear"}`;
}

export function reviewPrompt(o: Doing & { diff: string; changed: string[]; /** 上次检查提出的问题 */ asked?: string[] }): string {
  return `${conventions(o.dir, o.agent)}${history(o.before)}${planText(o.plan, o.at)}
${describe(o.files, true)}当前任务已经做完，请你检查。你只提问题，不要修改任何文件。
${o.extra ? `用户对检查的特别要求：${o.extra}\n` : ''}
改动的文件：
${list(o.changed)}

改动内容${o.diff.length > 60_000 ? '（太长，只列出前面一部分，其余请看文件）' : ''}：
${o.diff.slice(0, 60_000)}

${o.asked?.length ? `上次检查提出了这些问题，开发的 AI 已经改过：
${list(o.asked)}
这次只核对两件事：这些问题有没有修好，这次修改有没有弄坏别的。不要再从头找新问题。

` : ''}请看相关的代码，逐条对照：
- 当前任务要做到的，每一条是不是真的能用，包括空内容、重复操作、填错内容这些常见情况。
- 有没有弄坏原来的功能，有没有漏洞会让数据丢失或泄露。
- 有没有做了方案和用户补充里都没有的功能。有就列为问题，要求去掉。
issues 只列必须修的：没有做到方案里写的，或者正常使用就会遇到的问题，说清楚在什么情况下会怎样。
少见的情况（例如浏览器禁止保存数据、同时开两个页面操作）写进 rare，最多 2 条，不算没通过；没有就留空。可能泄露数据、弄丢已有数据的，不管多少见都写进 issues。
不要提写法、命名、风格上的建议，也不要提以后的任务。拿不准的不要列。
- issues 和 rare 会给没有开发经验的用户看：只说在界面上怎么操作、会怎样，不写文件名、函数名和技术词。

回复的最后单独一行，只写 JSON。没有问题：
{"kind":"review","pass":true,"issues":[],"rare":[]}
有问题：
{"kind":"review","pass":false,"issues":["用大白话写：在哪里、怎么操作、会出现什么问题"],"rare":[]}`;
}

export function flowChatPrompt(o: First & { plan: Plan; at: number; step: string }): string {
  return `${conventions(o.dir, o.agent)}${history(o.before)}${planText(o.plan, o.at)}
现在走到“${o.step}”这一步。${said(o)}这一步只看不改：不要修改任何文件。
请判断用户这句话属于哪一种：
- question（提问或讨论）：先看项目里相关的文件，再直接写出答案。
- adjust（对当前任务的补充、调整，回答刚才问的问题，或者说哪里不对、不满意）：不用回答，只写 JSON。
- replan（要改变已经确认的方案，例如换一种做法、去掉或增加方案里的内容、调整后面的任务）：用一两句话说明哪些已经做的要重做。
- small（和这个方案无关的小改动，例如改别处的文字、颜色、大小，或修一个别处的小问题）：不用回答，只写 JSON。
- feature（和这个方案无关的另一个新功能）：用一句话说明会先记下来，不影响现在的进度。
- unclear（看不出想要什么）：只问一个最关键的问题。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写 JSON：{"kind":"question"}`;
}

// ---------- 读回复 ----------
const line = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
const strings = (x: unknown, max: number) => (Array.isArray(x) ? x.flatMap((d) => line(d) ?? []).slice(0, max) : []);
function readPlan(x: unknown): Plan | undefined {
  const p = x as Record<string, unknown> | undefined, title = line(p?.title)?.slice(0, 24);
  const items = (Array.isArray(p?.items) ? p.items as (Record<string, unknown> | null)[] : []).flatMap((i): PlanItem[] => { const t = line(i?.title); return t ? [{ title: t.slice(0, 30), do: strings(i!.do, 12), try: line(i!.try) ?? '' }] : []; }).slice(0, 8);
  return title && items.length ? { title, do: strings(p!.do, 12), not: strings(p!.not, 12), items } : undefined;
}
/** 找出回复最后的 JSON。它可能带嵌套，也可能放在代码块里。 */
function lastJson(text: string): { json: Record<string, unknown>; from: number; to: number } | undefined {
  const to = text.lastIndexOf('}') + 1;
  for (let from = text.indexOf('{'); from >= 0 && from < to; from = text.indexOf('{', from + 1)) {
    try { const json = JSON.parse(text.slice(from, to)) as Record<string, unknown>; if (typeof json.kind === 'string') return { json, from, to }; } catch { /* 不是从这里开始 */ }
  }
  return undefined;
}
export function parse(text: string): Answer {
  const plain = (s: string) => s.replace(/```(?:json)?\s*```/g, '').trim(), hit = lastJson(text);
  if (!hit) return { did: [], text: plain(text.replace(/\{[^{}]*"kind"[^{}]*\}/g, '')) };
  const j = hit.json, kind = KINDS.find((k) => k === j.kind);
  return {
    kind, title: line(j.title)?.slice(0, 24), did: strings(j.did, 6), text: plain(text.slice(0, hit.from) + text.slice(hit.to)),
    plan: kind === 'plan' ? readPlan(j.plan) : undefined, how: line(j.how), disagree: line(j.disagree),
    ...(typeof j.pass === 'boolean' && { pass: j.pass, issues: strings(j.issues, 8), rare: strings(j.rare, 2) }),
  };
}
