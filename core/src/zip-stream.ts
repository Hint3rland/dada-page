import { createReadStream } from "node:fs";
import { crc32 } from "node:zlib";

/**
 * Several files sent as one .zip, read from the disk as they leave: nothing is kept in memory and no
 * copy is made, whatever their size. Files are stored as they are: photos and films are already
 * compressed. The size is known in advance, so the browser can show the progress.
 *
 * Above 4 GB, the format needs its "zip64" fields: they are written only when needed.
 */
export interface ZipFile {
  path: string;
  name: string;
  bytes: number;
}

const MAX32 = 0xffffffff;
/** Names in UTF-8 (bit 11); the checksum follows the bytes (bit 3), since it is known only then. */
const FLAGS = 0x0808;
/** A fixed date, 1 January 2020: the format needs one, and the library's dates are not the files'. */
const DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

const u64 = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 8);
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), i * 8));
  return b;
};
const extra64 = (...values: number[]) => {
  if (!values.length) return Buffer.alloc(0);
  const head = Buffer.alloc(4);
  head.writeUInt16LE(1, 0);
  head.writeUInt16LE(values.length * 8, 2);
  return Buffer.concat([head, u64(...values)]);
};

function localHeader(f: ZipFile): Buffer {
  const name = Buffer.from(f.name);
  const big = f.bytes >= MAX32;
  const extra = big ? extra64(f.bytes, f.bytes) : extra64();
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(big ? 45 : 20, 4);
  h.writeUInt16LE(FLAGS, 6);
  h.writeUInt16LE(DATE, 12);
  h.writeUInt32LE(big ? MAX32 : f.bytes, 18);
  h.writeUInt32LE(big ? MAX32 : f.bytes, 22);
  h.writeUInt16LE(name.length, 26);
  h.writeUInt16LE(extra.length, 28);
  return Buffer.concat([h, name, extra]);
}

function descriptor(f: ZipFile, crc: number): Buffer {
  const h = Buffer.alloc(8);
  h.writeUInt32LE(0x08074b50, 0);
  h.writeUInt32LE(crc, 4);
  if (f.bytes >= MAX32) return Buffer.concat([h, u64(f.bytes, f.bytes)]);
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32LE(f.bytes, 0);
  sizes.writeUInt32LE(f.bytes, 4);
  return Buffer.concat([h, sizes]);
}

function centralHeader(f: ZipFile, crc: number, offset: number): Buffer {
  const name = Buffer.from(f.name);
  const big = f.bytes >= MAX32;
  const far = offset >= MAX32;
  const extra = extra64(...(big ? [f.bytes, f.bytes] : []), ...(far ? [offset] : []));
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(big || far ? 45 : 20, 4);
  h.writeUInt16LE(big || far ? 45 : 20, 6);
  h.writeUInt16LE(FLAGS, 8);
  h.writeUInt16LE(DATE, 14);
  h.writeUInt32LE(crc, 16);
  h.writeUInt32LE(big ? MAX32 : f.bytes, 20);
  h.writeUInt32LE(big ? MAX32 : f.bytes, 24);
  h.writeUInt16LE(name.length, 28);
  h.writeUInt16LE(extra.length, 30);
  h.writeUInt32LE(far ? MAX32 : offset, 42);
  return Buffer.concat([h, name, extra]);
}

/** The end of the file. count stays far below the 65,535 the plain format allows. */
function ending(count: number, start: number, size: number): Buffer {
  const parts: Buffer[] = [];
  const big = start >= MAX32 || size >= MAX32;
  if (big) {
    const h = Buffer.alloc(24);
    h.writeUInt32LE(0x06064b50, 0);
    h.writeBigUInt64LE(44n, 4);
    h.writeUInt16LE(45, 12);
    h.writeUInt16LE(45, 14);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(start + size), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(h, u64(count, count, size, start), locator);
  }
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(count, 8);
  e.writeUInt16LE(count, 10);
  e.writeUInt32LE(big ? MAX32 : size, 12);
  e.writeUInt32LE(big ? MAX32 : start, 16);
  return Buffer.concat([...parts, e]);
}

/** Two files with the same name: the second becomes "Plan (2).mov". */
export function distinctNames<T extends { name: string }>(files: T[]): T[] {
  const taken = new Set<string>();
  return files.map((f) => {
    const [, stem, ext] = /^(.*?)(\.[^.]*)?$/s.exec(f.name)!;
    let name = f.name;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext ?? ""}`;
    taken.add(name.toLowerCase());
    return { ...f, name };
  });
}

/** The exact size of the .zip. */
export function zipSize(files: ZipFile[]): number {
  let at = 0;
  let central = 0;
  for (const f of files) {
    central += centralHeader(f, 0, at).length;
    at += localHeader(f).length + f.bytes + descriptor(f, 0).length;
  }
  return at + central + ending(files.length, at, central).length;
}

export async function* zipStream(files: ZipFile[]): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const head = localHeader(f);
    yield head;
    let crc = 0;
    let sent = 0;
    for await (const chunk of createReadStream(f.path, { highWaterMark: 256 * 1024 })) {
      crc = crc32(chunk as Buffer, crc);
      sent += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
    if (sent !== f.bytes) throw new Error(`${f.name}: ${sent} bytes read, ${f.bytes} expected.`);
    const tail = descriptor(f, crc);
    yield tail;
    central.push(centralHeader(f, crc, at));
    at += head.length + sent + tail.length;
  }
  const list = Buffer.concat(central);
  yield list;
  yield ending(files.length, at, list.length);
}
