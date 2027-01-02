import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLACE, describe } from './files.ts';
import type { Act, AgentName, Attached, FlowDef, Message, Plan, PlanItem, WalkStep } from '../shared/types.ts';

const KINDS = ['small', 'question', 'feature', 'unclear', 'plan', 'adjust', 'replan', 'built', 'review', 'look', 'steps', 'broken', 'project'] as const;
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
  /** 试用前要操作的步骤；修小问题时，用来确认真的修好的步骤 */
  steps?: WalkStep[];
  /** 这次小改是在修一个问题 */
  fix?: boolean;
}
/** 确认过的原型放在副本的这个位置，不进版本 */
export const PROTO = 'waylo-prototype.html';

/** 在页面上操作的动作，试用前操作一遍和确认小问题修好时都用它 */
const ACTS = `每条步骤的 acts 是 Waylo 在页面上依次做的动作，只能用这些：
- {"do":"click","at":"按钮、链接或勾选框上看得到的文字"}
- {"do":"fill","at":"输入框的名称或提示文字","text":"要填的内容"}
- {"do":"choose","at":"下拉框的名称","text":"选项文字"}
- {"do":"press","text":"Enter"}（也可以是 Escape、Tab、方向键）
- {"do":"reload"}（刷新页面）
- {"do":"open","text":"/路径"}（打开应用里的另一个页面）
- {"do":"see","text":"应该出现在页面上的文字"}
- {"do":"gone","text":"应该已经不在页面上的文字"}
- {"do":"value","at":"输入框的名称","text":"里面应该是什么"}
at 要和界面上的文字完全一样，请看代码确认。同样的按钮有好几个时，加上 "in":"它旁边的文字"，例如 {"do":"click","at":"报名","in":"拉坯入门"}。
页面弹出的确认框会自动点“确定”，弹出的文字也能用 see 检查。`;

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
{"kind":"small","title":"不超过 12 个字的任务名","did":["用大白话写改了什么，每条一句"]}

修的是一个问题（报错、显示不对、点了没反应）时，JSON 里再加上 "fix":true 和 "steps"。改完后 Waylo 会在后台照 steps 操作两遍：在改之前的版本上应该做不到，在改之后的版本上应该都做到，这样才算真的修好。
{"kind":"small","title":"修好报名按钮","did":["点报名后会出现“已报名”"],"fix":true,"steps":[{"text":"点“拉坯入门”的报名，出现“已报名”","acts":[{"do":"click","at":"报名","in":"拉坯入门"},{"do":"see","text":"已报名"}]}]}
- 写 1 到 3 条，只重现用户说的这个问题，照用户会做的去操作。每条至少有一个 see、gone 或 value，检查的是这个问题修好后才会有的结果。
- 每次都从应用的首页、全新的浏览器开始，里面没有以前保存过的内容。
- 会真实付款、向外发消息，或者会把内容存到线上数据库的，以及在页面上操作不出来的（例如颜色、间距），不要编步骤，steps 写 []。
${ACTS}`;

const CHAT = (big: string) => `这一步只看不改：不要修改任何文件，也不要运行会改动项目的命令。
用户说的默认就是当前文件夹里的这个项目。没有点明时，也先到项目文件里找，不要反问是哪个项目。
请先判断这句话属于哪一种：
- question（提问或讨论）：先看项目里相关的文件，再给出答案或建议。必须写出答案本身，不要只说明这是一个提问。用户说“先别动手”时也属于这一种。
- small（小改动）：想马上调整现有界面的文字、颜色、大小、间距、顺序、显示或隐藏；或者说出一个小问题，希望修好，例如报错、显示不对、点了没反应。不用细看代码，也不用回答，马上只写下面的 JSON，Waylo 会另外安排修改。用户说“其他的不要动”只是限定范围，仍然属于这一种。
${big}
- unclear（看不出想要什么）：只问一个最关键的问题。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后只写一个 JSON。plan 用它自己的格式，其他用：
{"kind":"question","title":"不超过 12 个字的任务名"}`;
/** 不带项目的会话：只聊，不动手 */
const FREE_CHAT = `这个会话没有选项目，当前文件夹是空的，不用找文件，也不要写任何文件。
请先判断这句话属于哪一种：
- question（提问、讨论，或者聊还没定下来的想法）：直接给出答案或建议。
- project（想让你动手：做一个应用或网页，或者改某个项目的界面、代码）：不要动手，只用一句话说明你理解的要做什么。Waylo 会请用户选放在哪个项目里做，你不用问。
- unclear（看不出想要什么）：只问一个最关键的问题。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写这个 JSON：
{"kind":"question","title":"不超过 12 个字的会话名"}`;
const PLAN = `- plan（新功能，或其他更大的改动，例如增加页面、保存新数据、改变操作方式、改登录或付款）：先看相关的文件和之前的对话。
  还有会影响做法的关键问题时，先按 unclear 只问一个；已经清楚，或者用户让你来定时，给出方案。已经有方案、用户又提了意见时，给出改好的完整方案。
  方案只写用户要的，不要自己加功能；你觉得有用但用户没提的，写进 not。内容少就只分一个任务，最多 5 个；每个任务做完都能单独打开试用，后面的任务可以用到前面的。
  涉及账号、付款或保存数据时，rules 用大白话写一两条关键规则，挑用户自己想不到、做错了又很麻烦的，例如“同一个人换了邮箱，仍然算同一个账号”；不涉及就留空。
  要增加页面，或者大改现有页面的布局时，look 写 true，Waylo 会先请你做一个能点开看的原型给用户确认；其他情况写 false。
  正文最多写一句话，然后写这个 JSON：
  {"kind":"plan","plan":{"title":"不超过 12 个字的功能名","do":["做什么，用户能看懂"],"not":["这次不做什么"],"rules":[],"look":false,"items":[{"title":"任务名","do":["这个任务具体要做到什么"],"try":"做好后怎么试：打开哪里、点什么、应该看到什么"}]}}`;
const BLANK = `- plan（用户说出了想做什么）：这是一个刚新建的空项目，要从零开始做。
  还有会影响做法的关键问题时，先按 unclear 只问一个；已经清楚，或者用户让你来定时，给出方案。已经有方案、用户又提了意见时，给出改好的完整方案。
  用户没有指明时，做成网页应用，用最简单可靠的做法，数据保存在用户自己的浏览器里，并在方案里说清楚这意味着什么（例如换一台电脑看不到）。用户要桌面应用（在电脑上有自己的窗口，不在浏览器里打开）时，用 Electron 做，数据保存在这台电脑上，并在 plan 里写 "desktop":true；做好后 Waylo 会启动它，让用户在它自己的窗口里试用。用户要手机应用或命令行工具时照做，但在 not 里说明：现在还不能在 Waylo 里试用，要用平时的方式打开。
  方案只写用户要的，不要自己加功能；你觉得有用但用户没提的，写进 not。
  分成 1 到 5 个任务。第一个任务做完就要能打开、能用上最核心的一件事，不要单独安排“搭建项目”这种用户看不到结果的任务；每个任务做完都能单独试用，后面的任务可以用到前面的。
  涉及账号、付款或保存数据时，rules 用大白话写一两条关键规则，挑用户自己想不到、做错了又很麻烦的，例如“同一个人换了邮箱，仍然算同一个账号”；不涉及就留空。
  有界面时 look 写 true，Waylo 会先请你做一个能点开看的原型给用户确认；没有界面时写 false。
  正文最多写一句话，然后写这个 JSON：
  {"kind":"plan","plan":{"title":"不超过 12 个字的项目说明","do":["做什么，用户能看懂"],"not":["这次不做什么"],"rules":["关键的数据规则"],"look":true,"items":[{"title":"任务名","do":["这个任务具体要做到什么"],"try":"做好后怎么试：打开哪里、点什么、应该看到什么"}]}}`;
export const PLAN_AGAIN = `这是一个新功能或较大的改动，请不要动手，按下面的方式回答：\n${PLAN}\n还需要问用户时，正文只写一个问题，最后写 {"kind":"unclear"}。`;

export const ANSWER = '你还没有回答用户。请查看项目文件，用简短的大白话直接回答用户刚才说的话，最后一行照旧写 JSON。';

/** Codex 只读 AGENTS.md，Claude Code 只读 CLAUDE.md。项目只写了其中一个时，把内容转给另一个。 */
function conventions(dir: string, agent: AgentName): string {
  const [own, other] = agent === 'Claude' ? ['CLAUDE.md', 'AGENTS.md'] : ['AGENTS.md', 'CLAUDE.md'];
  if (existsSync(join(dir, own)) || !existsSync(join(dir, other))) return '';
  return `这个项目的约定（来自 ${other}）：\n${readFileSync(join(dir, other), 'utf8').slice(0, 8000)}\n\n`;
}

/** 负责开发的 AI 事先不能看到验收步骤，所以给它的对话里去掉和步骤有关的话（all 为 false） */
function history(messages: Message[], all = true): string {
  const lines = talked(messages, all); if (!lines.length) return '';
  // 从最近的往前留，整条整条地留。最早说的要求也要留着
  let from = lines.length, size = 0;
  while (from > 0 && lines.length - from < 30 && size + lines[from - 1]!.length <= 12_000) size += lines[--from]!.length;
  const kept = from > 1 ? [lines[0]!, `（中间省略了 ${from - 1} 条）`, ...lines.slice(from)] : lines;
  return `这个任务之前的对话：\n${kept.join('\n')}\n\n`;
}
/** 一条消息写成一行。太长的只留开头 */
function talked(messages: Message[], all: boolean): string[] {
  const plan = messages.findLast((m) => m.kind === 'plan'), cut = (s: string) => (s.length > 4000 ? s.slice(0, 4000) + '（后面省略）' : s);
  const picked = (m: Extract<Message, { kind: 'ask' }>) => { const c = m.choices.find((x) => x.id === m.picked); return c ? `，用户选了“${c.name}”` : ''; };
  return messages.filter((m) => all || !('aside' in m && m.aside)).flatMap((m) => {
    if (m.kind === 'me') return [cut(`用户：${m.text}`) + (m.files?.length ? `（附了 ${m.files.map((f) => f.name).join('、')}）` : '')];
    if (m.kind === 'say') return [cut(`回复：${m.text}`)];
    if (m.kind === 'plan') return [m === plan ? cut(`给出的方案：${JSON.stringify(m.plan)}`) : `给出过的方案，后来换了：${m.plan.title}`];
    if (m.kind === 'ask') return [`问用户：${m.title}${picked(m)}`];
    if (m.kind === 'done') return [cut(`已完成：${m.name ? `${m.name}。` : ''}${m.title}（${m.rows.join('；')}）`)];
    return [];
  });
}
/** 接着刚才的会话说：AI 记得之前的话，只补上它不知道的 */
function since(messages: Message[]): string {
  const lines = talked(messages, true);
  return `接着刚才的对话。项目里的文件可能已经改过，要用到时重新看，不要只凭记忆。\n${lines.length ? `在这期间：\n${lines.join('\n')}\n` : ''}\n`;
}
const intro = (o: First): string => (o.again ? since(o.before) : conventions(o.dir, o.agent) + history(o.before));

interface Said { text: string; page: string; files?: Attached[]; /** 文件已经放进副本 */ placed?: boolean }
interface First extends Said { dir: string; agent: AgentName; before: Message[]; /** 接着用刚才的会话，before 里只有它还不知道的 */ again?: boolean }
export const firstPrompt = (o: First): string => conventions(o.dir, o.agent) + history(o.before, false) + nextPrompt(o);
const SPLIT = { always: '至少分成 2 个任务，每个都能单独试用。', never: '不拆任务：items 里只写一个，把要做的都放进去。', auto: '' };
export const chatPrompt = (o: First & { big?: boolean; /** 用户在流程设置里写的 */ note?: string; split?: FlowDef['split']; /** 刚新建的空项目 */ blank?: boolean }): string => intro(o) + said(o) + CHAT(o.blank ? BLANK : PLAN) + (o.note ? `\n\n给出方案时，用户的特别要求：${o.note}` : '') + (o.split && (o.split.when !== 'auto' || o.split.note) ? `\n\n分任务时：${SPLIT[o.split.when]}${o.split.note ?? ''}` : '') + (o.blank ? '\n\n项目还是空的，没有可以小改的地方，不要用 small。' : o.big ? '\n\n已经确认这不是小改动，请按 plan 或 unclear 来回答，不要用 small。' : '');
export const freePrompt = (o: First): string => intro(o) + said(o) + FREE_CHAT;
export const nextPrompt = (o: Said): string => said(o) + RULES;
function said(o: Said): string {
  const seen = o.page && o.page !== '/' ? `用户正在看的页面：${o.page}\n` : '';
  return `用户说：\n“${o.text}”\n\n${seen}${seen ? '\n' : ''}${describe(o.files ?? [], !!o.placed)}`;
}
export const fixPrompt = (issues: string[]): string =>
  `Waylo 打开应用检查后发现：\n- ${issues.join('\n- ')}\n\n请修好这些问题，仍然只改和用户要求有关的地方。最后一行照旧写 JSON。`;

export const morePrompt = (text: string): string => `\n\n用户在这期间又补充了：\n“${text}”\n请一起处理。`;

// ---------- 开发流程 ----------
const list = (a: string[]) => a.map((x) => `- ${x}`).join('\n');
function planText(plan: Plan, at: number): string {
  const item = plan.items[at]!, mark = (i: number) => (i < at ? '（已经做好并用上）' : i === at ? '（现在做这个）' : '（以后做，现在不要做）');
  return `用户已经确认的方案：${plan.title}
做什么：
${list(plan.do)}
${plan.not.length ? `这次不做：\n${list(plan.not)}\n` : ''}${plan.rules?.length ? `必须遵守的数据规则：\n${list(plan.rules)}\n` : ''}${plan.items.length > 1 ? `分成这些任务：\n${plan.items.map((x, i) => `${i + 1}. ${x.title}${mark(i)}`).join('\n')}\n` : ''}
当前任务：${item.title}
${list(item.do)}
做好后用户会这样试：${item.try}
`;
}

interface Doing { dir: string; agent: AgentName; plan: Plan; at: number; before: Message[]; extra?: string; files: Attached[] }
/** 从零开始时，告诉 AI 怎样做出 Waylo 能打开、能检查的项目 */
const SCRATCH = `
项目还是空的，请从头建起来：
- 网页应用用最简单可靠的做法：内容少就直接写 index.html；需要多个界面或较多交互时用 Vite，package.json 里要有 dev 脚本和准确的组件版本。
- 桌面应用用 Electron：package.json 里要有 main、能打开窗口的 start 脚本和准确的 electron 版本；页面不要直接使用 Node.js，需要读写文件时通过 preload 交给主进程；数据存在 app.getPath('userData') 里。内容少就不用打包工具，也不用做安装包。
- 自己写需要的文件，不要运行安装命令或创建项目的命令，Waylo 会安装组件。
- 忽略清单已经写好了，不用改。网页应用在电脑和手机上都要能正常使用。
`;

export function protoPrompt(o: Doing & { first: boolean; issues: string[]; notes: string[]; blank: boolean; desktop?: boolean }): string {
  return `${o.first ? conventions(o.dir, o.agent) + history(o.before, false) : ''}用户已经确认的方案：${o.plan.title}
做什么：
${list(o.plan.do)}
${o.plan.not.length ? `这次不做：\n${list(o.plan.not)}\n` : ''}分成这些任务：
${o.plan.items.map((x, i) => `${i + 1}. ${x.title}：${x.do.join('；')}`).join('\n')}

${describe(o.files, true)}${o.issues.length ? `打开原型后发现这些问题，请修好：\n${list(o.issues)}\n\n` : ''}${o.notes.length ? `用户看过原型后说：\n${list(o.notes)}\n请照着改。\n\n` : ''}先不要写真实的功能。请做一个能点开看的原型，让用户确认样子对不对：
- 只写一个文件：${PLACE}/${PROTO}。样式和脚本都写在里面，不引用别的文件和网上的内容。不要改其他任何文件。
- 方案里的每个界面都要能看到，主要的按钮能点，点了能看到会变成什么样。内容用像真的一样的例子，不保存数据。
- 只画方案里有的，不要加方案里没有的功能。
- ${o.blank ? '样子简洁、好看、统一，' : '沿用项目现在的颜色、字体和写法，看起来是同一个应用，'}${o.desktop ? '按桌面应用的窗口来排，不用考虑手机。' : '电脑和手机上都要能正常显示。'}
${o.extra ? `\n用户对原型的特别要求：${o.extra}\n` : ''}
用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写 JSON：
{"kind":"look","did":["有哪些界面，每条一句"],"how":"请用户看哪里、点什么"}
有一件事不问清楚就没法画时，正文写问题，JSON 写 {"kind":"unclear"}`;
}

export function buildPrompt(o: Doing & { proto?: boolean; scratch?: boolean; first: boolean; issues: string[]; notes: string[]; started: boolean }): string {
  const head = (o.first ? conventions(o.dir, o.agent) + history(o.before, false) : '') + planText(o.plan, o.at) + (o.first && o.started ? '\n这个任务已经做了一部分，请先看现在的代码，在它的基础上接着做。\n' : '');
  const fix = o.issues.length ? `\n检查后发现这些问题，请修好：\n${list(o.issues)}\n如果你确定某个问题不成立，就不要为它改代码，在 disagree 里用大白话写明理由。\n` : '';
  const more = o.notes.length ? `\n用户又补充了：\n${list(o.notes)}\n` : '';
  const look = o.proto ? `\n用户已经确认了原型，在 ${PLACE}/${PROTO}，请先打开看。当前任务的样子、布局和文字照它做；里面的例子内容，以及后面的任务才做的部分，先不要放进来。不要引用这个文件。\n` : '';
  return `${head}${describe(o.files, true)}${look}${o.scratch ? SCRATCH : ''}${fix}${more}${o.extra ? `\n用户对开发的特别要求：${o.extra}\n` : ''}
请开发当前任务：
- 只做当前任务，不要做方案里没有的，也不要提前做后面的任务。
- 沿用项目现有的写法和样子。确实需要新组件时才加，写进 package.json 就行，Waylo 会安装。
- 不要提交代码或建立分支，不需要启动应用。做完后 Waylo 会打开应用检查，再对照方案检查一遍。
- 有一件事不问清楚就没法做对时，才停下来问用户。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写 JSON：
{"kind":"built","did":["做了什么，每条一句，写清是界面上哪个部分"],"how":"请用户怎么试：打开哪里、点什么、应该看到什么。超过一步时分条写，每条一行，用 1. 2. 3. 开头，最多 4 条","disagree":""}
要问用户时，正文写问题，JSON 写 {"kind":"unclear"}`;
}

export function reviewPrompt(o: Doing & { proto?: boolean; diff: string; changed: string[]; /** 上次检查提出的问题 */ asked?: string[] }): string {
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
${o.plan.rules?.length ? '- 方案里的数据规则是不是每一条都做到了。\n' : ''}${o.proto ? `- 用户确认过的原型在 ${PLACE}/${PROTO}。当前任务的界面是不是和它大体一致；细节不同、后面的任务才做的部分，都不算问题。\n` : ''}- 有没有弄坏原来的功能，有没有漏洞会让数据丢失或泄露。
- 有没有做了方案和用户补充里都没有的功能。有就列为问题，要求去掉。
issues 只列必须修的：没有做到方案里写的，或者正常使用就会遇到的问题，说清楚在什么情况下会怎样。
少见的情况（例如浏览器禁止保存数据、同时开两个页面操作）写进 rare，最多 2 条，不算没通过；没有就留空。普通人几乎碰不到的（例如两个页面在同一瞬间操作）不要写。可能泄露数据、弄丢已有数据的，不管多少见都写进 issues。
不要提写法、命名、风格上的建议，也不要提以后的任务。拿不准的不要列。
- issues 和 rare 会给没有开发经验的用户看：只说在界面上怎么操作、会怎样，不写文件名、函数名和技术词。

回复的最后单独一行，只写 JSON。没有问题：
{"kind":"review","pass":true,"issues":[],"rare":[]}
有问题：
{"kind":"review","pass":false,"issues":["用大白话写：在哪里、怎么操作、会出现什么问题"],"rare":[]}`;
}

// ---------- 试用前先操作一遍 ----------
const STEPS = `写 3 到 5 条，按顺序做，后一条接着前一条的页面状态：
- 每条都要有实际操作，并且至少有一个 see、gone 或 value，用来确认真的有效果。see 要选操作之后才会出现的文字，不要选本来就在页面上的。
- 会保存内容的功能，一定要有一条是刷新页面后再看内容还在不在。
- 每次都从全新的浏览器开始，里面没有以前保存过的内容。要填写的测试内容写清楚，例如姓名填“测试小明”。
- 会真实付款，或者向外发消息、发邮件、发短信的，不要操作：acts 留空，写上 "self":true，留给用户自己试。
- text 给没有开发经验的用户看：在哪里、做什么、填什么、应该看到什么，不写技术词。
只检查当前任务要做到的，不要检查以后的任务。`;
const STEPS_JSON = '{"kind":"steps","steps":[{"text":"姓名填“测试小明”，点“拉坯入门”的报名，出现“已报名”","acts":[{"do":"fill","at":"姓名","text":"测试小明"},{"do":"click","at":"报名","in":"拉坯入门"},{"do":"see","text":"已报名"}]}]}';
const shown = (steps: WalkStep[]) => steps.map((s, i) => `${i + 1}. ${s.text}${s.self ? '（留给用户自己试）' : `\n   ${JSON.stringify(s.acts)}`}`).join('\n');

export function stepsPrompt(o: { dir: string; agent: AgentName; plan: Plan; at: number; before: Message[]; old?: WalkStep[]; notes?: string[] }): string {
  return `${conventions(o.dir, o.agent)}${history(o.before)}${planText(o.plan, o.at)}
当前任务已经做完，也检查过了。请用户试用之前，Waylo 要在后台窗口里实际操作一遍。请看相关的代码，写出操作步骤。你只写步骤，不要修改任何文件。
${o.old?.length ? `\n之前写的步骤：\n${shown(o.old)}\n` : ''}${o.notes?.length ? `用户看过步骤后说：\n${list(o.notes)}\n请照着改，其他步骤保持原样。\n` : ''}
${STEPS}

${ACTS}

回复的最后单独一行，只写 JSON：
${STEPS_JSON}`;
}
export const STEPS_AGAIN = `刚才的步骤不能用。${STEPS}\n\n${ACTS}\n\n最后一行只写 JSON：\n${STEPS_JSON}`;

export function judgePrompt(o: { dir: string; agent: AgentName; plan: Plan; at: number; before: Message[]; steps: WalkStep[]; bad: number; why: string; page: string; errors: string[] }): string {
  return `${conventions(o.dir, o.agent)}${history(o.before)}${planText(o.plan, o.at)}
Waylo 按下面的步骤操作了当前任务做好的应用：
${shown(o.steps)}

第 ${o.bad + 1} 条没有通过：${o.why}
停下时页面上的文字（附图是当时的样子）：
<<<
${o.page.slice(0, 4000)}
>>>
${o.errors.length ? `页面的报错：\n${list(o.errors)}\n` : ''}
请看相关的代码，判断是哪一种，不要修改任何文件：
1. 应用有问题：用户照这条步骤做，也得不到方案里说的结果。写：
{"kind":"broken","issues":["用大白话写：在哪里、怎么操作、会出现什么问题"]}
2. 应用没问题，是步骤写得不准，例如名称不对、少了一步，或者用户后来改了要求。写出改好的全部步骤。只是动作写得不准时，text 一个字都不要改：
{"kind":"steps","steps":[…]}
看代码能确定应用没问题时才选第 2 种，不能为了通过而去掉检查。

${ACTS}

回复的最后单独一行，只写 JSON。`;
}

export function flowChatPrompt(o: First & { plan: Plan; at: number; step: string; /** 正在等用户确认的操作步骤 */ steps?: { text: string }[]; /** 正在等用户看原型 */ proto?: boolean; blank?: boolean }): string {
  return `${intro(o)}${planText(o.plan, o.at)}
现在走到“${o.step}”这一步。${o.proto ? '用户正在看原型，还没有开始写真实的功能。' : ''}${o.steps ? `Waylo 正在请用户确认，试用前要不要按这些步骤先操作一遍：\n${list(o.steps.map((s) => s.text))}\n` : ''}${said(o)}这一步只看不改：不要修改任何文件。
请判断用户这句话属于哪一种：
- question（提问或讨论）：先看项目里相关的文件，再直接写出答案。
- adjust（对当前任务的补充、调整，回答刚才问的问题，或者说哪里不对、不满意）：不用回答，只写 JSON。
${o.steps ? '- steps（想增加、去掉或修改上面列出的操作步骤，不是要改应用）：不用回答，只写 JSON。\n' : ''}- replan（要改变已经确认的方案，例如换一种做法、去掉或增加方案里的内容、调整后面的任务）：用一两句话说明哪些已经做的要重做。
${o.blank ? '' : '- small（和这个方案无关的小改动，例如改别处的文字、颜色、大小，或修一个别处的小问题）：不用回答，只写 JSON。\n'}- feature（和这个方案无关的另一个新功能）：用一句话说明会先记下来，不影响现在的进度。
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
  const rules = strings(p?.rules, 4);
  return title && items.length ? { title, do: strings(p!.do, 12), not: strings(p!.not, 12), items, ...(rules.length && { rules }), ...(typeof p!.look === 'boolean' && { look: p!.look }), ...(p!.desktop === true && { desktop: true }) } : undefined;
}
function readAct(x: unknown): Act | undefined {
  const a = (x ?? {}) as Record<string, unknown>, at = line(a.at), text = typeof a.text === 'string' ? a.text.slice(0, 500) : undefined, near = line(a.in), more = near ? { in: near } : {};
  if (a.do === 'reload') return { do: 'reload' };
  if (a.do === 'click') return at ? { do: 'click', at, ...more } : undefined;
  if (a.do === 'fill' || a.do === 'choose' || a.do === 'value') return at && text !== undefined ? { do: a.do, at, text, ...more } : undefined;
  if (a.do === 'press' || a.do === 'open' || a.do === 'see' || a.do === 'gone') return text?.trim() || (a.do === 'press' && text) ? { do: a.do, text: text! } : undefined;
  return undefined;
}
/** 读出操作步骤。有一个动作看不懂，或者有一条没有确认结果，就整份不用，避免操作了却什么都没检查。 */
function readSteps(x: unknown): WalkStep[] | undefined {
  if (!Array.isArray(x) || !x.length) return undefined;
  const out: WalkStep[] = [];
  for (const s of x.slice(0, 8) as (Record<string, unknown> | null)[]) {
    const text = line(s?.text)?.slice(0, 300); if (!text) return undefined;
    if (s!.self === true) { out.push({ text, self: true, acts: [] }); continue; }
    const acts = (Array.isArray(s!.acts) ? s!.acts : []).map(readAct);
    if (acts.some((a) => !a) || !acts.some((a) => a!.do === 'see' || a!.do === 'gone' || a!.do === 'value')) return undefined;
    out.push({ text, acts: acts as Act[] });
  }
  return out;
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
    ...(kind === 'small' && j.fix === true && { fix: true, steps: Array.isArray(j.steps) && !j.steps.length ? [] : readSteps(j.steps) }),
    ...(kind === 'steps' && { steps: readSteps(j.steps) }), ...(kind === 'broken' && { issues: strings(j.issues, 4) }),
    ...(typeof j.pass === 'boolean' && { pass: j.pass, issues: strings(j.issues, 8), rare: strings(j.rare, 2) }),
  };
}
