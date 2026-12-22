import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP, isIPv4, isIPv6, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

/**
 * Downloads from the web for the server (theme files, images, media an agent points to).
 *
 * Only public addresses are reached. The address is checked when the connection is made (a custom DNS
 * lookup), so a name cannot answer a public address first and a private one next. Each redirect is
 * checked the same way. Every refusal and failure gives the same message, so a download cannot be
 * used to learn what is inside the private network.
 */

export const DOWNLOAD_FAILED = "Could not download the file.";

export class DownloadError extends Error {
  constructor(
    /** "address": not a usable https address. "refused" or "failed": the same message for both. */
    readonly kind: "address" | "failed",
    message = DOWNLOAD_FAILED,
  ) {
    super(message);
  }
}

export interface PublicFetchOptions {
  /** Tests only: allows http and private addresses. */
  allowPrivate?: boolean;
  /** Time for the whole answer to start, in ms. */
  timeoutMs?: number;
  /** How many redirects to follow. 0 (the default) refuses them. */
  maxRedirects?: number;
  /** Sent as a Bearer token to the first address only, never after a redirect. */
  bearer?: string;
}

/** A GET that only reaches public addresses. Answers a normal Response (status 200 to 299 only). */
export async function publicFetch(raw: string | URL, options: PublicFetchOptions = {}): Promise<Response & { finalUrl: URL }> {
  const allowPrivate = options.allowPrivate ?? false;
  let url = checkUrl(String(raw), allowPrivate);
  for (let hop = 0; ; hop++) {
    const res = await get(url, allowPrivate, options.timeoutMs ?? 60_000, hop === 0 ? options.bearer : undefined);
    const status = res.statusCode ?? 0;
    const location = status >= 300 && status < 400 ? res.headers.location : undefined;
    if (location) {
      res.destroy();
      if (hop >= (options.maxRedirects ?? 0)) throw new DownloadError("failed");
      let next: string;
      try {
        next = new URL(location, url).toString();
      } catch {
        throw new DownloadError("failed");
      }
      url = checkUrl(next, allowPrivate, "failed");
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      throw new DownloadError("failed");
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(res.headers)) {
      if (value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
    }
    const body = status === 204 || status === 205 ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
    return Object.assign(new Response(body, { status, headers }), { finalUrl: url });
  }
}

/** https only (http too in tests), and not a private address written as such. */
function checkUrl(raw: string, allowPrivate: boolean, kind: DownloadError["kind"] = "address"): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DownloadError(kind, kind === "address" ? "url is not a web address." : DOWNLOAD_FAILED);
  }
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) {
    throw new DownloadError(kind, kind === "address" ? "url must start with https://." : DOWNLOAD_FAILED);
  }
  if (url.username || url.password) throw new DownloadError(kind, kind === "address" ? "url must not hold a user name or password." : DOWNLOAD_FAILED);
  return url;
}

function get(url: URL, allowPrivate: boolean, timeoutMs: number, bearer?: string): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // A literal address skips the DNS lookup: check it here.
  if (!allowPrivate && isIP(host) && isPrivateAddress(host)) return Promise.reject(new DownloadError("failed"));
  const lookup: LookupFunction = (name, options, done) => {
    dnsLookup(name, { ...options, all: true }, (error, found) => {
      const list = (found ?? []) as LookupAddress[];
      if (error || !list.length) return done(error ?? new Error("not found"), "", 0);
      if (!allowPrivate && list.some((a) => isPrivateAddress(a.address))) return done(new Error("refused"), "", 0);
      if (options.all) return (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      done(null, list[0]!.address, list[0]!.family);
    });
  };
  const send = url.protocol === "https:" ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const req = send(url, { lookup, timeout: timeoutMs, headers: { "user-agent": "DadaPage", "accept-encoding": "identity", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) } }, resolve);
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", () => reject(new DownloadError("failed")));
  });
}

// ---------- which addresses are private ----------

const V4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) V4.addSubnet(net, prefix, "ipv4");

const V6 = new BlockList();
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) V6.addSubnet(net, prefix, "ipv6");

/**
 * Whether an address must not be reached: loopback, private, link-local, shared, documentation,
 * multicast, reserved. IPv4 addresses hidden in IPv6 (mapped, compatible, NAT64, 6to4) are checked as
 * IPv4. Anything that does not read as an address counts as private.
 */
export function isPrivateAddress(ip: string): boolean {
  const address = ip.replace(/^\[|\]$/g, "").split("%")[0]!;
  if (isIPv4(address)) return V4.check(address, "ipv4");
  if (!isIPv6(address)) return true;
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;
  const inside = embeddedIPv4(bytes);
  if (inside) return V4.check(inside, "ipv4");
  return V6.check(address, "ipv6");
}

/** The IPv4 address an IPv6 address carries, if it carries one. */
function embeddedIPv4(b: number[]): string | null {
  const v4 = (at: number) => b.slice(at, at + 4).join(".");
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4(12); // ::ffff:a.b.c.d
  if (zero(0, 12)) return v4(12); // ::a.b.c.d (old "compatible" form), :: and ::1 included
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4(12); // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (b[0] === 0x20 && b[1] === 0x02) return v4(2); // 2002::/16 (6to4)
  return null;
}

/** The 16 bytes of an IPv6 address (with or without a trailing IPv4 part). */
function ipv6Bytes(address: string): number[] | null {
  let text = address.toLowerCase();
  const tail: number[] = [];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    if (!isIPv4(dotted[1]!)) return null;
    tail.push(...dotted[1]!.split(".").map(Number));
    text = text.slice(0, -dotted[1]!.length);
    if (text.endsWith(":") && !text.endsWith("::")) text = text.slice(0, -1);
  }
  const groupsWanted = 8 - tail.length / 2;
  const [head, rest] = text.split("::") as [string, string | undefined];
  const parse = (s: string) => (s ? s.split(":") : []);
  const left = parse(head);
  const right = rest === undefined ? [] : parse(rest);
  const fill = rest === undefined ? 0 : groupsWanted - left.length - right.length;
  if (fill < 0) return null;
  const groups = [...left, ...Array(fill).fill("0"), ...right];
  if (groups.length !== groupsWanted) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    out.push(n >> 8, n & 0xff);
  }
  return [...out, ...tail];
}

// ---------- saving a download ----------

/**
 * Writes a download to a file, stopping as soon as it passes `max` bytes or `check` refuses the size so
 * far (a storage quota, for example). A disk error rejects the promise instead of stopping the server.
 * The caller removes the file when this fails.
 */
export async function saveTo(body: AsyncIterable<Uint8Array>, path: string, max: number, check?: (bytesSoFar: number) => void): Promise<number> {
  let bytes = 0;
  const { createWriteStream } = await import("node:fs");
  const { pipeline } = await import("node:stream/promises");
  await pipeline(
    body,
    async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        bytes += chunk.byteLength;
        if (bytes > max) throw new TooBig();
        check?.(bytes);
        yield chunk;
      }
    },
    createWriteStream(path),
  );
  return bytes;
}

export class TooBig extends Error {
  constructor() {
    super("The file is too big.");
  }
}
