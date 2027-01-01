import { contextBridge, ipcRenderer } from 'electron';
import type { CallResult } from '../shared/rpc.ts';
import type { Editor, EngineEvent, FileAct, KeyPress, Update, UpdateAct } from '../shared/types.ts';

const bridge = {
  platform: process.platform,
  call: (method: string, args: unknown[]): Promise<CallResult> => ipcRenderer.invoke('call', method, args),
  /** place 为 true 时是选新项目放在哪里 */
  pickFolder: (place = false): Promise<string | undefined> => ipcRenderer.invoke('pick-folder', place),
  /** 返回要告诉用户的话 */
  file: (act: FileAct, path: string, editor: Editor): Promise<string | undefined> => ipcRenderer.invoke('file', act, path, editor),
  version: (): Promise<string> => ipcRenderer.invoke('version'),
  update: (act: UpdateAct): Promise<Update> => ipcRenderer.invoke('update', act),
  /** 导出日志，返回要告诉用户的话 */
  saveLog: (): Promise<string | undefined> => ipcRenderer.invoke('save-log'),
  /** 打开反馈问题的网页 */
  feedback: (): Promise<void> => ipcRenderer.invoke('feedback'),
  /** 界面自己出错时记下来 */
  oops: (text: string): void => ipcRenderer.send('oops', text),
  copy: (text: string): Promise<void> => ipcRenderer.invoke('copy', text),
  onKey: (fn: (key: KeyPress) => void): void => { ipcRenderer.removeAllListeners('key'); ipcRenderer.on('key', (_e, key: KeyPress) => fn(key)); },
  onEvent: (fn: (event: EngineEvent) => void): void => { ipcRenderer.on('event', (_e, event: EngineEvent) => fn(event)); },
};
export type Bridge = typeof bridge;
contextBridge.exposeInMainWorld('waylo', bridge);
