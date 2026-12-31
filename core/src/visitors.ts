import { BlockList, isIPv6 } from "node:net";
import type { Options, Store } from "express-rate-limit";

/**
 * Who a visitor is, and how often they came: for the limits that count per visitor.
 */

const PRIVATE = new BlockList();
for (const [net, prefix] of [["10.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) PRIVATE.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) PRIVATE.addSubnet(net, prefix, "ipv6");

/** An address of this machine or of a private network: our Caddy, a web server in front of it, an office's own network. */
export const onPrivateNetwork = (address: string | undefined): boolean => PRIVATE.check(address ?? "", isIPv6(address ?? "") ? "ipv6" : "ipv4");

/**
 * Express's "trust proxy": which addresses are proxies, read from the nearest. `hop` 0 is who connects to core.
 * The visitor is the first address that is not one; the rest of X-Forwarded-For is not read.
 */
export const isProxy = (address: string, hop: number): boolean => hop === 0 || onPrivateNetwork(address);

/**
 * The counts of express-rate-limit, in memory. Its own store has no ceiling; this one keeps `most` visitors.
 * All stay for the same time, so the first in the map is always the first to leave.
 */
export class CappedStore implements Store {
  readonly localKeys = true;
  private windowMs = 60_000;
  private readonly seen = new Map<string, { totalHits: number; resetTime: Date }>();
  constructor(private readonly most = 10_000) {}

  init(options: Pick<Options, "windowMs">): void {
    this.windowMs = options.windowMs;
  }
  get size(): number {
    return this.seen.size;
  }
  increment(key: string): { totalHits: number; resetTime: Date } {
    const now = Date.now();
    for (const [k, v] of this.seen) {
      if (v.resetTime.getTime() > now) break;
      this.seen.delete(k);
    }
    let hit = this.seen.get(key);
    if (!hit) {
      if (this.seen.size >= this.most) this.seen.delete(this.seen.keys().next().value!);
      hit = { totalHits: 0, resetTime: new Date(now + this.windowMs) };
      this.seen.set(key, hit);
    }
    hit.totalHits++;
    return { ...hit };
  }
  decrement(key: string): void {
    const hit = this.seen.get(key);
    if (hit && --hit.totalHits <= 0) this.seen.delete(key);
  }
  resetKey(key: string): void {
    this.seen.delete(key);
  }
}
