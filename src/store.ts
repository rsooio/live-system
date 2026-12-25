import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DefChange {
  name: string;
  source: string | null;
}

export interface HistoryRow {
  id: number;
  name: string;
  source: string | null;
  op: 'define' | 'delete';
  updated_at: number;
  batch_id: number;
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
 * defs 的 SQLite 存储。
 *
 * - defs：当前生效的定义（name -> source），带 updated_at / batch_id / ord。
 * - def_history：每次变更追加一行（op = define / delete），source 为 NULL 表示删除；
 *   每条历史都记录 updated_at（同一批 define/apply 共享一个单调递增的时间戳）。
 * - def_batches：每次 apply / restore 一批，记录更新时间 at、变更名单 names、备注 note。
 *
 * 精确还原：restoreSnapshot(at) 取 updated_at <= at 的每个名字最后一条历史，
 * 按当时的定义顺序还原出完整快照；同一批的所有变更共享同一个 at，不会只还原一半。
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
        name TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        batch_id INTEGER NOT NULL,
        ord INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS def_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        source TEXT,
        op TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        batch_id INTEGER NOT NULL,
        ord INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS def_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        names TEXT NOT NULL,
        note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_def_history_name ON def_history(name, id);
      CREATE INDEX IF NOT EXISTS idx_def_history_at ON def_history(updated_at, id);
      CREATE INDEX IF NOT EXISTS idx_def_history_batch ON def_history(batch_id);
      CREATE INDEX IF NOT EXISTS idx_def_batches_at ON def_batches(at);
    `);
  }

  close(): void {
    this.db.close();
  }

  hasData(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM def_batches').get() as any;
    return Number(row?.c ?? 0) > 0;
  }

  private nextAt(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(at), 0) AS m FROM def_batches').get() as any;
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

  /** 当前所有定义，按 ord 顺序返回（名字顺序会影响初始化时值表达式的求值）。 */
  load(): Record<string, string> {
    const rows = this.db
      .prepare('SELECT name, source FROM defs ORDER BY ord ASC, rowid ASC')
      .all() as Array<{ name: string; source: string }>;
    const out: Record<string, string> = {};
    for (const row of rows) out[row.name] = row.source;
    return out;
  }

  /** 首次初始化：把一整份快照写入 defs 与历史，作为第 1 个批次。 */
  seed(defs: Record<string, string>, note = 'seed'): { at: number; batchId: number } {
    if (this.hasData()) throw new Error('defs 数据库已有数据，不能重复 seed');
    const entries = Object.entries(defs);
    return this.transaction(() => {
      const at = this.nextAt();
      const insertBatch = this.db.prepare('INSERT INTO def_batches (at, names, note) VALUES (?, ?, ?)');
      const batchId = Number(insertBatch.run(at, JSON.stringify(entries.map(([name]) => name)), note).lastInsertRowid);
      const insertDef = this.db.prepare(
        'INSERT INTO defs (name, source, updated_at, batch_id, ord) VALUES (?, ?, ?, ?, ?)',
      );
      const insertHistory = this.db.prepare(
        "INSERT INTO def_history (name, source, op, updated_at, batch_id, ord) VALUES (?, ?, 'define', ?, ?, ?)",
      );
      entries.forEach(([name, source], ord) => {
        const text = String(source);
        insertDef.run(name, text, at, batchId, ord);
        insertHistory.run(name, text, at, batchId, ord);
      });
      return { at, batchId };
    });
  }

  /**
   * 应用一批变更（来自 LiveNamespace.apply / replace / restore）：
   * 同一批共享一个单调递增的 updated_at，全部在一个事务里完成。
   * order 是当前完整定义顺序（用于新建定义分配/还原 ord）。
   */
  applyChanges(
    changes: DefChange[],
    opts: { order?: string[]; note?: string } = {},
  ): { at: number; batchId: number; changed: string[] } | null {
    if (!changes.length) return null;
    return this.transaction(() => {
      const at = this.nextAt();
      const order = opts.order;
      const ordOf = new Map<string, number>();
      if (order) order.forEach((name, index) => ordOf.set(name, index));

      const getDef = this.db.prepare('SELECT ord FROM defs WHERE name = ?');
      const maxRow = this.db.prepare('SELECT COALESCE(MAX(ord), -1) AS m FROM defs').get() as any;
      let nextOrd = Number(maxRow?.m ?? -1) + 1;

      const changedNames = changes.map((c) => c.name);
      const insertBatch = this.db.prepare('INSERT INTO def_batches (at, names, note) VALUES (?, ?, ?)');
      const batchId = Number(insertBatch.run(at, JSON.stringify(changedNames), opts.note ?? null).lastInsertRowid);

      const insertDef = this.db.prepare(
        'INSERT INTO defs (name, source, updated_at, batch_id, ord) VALUES (?, ?, ?, ?, ?)',
      );
      const updateDef = this.db.prepare(
        'UPDATE defs SET source = ?, updated_at = ?, batch_id = ?, ord = ? WHERE name = ?',
      );
      const deleteDef = this.db.prepare('DELETE FROM defs WHERE name = ?');
      const insertHistory = this.db.prepare(
        'INSERT INTO def_history (name, source, op, updated_at, batch_id, ord) VALUES (?, ?, ?, ?, ?, ?)',
      );

      for (const change of changes) {
        const existing = getDef.get(change.name) as any;
        let ord: number;
        if (ordOf.has(change.name)) ord = ordOf.get(change.name)!;
        else if (existing) ord = Number(existing.ord);
        else ord = nextOrd++;
        if (change.source === null) {
          if (!existing) continue;
          deleteDef.run(change.name);
          insertHistory.run(change.name, null, 'delete', at, batchId, ord);
        } else {
          const source = String(change.source);
          if (existing) updateDef.run(source, at, batchId, ord, change.name);
          else insertDef.run(change.name, source, at, batchId, ord);
          insertHistory.run(change.name, source, 'define', at, batchId, ord);
        }
      }

      // 让当前定义顺序与内存里的快照顺序一致（还原后顺序可能改变）
      if (order) {
        const updateOrd = this.db.prepare('UPDATE defs SET ord = ? WHERE name = ?');
        for (let i = 0; i < order.length; i++) updateOrd.run(i, order[i]);
      }

      return { at, batchId, changed: changedNames };
    });
  }

  /** 名字的变更历史（含源码）；不传 name 返回最近的逐条变更摘要。 */
  history(name?: string, limit = 50): HistoryRow[] | Array<Omit<HistoryRow, 'source'> & { size: number }> {
    const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));
    if (name) {
      const rows = this.db
        .prepare(
          'SELECT id, name, source, op, updated_at, batch_id, ord FROM def_history WHERE name = ? ORDER BY id DESC LIMIT ?',
        )
        .all(name, n) as any[];
      return rows.map((r) => ({ ...r, op: r.op as 'define' | 'delete' }));
    }
    const rows = this.db
      .prepare(
        'SELECT id, name, op, updated_at, batch_id, ord, length(source) AS size FROM def_history ORDER BY id DESC LIMIT ?',
      )
      .all(n) as any[];
    return rows.map((r) => ({ ...r, op: r.op as 'define' | 'delete' }));
  }

  /** 最近的 apply / restore 批次（含更新时间，可用于 restoreTo）。 */
  batches(limit = 50): BatchRow[] {
    const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));
    const rows = this.db
      .prepare('SELECT id, at, names, note FROM def_batches ORDER BY id DESC LIMIT ?')
      .all(n) as any[];
    return rows.map((r) => {
      const names = JSON.parse(r.names || '[]') as string[];
      return { id: Number(r.id), at: Number(r.at), note: r.note ?? null, names, count: names.length };
    });
  }

  /** 取某个更新时间点（含该时刻）的完整定义快照。 */
  snapshotAt(at: number): Record<string, string> {
    const time = Number(at);
    if (!Number.isFinite(time)) throw new Error(`非法时间戳: ${at}`);
    const has = this.db.prepare('SELECT COUNT(*) AS c FROM def_batches WHERE at <= ?').get(time) as any;
    if (Number(has?.c ?? 0) === 0) throw new Error(`没有 <= ${time} 的历史记录`);
    const rows = this.db
      .prepare(
        `SELECT h.name, h.source, h.ord
         FROM def_history h
         JOIN (
           SELECT name, MAX(id) AS mid
           FROM def_history
           WHERE updated_at <= ?
           GROUP BY name
         ) x ON h.id = x.mid
         WHERE h.source IS NOT NULL
         ORDER BY h.ord ASC, h.id ASC`,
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
           (SELECT COUNT(*) FROM defs) AS defs,
           (SELECT COUNT(*) FROM def_history) AS history,
           (SELECT COUNT(*) FROM def_batches) AS batches,
           (SELECT MAX(at) FROM def_batches) AS lastAt`,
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
