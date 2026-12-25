import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatDefs, parseDefs } from './file-defs.ts';

export interface DefChange {
  name: string;
  /** null 表示删除 */
  source: string | null;
}

export interface VersionRow {
  id: number;
  at: number;
  note: string | null;
  names: string[];
  count: number;
}

const MAX_VERSIONS = 200;

/**
 * defs.ts 的版本历史（SQLite，每个版本存一整份 defs.ts 文本）。
 *
 * 单表 versions，一次 apply / restore / 文件同步追加一行：
 *   (id, at, note, names, count, text)
 *   - text：该版本 defs.ts 的全文（快照，不是 diff）
 *   - names：本版改动的名字（仅作索引，不用于还原）
 *   - at：单调递增，按 at 定位版本不会踩到同一毫秒
 *
 * 还原 / 取某版内容 = 直接读那一行的 text；删除就是新版本文本里没有那个名字。
 */
export class DefsStore {
  readonly file: string;
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.file = path.resolve(file);
    mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    // 旧版存的是 JSON 快照列（snapshot），这里换成整份文本列（text），结构不符就重建。
    const cols = (this.db.prepare('PRAGMA table_info(versions)').all() as any[]).map((c) => c.name);
    if (cols.length && !cols.includes('text')) this.db.exec('DROP TABLE versions');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        note TEXT,
        names TEXT NOT NULL,
        count INTEGER NOT NULL,
        text TEXT NOT NULL
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS versions_at ON versions (at)');
  }

  close(): void {
    this.db.close();
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM versions').get() as any).c as number;
  }

  /** 追加一个版本：整份 defs.ts 文本 + 本版改动的名字（空变更且已有历史时不记）。 */
  append(
    text: string,
    changes: DefChange[] = [],
    opts: { note?: string | null; count?: number } = {},
  ): VersionRow | null {
    const changed = (changes ?? []).filter((c) => c && typeof c.name === 'string').map((c) => c.name);
    if (!changed.length && this.count() > 0) return null;
    const last = this.db.prepare('SELECT MAX(id) AS id, MAX(at) AS at FROM versions').get() as any;
    const count = opts.count ?? Object.keys(parseDefs(text)).length;
    const row: VersionRow = {
      id: (last?.id ?? 0) + 1,
      at: Math.max(Date.now(), (last?.at ?? 0) + 1),
      note: opts.note ?? null,
      names: changed,
      count,
    };
    this.db
      .prepare('INSERT INTO versions (id, at, note, names, count, text) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.id, row.at, row.note, JSON.stringify(row.names), row.count, text);
    this.prune();
    return row;
  }

  private prune(): void {
    const last = this.db.prepare('SELECT MAX(id) AS id FROM versions').get() as any;
    const cutoff = (last?.id ?? 0) - MAX_VERSIONS;
    if (cutoff > 0) this.db.prepare('DELETE FROM versions WHERE id <= ?').run(cutoff);
  }

  /** 最新一版 defs.ts 全文。 */
  latestText(): string | null {
    const row = this.db.prepare('SELECT text FROM versions ORDER BY id DESC LIMIT 1').get() as any;
    return row ? String(row.text) : null;
  }

  /** 某个时间点（含该时刻）的 defs.ts 全文。 */
  textAt(at: number): string {
    const row = this.db
      .prepare('SELECT text FROM versions WHERE at <= ? ORDER BY at DESC LIMIT 1')
      .get(at) as any;
    return row ? String(row.text) : '';
  }

  /** 某个时间点的定义表（给命名空间用；由文本解析而来）。 */
  snapshotAt(at: number): Record<string, string> {
    const text = this.textAt(at);
    return text ? parseDefs(text) : {};
  }

  /** 最新一版的定义表（没有历史时返回 null）。 */
  latest(): Record<string, string> | null {
    const text = this.latestText();
    return text ? parseDefs(text) : null;
  }

  /** 版本列表（新的在前）。 */
  batches(limit = 50): VersionRow[] {
    const rows = this.db
      .prepare('SELECT id, at, note, names, count FROM versions ORDER BY id DESC LIMIT ?')
      .all(limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      at: r.at,
      note: r.note,
      names: JSON.parse(r.names) as string[],
      count: r.count,
    }));
  }

  /** 给 `npm run reset` 之类用：整份文本再格式化一次（保持 canonical）。 */
  static format(text: string): string {
    const defs = parseDefs(text);
    return Object.keys(defs).length ? formatDefs(defs) : text;
  }
}
