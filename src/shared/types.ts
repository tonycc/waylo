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
}

/** 动手之前还差什么。空数组表示可以直接开始。 */
export type Need = 'archive' | 'unsaved' | 'install';

export type TaskStatus = 'running' | 'waiting' | 'stopped' | 'done';
export interface Stage { id: StageId; name: string; who: string }
export type StageId = 'do' | 'auto' | 'save';

export interface Task {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  /** 当前步骤；不在流程里时为 -1 */
  stage: number;
  stages: Stage[];
  agent: AgentName;
  updatedAt: number;
}

export interface Row { text: string; state: 'run' | 'ok' | 'bad' }
export interface Picked { label: string; selector: string; html: string }
export interface Choice { id: string; name: string; sub: string }

export type MessageBody =
  | { kind: 'me'; text: string; picked?: string }
  | { kind: 'say'; text: string }
  | { kind: 'act'; who: AgentName | 'Waylo'; title: string; live: boolean; rows: Row[]; files: string[]; bad?: string }
  | { kind: 'note'; text: string }
  | { kind: 'ask'; title: string; text: string; choices: Choice[]; picked?: string }
  | { kind: 'done'; title: string; commit: string; rows: string[]; before?: string; after?: string };
export type Message = MessageBody & { id: string; taskId: string };

export interface Version { id: number; commit: string; name: string; at: number }
export interface Later { id: number; text: string }

export type Side = 'now' | 'new';
export interface PreviewState { side: Side; status: 'off' | 'starting' | 'up' | 'failed'; url: string; detail?: string }

export interface ProjectView {
  project: Project;
  needs: Need[];
  tasks: Task[];
  later: Later[];
  versions: Version[];
  /** 目前正在用的改动（提交号） */
  live: string[];
  previews: PreviewState[];
}

export interface DiffFile { file: string; lines: string[] }

export type EngineEvent =
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'view'; view: ProjectView }
  | { type: 'task'; task: Task }
  | { type: 'message'; message: Message }
  | { type: 'preview'; projectId: string; preview: PreviewState }
  | { type: 'reload'; projectId: string; side: Side };

export interface SendInput {
  projectId: string;
  taskId?: string;
  text: string;
  picked?: Picked;
  agent?: AgentName;
  /** 用户正在看的页面，例如 /about */
  page: string;
}

/** 界面可以调用的引擎方法 */
export interface EngineApi {
  init(): { projects: Project[]; agents: AgentInfo[] };
  refreshAgents(): void;
  openProject(path: string): ProjectView;
  prepare(projectId: string): ProjectView;
  messages(taskId: string): Message[];
  send(input: SendInput): { taskId: string } | { needs: Need[] };
  stop(taskId: string): void;
  resume(taskId: string): void;
  answer(taskId: string, messageId: string, choice: string): void;
  toggle(taskId: string, messageId: string): void;
  restore(projectId: string, versionId: number): void;
  diff(taskId: string): DiffFile[];
  startPreview(projectId: string, side: Side): void;
  removeLater(projectId: string, id: number): void;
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
