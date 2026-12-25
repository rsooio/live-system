import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DefChange {
  name: string;
  source: string | null;
}

export interface HistoryRow {
  id: number;
  batch_id: number;
  name: string;
  source: string | null;
  op: 'define' | 'delete';
  updated_at: number;
  ord: number;
}

export interface BatchRow {
  id: number;
  at: number;
  note: string | null;
  names: string[];
  count: number;
}

/**
 * defs 的 SQLite 存储（单表 append-only）。
 *
 * 表 defs 的每一行是一次版本写入：
 *   (id, batch_id, name, source, updated_at, ord, note)
 *   - source = NULL 是删除标记（tombstone），避免还原删除后旧版本“复活”
 *   - 同一批 define/apply/restore 的行共享同一个 batch_id 与单调递增的 updated_at
 *
 * 当前定义 = 每个 name 取 batch_id 最大的那一行（若 source 为 NULL 则视为已删除）。
 * 批次信息（at / note / names）直接从 defs 按 batch_id 分组派生，不需要单独的表。
 * 精确还原 = 取 updated_at <= at 的每个 name 最大 batch_id 行，过滤掉 tombstone。
 */
export class DefStore {
  readonly file: string;
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.file = file;
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS defs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        source TEXT,
        updated_at INTEGER NOT NULL,
        ord INTEGER NOT NULL,
        note TEXT,
        UNIQUE(batch_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_defs_name ON defs(name, batch_id DESC);
      CREATE INDEX IF NOT EXISTS idx_defs_batch ON defs(batch_id);
      CREATE INDEX IF NOT EXISTS idx_defs_at ON defs(updated_at, batch_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  hasData(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM defs').get() as any;
    return Number(row?.c ?? 0) > 0;
  }

  private nextBatchId(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(batch_id), 0) + 1 AS b FROM defs').get() as any;
    return Number(row.b);
  }

  private nextAt(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS m FROM defs').get() as any;
    return Math.max(Date.now(), Number(row?.m ?? 0) + 1);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  /** 当前所有定义（每个名字取最大 batch_id；source 为 NULL 表示已删除），按 ord 顺序。 */
  load(): Record<string, string> {
    const rows = this.db
      .prepare(
        `SELECT d.name, d.source, d.ord
         FROM defs d
         JOIN (SELECT name, MAX(batch_id) AS mb FROM defs GROUP BY name) m
           ON d.name = m.name AND d.batch_id = m.mb
         WHERE d.source IS NOT NULL
         ORDER BY d.ord ASC, d.id ASC`,
      )
      .all() as Array<{ name: string; source: string; ord: number }>;
    const out: Record<string, string> = {};
    for (const row of rows) out[row.name] = row.source;
    return out;
  }

  /** 首次初始化：把一整份快照作为第 1 个批次写入。 */
  seed(defs: Record<string, string>, note = 'seed'): { at: number; batchId: number } {
    if (this.hasData()) throw new Error('defs 数据库已有数据，不能重复 seed');
    const entries = Object.entries(defs);
    return this.transaction(() => {
      const at = this.nextAt();
      const batchId = this.nextBatchId();
      const insert = this.db.prepare(
        'INSERT INTO defs (batch_id, name, source, updated_at, ord, note) VALUES (?, ?, ?, ?, ?, ?)',
      );
      entries.forEach(([name, source], ord) => {
        insert.run(batchId, name, String(source), at, ord, note);
      });
      return { at, batchId };
    });
  }

  /**
   * 应用一批变更：每个变更追加一行（定义或删除标记），全部在一个事务里完成。
   * order 是当前完整定义顺序（用于确定 ord）。
   */
  applyChanges(
    changes: DefChange[],
    opts: { order?: string[]; note?: string } = {},
  ): { at: number; batchId: number; changed: string[] } | null {
    if (!changes.length) return null;
    return this.transaction(() => {
      const at = this.nextAt();
      const batchId = this.nextBatchId();
      const note = opts.note ?? null;

      const ordOf = new Map<string, number>();
      if (opts.order) opts.order.forEach((name, index) => ordOf.set(name, index));

      const latestOrd = this.db.prepare(
        'SELECT ord FROM defs WHERE name = ? ORDER BY batch_id DESC, id DESC LIMIT 1',
      );
      const maxRow = this.db.prepare('SELECT COALESCE(MAX(ord), -1) AS m FROM defs').get() as any;
      let nextOrd = Number(maxRow?.m ?? -1) + 1;

      const insert = this.db.prepare(
        'INSERT INTO defs (batch_id, name, source, updated_at, ord, note) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const changedNames = changes.map((c) => c.name);
      for (const change of changes) {
        let ord: number;
        if (ordOf.has(change.name)) {
          ord = ordOf.get(change.name)!;
        } else {
          const prev = latestOrd.get(change.name) as any;
          ord = prev ? Number(prev.ord) : nextOrd++;
        }
        const source = change.source === null ? null : String(change.source);
        insert.run(batchId, change.name, source, at, ord, note);
      }
      return { at, batchId, changed: changedNames };
    });
  }

  /** 名字的变更历史（含源码）；不传 name 返回最近的变更摘要。 */
  history(name?: string, limit = 50): HistoryRow[] | Array<Omit<HistoryRow, 'source'> & { size: number }> {
    const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));
    if (name) {
      const rows = this.db
        .prepare(
          'SELECT id, batch_id, name, source, updated_at, ord FROM defs WHERE name = ? ORDER BY batch_id DESC, id DESC LIMIT ?',
        )
        .all(name, n) as any[];
      return rows.map((r) => ({
        ...r,
        op: (r.source === null ? 'delete' : 'define') as 'define' | 'delete',
      }));
    }
    const rows = this.db
      .prepare(
        'SELECT id, batch_id, name, source IS NULL AS is_delete, updated_at, ord, length(source) AS size FROM defs ORDER BY id DESC LIMIT ?',
      )
      .all(n) as any[];
    return rows.map((r) => ({
      id: Number(r.id),
      batch_id: Number(r.batch_id),
      name: r.name,
      op: (r.is_delete ? 'delete' : 'define') as 'define' | 'delete',
      updated_at: Number(r.updated_at),
      ord: Number(r.ord),
      size: Number(r.size ?? 0),
    }));
  }

  /** 最近的 apply / restore 批次（由 defs 表按 batch_id 分组派生）。 */
  batches(limit = 50): BatchRow[] {
    const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));
    const rows = this.db
      .prepare(
        `SELECT batch_id AS id, MIN(updated_at) AS at, MAX(note) AS note,
                COUNT(*) AS count, GROUP_CONCAT(name, ',') AS names
         FROM defs
         GROUP BY batch_id
         ORDER BY batch_id DESC
         LIMIT ?`,
      )
      .all(n) as any[];
    return rows.map((r) => {
      const names = String(r.names ?? '').split(',').filter(Boolean);
      return { id: Number(r.id), at: Number(r.at), note: r.note ?? null, names, count: Number(r.count) };
    });
  }

  /** 取某个更新时间点（含该时刻）的完整定义快照。 */
  snapshotAt(at: number): Record<string, string> {
    const time = Number(at);
    if (!Number.isFinite(time)) throw new Error(`非法时间戳: ${at}`);
    const has = this.db.prepare('SELECT COUNT(*) AS c FROM defs WHERE updated_at <= ?').get(time) as any;
    if (Number(has?.c ?? 0) === 0) throw new Error(`没有 <= ${time} 的历史记录`);
    const rows = this.db
      .prepare(
        `SELECT d.name, d.source, d.ord
         FROM defs d
         JOIN (
           SELECT name, MAX(batch_id) AS mb
           FROM defs
           WHERE updated_at <= ?
           GROUP BY name
         ) m ON d.name = m.name AND d.batch_id = m.mb
         WHERE d.source IS NOT NULL
         ORDER BY d.ord ASC, d.id ASC`,
      )
      .all(time) as Array<{ name: string; source: string; ord: number }>;
    const out: Record<string, string> = {};
    for (const row of rows) out[row.name] = row.source;
    return out;
  }

  stats(): { defs: number; history: number; batches: number; lastAt: number | null } {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM defs d
              JOIN (SELECT name, MAX(batch_id) AS mb FROM defs GROUP BY name) m
                ON d.name = m.name AND d.batch_id = m.mb
              WHERE d.source IS NOT NULL) AS defs,
           (SELECT COUNT(*) FROM defs) AS history,
           (SELECT COUNT(DISTINCT batch_id) FROM defs) AS batches,
           (SELECT MAX(updated_at) FROM defs) AS lastAt`,
      )
      .get() as any;
    return {
      defs: Number(row?.defs ?? 0),
      history: Number(row?.history ?? 0),
      batches: Number(row?.batches ?? 0),
      lastAt: row?.lastAt == null ? null : Number(row.lastAt),
    };
  }
}
