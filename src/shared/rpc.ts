import type { EngineEvent, PageCheck, PageResult, WalkCheck, WalkResult } from './types.ts';

/** 主进程和引擎进程之间的消息 */
export type ToEngine =
  | { type: 'start'; dataDir: string; /** Waylo 备用的 Node.js 等放在这里 */ toolsDir: string; bootFile: string }
  | { type: 'call'; id: number; method: string; args: unknown[] }
  | { type: 'page'; id: number; result?: PageResult | WalkResult; error?: string }
  | { type: 'close' };
export type FromEngine =
  | { type: 'ready' }
  | { type: 'reply'; id: number; result?: unknown; error?: string }
  | { type: 'event'; event: EngineEvent }
  | { type: 'page'; id: number; check: PageCheck | WalkCheck }
  | { type: 'closed' };
/** 界面调用引擎的结果。用数据表示失败，界面才能显示原来的文字。 */
export type CallResult = { ok: true; value: unknown } | { ok: false; error: string };
