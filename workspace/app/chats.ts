/**
 * /app/chats.ts — 多会话存储（侧边栏的数据源）。
 *
 * 全部存在 globalThis.state.chats（跨 reload 保留）：
 *   state.chats.order  : string[]   会话 id，按最近活跃倒序
 *   state.chats.items  : Record<id, { id, title, createdAt, updatedAt, turns }>
 *   state.chats.active : string    最近活跃的会话 id
 * 每个会话的 turns 仍是 [user, assistant, ...]，形状和旧单会话的 state.chat.turns 一致，
 * 所以页面重放逻辑不用改。
 *
 * 首次启动会把旧的 state.chat.turns（单会话时代）迁移成一个会话，不丢历史。
 *
 * 导出：list() / get(id) / active() / create(title) / remove(id) / setActive(id) /
 *       touch(id) / titleOf(id) / alive(id) / store()
 */
const g = globalThis as any;

let seq = 0;

export function newId(): string {
  seq += 1;
  return `c${Date.now().toString(36)}${seq.toString(36)}`;
}

function make(title = '新会话'): any {
  const now = Date.now();
  return { id: newId(), title, createdAt: now, updatedAt: now, turns: [] };
}

/** 取会话仓库；首次调用时迁移旧的单会话历史。 */
export function store(): { order: string[]; items: Record<string, any>; active: string } {
  g.state ??= {};
  if (!g.state.chats) {
    const legacy = g.state.chat?.turns ?? [];
    const first = make(legacy.length ? titleFromTurns(legacy) : '新会话');
    first.turns = legacy;
    g.state.chats = { order: [first.id], items: { [first.id]: first }, active: first.id };
  }
  g.state.chats.order ??= [];
  g.state.chats.items ??= {};
  if (!g.state.chats.active || !g.state.chats.items[g.state.chats.active]) {
    g.state.chats.active = g.state.chats.order[0] ?? '';
  }
  return g.state.chats;
}

export function titleFromTurns(turns: any[]): string {
  const firstUser = (turns || []).find((t) => t?.role === 'user' && t.content);
  const text = String(firstUser?.content ?? '').trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, 28) : '新会话';
}

export function list(): any[] {
  const s = store();
  return s.order
    .map((id) => s.items[id])
    .filter(Boolean)
    .map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      turns: c.turns.length,
      preview: String(c.turns.filter((t: any) => t?.role === 'user').pop()?.content ?? '').slice(0, 60),
    }))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export function get(id: string): any | null {
  const s = store();
  return s.items[id] ?? null;
}

export function alive(id: string): boolean {
  return !!id && !!store().items[id];
}

export function create(title?: string): any {
  const s = store();
  const c = make(title || '新会话');
  s.items[c.id] = c;
  s.order.unshift(c.id);
  s.active = c.id;
  return c;
}

export function remove(id: string): boolean {
  const s = store();
  if (!s.items[id]) return false;
  delete s.items[id];
  s.order = s.order.filter((x) => x !== id);
  if (s.active === id) s.active = s.order[0] ?? '';
  if (!s.order.length) create();
  return true;
}

export function setActive(id: string): boolean {
  const s = store();
  if (!s.items[id]) return false;
  s.active = id;
  return true;
}

/** 记一次活跃：更新 updatedAt、标题（若还是默认标题）和 active，并把会话顶到最前。 */
export function touch(id: string, opts: { title?: string } = {}): void {
  const s = store();
  const c = s.items[id];
  if (!c) return;
  c.updatedAt = Date.now();
  if (!c.title || c.title === '新会话') c.title = opts.title || titleFromTurns(c.turns);
  s.active = id;
  s.order = [id, ...s.order.filter((x) => x !== id)];
}

export function titleOf(id: string): string {
  return get(id)?.title ?? '';
}

/** 给页面用的 /api/history 结构：{ active, chats: [...], turns: 当前会话 turns } */
export function historyOf(id?: string): { active: string; turns: any[]; chats: any[] } {
  const s = store();
  const cid = id && s.items[id] ? id : s.active;
  const c = s.items[cid];
  return { active: cid, turns: c?.turns ?? [], chats: list() };
}
