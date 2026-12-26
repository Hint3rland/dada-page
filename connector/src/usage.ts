import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Counts tool calls, without content: tool name, agent app ("Claude", "ChatGPT"…), success, error or
 * guided refusal, time taken. Never the arguments, the results, a title or who called.
 * Every minute the counts go to core (private network), which shows them on the team's "Utilisation" page.
 */
/**
 * A guided refusal is not a failure: Dada Page stopped the agent on purpose and told it what to do
 * (answer the rules, change the page that already exists, wait for a person). Counted apart from errors.
 */
const REFUSALS = [
  /answer each rule first/,
  /a rule blocks, so a person must decide/,
  /wants the rule updated first/,
  /wants real tabs/,
  /wants the project's theme updated/,
  /said not to go on/,
  /^Not published: ".*" already exists/,
];

export function isGuidedRefusal(result: unknown): boolean {
  const r = result as { isError?: boolean; content?: { type?: string; text?: string }[] } | null;
  if (!r?.isError || !Array.isArray(r.content)) return false;
  const text = r.content.map((c) => (c?.type === "text" ? (c.text ?? "") : "")).join("\n");
  return REFUSALS.some((re) => re.test(text.replace(/^Dada Doc could not do this: /, "")));
}

/** ok: done. error: something went wrong. refused: a guided refusal (see above). */
export type Outcome = "ok" | "error" | "refused";
type Row = { tool: string; client: string; calls: number; errors: number; refused: number; ms_total: number };

export class UsageMeter {
  private counts = new Map<string, Row>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly core?: { url: string; secret: string },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  record(tool: string, client: string | undefined, outcome: Outcome | boolean, ms: number): void {
    const c = client || "autre";
    const key = `${tool}\u0000${c}`;
    const row = this.counts.get(key) ?? { tool, client: c, calls: 0, errors: 0, refused: 0, ms_total: 0 };
    const o: Outcome = outcome === true ? "ok" : outcome === false ? "error" : outcome;
    row.calls++;
    if (o === "error") row.errors++;
    if (o === "refused") row.refused++;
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
        const row = this.counts.get(key) ?? { ...e, calls: 0, errors: 0, refused: 0, ms_total: 0 };
        row.calls += e.calls;
        row.errors += e.errors;
        row.refused += e.refused;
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
 * A result marked isError counts as an error, like a thrown one, unless it is a guided refusal.
 */
export function meterTools(server: McpServer, meter: UsageMeter, client: string | undefined): void {
  const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    if (typeof handler !== "function") return original(name, config, handler);
    const wrapped = async (...args: unknown[]) => {
      const started = performance.now();
      try {
        const result = await (handler as (...a: unknown[]) => unknown)(...args);
        const failed = !!(result as { isError?: boolean } | null)?.isError;
        meter.record(String(name), client, !failed ? "ok" : isGuidedRefusal(result) ? "refused" : "error", performance.now() - started);
        return result;
      } catch (error) {
        meter.record(String(name), client, false, performance.now() - started);
        throw error;
      }
    };
    return original(name, config, wrapped);
  };
}
