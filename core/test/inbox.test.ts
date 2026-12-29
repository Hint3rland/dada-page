import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { agentsAsked, Inbox } from "../src/inbox.ts";
import { ago } from "../src/inbox-routes.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4998;

describe("the inbox store", () => {
  const store = new Store(":memory:");
  const inbox = new Inbox(store.db);
  const lea = { id: "usr_lea", name: "Léa", role: "human" as const };
  const base = { workspaceId: "ws", title: "Note d'intention", link: "/p", summary: "Léa t'a cité" };

  it("keeps one open line per subject, brought back up by new events", () => {
    const a = inbox.notify({ ...base, recipient: "usr_chris", reason: "mention", subject: { kind: "thread", id: "th1" }, actor: lea })!;
    inbox.setRead(a.id, true);
    const b = inbox.notify({ ...base, recipient: "usr_chris", reason: "reply", subject: { kind: "thread", id: "th1" }, actor: lea })!;
    expect(b.id).toBe(a.id);
    expect(b.count).toBe(2);
    expect(b.reason).toBe("reply");
    expect(b.read_at).toBeNull();
    expect(inbox.counts("ws", "usr_chris")).toMatchObject({ unread: 1, todo: 1 });
  });

  it("never writes a line for the one who acted, and a done line starts a new one", () => {
    expect(inbox.notify({ ...base, recipient: "usr_lea", reason: "mention", subject: { kind: "thread", id: "th2" }, actor: lea })).toBeNull();
    const a = inbox.notify({ ...base, recipient: "agt_x", reason: "mention", subject: { kind: "thread", id: "th2" }, actor: lea })!;
    expect(inbox.doneFor("ws", { kind: "thread", id: "th2" }, "agt_x")).toBe(1);
    const b = inbox.notify({ ...base, recipient: "agt_x", reason: "mention", subject: { kind: "thread", id: "th2" }, actor: lea })!;
    expect(b.id).not.toBe(a.id);
    expect(inbox.list("ws", "agt_x", "done")).toHaveLength(1);
    expect(inbox.list("ws", "agt_x", "all")).toHaveLength(2);
  });

  it("keeps the project of a line, and a new event can fill it in", () => {
    const a = inbox.notify({ ...base, recipient: "usr_nora", reason: "task", subject: { kind: "task", id: "tp1" }, actor: lea })!;
    expect(a.project_id).toBeNull();
    const b = inbox.notify({ ...base, recipient: "usr_nora", reason: "task", subject: { kind: "task", id: "tp1" }, projectId: "fld_p1", actor: lea })!;
    expect(b.project_id).toBe("fld_p1");
    const c = inbox.notify({ ...base, recipient: "usr_nora", reason: "task", subject: { kind: "task", id: "tp1" }, actor: lea })!;
    expect(c.project_id).toBe("fld_p1");
  });

  it("removes done lines after three months", () => {
    const a = inbox.notify({ ...base, recipient: "usr_old", reason: "task", subject: { kind: "task", id: "t1" }, actor: lea })!;
    store.db.prepare("UPDATE notifications SET done_at = ? WHERE id = ?").run(new Date(Date.now() - 100 * 86_400_000).toISOString(), a.id);
    inbox.prune(true);
    expect(inbox.get(a.id)).toBeNull();
  });

  it("finds the agents a comment asks: by name, by kind, or all with @Agent", () => {
    const agents = [
      { id: "agt_1", name: "Juliette", kind: "claude" },
      { id: "agt_2", name: "Max", kind: "chatgpt" },
    ];
    expect(agentsAsked("@Juliette raccourcis", agents)).toEqual(["agt_1"]);
    expect(agentsAsked("@ChatGPT tu peux ?", agents)).toEqual(["agt_2"]);
    expect(agentsAsked("@Agent quelqu'un ?", agents)).toEqual(["agt_1", "agt_2"]);
    expect(agentsAsked("juliette@studio.test", agents)).toEqual([]);
  });

  it("says when, the short way", () => {
    expect(ago(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5 min");
    expect(ago(new Date().toISOString())).toBe("à l'instant");
  });
});

describe("people and agents get their lines", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const nora = new Browser(() => base);
  let close: () => void;
  let token = "";
  let projectId = "";
  let noraId = "";
  let chrisId = "";
  let agentId = "";
  const call = (path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const asPerson = (b: Browser, path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { cookie: b.cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  type Line = { id: string; reason: string; summary: string; done: boolean; read: boolean; title: string; excerpt: string | null };
  const inboxOf = async (b: Browser | null, view = "todo") =>
    ((await (await (b ? asPerson(b, `/id/api/inbox?view=${view}`) : call(`/id/api/inbox?view=${view}`))).json()) as { items: Line[]; counts: { unread: number } });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    chrisId = a.id;
    noraId = b.id;
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const folder = lib.ensurePath(viewer, "Nuit Blanche/Textes");
    projectId = lib.pathOf(folder.id)[0]!.id;
    lib.upsertItem(viewer, { kind: "page", ref: "art_note", title: "Note d'intention", folderId: folder.id, url: `${base}/p/art_note` });
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(nora, mailer, "nora@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Juliette");
    agentId = store.agentsOf(ws.id)[0]!.id;
  });
  afterAll(() => close());

  it("a task given to someone lands in their inbox, and its creator hears when it is done", async () => {
    const made = (await (await asPerson(owner, `/id/api/projects/${projectId}/tasks`, { title: "Planning des répétitions", assignee: noraId })).json()) as { task: { id: string } };
    const box = await inboxOf(nora);
    expect(box.items[0]).toMatchObject({ reason: "task", summary: "Camille t'a confié la tâche", title: "Planning des répétitions", read: false });
    expect(box.counts.unread).toBe(1);
    expect((await inboxOf(owner)).items).toHaveLength(0);

    await asPerson(nora, `/id/api/tasks/${made.task.id}/status`, { status: "done" });
    expect((await inboxOf(nora)).items).toHaveLength(0);
    expect((await inboxOf(nora, "done")).items[0]!.reason).toBe("task");
    expect((await inboxOf(owner)).items[0]).toMatchObject({ reason: "task", summary: "Nora a terminé la tâche que tu as créée" });

    // Given to the agent: it is in the agent's inbox.
    await asPerson(owner, `/id/api/projects/${projectId}/tasks`, { title: "Choisir les photos", assignee: agentId });
    expect((await inboxOf(null)).items[0]).toMatchObject({ reason: "task", title: "Choisir les photos" });
  });

  it("a proposal asks the people who may confirm it, then tells the agent to publish, then the confirmer it is out", async () => {
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>", summary: "Intro plus courte" })).json()) as { proposal: { id: string } };
    const id = made.proposal.id;
    for (const b of [owner, nora]) {
      const line = (await inboxOf(b)).items.find((l) => l.reason === "confirm")!;
      expect(line).toMatchObject({ summary: "Juliette propose un changement", excerpt: "Intro plus courte" });
    }
    expect((await nora.post(`/id/proposals/${id}/confirm`, {})).status).toBe(302);
    expect((await inboxOf(nora)).items.some((l) => l.reason === "confirm")).toBe(false);
    expect((await inboxOf(owner)).items.find((l) => l.title === "Note d'intention")).toMatchObject({ reason: "decided", summary: "Nora a confirmé la proposition" });
    expect((await inboxOf(null)).items.find((l) => l.reason === "decided")).toMatchObject({ summary: "Nora a confirmé ta proposition : tu peux la publier" });

    expect((await call(`/id/api/proposals/${id}/pushed`, {})).status).toBe(200);
    expect((await inboxOf(null)).items.some((l) => l.reason === "decided")).toBe(false);
    expect((await inboxOf(nora)).items[0]).toMatchObject({ reason: "decided", summary: "Juliette a publié le changement que tu as confirmé" });
  });

  it("asks once for a change that has a task, and stays quiet about what the person saw go out in their chat", async () => {
    const lines = async () => (await inboxOf(owner)).items.filter((l) => l.title === "Note d'intention" || l.title === "Revoir la note");
    for (const l of await lines()) await asPerson(owner, `/id/api/inbox/${l.id}`, { done: true });
    const { task } = (await (await asPerson(owner, `/id/api/projects/${projectId}/tasks`, { title: "Revoir la note" })).json()) as { task: { id: string } };
    const statusOf = async (id: string) => ((await (await call(`/id/api/tasks/${id}`)).json()) as { task: { status: string } }).task.status;
    const propose = async (text: string, task_id: string) =>
      ((await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: `<h1>${text}</h1>`, task_id })).json()) as { proposal: { id: string } }).proposal.id;
    const before = (await lines()).length;

    // The change asks her; its task does not ask a second time.
    const first = await propose("Note 2", task.id);
    expect((await lines()).slice(0, (await lines()).length - before)).toEqual([expect.objectContaining({ reason: "confirm" })]);
    const card = async (id: string, body = {}) => (await (await call(`/id/api/proposals/${id}/card`, body)).json()) as { draft: string; ticket?: string };
    const { ticket } = await card(first, { draft: (await card(first)).draft });
    expect((await call(`/id/api/proposals/${first}/chat-confirm`, { ticket })).status).toBe(200);
    expect((await call(`/id/api/proposals/${first}/pushed`, {})).status).toBe(200);
    expect(await lines()).toHaveLength(before);
    expect(await statusOf(task.id)).toBe("done");

    // A yes the agent passed on: one line, so she can check it was hers.
    const second = await propose("Note 3", task.id);
    expect((await call(`/id/api/proposals/${second}/chat-confirm`, { said: "oui" })).status).toBe(200);
    expect((await call(`/id/api/proposals/${second}/pushed`, {})).status).toBe(200);
    expect(await lines()).toHaveLength(before + 1);
    expect((await lines())[0]).toMatchObject({ reason: "decided", summary: "Juliette a publié le changement que tu as confirmé" });

    // Refused: the person's task goes back to work, one Dada Page opened by itself is over.
    const auto = (await (await call(`/id/api/projects/${projectId}/tasks`, { title: "Note d'intention", key: "auto:page:art_note" })).json()) as { task: { id: string } };
    for (const [id, status] of [[task.id, "doing"], [auto.task.id, "done"]] as const) {
      const p = await propose(`Note pour ${id}`, id);
      expect(await statusOf(id)).toBe("review");
      expect((await call(`/id/api/proposals/${p}/chat-refuse`, { said: "non" })).status).toBe(200);
      expect(await statusOf(id)).toBe(status);
    }
  });

  it("a comment that cites a person and an agent reaches both; the agent's reply closes its line and tells the author", async () => {
    await asPerson(owner, "/id/api/comments/threads/th_note1", { page_id: "art_note", type: "created", message_id: "th_note1" });
    const res = await asPerson(owner, "/id/api/mentions", {
      url: `${base}/p/art_note`,
      page_title: "Note d'intention",
      page_id: "art_note",
      thread_id: "th_note1",
      excerpt: "@Nora tu valides le 2e paragraphe ? @Juliette ajoute les horaires",
      people: [noraId],
    });
    expect(res.status).toBe(200);
    expect((await inboxOf(nora)).items[0]).toMatchObject({ reason: "mention", summary: "Camille t'a cité", title: "Note d'intention" });
    const asked = (await inboxOf(null)).items.find((l) => l.reason === "mention")!;
    expect(asked).toMatchObject({ summary: "Camille te demande", excerpt: expect.stringContaining("@Juliette") });

    // The agent answers in the thread.
    await call("/id/api/comments/threads/th_note1", { page_id: "art_note", type: "reply", message_id: "m2", status: "resolved" });
    expect((await inboxOf(null)).items.some((l) => l.id === asked.id)).toBe(false);
    expect((await inboxOf(owner)).items.find((l) => l.reason === "reply")).toMatchObject({ summary: "Juliette a répondu dans ton fil", title: "Note d'intention" });
  });

  it("the right panel shows the work itself: a proposal, open then published, a task, and the page of a comment", async () => {
    const panel = async (b: Browser, n: string) => /<iframe class="ibx-pv" src="([^"]+)"/.exec(await (await b.get(`/id/inbox?view=all&embed=1&n=${n}`)).text())?.[1]?.replace(/&amp;/g, "&");
    await asPerson(owner, "/id/api/versions", { kind: "page", ref: "art_note", title: "Note d'intention", content: "<h1>Note</h1><h2>Film</h2><p>Sept minutes</p><h2>Son</h2><p>Sans musique</p>" });
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1><h2>Film</h2><p>Neuf minutes</p><h2>Son</h2><p>Avec musique</p>", summary: "Durée" })).json()) as { proposal: { id: string } };
    const id = made.proposal.id;
    const src = `/id/proposals/${id}?peek=1&embed=1`;
    const asked = (await inboxOf(owner)).items.find((l) => l.reason === "confirm")!;
    const html = await (await owner.get(`/id/inbox?embed=1&n=${asked.id}`)).text();
    expect(html).toContain("Afficher en complet");
    expect(await panel(owner, asked.id)).toBe(src);
    const open = await (await owner.get(src)).text();
    expect(open).toContain("Neuf minutes");
    // The new page alone, to read only: no decision, nothing of the old one, no script of ours in it.
    expect(open).not.toContain('id="rvf"');
    expect(open).not.toMatch(/Sept minutes|PICK=/);
    // One change at a time is kept or dropped in the comparison, by someone who may confirm.
    expect(await (await owner.get(`/id/proposals/${id}?view=compare`)).text()).toContain("PICK=true");

    await owner.post(`/id/proposals/${id}/confirm`, {});
    await call(`/id/api/proposals/${id}/pushed`, {});
    expect(await (await owner.get(src)).text()).toContain("Neuf minutes");

    const lines = (await inboxOf(nora, "all")).items;
    expect(await panel(nora, lines.find((l) => l.reason === "task")!.id)).toMatch(/^\/id\/tasks\/[^?]+\?embed=1$/);
    const page = await panel(nora, lines.find((l) => l.reason === "mention")!.id);
    expect(page).toBe("/id/versions/page/art_note?peek=1&embed=1");
    expect(await (await nora.get(page!)).text()).toContain("Neuf minutes");
  });

  it("a refused proposal shows the version in place", async () => {
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1><p>Vingt minutes</p>" })).json()) as { proposal: { id: string } };
    await owner.post(`/id/proposals/${made.proposal.id}/refuse`, {});
    const html = await (await owner.get(`/id/proposals/${made.proposal.id}?peek=1&embed=1`)).text();
    expect(html).toContain("Proposition refusée");
    expect(html).toContain("Neuf minutes");
    // In full too, and there is nothing left to compare.
    const full = await (await owner.get(`/id/proposals/${made.proposal.id}?view=compare`)).text();
    expect(full).toContain("Proposition refusée");
    expect(full).toContain("Neuf minutes");
    expect(full).not.toContain("Comparer avant / après");
  });

  it("answers from the panel: confirm, send notes back to the agent, or archive without a word", async () => {
    const propose = async (text: string) => ((await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: `<h1>Note</h1><p>${text}</p>`, summary: text })).json()) as { proposal: { id: string } }).proposal.id;
    const lineOf = async (b: Browser, id: string, view = "all") => (await inboxOf(b, view)).items.find((l) => (l as Line & { subject: { id: string } }).subject.id === id)!;
    const open = async (path: string) => (await owner.get(path)).text();

    // Sent back with notes: nothing is published, and the agent has something to do.
    const a = await propose("Trop long");
    const la = await lineOf(owner, a);
    const html = await open(`/id/inbox?embed=1&n=${la.id}`);
    expect(html).toContain("Faire un retour");
    expect(html).toContain("Archiver sans répondre");
    expect(html).not.toContain('data-key="e"');
    expect(html).toContain('class="ibx-menu"');
    const back = `/id/inbox?after=${la.id}&embed=1`;
    const sent = await owner.post(`/id/proposals/${a}/refuse`, { note: "Coupe la fin", back });
    expect(sent.headers.get("location")).toBe(back);
    expect(await open(back)).toContain("Retour envoyé à Juliette.");
    expect(await lineOf(null as never, a, "todo")).toMatchObject({ summary: "Camille te demande de revoir ta proposition", excerpt: "Retours : Coupe la fin" });

    // A plain refusal asks nothing more of the agent.
    const b = await propose("Hors sujet");
    await owner.post(`/id/proposals/${b}/refuse`, { note: "", back: "https://ailleurs.test/" }).then((r) => expect(r.headers.get("location")).toBe(`/id/proposals/${b}`));
    expect(await lineOf(null as never, b, "todo")).toBeUndefined();

    // Archived: only this person's list changes, the proposal still waits.
    const c = await propose("Plus tard");
    const lc = await lineOf(owner, c);
    await owner.post(`/id/inbox/${lc.id}`, { action: "done", back: "/id/inbox" });
    expect(await open(`/id/inbox?after=${lc.id}&did=archive&embed=1`)).toContain("Rien n&#39;a été envoyé");
    expect(((await (await call(`/id/api/proposals/${c}`)).json()) as { proposal: { status: string } }).proposal.status).toBe("open");
    expect((await lineOf(nora, c, "todo")).reason).toBe("confirm");

    await owner.post(`/id/proposals/${c}/confirm`, { note: "", back });
    expect(await open(`/id/inbox?after=${lc.id}&embed=1`)).toContain("Juliette peut maintenant publier.");
  });

  it("validating a task closes the line of the person who asked for it", async () => {
    const made = (await (await asPerson(owner, `/id/api/projects/${projectId}/tasks`, { title: "Relire", assignee: agentId })).json()) as { task: { id: string } };
    await call(`/id/api/tasks/${made.task.id}/status`, { status: "review" });
    expect((await inboxOf(owner)).items.some((l) => l.title === "Relire")).toBe(true);
    await asPerson(owner, `/id/api/tasks/${made.task.id}/status`, { status: "done" });
    expect((await inboxOf(owner)).items.some((l) => l.title === "Relire")).toBe(false);
  });

  it("an agent's inbox keeps what it found in comments, once", async () => {
    const items = [{ thread_id: "th_other", page_id: "art_note", page_name: "Note d'intention", author: "Léa", comment: "@Claude traduis", asked_at: new Date().toISOString() }];
    expect(((await (await call("/id/api/inbox/requests", { items })).json()) as { added: number }).added).toBe(1);
    expect(((await (await call("/id/api/inbox/requests", { items })).json()) as { added: number }).added).toBe(0);
    expect((await asPerson(owner, "/id/api/inbox/requests", { items })).status).toBe(403);
    const line = (await inboxOf(null)).items.find((l) => l.title === "Note d'intention" && l.reason === "mention")!;
    expect(line).toMatchObject({ read: true, summary: "Léa te demande" });
  });

  it("only its recipient marks a line; the pages show the inbox and the agent's requests", async () => {
    const line = (await inboxOf(nora)).items[0]!;
    expect((await asPerson(owner, `/id/api/inbox/${line.id}`, { done: true })).status).toBe(404);
    expect((await fetch(`${base}/id/api/inbox`)).status).toBe(401);

    const page = await (await nora.get(`/id/inbox?n=${line.id}`)).text();
    expect(page).toContain("Boîte de réception");
    expect(page).toContain("Note d&#39;intention");
    expect(page).toContain("ibx-row sel");
    expect((await inboxOf(nora)).items.find((l) => l.id === line.id)!.read).toBe(true);
    expect((await nora.post(`/id/inbox/${line.id}`, { action: "done", back: "/id/inbox" })).headers.get("location")).toBe("/id/inbox");
    expect((await inboxOf(nora)).items.some((l) => l.id === line.id)).toBe(false);
    expect((await nora.post(`/id/inbox/${line.id}`, { action: "undone", back: "https://evil.test" })).headers.get("location")).toBe("/id/inbox");
    expect((await inboxOf(nora)).items.some((l) => l.id === line.id)).toBe(true);
    await nora.post("/id/inbox/read-all", {});
    expect((await inboxOf(nora)).counts.unread).toBe(0);

    const agentPage = await (await nora.get(`/id/agents/${agentId}`)).text();
    expect(agentPage).toContain("Juliette");
    expect(agentPage).toContain("Choisir les photos");
    expect(agentPage).toContain("agent de Camille");
    const history = await (await nora.get(`/id/agents/${agentId}?tab=history`)).text();
    expect(history).toContain("Publiée");
    expect(chrisId).toBeTruthy();
  });
});
