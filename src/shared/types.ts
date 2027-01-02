/** 界面、主进程和引擎共用的数据结构。引擎是唯一的数据来源，界面只显示。 */

export type AgentName = 'Claude' | 'Codex';
export type AppKind = 'web' | 'phone' | 'desktop' | 'other';

export interface AgentInfo {
  name: AgentName;
  /** ready：可以用；login：装了但没有登录；missing：没有安装；broken：装了但启动不了 */
  status: 'checking' | 'ready' | 'login' | 'missing' | 'broken';
  /** 正在帮用户安装，或者在等用户在网页上登录 */
  doing?: 'install' | 'login';
  /** 刚才没有装好或登录好的原因 */
  said?: string;
}

/** 不带项目的会话归在这个编号下。它不是真的项目，不会出现在项目列表里 */
export const FREE = 'free';

export interface Project {
  id: string;
  path: string;
  name: string;
  kind: AppKind;
  openedAt: number;
  /** 在 Waylo 里新建的 */
  made?: boolean;
  /** 已经从列表移除；重新打开同一个文件夹就恢复 */
  removed?: boolean;
}

/** 项目现在的代码分支 */
export interface Where {
  /** none：还没有用 Git；loose：没有停在任何分支上 */
  state: 'branch' | 'none' | 'loose';
  branch?: string;
}

/** queued：在等同一个项目里的另一个改动结束 */
export type TaskStatus = 'running' | 'waiting' | 'queued' | 'stopped' | 'done';
/** 开发流程里的一步 */
export interface Stage { id: string; name: string; who: string }
/** 方案：做什么、不做什么，分成几个能单独试用的任务 */
export interface PlanItem { title: string; do: string[]; try: string }
export interface Plan {
  title: string; do: string[]; not: string[]; items: PlanItem[];
  /** 涉及账号、付款或保存数据时的关键规则 */
  rules?: string[];
  /** 先做一个能点开看的原型，确认后再写真实功能 */
  look?: boolean;
  /** 从零开始做的是桌面应用 */
  desktop?: boolean;
}

/** 左侧的一个会话。界面上叫“会话”；“任务”只指方案里分出来的一项 */
export interface Task {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  /** 当前步骤；不在流程里时为 -1 */
  stage: number;
  stages: Stage[];
  agent: AgentName;
  /** 正在走的开发流程；没有时不显示进度 */
  flow?: { state: 'active' | 'paused'; at: number; count: number; name: string };
  /** 正在回答流程中说的话 */
  talking?: boolean;
  /** 用户自己起的名字，之后不再自动改 */
  named?: boolean;
  /** 这个会话最近一次对话用掉了多少容量，0 到 100 */
  room?: number;
  updatedAt: number;
}

export interface Row { text: string; state: 'run' | 'ok' | 'bad' }
export interface Choice { id: string; name: string; sub: string }

/** 用户粘贴或拖进来的文件；存好之后的位置 */
export interface Upload { name: string; data: Uint8Array }
export interface Attached { name: string; path: string }

export type MessageBody =
  /** aside：说的是验收步骤，不能给负责开发的 AI 看 */
  | { kind: 'me'; text: string; files?: Attached[]; aside?: boolean; /** 进行中补充的话：wait 还没看到，queue 排队时说的，seen 已经看到 */ seen?: 'wait' | 'queue' | 'seen' }
  | { kind: 'say'; text: string; aside?: boolean }
  | { kind: 'act'; who: AgentName | 'Waylo'; title: string; live: boolean; rows: Row[]; files: string[]; bad?: string }
  | { kind: 'note'; text: string }
  /** 在排队。name：在等哪个会话；over：已经开始或取消 */
  | { kind: 'queue'; name: string; over?: boolean }
  | { kind: 'ask'; title: string; text: string; choices: Choice[]; picked?: string; /** 要先登录这个 AI */ login?: AgentName; /** 可以在预览里查看的版本 */ side?: Side; /** 准备操作的步骤；self 表示留给用户自己试 */ steps?: { text: string; self?: boolean }[]; /** 请用户确认回退时，要回退的那条消息 */ back?: string }
  /** 不带项目的会话要动手时，请用户选一个项目。picked：选了哪个，- 表示不用选了 */
  | { kind: 'place'; agent?: AgentName; picked?: string }
  | { kind: 'plan'; plan: Plan; agent?: AgentName; picked?: string }
  | { kind: 'done'; title: string; /** 这次改动的名字 */ name?: string; commit: string; rows: string[]; before?: string; after?: string };
/** at：什么时候发出来的；以前存下的没有 */
export type Message = MessageBody & { id: string; taskId: string; at?: number };

export interface Later { id: number; text: string }

export type Side = 'now' | 'new';
export interface PreviewState { side: Side; status: 'off' | 'starting' | 'up' | 'failed'; url: string; detail?: string; /** 在应用自己的窗口里运行，不在侧面板里显示 */ own?: boolean; /** 运行的还是改动之前的样子，重新启动才能看到新的 */ stale?: boolean }
/** 怎样试用：page 在侧面板里看，window 在应用自己的窗口里用。没有就是还不能在这里启动 */
export type Way = 'page' | 'window';

export interface ProjectView {
  project: Project;
  tasks: Task[];
  later: Later[];
  /** 目前正在用的改动（提交号） */
  live: string[];
  previews: PreviewState[];
  ways: Partial<Record<Side, Way>>;
  /** 刚新建，里面还没有内容 */
  blank: boolean;
  /** 有还没用上的新版本可以预览 */
  fresh: boolean;
}

/** 侧面板里的一个原型或一篇文档。id：task: 是 Waylo 做的原型，plan: 是方案，file: 是项目里的文件 */
export interface Item {
  id: string; name: string; at: number;
  /** 哪个会话里做的；项目里的文件没有 */
  taskId?: string;
  /** 项目里的文件在哪里 */
  file?: string;
  /** 还在等用户确认 */
  open?: boolean;
}
export interface Library { looks: Item[]; docs: Item[] }

/** 流程里可以调整的内容，存在项目的 .waylo/flows 里。who 没有写时由 Waylo 安排 */
export interface FlowDef {
  name: string;
  plan: { who?: AgentName; note?: string };
  /** when：always 总是有，auto 由 AI 按需要决定，never 不要 */
  proto: { when: When; who?: AgentName; note?: string };
  split: { when: When; note?: string };
  build: { who?: AgentName; note?: string };
  /** max：发现问题后最多自动退回几次；review：另一个 AI 是否也检查一遍；walk：试用前是否先操作一遍 */
  check: { who?: AgentName; note?: string; max: number; review: boolean; walk: boolean };
  /** each：每个任务都试；end：全部做完再试一次 */
  try: 'each' | 'end';
  /** 全部做完后，把改动交到 GitHub */
  pr: boolean;
}
export type When = 'always' | 'auto' | 'never';
/** 一套流程。id 是文件名；feature 和 new 是自带的，其他是用户复制出来的 */
export interface FlowInfo { id: string; own: boolean; def: FlowDef; /** 和默认的不一样 */ changed: boolean; problem?: string }

/** off：从代码运行，不更新；found：有新版本，要自己去下载；ready：已经下载好；waiting：等手上的事做完再重启 */
export interface Update { state: 'off' | 'none' | 'checking' | 'found' | 'loading' | 'ready' | 'failed'; version?: string; percent?: number; waiting?: boolean }
export type UpdateAct = 'look' | 'check' | 'install' | 'later' | 'page';
export type Detail = 'less' | 'mid' | 'more';
export type Editor = 'system' | 'vscode' | 'cursor';
export interface Settings {
  /** 关掉的 AI */
  off: AgentName[];
  /** 是否沿用个人的全局设置 */
  personal: boolean;
  /** 指定的模型；没有写就用 AI 自己的设置 */
  models: Partial<Record<AgentName, string>>;
  detail: Detail; theme: 'auto' | 'light' | 'dark'; notify: boolean; editor: Editor;
}
/** open：用编辑器打开；show：在文件夹里显示；copy：复制路径 */
export type FileAct = 'open' | 'show' | 'copy';
/** 用户在预览里按的快捷键 */
export interface KeyPress { key: string; code: string; mod: boolean; shift: boolean; alt: boolean }
export interface ModelInfo { id: string; name: string }

export interface DiffFile { file: string; lines: string[] }

export type EngineEvent =
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'view'; view: ProjectView }
  | { type: 'task'; task: Task }
  | { type: 'message'; message: Message }
  | { type: 'gone'; taskId: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'preview'; projectId: string; preview: PreviewState }
  | { type: 'update'; update: Update }
  | { type: 'reload'; projectId: string; side: Side }
  /** 点了系统通知，打开对应的会话 */
  | { type: 'open'; projectId: string; taskId: string };

export interface SendInput {
  projectId: string;
  taskId?: string;
  text: string;
  agent?: AgentName;
  files?: Upload[];
  /** 用户正在看的页面，例如 /about */
  page: string;
}

/** 界面可以调用的引擎方法 */
export interface EngineApi {
  /** projects 按最近打开排列；tasks 是这些项目的全部会话；place：新建项目时默认放在哪里 */
  init(): { projects: Project[]; tasks: Task[]; agents: AgentInfo[]; place: string; settings: Settings };
  refreshAgents(): void;
  /** 安装或登录一个 AI。装好后直接接着登录。key：用按量付费的 API 账号登录 */
  setupAgent(name: AgentName, key?: boolean): void;
  cancelSetup(name: AgentName): void;
  openProject(path: string): ProjectView;
  /** 不带项目的会话 */
  openFree(): ProjectView;
  /** 把不带项目的会话放进一个项目，接着做刚才说的事 */
  placeTask(taskId: string, messageId: string, projectId: string): void;
  /** 在 place 里新建一个文件夹，存下第一个版本，再打开它 */
  createProject(name: string, place: string): ProjectView;
  /** 只从列表移除，不动电脑上的文件，记录也留着 */
  removeProject(projectId: string): void;
  messages(taskId: string): Message[];
  renameTask(taskId: string, title: string): void;
  /** 只删对话记录，不影响代码 */
  removeTask(taskId: string): void;
  send(input: SendInput): { taskId: string };
  stop(taskId: string): void;
  /** 暂停的流程接着走 */
  resume(taskId: string): void;
  /** 放弃正在走的流程，会先请用户确认 */
  drop(taskId: string): void;
  answer(taskId: string, messageId: string, choice: string): void;
  /** 整个项目回到这次改动之前 */
  goBack(taskId: string, messageId: string): void;
  diff(taskId: string): DiffFile[];
  /** 打开预览窗口。again 表示重新启动 */
  openPreview(projectId: string, side: Side, again?: boolean): void;
  closePreview(projectId: string): void;
  /** 在应用自己的窗口里打开。已经开着就切到最前面；again 表示重新启动 */
  openApp(projectId: string, side: Side, again?: boolean): void;
  closeApp(projectId: string, side: Side): void;
  /** 项目里的原型和文档，新的在前 */
  library(projectId: string): Library;
  /** 打开一个原型，返回它的地址。关闭侧面板后停掉 */
  openLook(projectId: string, id: string): string;
  /** 一篇文档的内容，Markdown 格式 */
  readDoc(projectId: string, id: string): string;
  removeLater(projectId: string, id: number): void;
  /** 每次都重新读，用户可能在别的工具里换了分支 */
  where(projectId: string): Where;
  saveSettings(change: Partial<Settings>): Settings;
  /** 这个 AI 有哪些模型可以选 */
  models(name: AgentName): ModelInfo[];
  flowDefs(projectId: string): FlowInfo[];
  saveFlowDef(projectId: string, id: string, def: FlowDef): FlowInfo[];
  /** 复制一套流程，返回新的 id */
  copyFlowDef(projectId: string, id: string): string;
  /** 自带的流程恢复默认；复制出来的流程，keep 为 true 时恢复默认，否则删掉 */
  resetFlowDef(projectId: string, id: string, keep: boolean): FlowInfo[];
  /** 项目里一个文件的完整位置；file 为空时是项目文件夹 */
  fileAt(projectId: string, file: string): string;
}

/** 引擎请主进程打开一个看不见的页面做检查 */
export interface PageCheck { url: string; partition: string }
export interface PageResult {
  /** 能打开，并且不是空白页 */
  opened: boolean;
  errors: string[];
  /** 手机宽度下横向超出屏幕 */
  overflow: boolean;
  shot?: string;
  /** 没打开的原因 */
  detail?: string;
  /** 这次没有检查，以及为什么 */
  skip?: string;
}

/** 在页面上做的一个动作。at 是界面上看得到的名字，in 用来在重复的内容里指明是哪一个 */
export type Act =
  | { do: 'click'; at: string; in?: string }
  | { do: 'fill' | 'choose' | 'value'; at: string; text: string; in?: string }
  | { do: 'press' | 'open' | 'see' | 'gone'; text: string }
  | { do: 'reload' };
/** 一条验收步骤。self：会真实付款或向外发消息，不操作，留给用户 */
export interface WalkStep { text: string; self?: boolean; acts: Act[] }
/** 引擎请主进程在看不见的窗口里按步骤操作 */
export interface WalkCheck { url: string; partition: string; steps: WalkStep[]; /** 没有先问过用户：不让页面向外面的网站提交内容 */ quiet?: boolean }
export interface WalkResult {
  /** 做到哪一步算哪一步，没通过就停下 */
  steps: { ok: boolean; why?: string }[];
  /** 停下时页面上的文字、报错和样子 */
  page: string; errors: string[]; shot?: string;
  /** 有向外提交的内容被拦下了 */
  blocked?: boolean;
}
