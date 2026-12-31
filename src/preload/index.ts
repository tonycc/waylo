import { contextBridge, ipcRenderer } from 'electron';
import type { CallResult } from '../shared/rpc.ts';
import type { EngineEvent } from '../shared/types.ts';

const bridge = {
  platform: process.platform,
  call: (method: string, args: unknown[]): Promise<CallResult> => ipcRenderer.invoke('call', method, args),
  /** place 为 true 时是选新项目放在哪里 */
  pickFolder: (place = false): Promise<string | undefined> => ipcRenderer.invoke('pick-folder', place),
  onEvent: (fn: (event: EngineEvent) => void): void => { ipcRenderer.on('event', (_e, event: EngineEvent) => fn(event)); },
};
export type Bridge = typeof bridge;
contextBridge.exposeInMainWorld('waylo', bridge);
