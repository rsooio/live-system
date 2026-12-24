/**
 * 笔记存储：JSON 文件持久化（数据放 globalThis.state，跨 reload 保留）。
 * 数据文件路径 = 本模块同目录下的 data.json
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const g = globalThis as any;

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data.json');

export interface Note {
  id: string;
  title: string;
  markdown: string;
  createdAt: number;
  updatedAt: number;
}

function store(): { notes: Note[]; loaded: boolean } {
  g.notesStore ??= { notes: [], loaded: false };
  return g.notesStore;
}

export function dataFile(): string {
  return DATA_FILE;
}

/** 首次访问时从磁盘读取；文件不存在则视为空列表。 */
export async function ready(): Promise<Note[]> {
  const s = store();
  if (s.loaded) return s.notes;
  s.loaded = true;
  try {
    const raw = await fsp.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed?.notes;
    if (Array.isArray(list)) s.notes = list;
  } catch (e: any) {
    if (e?.code !== 'ENOENT') console.warn('[notes] load failed:', e?.message ?? e);
  }
  return s.notes;
}

/** 原子写盘：先写临时文件再 rename。 */
export async function persist(): Promise<void> {
  const s = store();
  await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ notes: s.notes }, null, 2), 'utf8');
  await fsp.rename(tmp, DATA_FILE);
}

let seq = 0;

export async function list(): Promise<Note[]> {
  const notes = await ready();
  return [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function get(id: string): Promise<Note | null> {
  const notes = await ready();
  return notes.find((n) => n.id === id) ?? null;
}

export async function create(input: { title?: string; markdown?: string }): Promise<Note> {
  const notes = await ready();
  const now = Date.now();
  const markdown = String(input.markdown ?? '');
  const id = `${now.toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const note: Note = {
    id,
    title: (input.title ?? '').trim() || deriveTitle(markdown),
    markdown,
    createdAt: now,
    updatedAt: now,
  };
  notes.push(note);
  await persist();
  return note;
}

export async function remove(id: string): Promise<boolean> {
  const notes = await ready();
  const i = notes.findIndex((n) => n.id === id);
  if (i < 0) return false;
  notes.splice(i, 1);
  await persist();
  return true;
}

/** 没给标题时，取正文第一行非空文本（去掉 markdown 前缀）。 */
export function deriveTitle(markdown: string): string {
  const line = markdown.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  const clean = line.replace(/^#{1,6}\s*/, '').replace(/[*_`>\-]/g, '').trim();
  return clean.slice(0, 60) || '未命名笔记';
}
