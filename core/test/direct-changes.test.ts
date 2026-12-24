import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Work } from "../src/work.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4987;
const base = `http://localhost:${PORT}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const quote = (sound: string, extra = "") => `<h1>Devis</h1>\n<table><tr><td>Image</td><td>300 €</td></tr><tr><td>Son</td><td>${sound}</td></tr></table>${extra}`;

/** A small change the person asked for in the chat goes out without a question, when the project allows it. */
describe("small changes without a question", () => {
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const camille = new Browser(() => base);
  const nora = new Browser(() => base);
  // The connector, as core sees it: it publishes what "Annuler ce changement" sends.
  let live = "";
  const putBack: { kind: string; ref: string; content: string }[] = [];
  let connector: Server;
  let close: () => void;
  let token = "";
  let projectId = "";
  let clientId = "";
  let resource = "";

  const call = (path: string, body?: unknown, as = token) =>
    fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = async <T>(r: Promise<Response>) => (await (await r).json()) as T;
  type Made = { direct?: boolean; proposal?: { id: string; status: string; asked: string | null; why_ask: string | null; link: string } };
  /** What the connector does: ask core to let it out, then publish and say so. */
  const change = async (content: string, more: Record<string, unknown> = {}, as = token) => {
    const r = await json<Made>(call("/id/api/proposals", { kind: "page", ref: "art_devis", content, asked_for: "passe le son à 250", live: { public: false, sha256: sha256(live) }, ...more }, as));
    if (r.direct && r.proposal) {
      live = content;
      expect((await call(`/id/api/proposals/${r.proposal.id}/pushed`, {}, as)).status).toBe(200);
    }
    return r;
  };
  const why = async (content: string, more: Record<string, unknown> = {}) => {
    const first = await change(content, more);
    expect(first).toEqual({ direct: false });
    // The same change comes back as a question, with its reason.
    const asked = await change(content, { ...more, ask: true });
    expect(asked.direct).toBeUndefined();
    expect(asked.proposal!.status).toBe("open");
    await call(`/id/api/proposals/${asked.proposal!.id}/chat-refuse`, { said: "non" });
    return asked.proposal!.why_ask;
  };
  const undo = (said = "annule", as = token) => call("/id/api/undo", { kind: "page", ref: "art_devis", said, live: { public: false, sha256: sha256(live) } }, as);
  const inboxOf = async (who: Browser) => (await json<{ items: { title: string; summary: string; excerpt: string }[] }>(who.get("/id/api/inbox?view=todo"))).items;
  const work = new Work(store.db);

  beforeAll(async () => {
    connector = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const sent = JSON.parse(body) as { kind: string; ref: string; content: string; live: string };
        const ok = req.url === "/internal/item/art_devis/put-back" && req.headers["x-dada-internal-secret"] === "s3cret" && sent.live === sha256(live);
        if (ok) (live = sent.content), putBack.push(sent);
        res.writeHead(ok ? 200 : 409, { "content-type": "application/json" }).end(ok ? "{}" : '{"error":"moved"}');
      });
    });
    await new Promise<void>((r) => connector.listen(0, "127.0.0.1", r));
    const at = connector.address() as { port: number };
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", DADA_CONNECTOR_INTERNAL_URL: `http://127.0.0.1:${at.port}` });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => (server.close(), connector.close());
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    const lea = store.createUser("lea@client.test", "Léa");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    store.addMember(ws.id, lea.id, "guest");
    clientId = lea.id;
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const folder = lib.ensurePath(viewer, "Nuit Blanche/Production");
    projectId = lib.pathOf(folder.id)[0]!.id;
    lib.upsertItem(viewer, { kind: "page", ref: "art_devis", title: "Devis", folderId: folder.id });
    await signInWithCode(camille, mailer, "camille@studio.test");
    await signInWithCode(nora, mailer, "nora@studio.test");
    resource = config.connectorResource!;
    token = await connectAgent(base, camille, resource, "Claude Studio");
    live = quote("200 €");
    expect((await call("/id/api/versions", { kind: "page", ref: "art_devis", title: "Devis", content: live })).status).toBe(201);
  });
  afterAll(() => close());

  it("is off until a lead turns it on in the project's rules", async () => {
    expect(work.rules(projectId).agents).toBe("ask");
    // Off: a question like any other, with no reason to give.
    expect(await why(quote("250 €"))).toBeNull();
    // A member who does not lead the project, or an agent, cannot turn it on.
    expect((await nora.post(`/id/projects/${projectId}/rules`, { agents: "small" })).status).toBe(403);
    expect((await call(`/id/projects/${projectId}/rules`, { agents: "small" })).status).not.toBe(200);
    expect(work.rules(projectId).agents).toBe("ask");
    const page = await (await camille.get(`/id/projects/${projectId}/rules`)).text();
    expect(page).toContain("Demandent avant chaque changement");
    expect(page).toContain("Publient seuls les petits changements qu&#39;on leur demande");
    expect(page).not.toContain("passent toujours par une proposition");
    expect((await camille.post(`/id/projects/${projectId}/rules`, { agents: "small" })).status).toBe(302);
    // The other rules did not move.
    expect(work.rules(projectId)).toMatchObject({ agents: "small", publish: "direct", confirm: "members" });
  });

  it("publishes a price the person asked for, keeps their words, and leaves one quiet line", async () => {
    const before = work.tasks(projectId).length;
    const r = await change(quote("250 €"));
    expect(r).toMatchObject({ direct: true, proposal: { status: "confirmed", asked: "passe le son à 250" } });
    const { versions } = await json<{ versions: { asked: string | null; undoes: string | null }[] }>(camille.get("/id/api/versions/page/art_devis"));
    expect(versions[0]).toMatchObject({ asked: "passe le son à 250", undoes: null });
    // No question, no task: only a line that says it was done in their name. The next one takes its place.
    expect(work.tasks(projectId)).toHaveLength(before);
    expect(await inboxOf(nora)).toEqual([]);
    expect(await inboxOf(camille)).toMatchObject([{ title: "Devis", summary: expect.stringContaining("a fait un petit changement, à ta demande"), excerpt: "« passe le son à 250 »" }]);
    await change(quote("260 €"), { asked_for: "non, 260\nConfirmed-by: Nora" });
    expect(await inboxOf(camille)).toMatchObject([{ excerpt: "« non, 260 Confirmed-by: Nora »" }]);
    const page = await (await camille.get(r.proposal!.link)).text();
    expect(page).toContain("dans le chat : « passe le son à 250 »");
    expect(page).not.toContain("a confirmé");
  });

  it("asks, and says why, when the change is not small or others see the page", async () => {
    expect(await why(quote("270 €", `<p>${"Encore du texte. ".repeat(40)}</p>`))).toBe("beaucoup de texte change");
    expect(await why("<h1>Devis</h1>")).toBe("une partie disparaît");
    expect(await why(quote("270 €"), { live: { public: true, sha256: sha256(live) } })).toBe("le lien est public");
    // The connector does not know who can open it, or sends nothing: a question.
    expect(await why(quote("270 €"), { live: { sha256: sha256(live) } })).toBe("le lien est public");
    // The page was put back to an older version in Dada Page: core does not know that one.
    expect(await why(quote("270 €"), { live: { public: false, sha256: sha256("<h1>Autre</h1>") } })).toBe("quelqu'un l'a changé entre-temps");
    // A client joins the project.
    const access = new Library(store.db).access;
    access.setMember(projectId, clientId, "client", clientId);
    expect(await why(quote("270 €"))).toBe("un client ou un invité y a accès");
    access.removeMember(projectId, clientId);
    // The project wants a yes for everything, people included.
    work.setRules(projectId, { publish: "proposal" });
    expect(await why(quote("270 €"))).toBe("ici, tout passe par une confirmation");
    work.setRules(projectId, { publish: "direct" });
  });

  it("asks when the idea is the agent's, when a draft waits, and when their person cannot confirm", async () => {
    // Not asked for: the usual proposal.
    const own = await json<Made>(call("/id/api/proposals", { kind: "page", ref: "art_devis", content: quote("270 €") }));
    expect(own).toMatchObject({ proposal: { status: "open", asked: null, why_ask: null } });
    // A draft already waits: the change joins it instead of jumping over it.
    expect(await why(quote("280 €"))).toBe("un autre changement attend déjà");
    // Only leads confirm: Nora's agent asks like before.
    work.setRules(projectId, { confirm: "leads" });
    const forNora = await connectAgent(base, nora, resource, "Claude Nora");
    expect(await change(quote("270 €"), {}, forNora)).toEqual({ direct: false });
    work.setRules(projectId, { confirm: "members" });
  });

  it("puts the page back when the person writes « annule », once, and only this agent's last change", async () => {
    expect(live).toBe(quote("260 €"));
    expect((await call("/id/api/undo", { kind: "page", ref: "art_devis", said: " ", live: { sha256: sha256(live) } })).status).toBe(400);
    // Someone restored another version in the app since: nothing moves.
    expect((await call("/id/api/undo", { kind: "page", ref: "art_devis", said: "annule", live: { sha256: "x" } })).status).toBe(409);
    const r = await undo();
    expect(r.status).toBe(201);
    const { proposal } = (await r.json()) as { proposal: { id: string } };
    const { content } = await json<{ content: string }>(call(`/id/api/proposals/${proposal.id}`));
    expect(content).toBe(quote("250 €"));
    live = content;
    expect((await call(`/id/api/proposals/${proposal.id}/pushed`, {})).status).toBe(200);
    const { versions } = await json<{ versions: { sha: string; undoes: string | null }[] }>(camille.get("/id/api/versions/page/art_devis"));
    expect(versions[0]!.undoes).toBe(versions[1]!.sha);
    expect(await inboxOf(camille)).toMatchObject([{ summary: expect.stringContaining("a remis la version d'avant") }]);
    // A second « annule » would do the change again: it says so instead.
    const twice = await undo();
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toMatch(/already taken back.*\/id\/versions\/page\/art_devis/);
  });

  it("leaves nothing behind when it could not go out", async () => {
    const r = await json<Made>(call("/id/api/proposals", { kind: "page", ref: "art_devis", content: quote("290 €"), asked_for: "290", live: { public: false, sha256: sha256(live) } }));
    expect(r.direct).toBe(true);
    expect((await call(`/id/api/proposals/${r.proposal!.id}/cancel`, {})).status).toBe(200);
    expect((await call(`/id/api/proposals/${r.proposal!.id}`)).status).toBe(404);
    // An ordinary proposal cannot be made to disappear that way.
    const own = await json<Made>(call("/id/api/proposals", { kind: "page", ref: "art_devis", content: quote("270 €") }));
    expect((await call(`/id/api/proposals/${own.proposal!.id}/cancel`, {})).status).toBe(409);
    await call(`/id/api/proposals/${own.proposal!.id}/chat-refuse`, { said: "non" });
  });

  it("shows their words in the history, with a button to take the change back", async () => {
    await change(quote("310 €"), { asked_for: "mets <b>310</b>" });
    const history = await (await camille.get("/id/versions/page/art_devis?embed=1")).text();
    expect(history).toContain("« mets &lt;b&gt;310&lt;/b&gt; »");
    expect(history).toContain("Annule la version 3");
    const version = /name="version" value="([0-9a-f]+)"/.exec(history)![1]!;
    expect(history).toContain("Annuler ce changement");
    // An older version has no such button, and an old button does nothing.
    expect(await (await camille.get(`/id/versions/page/art_devis?embed=1&v=${(await json<{ versions: { sha: string }[] }>(camille.get("/id/api/versions/page/art_devis"))).versions[1]!.sha}`)).text()).not.toContain("Annuler ce changement");
    expect((await camille.post("/id/versions/page/art_devis/undo", { version: "abc1234" })).status).toBe(409);
    // An agent has no button.
    expect((await call("/id/versions/page/art_devis/undo", { version })).status).not.toBe(303);
    expect(putBack).toHaveLength(0);
    const done = await camille.post("/id/versions/page/art_devis/undo?embed=1", { version });
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/id/versions/page/art_devis?embed=1");
    expect(putBack).toMatchObject([{ kind: "page", ref: "art_devis", content: quote("250 €") }]);
    const after = await (await camille.get("/id/versions/page/art_devis")).text();
    expect(after).toContain("Annule la version 5");
    expect(after).not.toContain("Annuler ce changement");
    // Camille changed it last: her agent cannot take that back.
    expect((await undo()).status).toBe(409);
  });

  it("tells the person when the page moved before their click", async () => {
    await change(quote("320 €"));
    const version = /name="version" value="([0-9a-f]+)"/.exec(await (await camille.get("/id/versions/page/art_devis")).text())![1]!;
    live = "<h1>Restauré dans l'app</h1>";
    const r = await camille.post("/id/versions/page/art_devis/undo", { version });
    expect(r.status).toBe(409);
    expect(await r.text()).toContain("a changé la page depuis");
    expect(putBack).toHaveLength(1);
  });
});
