import fs from "node:fs/promises";
import path from "node:path";

/**
 * Keeps documents on disk: one Yjs state file per document and a small
 * index with titles. Enough for one server; swap for a database later.
 */
export interface DocSummary {
  id: string;
  title: string;
  updatedAt: string;
}

const ID = /^[a-z0-9-]{6,64}$/;

export function isValidId(id: string): boolean {
  return ID.test(id);
}

export class FileStore {
  private indexCache?: Record<string, DocSummary>;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
  }

  private file(id: string): string {
    if (!isValidId(id)) throw new Error(`Invalid document id: ${id}`);
    return path.join(this.dir, `${id}.ydoc`);
  }

  async load(id: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await fs.readFile(this.file(id)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async save(id: string, state: Uint8Array, title: string): Promise<void> {
    const tmp = `${this.file(id)}.tmp`;
    await fs.writeFile(tmp, state);
    await fs.rename(tmp, this.file(id));
    await this.touch(id, title);
  }

  private async index(): Promise<Record<string, DocSummary>> {
    if (this.indexCache) return this.indexCache;
    try {
      this.indexCache = JSON.parse(await fs.readFile(path.join(this.dir, "index.json"), "utf8"));
    } catch {
      this.indexCache = {};
    }
    return this.indexCache!;
  }

  async touch(id: string, title: string): Promise<void> {
    const index = await this.index();
    index[id] = { id, title, updatedAt: new Date().toISOString() };
    await this.writeIndex();
  }

  private async writeIndex(): Promise<void> {
    const index = await this.index();
    const write = async () => {
      const tmp = path.join(this.dir, "index.json.tmp");
      await fs.writeFile(tmp, JSON.stringify(index, null, 2));
      await fs.rename(tmp, path.join(this.dir, "index.json"));
    };
    this.writing = this.writing.then(write, write);
    await this.writing;
  }

  /** Erases a document for good. */
  async remove(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
    delete (await this.index())[id];
    await this.writeIndex();
  }

  async list(): Promise<DocSummary[]> {
    return Object.values(await this.index()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async exists(id: string): Promise<boolean> {
    return isValidId(id) && (await this.index())[id] !== undefined;
  }
}
