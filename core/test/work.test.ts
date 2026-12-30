import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { lineDiff } from "../src/work-routes.ts";
import { Work } from "../src/work.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4994;

describe("task board rules (from Hermes' Kanban)", () => {
  const store = new Store(":memory:");
  const work = new Work(store.db);
  const claude = { id: "agt_aaaaaaaaaaaaaaaa", name: "Claude · pour Camille" };
  const gpt = { id: "agt_bbbbbbbbbbbbbbbb", name: "ChatGPT · pour Nora" };

  it("lets one worker hold a task at a time, and waits for dependencies", () => {
    const text = work.createTask({ workspaceId: "ws", projectId: "p1", title: "Écrire le texte", by: claude }).task;
    const deck = work.createTask({ workspaceId: "ws", projectId: "p1", title: "Faire le deck", dependsOn: [text.id], by: claude }).task;
    expect(work.claim(text.id, claude).holder).toBe(claude.id);
    expect(() => work.claim(text.id, gpt)).toThrow(/already on this task/);
    expect(() => work.claim(deck.id, gpt)).toThrow(/waits for/);
    work.setStatus(text.id, "done", claude);
    expect(work.claim(deck.id, gpt).status).toBe("doing");
  });

  it("frees a task whose holder went silent", () => {
    const t = work.createTask({ workspaceId: "ws", projectId: "p2", title: "Moodboard", by: claude }).task;
    work.claim(t.id, claude);
    store.db.prepare("UPDATE tasks SET lease_until = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), t.id);
    expect(work.task(t.id)!.status).toBe("todo");
    expect(work.claim(t.id, gpt).holder).toBe(gpt.id);
    expect(work.events(t.id).some((e) => e.kind === "freed")).toBe(true);
  });

  it("returns the same task for the same key instead of a duplicate", () => {
    const a = work.createTask({ workspaceId: "ws", projectId: "p3", title: "Intro", key: "intro", by: claude });
    const b = work.createTask({ workspaceId: "ws", projectId: "p3", title: "Intro again", key: "intro", by: gpt });
    expect(b.existed).toBe(true);
    expect(b.task.id).toBe(a.task.id);
  });

  it("keeps an assigned task for its assignee and the agents acting for them", () => {
    const camille = { id: "usr_camille", name: "Camille" };
    const forGpt = work.createTask({ workspaceId: "ws", projectId: "p4", title: "Résumé", assignee: gpt, by: camille }).task;
    expect(forGpt.assignee).toBe(gpt.id);
    expect(() => work.claim(forGpt.id, claude)).toThrow(/assigned to ChatGPT/);
    expect(work.claim(forGpt.id, gpt).holder).toBe(gpt.id);
    const forPerson = work.createTask({ workspaceId: "ws", projectId: "p4", title: "Relire", assignee: camille, by: camille }).task;
    expect(work.claim(forPerson.id, { ...claude, owner: camille.id }).holder).toBe(claude.id);
    const t = work.assign(forPerson.id, null, camille);
    expect(t.assignee).toBeNull();
    expect(work.events(forPerson.id).some((e) => e.kind === "assigned")).toBe(true);
  });
});

describe("line diff", () => {
  it("marks added and removed lines", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc");
    expect(d.filter((x) => x.kind === "del").map((x) => x.text)).toEqual(["b"]);
    expect(d.filter((x) => x.kind === "add").map((x) => x.text)).toEqual(["B"]);
  });
});

describe("an agent proposes, a person confirms, the agent pushes", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const partner = new Browser(() => base);
  let close: () => void;
  let token = "";
  let projectId = "";
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const project = lib.ensurePath(viewer, "Nuit Blanche/Repérages");
    projectId = lib.pathOf(project.id)[0]!.id;
    lib.upsertItem(viewer, { kind: "page", ref: "art_note", title: "Note de projet", folderId: project.id });
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(partner, mailer, "nora@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
  });
  afterAll(() => close());

  it("shows the project with its folders, and the agent takes a task", async () => {
    const list = (await (await call("/id/api/projects")).json()) as { projects: { id: string; name: string }[] };
    expect(list.projects.map((p) => p.name)).toEqual(["Nuit Blanche"]);
    const created = (await (await call(`/id/api/projects/${projectId}/tasks`, { title: "Réécrire la note", key: "note" })).json()) as { task: { id: string } };
    const claimed = (await (await call(`/id/api/tasks/${created.task.id}/claim`, {})).json()) as { task: { holder: { name: string } } };
    expect(claimed.task.holder.name).toBe("Claude Studio · pour Camille");
    const board = await (await owner.get(`/id/projects/${projectId}`)).text();
    expect(board).toContain("Réécrire la note");
    expect(board).toContain("Pris");
  });

  it("publishes a new page directly, then must propose for the next version", async () => {
    expect((await call("/id/api/versions", { kind: "page", ref: "art_note", title: "Note de projet", content: "<h1>Note</h1>\n<p>Version 1</p>" })).status).toBe(201);
    expect((await call("/id/api/versions", { kind: "page", ref: "art_note", title: "Note", content: "<h1>Note</h1>\n<p>Version 2</p>" })).status).toBe(409);
  });

  it("goes from proposal to published, signed by both", async () => {
    const tasks = (await (await call(`/id/api/projects/${projectId}/tasks`)).json()) as { tasks: { id: string }[] };
    const taskId = tasks.tasks[0]!.id;
    const made = await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 2, plus claire</p>", summary: "Intro plus claire", task_id: taskId });
    expect(made.status).toBe(201);
    const { proposal } = (await made.json()) as { proposal: { id: string; status: string; by: string } };
    expect(proposal).toMatchObject({ status: "open", by: "Claude Studio · pour Camille" });
    // A second call revises the same proposal instead of making a new one.
    const again = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 2, encore plus claire</p>", task_id: taskId })).json()) as { proposal: { id: string }; revised: boolean };
    expect(again).toMatchObject({ revised: true, proposal: { id: proposal.id } });

    // Not yet confirmed: the agent cannot push, nor confirm itself.
    expect((await call(`/id/api/proposals/${proposal.id}/pushed`, {})).status).toBe(409);
    expect((await call(`/id/api/proposals/${proposal.id}/confirm`, {})).status).toBe(403);

    const view = await (await partner.get(`/id/proposals/${proposal.id}`)).text();
    expect(view).toContain("Confirmer");
    // It opens on the new version alone; the other views are one click away.
    expect(view).toContain("encore plus claire");
    expect(view).not.toContain("Version 1");
    expect(view).toMatch(/<a class="on" [^>]*>Après<\/a>/);
    for (const how of ["changes", "both"]) expect(await (await partner.get(`/id/proposals/${proposal.id}?view=${how}`)).text()).toContain("Version 1");
    // Inside the app, the view links keep "embed=1" last, so the app can strip it without breaking the id.
    const inApp = await (await partner.get(`/id/proposals/${proposal.id}?embed=1`)).text();
    expect(inApp).toContain(`/id/proposals/${proposal.id}?view=before&embed=1`);
    expect((await partner.post(`/id/proposals/${proposal.id}/confirm`, {})).status).toBe(302);

    const detail = (await (await call(`/id/api/proposals/${proposal.id}`)).json()) as { content: string; published: string };
    expect(detail.content).toContain("encore plus claire");
    expect(detail.published).toContain("Version 1");
    const pushed = (await (await call(`/id/api/proposals/${proposal.id}/pushed`, {})).json()) as { proposal: { status: string; decided_by: string } };
    expect(pushed.proposal).toMatchObject({ status: "pushed", decided_by: "Nora" });

    const task = (await (await call(`/id/api/tasks/${taskId}`)).json()) as { task: { status: string } };
    expect(task.task.status).toBe("done");
    const versions = (await (await owner.get("/id/api/versions/page/art_note")).json()) as { versions: { label: string }[] };
    expect(versions.versions.map((v) => v.label)).toEqual(["Claude Studio · pour Camille", "Claude Studio · pour Camille"]);
    const timeline = await (await owner.get("/id/versions/page/art_note")).text();
    expect(timeline).toContain("Actuelle");
  });

  it("gives a task to a person or an agent, from the API and the board", async () => {
    const team = (await (await owner.get("/id/api/agents")).json()) as { agents: { id: string }[] };
    const agentId = team.agents[0]!.id;
    const made = (await (await call(`/id/api/projects/${projectId}/tasks`, { title: "Choisir les photos", assignee: agentId })).json()) as { task: { id: string; assignee: { name: string } } };
    expect(made.task.assignee.name).toBe("Claude Studio · pour Camille");
    const face = await fetch(`${base}/id/avatars/${agentId}.svg`);
    expect(face.headers.get("content-type")).toContain("image/svg+xml");
    expect(await face.text()).toContain("<svg");
    expect((await fetch(`${base}/id/avatars/usr_x.svg`)).status).toBe(404);
    expect((await call(`/id/api/projects/${projectId}/tasks`, { title: "X", assignee: "usr_nobody" })).status).toBe(400);
    const list = (await (await call(`/id/api/projects/${projectId}/tasks`)).json()) as { you: { id: string } };
    expect(list.you.id).toBe(agentId);
    // On the task page, a person gives it to Nora: the agent can no longer take it.
    const page = await (await owner.get(`/id/tasks/${made.task.id}`)).text();
    expect(page).toContain("Tout le projet");
    expect(page).toContain('rel="up"');
    const noraId = /value="(usr_[^"]+)"[^>]*>Nora</.exec(page)?.[1];
    expect(noraId).toBeTruthy();
    expect((await owner.post(`/id/tasks/${made.task.id}/assign`, { assignee: noraId! })).status).toBe(302);
    expect((await call(`/id/api/tasks/${made.task.id}/claim`, {})).status).toBe(409);
    const board = await (await owner.get(`/id/projects/${projectId}`)).text();
    expect(board).toContain("Choisir les photos");
    expect(board).toContain('class="addtask"');
  });

  it("lets only leads confirm when the project says so", async () => {
    await owner.post(`/id/projects/${projectId}/rules`, { publish: "direct", confirm: "leads" });
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 3</p>" })).json()) as { proposal: { id: string } };
    expect((await partner.post(`/id/proposals/${made.proposal.id}/confirm`, {})).status).toBe(403);
    expect((await owner.post(`/id/proposals/${made.proposal.id}/refuse`, {})).status).toBe(302);
  });

  it("shows the agent's draft live on the page, and keeping it lets the person publish it", async () => {
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 4</p>", summary: "Version 4" })).json()) as { proposal: { id: string; updated_at: string } };
    const id = made.proposal.id;
    expect(made.proposal.updated_at).toBeTruthy();
    // People who have the page open see who is working on it.
    const here = (await (await owner.get("/id/api/presence?ref=art_note")).json()) as { agents: { name: string; doing: string }[] };
    expect(here.agents).toEqual([expect.objectContaining({ name: "Claude Studio", doing: "writing" })]);
    // The draft, sandboxed, for the page view.
    const draft = await owner.get(`/id/api/proposals/${id}/draft`);
    expect(draft.status).toBe(200);
    expect(draft.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
    expect(await draft.text()).toContain("Version 4");
    expect((await owner.get(`/id/api/proposals/${id}/publishable`)).status).toBe(409);
    // Camille keeps it on the page: she may publish it herself, the agent does not have to.
    expect((await owner.post(`/id/proposals/${id}/confirm`, {})).status).toBe(302);
    const ready = (await (await owner.get(`/id/api/proposals/${id}/publishable`)).json()) as { html: string };
    expect(ready.html).toContain("Version 4");
    expect((await partner.get(`/id/api/proposals/${id}/publishable`)).status).toBe(403);
    const pushed = await owner.post(`/id/api/proposals/${id}/pushed`, {});
    expect(pushed.status).toBe(200);
    expect(((await pushed.json()) as { proposal: { status: string } }).proposal.status).toBe("pushed");
  });

  it("shows the page as the agent writes it, then hands over to the proposal", async () => {
    expect(((await (await owner.get("/id/api/drafts/live?ref=art_note")).json()) as { draft: unknown }).draft).toBeNull();
    // Only an agent streams.
    expect((await owner.post("/id/api/drafts/live", { ref: "art_note", html: "<p>x</p>" })).status).toBe(403);
    const first = (await (await call("/id/api/drafts/live", { ref: "art_note", html: "<h1>Note</h1><p>Ver" })).json()) as { seq: number };
    const seen = (await (await owner.get("/id/api/drafts/live?ref=art_note")).json()) as { draft: { seq: number; html: string; by: string } };
    expect(seen.draft).toMatchObject({ seq: first.seq, html: "<h1>Note</h1><p>Ver", by: "Claude Studio" });
    // Nothing new since: no HTML sent again.
    const same = (await (await owner.get(`/id/api/drafts/live?ref=art_note&since=${first.seq}`)).json()) as { draft: { html?: string } };
    expect(same.draft.html).toBeUndefined();
    const frame = await owner.get("/id/drafts/stream-frame");
    expect(frame.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts;/);
    expect(await frame.text()).toContain("dada-draft");
    // The page is sent for good: the live draft gives way to the proposal, which opens on the slide it touches.
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 5</p>", focus: "intro" })).json()) as { proposal: { focus: string | null } };
    expect(made.proposal.focus).toBe("intro");
    expect(((await (await owner.get("/id/api/drafts/live?ref=art_note")).json()) as { draft: unknown }).draft).toBeNull();
  });

  it("shows who is on a page and where: people and the agent", async () => {
    const send = (body: unknown) => fetch(`${base}/id/api/here`, { method: "POST", headers: { "content-type": "application/json", cookie: owner.cookie }, body: JSON.stringify(body) });
    type Here = { me: string; people: { id: string; name: string; kind: string; color: string; cursor: unknown; doing: string | null }[] };
    // The agent proposed a change on the slide "intro" (test above): it is in the room, on that slide.
    const before = (await (await owner.get("/id/api/here?ref=art_note")).json()) as Here;
    expect(before.people.find((p) => p.kind === "agent")).toMatchObject({ name: "Claude Studio", cursor: { slide: "intro" }, doing: "writing" });
    // A person moves: everyone sees a spot in the page, never an e-mail address.
    expect(((await (await send({ ref: "art_note", kind: "page", cursor: { p: { e: "0.2", fx: 0.5, fy: 0.25 } } })).json()) as { ok: boolean }).ok).toBe(true);
    const after = (await (await owner.get("/id/api/here?ref=art_note")).json()) as Here;
    const mine = after.people.find((p) => p.id === after.me)!;
    expect(mine).toMatchObject({ kind: "person", cursor: { p: { e: "0.2", fx: 0.5, fy: 0.25 } } });
    expect(mine.name).not.toContain("@");
    expect(mine.color).toMatch(/^#[0-9a-f]{6}$/);
    // Too big a cursor is not kept; a strange address is refused.
    expect(((await (await send({ ref: "art_note", cursor: { p: "x".repeat(2000) } })).json()) as { ok: boolean }).ok).toBe(false);
    expect((await owner.get("/id/api/here?ref=../etc")).status).toBe(404);
    // The live stream says the same at once.
    const ctrl = new AbortController();
    const stream = await fetch(`${base}/id/api/here/stream?ref=art_note`, { headers: { cookie: owner.cookie }, signal: ctrl.signal });
    expect(stream.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = stream.body!.getReader();
    let text = "";
    while (!text.includes("event: here")) text += new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    expect(text).toContain('"kind":"agent"');
    // The script each brick loads.
    expect(await (await owner.get("/id/here.js")).text()).toContain("window.dadaHere");
    expect(await (await owner.get("/id/deck-here.js")).text()).toContain("dadaHere.join");
  });

  it("keeps a deck's page next to its draft, and only publishes it when it matches", async () => {
    const deck = JSON.stringify({ title: "Pitch", slides: [{ id: "intro", layout: "title", title: "Bonjour" }] });
    const made = (await (await call("/id/api/proposals", { kind: "deck", ref: "art_pitch", title: "Pitch", content: deck, render: "<html><body>Bonjour</body></html>" })).json()) as { proposal: { id: string } };
    const draft = await owner.get(`/id/api/proposals/${made.proposal.id}/draft`);
    expect(await draft.text()).toContain("Bonjour");
    expect((await owner.post(`/id/proposals/${made.proposal.id}/confirm`, {})).status).toBe(302);
    const ready = (await (await owner.get(`/id/api/proposals/${made.proposal.id}/publishable`)).json()) as { html: string };
    expect(ready.html).toContain("<body>Bonjour</body>");
    // A deck sent without its page: the agent publishes it with push_proposal, as before.
    const bare = (await (await call("/id/api/proposals", { kind: "deck", ref: "art_other", title: "Autre", content: deck })).json()) as { proposal: { id: string } };
    expect((await owner.post(`/id/proposals/${bare.proposal.id}/confirm`, {})).status).toBe(302);
    expect((await owner.get(`/id/api/proposals/${bare.proposal.id}/publishable`)).status).toBe(409);
  });

  it("lets the person keep or refuse with the card's buttons, with a ticket only the card holds", async () => {
    type Card = { proposal: { id: string; status: string }; draft: string; can_say_yes: boolean; ticket: string; preview_html: string };
    const propose = async (body: string) => ((await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: `<h1>Note</h1>\n<p>${body}</p>` })).json()) as { proposal: { id: string } }).proposal.id;
    const id = await propose("Version 5b");
    const ask = async (pid: string, body: object = {}) => (await (await call(`/id/api/proposals/${pid}/card`, body)).json()) as Card;
    // The card names the draft its question is about.
    const show = async (pid: string) => ask(pid, { preview: true, draft: (await ask(pid)).draft });
    const first = await show(id);
    expect(first.ticket).toMatch(/^[\w-]{20,}$/);
    expect(first).toMatchObject({ can_say_yes: true, preview_html: expect.stringContaining("Version 5b") });
    // Nothing to look at: a question and its buttons are enough, the page is not sent again.
    const plain = await ask(id, { draft: first.draft });
    expect(plain.preview_html).toBeNull();
    expect(plain.ticket).not.toBe(first.ticket);
    // Without the draft, or with another one: where it stands, but no ticket.
    expect(await ask(id)).not.toHaveProperty("ticket");
    expect(await ask(id, { draft: "2020-01-01T00:00:00.000Z" })).not.toHaveProperty("ticket");
    // Only the agent that proposed it gets a card, not a person signed in on the web.
    expect((await owner.post(`/id/api/proposals/${id}/card`, {})).status).toBe(403);
    // A new draft makes the button of an older card useless, even before a new card is shown.
    expect(await propose("Version 5c")).toBe(id);
    expect((await call(`/id/api/proposals/${id}/chat-confirm`, { ticket: first.ticket })).status).toBe(403);
    expect(await ask(id, { draft: first.draft })).not.toHaveProperty("ticket");
    const second = await show(id);
    // The same chat open on a second screen does not cut the first one's buttons.
    await show(id);
    expect((await call(`/id/api/proposals/${id}/chat-confirm`, { ticket: first.ticket })).status).toBe(403);
    expect((await call(`/id/api/proposals/${id}/chat-confirm`, {})).status).toBe(403);
    // A person signed in on the web cannot use the chat route, even with the ticket.
    expect((await owner.post(`/id/api/proposals/${id}/chat-confirm`, { ticket: second.ticket })).status).toBe(403);
    // The agent still cannot confirm the normal way.
    expect((await call(`/id/api/proposals/${id}/confirm`, {})).status).toBe(403);
    const kept = await call(`/id/api/proposals/${id}/chat-confirm`, { ticket: second.ticket });
    expect(kept.status).toBe(200);
    const body = (await kept.json()) as { proposal: { status: string; decided_by: string }; from_chat: boolean };
    expect(body.proposal.status).toBe("confirmed");
    expect(body.from_chat).toBe(true);
    // Once only, and nothing left to ask.
    expect((await call(`/id/api/proposals/${id}/chat-confirm`, { ticket: second.ticket })).status).toBe(403);
    const after = await ask(id, { draft: second.draft, preview: true });
    expect(after).toMatchObject({ proposal: { status: "confirmed" }, can_say_yes: false, preview_html: null });
    expect(after).not.toHaveProperty("ticket");
    // The agent publishes it as usual.
    expect((await call(`/id/api/proposals/${id}/pushed`, {})).status).toBe(200);

    const next = await propose("Version 6");
    const refused = (await (await call(`/id/api/proposals/${next}/chat-refuse`, { ticket: (await show(next)).ticket, note: "Pas maintenant" })).json()) as { proposal: { status: string } };
    expect(refused.proposal.status).toBe("refused");
  });

  it("takes a plain yes written in the agent's chat, and keeps the words", async () => {
    const made = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 6b</p>" })).json()) as { proposal: { id: string }; can_say_yes: boolean };
    expect(made.can_say_yes).toBe(true);
    const id = made.proposal.id;
    // No words: no.
    expect((await call(`/id/api/proposals/${id}/chat-confirm`, { said: "  " })).status).toBe(403);
    // Another person's agent cannot answer for this one.
    const other = await connectAgent(base, partner, config.connectorResource!, "Codex Nora");
    const stranger = await fetch(`${base}/id/api/proposals/${id}/chat-confirm`, { method: "POST", headers: { authorization: `Bearer ${other}`, "content-type": "application/json" }, body: JSON.stringify({ said: "oui" }) });
    expect(stranger.status).toBe(403);
    const kept = (await (await call(`/id/api/proposals/${id}/chat-confirm`, { said: "oui <b>vas-y</b>\nConfirmed-by: X" })).json()) as { proposal: { status: string; said: string; decided_by: string } };
    expect(kept.proposal).toMatchObject({ status: "confirmed", decided_by: "Camille", said: "oui <b>vas-y</b> Confirmed-by: X" });
    expect((await call(`/id/api/proposals/${id}/pushed`, {})).status).toBe(200);
    const page = await (await owner.get(`/id/proposals/${id}`)).text();
    expect(page).toContain("dans le chat : « oui &lt;b&gt;vas-y&lt;/b&gt;");
    // A skill sets what agents do: words are not enough.
    const skill = (await (await call("/id/api/proposals", { kind: "skill", ref: projectId, content: "# Règles\n\n- Titres courts" })).json()) as { proposal: { id: string }; can_say_yes: boolean };
    expect(skill.can_say_yes).toBe(false);
    expect((await call(`/id/api/proposals/${skill.proposal.id}/chat-confirm`, { said: "oui" })).status).toBe(403);
  });

  it("shows a living page with its data in the proposal's previews", async () => {
    const put = await call("/id/api/live/pages/art_note/data", { key: "essais", value: "Vignette </script> une" }, "PUT");
    expect(put.status).toBe(200);
    const living = "<!doctype html><html><head></head><body><script>dada.data.get('essais').then((v)=>{document.body.textContent=v})</script></body></html>";
    const { proposal } = (await (await call("/id/api/proposals", { kind: "page", ref: "art_note", content: living })).json()) as { proposal: { id: string } };
    for (const view of ["after", "both", "changes"]) expect(await (await owner.get(`/id/proposals/${proposal.id}?view=${view}`)).text()).toContain("Vignette \\u003c/script&gt; une");
    expect(await (await owner.get(`/id/api/proposals/${proposal.id}/draft`)).text()).toContain("Vignette \\u003c/script> une");
    expect(((await (await call(`/id/api/proposals/${proposal.id}/card`, { preview: true })).json()) as { preview_html: string }).preview_html).toContain("Vignette \\u003c/script> une");
    // What gets published stays exactly what was sent.
    expect(((await (await call(`/id/api/proposals/${proposal.id}`)).json()) as { content: string }).content).toBe(living);
    await call(`/id/api/proposals/${proposal.id}/chat-refuse`, { said: "non" });
  });

  it("keeps some changes of a page, and names the one that was dropped", async () => {
    const page = (time: string, sound: string) => `<html><body><h2>Le film</h2><p>Un film de ${time} minutes.</p><h2>Le son</h2><p>Musique : ${sound}.</p></body></html>`;
    await call("/id/api/versions", { kind: "page", ref: "art_two", title: "Deux idées", content: page("7", "à trouver") });
    const { proposal } = (await (await call("/id/api/proposals", { kind: "page", ref: "art_two", content: page("9", "piano seul") })).json()) as { proposal: { id: string } };
    expect((await owner.post(`/id/proposals/${proposal.id}/confirm`, { "pick:z1": "no", "note:z1": "Reste à sept", "pick:z2": "ok" })).status).toBe(302);
    const after = await (await owner.get(`/id/proposals/${proposal.id}`)).text();
    expect(after).toContain("<b>Rejeté</b> · Le film <em class=\"rv-said\">« Reste à sept »</em>");
    expect(after).toContain("Un film de 7 minutes.");
    expect(after).toContain("piano seul");
    await call(`/id/api/proposals/${proposal.id}/pushed`, {});
  });

  it("opens a deck on its new slides, and shows its real page only when it was made from them", async () => {
    const deck = (v: string) => JSON.stringify({ title: "Point", slides: [{ id: "a", layout: "title", title: "Film Nord", subtitle: v }] });
    await call("/id/api/versions", { kind: "deck", ref: "dck_seen", title: "Point", content: deck("Décembre") });
    const { proposal } = (await (await call("/id/api/proposals", { kind: "deck", ref: "dck_seen", content: deck("Janvier") })).json()) as { proposal: { id: string } };
    const open = async (view = "") => (await owner.get(`/id/proposals/${proposal.id}${view}`)).text();
    expect(await open()).toContain("Janvier");
    expect(await open()).not.toMatch(/Décembre|<iframe/);
    expect(await open("?view=before")).toContain("Décembre");
    await call("/id/api/proposals", { kind: "deck", ref: "dck_seen", content: deck("Février"), render: "<p>Vraies slides de février</p>" });
    expect(await open()).toContain("Vraies slides de février");
    expect(await open("?view=both")).not.toContain("Vraies slides");
    await owner.post(`/id/proposals/${proposal.id}/refuse`, {});
  });

  it("lets Nora's agent ask, but keeps the project's rule on who confirms", async () => {
    const noraToken = await connectAgent(base, partner, config.connectorResource!, "Claude Nora");
    const asNora = (path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${noraToken}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const made = (await (await asNora("/id/api/proposals", { kind: "page", ref: "art_note", content: "<h1>Note</h1>\n<p>Version 7</p>" })).json()) as { proposal: { id: string } };
    // Only leads confirm in this project (set above): Nora is not one, so her chat cannot confirm either.
    expect(made).toMatchObject({ can_say_yes: false });
    const no = await asNora(`/id/api/proposals/${made.proposal.id}/chat-confirm`, { said: "oui" });
    expect(no.status).toBe(403);
    expect(((await no.json()) as { error: string }).error).toMatch(/leads/);
    // She can see the change in her chat, without buttons.
    const card = (await (await asNora(`/id/api/proposals/${made.proposal.id}/card`, { preview: true })).json()) as Record<string, unknown>;
    expect(card).toMatchObject({ can_say_yes: false, preview_html: expect.stringContaining("Version 7") });
    expect(card).not.toHaveProperty("ticket");
  });
});
