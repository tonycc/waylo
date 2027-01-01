import { createRoot } from 'react-dom/client';
import { Component, type ReactNode } from 'react';
import { App } from './App.tsx';
import './style.css';

// 文件拖到别处时，不要让窗口打开它
for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, (e) => e.preventDefault());

window.addEventListener('error', (e) => window.waylo.oops(e.error instanceof Error ? e.error.stack ?? e.message : e.message));
window.addEventListener('unhandledrejection', (e) => window.waylo.oops(e.reason instanceof Error ? e.reason.stack ?? e.reason.message : String(e.reason)));

/** 界面自己出错时，不留一片空白 */
class Safe extends Component<{ children: ReactNode }, { bad: boolean }> {
  override state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  override componentDidCatch(e: Error) { window.waylo.oops(e.stack ?? e.message); }
  override render() {
    if (!this.state.bad) return this.props.children;
    return <div className="wl oops" role="alert"><h1>界面出了点问题</h1><p>你的项目和对话都还在，正在做的事也没有停。重新打开界面就能接着用。</p><p><button type="button" className="btn go" onClick={() => location.reload()}>重新打开界面</button><button type="button" className="btn" onClick={() => void window.waylo.saveLog()}>导出日志</button></p></div>;
  }
}
createRoot(document.getElementById('root')!).render(<Safe><App /></Safe>);
