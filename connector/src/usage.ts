import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Counts tool calls, without content: tool name, agent app ("Claude", "ChatGPT"…), success or error,
 * time taken. Never the arguments, the results, a title or who called.
 * Every minute the counts go to core (private network), which shows them on the team's "Utilisation" page.
 */
export class UsageMeter {
  private counts = new Map<string, { tool: string; client: string; calls: number; errors: number; ms_total: number }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly core?: { url: string; secret: string },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  record(tool: string, client: string | undefined, ok: boolean, ms: number): void {
    const c = client || "autre";
    const key = `${tool}\u0000${c}`;
    const row = this.counts.get(key) ?? { tool, client: c, calls: 0, errors: 0, ms_total: 0 };
    row.calls++;
    if (!ok) row.errors++;
    row.ms_total += Math.max(0, Math.round(ms));
    this.counts.set(key, row);
  }

  /** What is waiting to be sent. */
  pending() {
    return [...this.counts.values()];
  }

  async flush(): Promise<void> {
    if (!this.core || !this.counts.size) return;
    const entries = this.pending();
    this.counts.clear();
    try {
      const res = await this.fetcher(`${this.core.url.replace(/\/+$/, "")}/internal/usage`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-dada-internal-secret": this.core.secret },
        body: JSON.stringify({ entries }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      // Keep the counts for the next try.
      for (const e of entries) {
        const key = `${e.tool}\u0000${e.client}`;
        const row = this.counts.get(key) ?? { ...e, calls: 0, errors: 0, ms_total: 0 };
        row.calls += e.calls;
        row.errors += e.errors;
        row.ms_total += e.ms_total;
        this.counts.set(key, row);
      }
      console.warn(`usage: not sent (${error instanceof Error ? error.message : error})`);
    }
  }

  start(everyMs = 60_000): void {
    if (!this.core || this.timer) return;
    this.timer = setInterval(() => void this.flush(), everyMs);
    this.timer.unref();
  }
}

/**
 * Wraps every tool registered on this server afterwards, so each call is counted.
 * A result marked isError counts as an error, like a thrown one.
 */
export function meterTools(server: McpServer, meter: UsageMeter, client: string | undefined): void {
  const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    if (typeof handler !== "function") return original(name, config, handler);
    const wrapped = async (...args: unknown[]) => {
      const started = performance.now();
      try {
        const result = await (handler as (...a: unknown[]) => unknown)(...args);
        meter.record(String(name), client, !(result as { isError?: boolean } | null)?.isError, performance.now() - started);
        return result;
      } catch (error) {
        meter.record(String(name), client, false, performance.now() - started);
        throw error;
      }
    };
    return original(name, config, wrapped);
  };
}
