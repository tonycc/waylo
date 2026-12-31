import { DatabaseSync } from 'node:sqlite';
import type { Flow } from './flow.ts';
import type { Later, Message, Project, Settings, Task } from '../shared/types.ts';

/** 存过的提交，live 是当时正在用的改动。回退靠它判断。 */
interface Version { id: number; commit: string; name: string; at: number; live: string[] }

const DEFAULT: Settings = { off: [], personal: false, models: {}, detail: 'mid', theme: 'auto', notify: true, editor: 'system' };

/** 本地数据：项目、任务、聊天记录、存档和“以后再说”。 */
export class Store {
  private db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, opened_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, seq);
      CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, commit_id TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, live TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS later (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS flows (task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, project_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
    `);
  }
  settings(): Settings { return { ...DEFAULT, ...this.data<Partial<Settings>>('SELECT data FROM settings')[0] }; }
  saveSettings(s: Settings): void { this.db.prepare('INSERT INTO settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(JSON.stringify(s)); }
  close(): void { this.db.close(); }

  private rows<T>(sql: string, ...args: (string | number)[]): T[] { return this.db.prepare(sql).all(...args) as T[]; }
  private data<T>(sql: string, ...args: (string | number)[]): T[] { return this.rows<{ data: string }>(sql, ...args).map((r) => JSON.parse(r.data) as T); }

  projects(): Project[] { return this.data('SELECT data FROM projects ORDER BY opened_at DESC'); }
  project(id: string): Project | undefined { return this.data<Project>('SELECT data FROM projects WHERE id = ?', id)[0]; }
  projectAt(path: string): Project | undefined { return this.data<Project>('SELECT data FROM projects WHERE path = ?', path)[0]; }
  saveProject(p: Project): void {
    this.db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET opened_at = excluded.opened_at, data = excluded.data').run(p.id, p.path, p.openedAt, JSON.stringify(p));
  }

  tasks(projectId: string): Task[] { return this.data('SELECT data FROM tasks WHERE project_id = ? ORDER BY updated_at DESC', projectId); }
  allTasks(): Task[] { return this.data('SELECT data FROM tasks'); }
  task(id: string): Task | undefined { return this.data<Task>('SELECT data FROM tasks WHERE id = ?', id)[0]; }
  saveTask(t: Task): void {
    this.db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, updated_at = excluded.updated_at, data = excluded.data').run(t.id, t.projectId, t.updatedAt, JSON.stringify(t));
  }

  removeTask(id: string): void { this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id); }

  messages(taskId: string): Message[] { return this.data('SELECT data FROM messages WHERE task_id = ? ORDER BY seq', taskId); }
  message(id: string): Message | undefined { return this.data<Message>('SELECT data FROM messages WHERE id = ?', id)[0]; }
  saveMessage(m: Message): void {
    this.db.prepare('INSERT INTO messages VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages), ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(m.id, m.taskId, JSON.stringify(m));
  }

  flow(taskId: string): Flow | undefined { return this.data<Flow>('SELECT data FROM flows WHERE task_id = ?', taskId)[0]; }
  flows(projectId?: string): Flow[] { return projectId ? this.data('SELECT data FROM flows WHERE project_id = ?', projectId) : this.data('SELECT data FROM flows'); }
  saveFlow(f: Flow): void { this.db.prepare('INSERT INTO flows VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET data = excluded.data').run(f.taskId, f.projectId, JSON.stringify(f)); }

  versions(projectId: string): Version[] {
    return this.rows<{ id: number; commit_id: string; name: string; at: number; live: string }>('SELECT * FROM versions WHERE project_id = ? ORDER BY id DESC', projectId)
      .map((r) => ({ id: r.id, commit: r.commit_id, name: r.name, at: r.at, live: JSON.parse(r.live) as string[] }));
  }
  addVersion(projectId: string, commit: string, name: string, live: string[]): void {
    this.db.prepare('INSERT INTO versions (project_id, commit_id, name, at, live) VALUES (?, ?, ?, ?, ?)').run(projectId, commit, name, Date.now(), JSON.stringify(live));
  }

  later(projectId: string): Later[] { return this.rows<Later>('SELECT id, text FROM later WHERE project_id = ? ORDER BY id', projectId).map((r) => ({ ...r })); }
  addLater(projectId: string, text: string): void { this.db.prepare('INSERT INTO later (project_id, text) VALUES (?, ?)').run(projectId, text); }
  removeLater(projectId: string, id: number): void { this.db.prepare('DELETE FROM later WHERE project_id = ? AND id = ?').run(projectId, id); }
}
