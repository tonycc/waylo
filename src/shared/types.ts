/** 界面、主进程和引擎共用的数据结构。引擎是唯一的数据来源，界面只显示。 */

export type AgentName = 'Claude' | 'Codex';
export type AppKind = 'web' | 'phone' | 'desktop' | 'other';

export interface AgentInfo {
  name: AgentName;
  /** ready：可以用；login：装了但没有登录；missing：没有安装；broken：装了但启动不了 */
  status: 'checking' | 'ready' | 'login' | 'missing' | 'broken';
}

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

/** 项目在电脑上的位置和现在的代码分支 */
export interface Where {
  /** 个人文件夹写成 ~ */
  folder: string;
  /** none：还没有用 Git；loose：没有停在任何分支上 */
  state: 'branch' | 'none' | 'loose';
  branch?: string;
}

export type TaskStatus = 'running' | 'waiting' | 'stopped' | 'done';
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
  updatedAt: number;
}

export interface Row { text: string; state: 'run' | 'ok' | 'bad' }
export interface Picked { label: string; selector: string; html: string }
export interface Choice { id: string; name: string; sub: string }

/** 用户粘贴或拖进来的文件；存好之后的位置 */
export interface Upload { name: string; data: Uint8Array }
export interface Attached { name: string; path: string }

export type MessageBody =
  /** aside：说的是验收步骤，不能给负责开发的 AI 看 */
  | { kind: 'me'; text: string; picked?: string; files?: Attached[]; aside?: boolean }
  | { kind: 'say'; text: string; aside?: boolean }
  | { kind: 'act'; who: AgentName | 'Waylo'; title: string; live: boolean; rows: Row[]; files: string[]; bad?: string }
  | { kind: 'note'; text: string }
  | { kind: 'ask'; title: string; text: string; choices: Choice[]; picked?: string; /** 可以在预览里查看的版本 */ side?: Side; /** 准备操作的步骤；self 表示留给用户自己试 */ steps?: { text: string; self?: boolean }[]; /** 存好后要撤销或恢复的那条消息 */ flip?: string }
  | { kind: 'plan'; plan: Plan; agent?: AgentName; picked?: string }
  | { kind: 'done'; title: string; commit: string; rows: string[]; before?: string; after?: string };
export type Message = MessageBody & { id: string; taskId: string };

export interface Version { id: number; commit: string; name: string; at: number }
export interface Later { id: number; text: string }

export type Side = 'now' | 'new';
export interface PreviewState { side: Side; status: 'off' | 'starting' | 'up' | 'failed'; url: string; detail?: string }

export interface ProjectView {
  project: Project;
  tasks: Task[];
  later: Later[];
  versions: Version[];
  /** 目前正在用的改动（提交号） */
  live: string[];
  previews: PreviewState[];
  /** 刚新建，里面还没有内容 */
  blank: boolean;
  /** 有还没用上的新版本可以预览 */
  fresh: boolean;
}

export interface DiffFile { file: string; lines: string[] }

export type EngineEvent =
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'view'; view: ProjectView }
  | { type: 'task'; task: Task }
  | { type: 'message'; message: Message }
  | { type: 'preview'; projectId: string; preview: PreviewState }
  | { type: 'reload'; projectId: string; side: Side }
  /** 点了系统通知，打开对应的会话 */
  | { type: 'open'; projectId: string; taskId: string };

export interface SendInput {
  projectId: string;
  taskId?: string;
  text: string;
  picked?: Picked;
  agent?: AgentName;
  files?: Upload[];
  /** 用户正在看的页面，例如 /about */
  page: string;
}

/** 界面可以调用的引擎方法 */
export interface EngineApi {
  /** projects 按最近打开排列；tasks 是这些项目的全部会话；place：新建项目时默认放在哪里 */
  init(): { projects: Project[]; tasks: Task[]; agents: AgentInfo[]; place: string };
  refreshAgents(): void;
  openProject(path: string): ProjectView;
  /** 在 place 里新建一个文件夹，存下第一个版本，再打开它 */
  createProject(name: string, place: string): ProjectView;
  /** 只从列表移除，不动电脑上的文件，记录也留着 */
  removeProject(projectId: string): void;
  messages(taskId: string): Message[];
  send(input: SendInput): { taskId: string };
  stop(taskId: string): void;
  resume(taskId: string): void;
  /** 放弃正在走的流程，会先请用户确认 */
  drop(taskId: string): void;
  answer(taskId: string, messageId: string, choice: string): void;
  toggle(taskId: string, messageId: string): void;
  restore(projectId: string, versionId: number): void;
  diff(taskId: string): DiffFile[];
  /** 打开预览窗口。again 表示重新启动 */
  openPreview(projectId: string, side: Side, again?: boolean): void;
  closePreview(projectId: string): void;
  removeLater(projectId: string, id: number): void;
  /** 每次都重新读，用户可能在别的工具里换了分支 */
  where(projectId: string): Where;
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
export interface WalkCheck { url: string; partition: string; steps: WalkStep[] }
export interface WalkResult {
  /** 做到哪一步算哪一步，没通过就停下 */
  steps: { ok: boolean; why?: string }[];
  /** 停下时页面上的文字、报错和样子 */
  page: string; errors: string[]; shot?: string;
}
