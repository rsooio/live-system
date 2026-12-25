/**
 * /agent/images.ts — 用户上传的图片：落盘 / 读取 / 给模型的内容块。
 *
 * 落盘位置：$HOME/.agent-chat/uploads/<id>，id = u<base36 时间><随机>.<扩展名>
 *   - 文件名自带扩展名，所以不需要额外的元数据表：GET /api/upload/<id> 直接读得回来
 *   - 格式一律按**内容**（魔数）判断，不信文件名也不信声明的 content-type
 *     （DeepSeek 视觉接口也是看内容：支持 JPEG / PNG / GIF / WebP）
 *
 * 历史里存的是**紧凑引用** {type:'image_ref', id|path}，每次调模型前由 expandForApi()
 * 换成 {type:'image_url', image_url:{url:'data:...'}}：
 *   - chats.json / state.messages 不会被 base64 撑爆
 *   - 多轮追问还能再看那张图（现读现编码，带内存缓存）
 */
import fsp from 'node:fs/promises';
import { statSync } from 'node:fs';
import nodePath from 'node:path';
import nodeOs from 'node:os';

const g = globalThis as any;

/** 单张图片上限（DeepSeek 内联 base64 的上限也是 32 MiB）。 */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

const EXT_OF: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const MIME_OF: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function uploadsDir(): string {
  const home = process.env.HOME || nodeOs.homedir() || '/tmp';
  return nodePath.join(home, '.agent-chat', 'uploads');
}

/** 按文件内容判断是不是支持的图片（返回 mime，认不出返回 ''）。 */
export function sniffImageMime(buf: Buffer | Uint8Array): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

/** id 合法性：只允许字母数字 . _ -，不允许 .. 和隐藏文件（防路径穿越）。 */
export function validId(id: string): boolean {
  const s = String(id ?? '');
  return !!s && s.length <= 80 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s) && !s.includes('..');
}

export function mimeOfId(id: string): string {
  const parts = String(id ?? '').split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  return MIME_OF[ext] ?? '';
}

export function pathOfId(id: string): string {
  return nodePath.join(uploadsDir(), String(id));
}

export function exists(id: string): boolean {
  if (!validId(id)) return false;
  try {
    return statSync(pathOfId(id)).isFile();
  } catch {
    return false;
  }
}

/** 展示用的文件名：去目录、去控制字符、限长。 */
export function cleanName(raw: unknown, fallback = 'image'): string {
  let s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
  const parts = s.split(/[\\/]/);
  s = (parts[parts.length - 1] ?? '').trim().slice(0, 120);
  return s || fallback;
}

/** 存一张图：按内容判断格式，写进 uploads 目录，返回 {id, name, mime, size, path}。 */
export async function saveImage(bytes: Buffer, opts: { name?: string } = {}) {
  const mime = sniffImageMime(bytes);
  if (!mime) throw new Error('not a supported image (JPEG / PNG / GIF / WebP)');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('image too large (max 32 MiB)');
  const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + EXT_OF[mime];
  const dir = uploadsDir();
  await fsp.mkdir(dir, { recursive: true });
  const abs = nodePath.join(dir, id);
  await fsp.writeFile(abs, bytes);
  return { id, name: cleanName(opts.name, 'image.' + EXT_OF[mime]), mime, size: bytes.length, path: abs };
}

export async function metaOf(id: string) {
  if (!validId(id)) return null;
  const abs = pathOfId(id);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile()) return null;
  return { id, mime: mimeOfId(id) || 'application/octet-stream', size: st.size, path: abs };
}

export async function readImage(id: string) {
  if (!validId(id)) return null;
  const abs = pathOfId(id);
  const bytes = await fsp.readFile(abs).catch(() => null);
  if (!bytes) return null;
  const mime = sniffImageMime(bytes) || mimeOfId(id) || 'application/octet-stream';
  return { id, bytes, mime, path: abs };
}

/* ---------- 内存缓存：id/path -> data URL（每次调用现读，重建成本不小） ---------- */
const cache: Map<string, string> = (g.__agentImageDataUrls ??= new Map());
const CACHE_MAX = 16;

function remember(key: string, url: string): void {
  cache.set(key, url);
  while (cache.size > CACHE_MAX) {
    const k = cache.keys().next().value;
    if (k === undefined) break;
    cache.delete(k);
  }
}

export async function dataUrlOfId(id: string): Promise<string | null> {
  const key = 'id:' + id;
  const hit = cache.get(key);
  if (hit) return hit;
  const got = await readImage(id);
  if (!got) return null;
  const url = 'data:' + got.mime + ';base64,' + got.bytes.toString('base64');
  remember(key, url);
  return url;
}

export async function dataUrlOfPath(p: string): Promise<string | null> {
  const abs = nodePath.resolve(String(p ?? ''));
  const key = 'p:' + abs;
  const hit = cache.get(key);
  if (hit) return hit;
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile() || st.size > MAX_IMAGE_BYTES) return null;
  const bytes = await fsp.readFile(abs).catch(() => null);
  if (!bytes) return null;
  const mime = sniffImageMime(bytes);
  if (!mime) return null;
  const url = 'data:' + mime + ';base64,' + bytes.toString('base64');
  remember(key, url);
  return url;
}

/* ---------- 给模型的内容块 ---------- */

/** 紧凑引用块（存进历史的那种，不含 base64）。 */
export function imageRefBlock(img: { id?: string; path?: string; name?: string }): any {
  const b: any = { type: 'image_ref' };
  if (img.id) b.id = String(img.id);
  else if (img.path) b.path = String(img.path);
  if (img.name) b.name = String(img.name);
  return b;
}

/**
 * 调模型前的最后一步：把 content 数组里的 image_ref 换成真的 image_url 数据块。
 * 返回**新数组**（不改原对象）—— state.messages 里保持紧凑形态。
 */
export async function expandForApi(messages: any[]): Promise<any[]> {
  const out: any[] = [];
  for (const m of messages ?? []) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.content)) {
      out.push(m);
      continue;
    }
    let touched = false;
    const blocks: any[] = [];
    for (const b of m.content) {
      if (!b || typeof b !== 'object' || b.type !== 'image_ref') {
        blocks.push(b);
        continue;
      }
      touched = true;
      const url = b.id ? await dataUrlOfId(String(b.id)) : await dataUrlOfPath(String(b.path ?? ''));
      if (url) blocks.push({ type: 'image_url', image_url: { url } });
      else blocks.push({ type: 'text', text: '[图片不可用: ' + (b.name || b.id || b.path || '?') + ']' });
    }
    out.push(touched ? { ...m, content: blocks } : m);
  }
  return out;
}

/**
 * view_image 的工具结果 -> tool 消息的 content：
 * 工具自己只返回一行 JSON（{ok, path, mime, size}），图片本体在这里补成内容块，
 * 历史里仍然存紧凑的 image_ref（chats.json 不会被 base64 撑大）。
 */
export async function toolImageContent(result: string): Promise<any> {
  const text = String(result ?? '');
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || parsed.ok !== true || typeof parsed.path !== 'string') return text;
  return [
    { type: 'text', text },
    imageRefBlock({ path: parsed.path, name: typeof parsed.name === 'string' ? parsed.name : undefined }),
  ];
}
