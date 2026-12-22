import { InMemoryTaskStore, TasksExtension, declaresTasksExtension, type TaskToolResult } from "@modelcontextprotocol/server/ext/tasks";
import type { CallToolResult, ServerContext } from "@modelcontextprotocol/server";

/**
 * Long work (an export, a render) seen from the agent's app:
 * - a progress bar while it runs (MCP progress notifications), when the app asked for one;
 * - or, when the app speaks the MCP tasks extension, a task it can follow, leave and come back to:
 *   the call answers at once with a task id, the work goes on, the app asks for the result later.
 *
 * The connector serves each request with a new server (stateless MCP), so the tasks live in one
 * store for the whole process. A task belongs to the person who started it: nobody else can read it.
 */
const store = new InMemoryTaskStore();

/** One tasks extension per server, all on the same store. */
export function tasksExtension(principal: (ctx: ServerContext) => string | undefined): TasksExtension {
  return new TasksExtension(store, { principal, defaultTtlMs: 60 * 60 * 1000, defaultPollIntervalMs: 2000 });
}

/** Tells the agent's app how far the work is. */
export type Report = (done: number, total: number, message: string) => Promise<void>;

/**
 * Runs work that can take a while. With the tasks extension: as a task (answers at once).
 * Otherwise: in the call, with progress notifications when the app gave a progress token.
 */
export async function runLong(
  ctx: ServerContext,
  tasks: TasksExtension | undefined,
  work: (report: Report, signal: AbortSignal) => Promise<CallToolResult>,
): Promise<CallToolResult | TaskToolResult> {
  if (tasks && declaresTasksExtension(ctx)) {
    const handle = await tasks.create(ctx);
    const writer = store.handle(handle.taskId);
    const report: Report = (done, total, message) => writer.status(`${message} (${done}/${total})`).catch(() => {});
    // The work goes on after this call has answered.
    void work(report, writer.signal)
      .then((result) => writer.complete(result))
      .catch((error) => writer.complete(failed(error)).catch(() => {}));
    return handle;
  }
  const token = ctx.mcpReq._meta?.progressToken;
  const report: Report = async (done, total, message) => {
    if (token === undefined) return;
    await ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken: token, progress: done, total, message } }).catch(() => {});
  };
  try {
    return await work(report, ctx.mcpReq.signal);
  } catch (error) {
    return failed(error);
  }
}

function failed(error: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
}
