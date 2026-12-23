import { describe, expect, it } from "vitest";
import type { LibraryClient } from "../src/library.js";
import { afterWork, pathOf, taskOfChange } from "../src/reminders.js";

/** A stand-in for core: one project, records the task calls. */
function fakeCore(opts: { refuse?: boolean } = {}) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const lib = {
    core: async (method: string, path: string, body?: Record<string, unknown>) => {
      calls.push({ method, path, body });
      if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube", open_tasks: 0, open_proposals: 0, link: "" }] };
      if (opts.refuse) throw new Error("Your role does not allow this.");
      if (path === "/projects/fld_1/tasks") return { task: { id: "tsk_9", title: body?.title }, existed: false };
      return { task: { id: "tsk_9" } };
    },
    tree: async () => ({ folders: [], items: [{ id: "itm_1", kind: "page", title: "Découpage", path: ["Aube", "Découpage"], folder_id: "fld_2", url: "", ref: "art_1" }] }),
  };
  return { lib: lib as unknown as LibraryClient, calls };
}

describe("reminders after work", () => {
  it("puts work done without a task on the project's board, as done: nobody has to answer", async () => {
    const { lib, calls } = fakeCore();
    const note = await afterWork(lib, { kind: "page", ref: "art_1", title: "Découpage v3", path: ["Aube", "Découpage"] });
    expect(note).toContain('on the board of "Aube"');
    expect(note).toContain("tsk_9");
    const made = calls.find((c) => c.path === "/projects/fld_1/tasks")!;
    expect(made.body).toMatchObject({ title: "Découpage v3", key: "auto:page:art_1" });
    expect(calls.find((c) => c.path === "/tasks/tsk_9/status")?.body).toMatchObject({ status: "done" });
  });

  it("gives a change without a task the page's own task, and none when it cannot", async () => {
    const { lib, calls } = fakeCore();
    expect(await taskOfChange(lib, { kind: "page", ref: "art_1", title: "Découpage v3", path: ["Aube"] })).toBe("tsk_9");
    // The same page keeps the same task, however many times it changes.
    expect(calls.find((c) => c.path === "/projects/fld_1/tasks")?.body).toMatchObject({ key: "auto:page:art_1" });
    expect(await taskOfChange(lib, { kind: "page", ref: "art_1", title: "x", path: [] })).toBeUndefined();
    expect(await taskOfChange(fakeCore({ refuse: true }).lib, { kind: "page", ref: "art_1", title: "x", path: ["Aube"] })).toBeUndefined();
  });

  it("says nothing when the work has a task", async () => {
    const { lib, calls } = fakeCore();
    expect(await afterWork(lib, { kind: "page", ref: "art_1", title: "x", path: ["Aube"], task_id: "tsk_1" })).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("reminds to file what sits outside any project", async () => {
    const { lib } = fakeCore();
    expect(await afterWork(lib, { kind: "deck", ref: "art_2", title: "x", path: [] })).toContain("outside any project");
  });

  it("falls back to a reminder when the board refuses", async () => {
    const { lib } = fakeCore({ refuse: true });
    const note = await afterWork(lib, { kind: "sheet", ref: "sh_1", title: "Suivi", path: ["Aube"] });
    expect(note).toContain("task board");
  });

  it("finds where a page sits", async () => {
    const { lib } = fakeCore();
    expect(await pathOf(lib, "art_1")).toEqual(["Aube", "Découpage"]);
    expect(await pathOf(lib, "art_404")).toBeNull();
  });
});
