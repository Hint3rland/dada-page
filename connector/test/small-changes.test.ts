import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { extractDeck, normalizeDeck, renderDeck } from "../../deck/src/index.js";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { mountDeckEditor } from "../src/deck-editor.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";
import { applyEdits } from "../src/small-changes.js";
import { WHY_ASK } from "../src/why-ask.js";
import { WHY_ASK as REASONS } from "../../core/src/small-change.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const PAGE = "<h1>Devis</h1><p>Son : 1&nbsp;200&nbsp;€</p><p>L’image : 900 €</p><p>Total : 900 €</p>";

/** One page people see, on an artifact-server that refuses a version made from an older one. */
function fakePages(html = PAGE) {
  const page = { html, n: 1, access: "account_required", movesNext: false };
  const client = {
    readPage: async (id: string) => ({ versionId: `v${page.n}`, name: "Devis", text: page.html, tags: [], access: page.access, reviewLink: `https://dada.example/review/${id}` }),
    publishHtml: async (input: { title: string; html: string; pageId?: string; onVersion?: string }) => {
      if (page.movesNext) page.n += 1;
      if (input.onVersion && input.onVersion !== `v${page.n}`) throw new Error("artifact_commit_upload: the current version changed");
      page.html = input.html;
      page.n += 1;
      return { pageId: input.pageId, versionId: `v${page.n}`, versionNumber: page.n, name: input.title, access: page.access, links: { review: "https://dada.example/review/art_1", artifact: "https://dada.example/a/art_1" } };
    },
    addTag: async () => undefined,
  } as unknown as ArtifactServerClient;
  return { page, client };
}

/** A core that lets a change out at once, or not. */
function fakeCore(letsOut: boolean, draft: string | null = null) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const sent = () => calls.filter((c) => c.path === "/proposals" && c.method === "POST").map((c) => c.body!);
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    tree: async () => ({ folders: [], items: [] }),
    call: async () => ({}),
    core: async (method: string, path: string, body?: Record<string, unknown>) => {
      if (!path.startsWith("/presence") && !path.startsWith("/rules")) calls.push({ method, path, body });
      const proposal = { id: "prp_1", kind: body?.kind, ref: "art_1", title: "Devis", summary: "", status: "open", status_label: "À confirmer", decided_by: null, why_ask: body?.asked_for ? "public" : null, link: "/id/proposals/prp_1" };
      if (path === "/proposals" && method === "POST") return body?.asked_for && body.ask !== true ? (letsOut ? { direct: true, proposal } : { direct: false }) : { proposal, revised: draft !== null };
      if (path.startsWith("/proposals?mine=1&status=open")) return { proposals: draft === null ? [] : [{ id: "prp_0" }] };
      if (path === "/proposals/prp_0") return { proposal, content: draft };
      if (path === "/undo") return { proposal: { ...proposal, id: "prp_2" } };
      if (path === "/proposals/prp_2") return { proposal, content: "<h1>Avant</h1>" };
      return {};
    },
  } as unknown as LibraryClient;
  return { lib, calls, sent };
}

async function connect(client: ArtifactServerClient, library: LibraryClient) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ client, library }).connect(a);
  const c = new Client({ name: "test", version: "0" });
  await c.connect(b);
  return (name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args }) as Promise<CallToolResult>;
}

describe("changing a few words of a page", () => {
  it("finds the text as people read it, and refuses to guess", () => {
    expect(applyEdits(PAGE, [{ find: "1 200 €", replace: "1 350 €" }])).toContain("Son : 1 350 €");
    expect(applyEdits(PAGE, [{ find: "L'image", replace: "La lumière" }])).toContain("La lumière : 900");
    expect(applyEdits("<p>Un</p>\n  <p>Deux</p>", [{ find: "<p>Un</p> <p>Deux</p>", replace: "" }])).toBe("");
    expect(() => applyEdits(PAGE, [{ find: "900 €", replace: "950 €" }])).toThrow(/2 times[\s\S]*L’image : 900[\s\S]*Total : 900/);
    expect(applyEdits(PAGE, [{ find: "900 €", replace: "950 €", everywhere: true }]).match(/950 €/g)).toHaveLength(2);
    expect(() => applyEdits(PAGE, [{ find: "Voix", replace: "Son" }])).toThrow(/not in the page/);
    // One edit after the other; "$&" is only text.
    expect(applyEdits("<p>a</p>", [{ find: "a", replace: "b" }, { find: "b", replace: "$& c" }])).toBe("<p>$& c</p>");
  });

  it("publishes at once what the person asked for, when core lets it out", async () => {
    const { page, client } = fakePages();
    const core = fakeCore(true);
    const call = await connect(client, core.lib);
    const r = await call("edit_page", { page_id: "art_1", edits: [{ find: "1 200 €", replace: "1 350 €" }], summary: "Le son passe à 1 350 €.", asked_for: "le son c'est 1350" });
    expect(r.isError).toBeFalsy();
    expect(page.html).toBe(PAGE.replace("1&nbsp;200&nbsp;€", "1 350 €"));
    // Core gets what it needs to decide: what people see now, and who can open it.
    expect(core.sent()).toHaveLength(1);
    expect(core.sent()[0]).toMatchObject({ kind: "page", ref: "art_1", title: "Devis", content: page.html, asked_for: "le son c'est 1350", live: { version: "v1", public: false, sha256: sha256(PAGE) } });
    expect(core.calls.at(-1)).toMatchObject({ method: "POST", path: "/proposals/prp_1/pushed" });
    expect(r.structuredContent).toMatchObject({ page_id: "art_1", version_number: 2, status: "published" });
    // One sentence from the agent: no card, no question.
    expect(text(r)).toContain("nothing to confirm");
    expect(text(r)).toContain("annule");
    expect(text(r)).not.toContain("ask_to_publish");
  });

  it("asks when core does not let it out, and gives the reason", async () => {
    const { page, client } = fakePages();
    page.access = "public_link";
    const core = fakeCore(false);
    const call = await connect(client, core.lib);
    const r = await call("edit_page", { page_id: "art_1", edits: [{ find: "1 200 €", replace: "1 350 €" }], asked_for: "le son c'est 1350" });
    expect(page.html).toBe(PAGE);
    expect(core.sent().map((b) => [b.ask, (b.live as { public: boolean }).public])).toEqual([[undefined, true], [true, true]]);
    expect(text(r)).toContain("ask_to_publish once");
    expect(text(r)).toContain("needs their yes: the link is public");
    expect(r.structuredContent).toMatchObject({ proposal_id: "prp_1", status: "open" });
  });

  it("has words, in both languages, for every reason core gives", () => {
    expect(Object.keys(WHY_ASK)).toEqual([...REASONS]);
    expect(Object.values(WHY_ASK).flat().filter((w) => !w.trim())).toEqual([]);
  });

  it("does not claim the person asked when they did not", async () => {
    const { page, client } = fakePages();
    const core = fakeCore(true);
    const call = await connect(client, core.lib);
    await call("edit_page", { page_id: "art_1", edits: [{ find: "1 200 €", replace: "1 350 €" }] });
    expect(page.html).toBe(PAGE);
    expect(core.sent()).toHaveLength(1);
    expect(core.sent()[0]).not.toHaveProperty("asked_for");
    // The whole page again is never a small change.
    await call("publish_page", { page_id: "art_1", title: "Devis", html: "<h1>Tout neuf</h1>", asked_for: "refais tout" });
    expect(core.sent().at(-1)).not.toHaveProperty("asked_for");
  });

  it("adds to the draft that waits, so nothing in it is lost", async () => {
    const { client } = fakePages();
    const core = fakeCore(false, PAGE.replace("Devis", "Devis final"));
    const call = await connect(client, core.lib);
    await call("edit_page", { page_id: "art_1", edits: [{ find: "1 200 €", replace: "1 350 €" }] });
    expect(core.sent()[0]!.content).toBe(PAGE.replace("Devis", "Devis final").replace("1&nbsp;200&nbsp;€", "1 350 €"));
  });

  it("publishes nothing when someone changed the page at the same moment", async () => {
    const { page, client } = fakePages();
    page.movesNext = true;
    const core = fakeCore(true);
    const call = await connect(client, core.lib);
    const r = await call("edit_page", { page_id: "art_1", edits: [{ find: "1 200 €", replace: "1 350 €" }], asked_for: "le son c'est 1350" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Nothing was published");
    expect(page.html).toBe(PAGE);
    expect(core.calls.at(-1)).toMatchObject({ path: "/proposals/prp_1/cancel" });
  });

  it("fills a gallery it adds, and leaves the ones already there alone", async () => {
    const { page, client } = fakePages(`${PAGE}<dada-gallery media="mit_a" name="un" data-at="hier"><figure>A</figure></dada-gallery>`);
    const before = page.html;
    const call = await connect(client, fakeCore(true).lib);
    await call("edit_page", { page_id: "art_1", edits: [{ find: "Total", replace: "Somme" }], asked_for: "écris somme" });
    expect(page.html).toBe(before.replace("Total", "Somme"));
    // Not closed: said at once, so an empty gallery never goes out.
    page.html = PAGE;
    expect(text(await call("edit_page", { page_id: "art_1", edits: [{ find: "Total", replace: 'Total<dada-gallery folder="Film">' }] }))).toContain("is not closed");
  });

  it("says so when an edit changes nothing, or when the item is a deck", async () => {
    const { page, client } = fakePages();
    const call = await connect(client, fakeCore(true).lib);
    expect(text(await call("edit_page", { page_id: "art_1", edits: [{ find: "Total", replace: "Total" }] }))).toContain("change nothing");
    page.html = renderDeck(normalizeDeck({ title: "Pitch", slides: [{ layout: "title", title: "Pitch" }] }));
    expect(text(await call("edit_page", { page_id: "art_1", edits: [{ find: "Pitch", replace: "Pitch 2" }] }))).toContain("Use edit_deck");
    page.html = PAGE;
    expect(text(await call("edit_deck", { deck_id: "art_1", edits: [{ op: "set_deck", title: "X" }] }))).toContain("is a page, not a Dada Deck");
  });
});

describe("changing a few words of a deck", () => {
  const deck = normalizeDeck({ title: "Pitch", slides: [{ id: "un", layout: "title", title: "Nuit" }, { id: "deux", layout: "bullets", title: "Budget", bullets: ["Son : 200 €"] }] });

  it("goes out at once the same way", async () => {
    const { page, client } = fakePages(renderDeck(deck));
    const core = fakeCore(true);
    const call = await connect(client, core.lib);
    const r = await call("edit_deck", { deck_id: "art_1", edits: [{ op: "update_slide", id: "deux", fields: { bullets: ["Son : 250 €"] } }], asked_for: "le son à 250" });
    expect(r.isError).toBeFalsy();
    // Core compares the deck's data, not the page made from it.
    expect((core.sent()[0]!.live as { sha256: string }).sha256).toBe(sha256(JSON.stringify(deck)));
    expect(extractDeck(page.html)!.slides[1]!.bullets).toEqual(["Son : 250 €"]);
    expect(r.structuredContent).toMatchObject({ status: "published", kind: "deck" });
  });

  it("keeps the edits already waiting in the draft", async () => {
    const { client } = fakePages(renderDeck(deck));
    const waiting = { ...deck, slides: [{ ...deck.slides[0]!, title: "Nuit blanche" }, deck.slides[1]!] };
    const core = fakeCore(false, JSON.stringify(waiting, null, 2));
    const call = await connect(client, core.lib);
    await call("edit_deck", { deck_id: "art_1", edits: [{ op: "update_slide", id: "deux", fields: { title: "Prix" } }] });
    expect((JSON.parse(core.sent()[0]!.content as string) as typeof deck).slides.map((s) => s.title)).toEqual(["Nuit blanche", "Prix"]);
  });
});

describe("undoing", () => {
  it("puts the version before back when the person writes « annule »", async () => {
    const { page, client } = fakePages();
    const core = fakeCore(true);
    const call = await connect(client, core.lib);
    const r = await call("undo_change", { page_id: "art_1", their_words: "annule" });
    expect(r.isError).toBeFalsy();
    expect(core.calls[0]).toMatchObject({ path: "/undo", body: { kind: "page", ref: "art_1", said: "annule", live: { sha256: sha256(PAGE) } } });
    expect(page.html).toBe("<h1>Avant</h1>");
    expect(core.calls.at(-1)).toMatchObject({ path: "/proposals/prp_2/pushed" });
    // Never without the person's words.
    expect((await call("undo_change", { page_id: "art_1", their_words: " " })).isError).toBe(true);
  });

  it("takes a change back from the page's history, only if the page is still the one core knows", async () => {
    const { page, client } = fakePages();
    const app = express();
    mountDeckEditor(app, { internalSecret: "s3cret", clientFor: () => client });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const send = (body: unknown, secret = "s3cret") =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/item/art_1/put-back`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer t", "x-dada-internal-secret": secret },
        body: JSON.stringify(body),
      }).then((r) => r.status);
    const item = { kind: "page", title: "Devis", content: "<h1>Avant</h1>" };
    expect(await send({ ...item, live: sha256(PAGE) }, "nope!!")).toBe(401);
    expect(await send({ ...item, live: "x" })).toBe(409);
    expect(await send({ ...item, kind: "deck", live: sha256(PAGE) })).toBe(409);
    expect(await send({ kind: "page", live: sha256(PAGE) })).toBe(400);
    expect(page.html).toBe(PAGE);
    expect(await send({ ...item, live: sha256(PAGE) })).toBe(200);
    expect(page.html).toBe("<h1>Avant</h1>");
    server.close();
  });
});
