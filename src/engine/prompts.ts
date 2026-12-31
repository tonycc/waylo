import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentName, Message, Picked } from '../shared/types.ts';

export type Kind = 'small' | 'question' | 'feature' | 'unclear';
export interface Answer { kind?: Kind; title?: string; did: string[]; text: string }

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

const CHAT = `这一步只看不改：不要修改任何文件，也不要运行会改动项目的命令。
用户说的默认就是当前文件夹里的这个应用。没有点明时，也先到项目文件里找，不要反问是哪个应用。
请先判断这句话属于哪一种：
- question（提问或讨论）：先看项目里相关的文件，再给出答案或建议。必须写出答案本身，不要只说明这是一个提问。用户说“先别动手”时也属于这一种。
- small（小改动）：想马上调整现有界面的文字、颜色、大小、间距、顺序、显示或隐藏；或者说出一个小问题，希望修好，例如报错、显示不对、点了没反应。不用细看代码，也不用回答，马上只写下面的 JSON，Waylo 会另外安排修改。
- feature（新功能，或其他更大的改动，例如增加页面、保存新数据、改变操作方式、改登录或付款）：用一两句话说明要做什么、为什么不是小改动。
- unclear（看不出想要什么）：只问一个最关键的问题。

用户没有开发经验，回复用简短的大白话，不提文件名和技术词。
回复的最后单独一行，只写这个 JSON：
{"kind":"question","title":"不超过 12 个字的任务名"}`;

export const ANSWER = '你还没有回答用户。请查看项目文件，用简短的大白话直接回答用户刚才说的话，最后一行照旧写 JSON。';

/** Codex 只读 AGENTS.md，Claude Code 只读 CLAUDE.md。项目只写了其中一个时，把内容转给另一个。 */
function conventions(dir: string, agent: AgentName): string {
  const [own, other] = agent === 'Claude' ? ['CLAUDE.md', 'AGENTS.md'] : ['AGENTS.md', 'CLAUDE.md'];
  if (existsSync(join(dir, own)) || !existsSync(join(dir, other))) return '';
  return `这个项目的约定（来自 ${other}）：\n${readFileSync(join(dir, other), 'utf8').slice(0, 8000)}\n\n`;
}

function history(messages: Message[]): string {
  const lines = messages.flatMap((m) => m.kind === 'me' ? [`用户：${m.text}`] : m.kind === 'say' ? [`回复：${m.text}`] : m.kind === 'done' ? [`已完成：${m.title}`] : []).slice(-12);
  return lines.length ? `这个任务之前的对话：\n${lines.join('\n').slice(-6000)}\n\n` : '';
}

interface Said { text: string; picked?: Picked; page: string }
interface First extends Said { dir: string; agent: AgentName; before: Message[] }
export const firstPrompt = (o: First): string => conventions(o.dir, o.agent) + history(o.before) + nextPrompt(o);
export const chatPrompt = (o: First): string => conventions(o.dir, o.agent) + history(o.before) + said(o) + CHAT;
export const nextPrompt = (o: Said): string => said(o) + RULES;
function said(o: Said): string {
  const seen = o.page && o.page !== '/' ? `用户正在看的页面：${o.page}\n` : '';
  const pick = o.picked ? `用户在页面上点选了这个位置：${o.picked.selector}\n${o.picked.html}\n` : '';
  return `用户说：\n“${o.text}”\n\n${seen}${pick}${seen || pick ? '\n' : ''}`;
}
export const fixPrompt = (issues: string[]): string =>
  `Waylo 打开应用检查后发现：\n- ${issues.join('\n- ')}\n\n请修好这些问题，仍然只改和用户要求有关的地方。最后一行照旧写 JSON。`;

export function parse(text: string): Answer {
  const at = [...text.matchAll(/\{[^{}]*"kind"[^{}]*\}/g)].at(-1);
  const plain = (s: string) => s.replace(/```(?:json)?\s*```/g, '').trim();
  if (!at) return { did: [], text: plain(text) };
  const rest = plain(text.slice(0, at.index) + text.slice(at.index + at[0].length));
  try {
    const j = JSON.parse(at[0]) as { kind?: string; title?: unknown; did?: unknown };
    const kind = (['small', 'question', 'feature', 'unclear'] as const).find((k) => k === j.kind);
    return { kind, title: typeof j.title === 'string' ? j.title.trim().slice(0, 24) : undefined, did: Array.isArray(j.did) ? j.did.filter((d): d is string => typeof d === 'string').slice(0, 6) : [], text: rest };
  } catch { return { did: [], text: rest }; }
}
