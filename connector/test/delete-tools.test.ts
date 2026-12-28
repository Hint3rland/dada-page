import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient } from "../src/library.js";
import { removalDetail, removalEffect, removalQuestion } from "../src/removal-words.js";
import { createServer } from "../src/server.js";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
const ENTRIES = [
  { id: "fld_1", kind: "folder", title: "Essais", path: ["Nuit Blanche"], folder_id: "p", url: "/x", pages: 3 },
  { id: "itm_1", kind: "write", title: "Vieille note", path: [], folder_id: null, url: "/y", pages: 1 },
];

/** Core as removals.ts answers: one question per call, a ticket for the card, and no emptying on words alone. */
function fakeCore() {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const asked = new Map<string, { kind: string; state: string }>();
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (_method: string, path: string, body: Record<string, unknown> = {}) => {
      calls.push({ path, body });
      if (path === "/library/removals") {
        const id = `rmv_${asked.size + 1}`;
        asked.set(id, { kind: String(body.kind), state: "waiting" });
        return { id, kind: body.kind, state: "waiting", entries: ENTRIES, pages: 4 };
      }
      const [, id, answer] = /^\/library\/removals\/(\w+)(\/answer)?$/.exec(path)!;
      const r = asked.get(id!)!;
      if (!answer) return { id, ...r, entries: [], pages: 0, ...(body.ticket && r.state === "waiting" ? { ticket: `t-${id}` } : {}) };
      if (body.ticket !== `t-${id}` && (!body.said || r.kind === "empty")) throw new Error("the person presses the button themselves");
      r.state = body.answer === "yes" ? "done" : "refused";
      return { id, ...r, titles: r.state === "done" ? ["Essais", "Vieille note"] : [], failed: [] };
    },
  } as unknown as LibraryClient;
  return { lib, calls, state: (id: string) => asked.get(id)?.state };
}

async function agent(core: ReturnType<typeof fakeCore>, answer?: string) {
  const handler = createMcpHandler(() => createServer({ client: {} as ArtifactServerClient, library: core.lib }));
  const client = new Client({ name: "test", version: "0" }, { capabilities: answer ? { elicitation: { form: {} } } : {}, versionNegotiation: { mode: "auto" } });
  const questions: string[] = [];
  if (answer)
    client.setRequestHandler("elicitation/create", async (req: { params: { message: string } }) => {
      questions.push(req.params.message);
      return answer === "closed" ? { action: "cancel" } : { action: "accept", content: { choice: answer } };
    });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://connector.test/mcp"), { fetch: (url: string | URL, init?: RequestInit) => handler.fetch(new Request(url, init)) }));
  return { questions, call: (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<Result> };
}

describe("deleting, for an agent", () => {
  it("asks once for all of it and deletes nothing; the card's button does", async () => {
    const core = fakeCore();
    const { call } = await agent(core);
    const asked = await call("ask_to_delete", { ids: ["fld_1", "itm_1"], language: "fr" });
    expect(asked.structuredContent).toEqual({ request_id: "rmv_1", kind: "delete", pages: 4, entries: ENTRIES.map(({ title, kind, path, pages }) => ({ title, kind, path, pages })) });
    // What goes comes from core, and says it can come back. The model gets no ticket.
    expect(asked.content[0]!.text).toContain("Supprimer ces 2 éléments ?\n- Essais (dossier · 3 pages · Nuit Blanche)\n- Vieille note (Doc)\n4 pages en tout. Direction les archives. Tu pourras restaurer.");
    expect(JSON.stringify(asked)).not.toContain("t-rmv");
    expect(core.state("rmv_1")).toBe("waiting");

    expect((await call("ask_to_delete_state", { request_id: "rmv_1", refresh: true })).structuredContent).toEqual({ state: "waiting" });
    expect((await call("ask_to_delete_state", { request_id: "rmv_1" })).structuredContent).toEqual({ state: "waiting", ticket: "t-rmv_1" });
    expect((await call("answer_deletion_card", { request_id: "rmv_1", ticket: "guess", answer: "yes" })).isError).toBe(true);
    const done = await call("answer_deletion_card", { request_id: "rmv_1", ticket: "t-rmv_1", answer: "yes" });
    expect(done.content[0]!.text).toContain('Deleted: "Essais", "Vieille note"');
    expect(core.state("rmv_1")).toBe("done");
  });

  it("passes on a written yes or no, but never empties the archives with one", async () => {
    const core = fakeCore();
    const { call } = await agent(core);
    await call("ask_to_delete", { ids: ["itm_1"] });
    expect((await call("answer_deletion", { request_id: "rmv_1", answer: "no", their_words: "non garde" })).content[0]!.text).toContain("Nothing was deleted");
    const empty = await call("ask_to_delete", { empty_archives: true });
    expect(core.calls.at(-1)!.body).toEqual({ kind: "empty" });
    expect(empty.content[0]!.text).toContain("Nobody can bring it back.");
    expect(empty.content[0]!.text).not.toContain("call answer_deletion");
    expect((await call("answer_deletion", { request_id: "rmv_2", answer: "yes", their_words: "oui" })).isError).toBe(true);
    expect(core.state("rmv_2")).toBe("waiting");
  });

  it("wants either ids or the archives", async () => {
    const core = fakeCore();
    const { call } = await agent(core);
    expect((await call("ask_to_delete", {})).isError).toBe(true);
    expect((await call("ask_to_delete", { ids: ["itm_1"], empty_archives: true })).isError).toBe(true);
    expect(core.calls).toEqual([]);
  });

  it("lets an app without cards ask by itself, and does what was asked, not something newer", async () => {
    for (const [answer, state] of [["yes", "done"], ["no", "refused"], ["closed", "waiting"]] as const) {
      const core = fakeCore();
      const { call, questions } = await agent(core, answer);
      const r = await call("ask_to_delete", { empty_archives: true, language: "fr" });
      expect(questions).toEqual([expect.stringContaining("Effacer ces 2 éléments pour toujours ?")]);
      expect(r.isError).toBeFalsy();
      expect(core.state("rmv_1")).toBe(state);
      expect(core.state("rmv_2")).toBeUndefined();
    }
  });

  it("says which folders hold photos, and that emptying leaves them there", async () => {
    const en = (en: string) => en;
    const fr = (_en: string, fr: string) => fr;
    const album = { kind: "folder", title: "Album", path: [], pages: 0, media: 3 };
    expect(removalDetail(album, fr)).toBe("dossier · 3 photos et vidéos");
    expect(removalDetail({ ...album, media: 1, pages: 2 }, en)).toBe("folder · 2 pages · 1 photo or video");
    expect(removalDetail({ ...album, media: 0 }, fr)).toBe("dossier · vide");
    const empty = { kind: "empty" as const, entries: [{ ...album, pages: 2 }], pages: 2 };
    expect(removalQuestion(empty, en)).toBe("Erase the pages of “Album” for good?");
    expect(removalEffect(empty, en)).toBe("Nobody can bring the pages back. Photos and videos stay in the archives, in their folder.");
  });
});
