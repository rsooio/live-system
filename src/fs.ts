import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 磁盘上的工作区目录，模块路径 /foo.js 映射到 <root>/foo.js */
export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private abs(p: string) {
    const abs = path.resolve(this.root, '.' + path.posix.normalize('/' + p));
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
      throw new Error(`path escapes workspace: ${p}`);
    }
    return abs;
  }

  private rel(abs: string) {
    return '/' + path.relative(this.root, abs).split(path.sep).join('/');
  }

  url(p: string) {
    return pathToFileURL(this.abs(p)).href;
  }

  pathOf(url: string) {
    return this.rel(fileURLToPath(url));
  }

  async read(p: string) {
    return readFile(this.abs(p), 'utf8');
  }

  async readUrl(url: string) {
    if (!url.startsWith('file:')) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return res.text();
    }
    return readFile(fileURLToPath(url), 'utf8');
  }

  async write(p: string, content: string) {
    const abs = this.abs(p);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }

  async delete(p: string) {
    await rm(this.abs(p), { force: true });
  }

  async list(dir = this.root): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const files: string[] = [];
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...(await this.list(abs)));
      else files.push(this.rel(abs));
    }
    return files.sort();
  }
}
