// 从 AI 自己的记录里查：在某个测试目录里，每条回答用的是哪个模型。只取记录的类型和模型名，不取内容。不消耗额度。
// 用法：node test/models-used.mjs <测试目录>
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 返回每份记录里：answers 是真正回答时用的模型，按先后；other 是别处提到的，例如刚打开时的默认模型 */
export function modelsUsed(name, root, since = 0) {
  const dir = name === 'Claude' ? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects') : join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'); if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).filter((f) => f.endsWith('.jsonl') && statSync(f).mtimeMs >= since).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).flatMap((f) => {
    const text = readFileSync(f, 'utf8'); if (!text.includes(`"cwd":${JSON.stringify(root).slice(0, -1)}`)) return []; // 只认在测试目录里工作的，别的对话提到它时不算
    const answers = [], other = new Set();
    for (const line of text.split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      // Claude 每条回答都写着模型；Codex 每一轮开始时写一次
      const m = name === 'Claude' ? j.type === 'assistant' && j.message?.model : j.type === 'turn_context' && j.payload?.model;
      if (m) { if (m !== '<synthetic>') answers.push(m); } else for (const x of line.matchAll(/"model":"([^"<]+)"/g)) other.add(`${j.type}${j.payload?.type ? '/' + j.payload.type : j.subtype ? '/' + j.subtype : ''}=${x[1]}`);
    }
    return [{ answers, other: [...other] }];
  });
}
if (process.argv[1] === import.meta.filename) for (const name of ['Claude', 'Codex']) for (const [i, r] of modelsUsed(name, process.argv[2]).entries()) console.log(`${name} 第 ${i + 1} 份记录 | 回答：${r.answers.join('、') || '无'} | 别处提到：${r.other.join('、') || '无'}`);
