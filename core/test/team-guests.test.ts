import express from "express";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store, type Role } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Usage } from "../src/usage.ts";
import { Browser, listen, signInWithCode } from "./helpers.ts";

/**
 * The members make the subscription, the guests are free. Camille owns the team, Nora is a member,
 * Léa is a client invited into one project, Sam comes for a page only.
 */
describe("members and guests of a team", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4968", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const usage = new Usage(store, config, () => "v1.0.0");
  /** What the library was told, and whether it answers. */
  const library = { down: false, calls: [] as string[] };
  const told = (call: string) => {
    if (library.down) throw new Error("library down");
    library.calls.push(call);
  };
  const bridge = {
    enabledFor: () => true,
    admit: async (_ws: string, email: string, _name: string, role: Role) => told(`${email} ${role}`),
    deactivate: async (_ws: string, email: string) => told(`${email} out`),
    listMembers: async () => [],
  } as unknown as ArtifactServerBridge;
  const closers: (() => void)[] = [];
  let base = "";
  let ws = "";
  let film = "";
  let site = "";
  const id: Record<string, string> = {};
  const camille = new Browser(() => base);
  const role = (who: string) => store.membership(ws, id[who]!)?.role ?? null;
  const page = async (path = "/id/team", b = camille) => (await (await b.get(path)).text()).replace(/&#39;/g, "'");
  const act = async (who: string, action: string, b = camille) => {
    const res = await b.post("/id/team/member", { user: id[who]!, action });
    return { status: res.status, text: await res.text() };
  };

  beforeAll(async () => {
    const hub = express();
    hub.get("/id/cells/plan", (_req, res) => void res.json({ paid: true, status: "active", period: "month", seats: 2, seat_amount: 1000, manage_url: "https://hub.example.com/plan" }));
    const h = await listen(hub);
    closers.push(h.close);
    const { app } = await createApp(config, store, { mailer, social: [], bridge, usage, hub: { url: h.url, cellId: "cell_1", cellToken: "secret" } });
    const s = await listen(app);
    base = s.url;
    closers.push(s.close);
    ws = store.createWorkspace("Studio Nord", "pro").id;
    for (const [who, r] of [["camille", "owner"], ["nora", "member"], ["lea", "guest"]] as const) {
      id[who] = store.createUser(`${who}@example.com`, { camille: "Camille", nora: "Nora", lea: "Léa" }[who]).id;
      store.addMember(ws, id[who], r);
    }
    const owner = { userId: id.camille!, workspaceId: ws, role: "owner" as const };
    film = lib.createFolder(owner, { name: "Film" }).id;
    site = lib.createFolder(owner, { name: "Site" }).id;
    const scouting = lib.createFolder(owner, { name: "Repérages", parentId: film }).id;
    lib.upsertItem(owner, { kind: "write", ref: "doc_quote", title: "Devis", folderId: scouting });
    lib.upsertItem(owner, { kind: "write", ref: "doc_notes", title: "Notes", folderId: site });
    await signInWithCode(camille, mailer, "camille@example.com");
  });
  afterAll(() => closers.forEach((c) => c()));
  beforeEach(() => {
    library.down = false;
    library.calls = [];
    store.updateBilling(ws, { plan: "pro", plan_status: "active" });
    for (const [who, r] of [["nora", "member"], ["lea", "guest"]] as const) store.addMember(ws, id[who]!, r);
    lib.access.setMember(film, id.lea!, "client", id.camille!);
    lib.access.removeMember(site, id.lea!);
    lib.access.removeMember(film, id.nora!);
  });

  it("counts the members, never the guests nor their invitations", async () => {
    expect(usage.snapshot()).toMatchObject({ people: 2, guests: 1 });
    expect(store.seatCount(ws)).toBe(2);
    await camille.post(`/id/projects/${film}/members/invite`, { email: "invite@example.com", role: "client" });
    expect(store.seatCount(ws)).toBe(2);
    await camille.post("/id/team/invite", { email: "membre@example.com" });
    expect(store.seatCount(ws)).toBe(3);
    // Guests are still among the people who find the organisation from their account.
    expect(usage.payload().members).toHaveLength(3);
    for (const i of store.openInvites(ws)) store.revokeInvite(ws, i.id);
  });

  it("takes any number of guests on a full free plan, but no more members", async () => {
    store.updateBilling(ws, { plan: "free", plan_status: null });
    store.setSetting("cell.max_members", "2");
    const guest = await camille.post(`/id/projects/${film}/members/invite`, { email: "invite@example.com", role: "client" });
    expect(await guest.text()).toContain("Invitation envoyée à");
    expect((await camille.post("/id/team/invite", { email: "membre@example.com" })).status).toBe(402);
    const promoted = await act("lea", "member");
    expect(promoted.status).toBe(402);
    expect(promoted.text).toContain("Le plan gratuit permet 2 membres");
    expect(role("lea")).toBe("guest");
    store.setSetting("cell.max_members", "");
    for (const i of store.openInvites(ws)) store.revokeInvite(ws, i.id);
  });

  it("shows who counts, who is free and who has not come yet", async () => {
    await camille.post(`/id/projects/${film}/members/invite`, { email: "invite@example.com", role: "client" });
    const html = await page();
    expect(html).toContain("Membres · 2");
    expect(html).toContain("camille@example.com · gère l'abonnement");
    expect(html).toMatch(/Invités · 1.*Gratuit/);
    expect(html).toContain("lea@example.com · Film (client)");
    expect(html).toContain("En attente · 1");
    expect(html).toMatch(/invite@example\.com<\/b><small>Film · valable/);
    for (const i of store.openInvites(ws)) store.revokeInvite(ws, i.id);
  });

  it("leads to the person's other teams", async () => {
    expect(await page()).not.toContain("/id/switch/");
    const other = store.createWorkspace("Studio Sud", "pro");
    store.addMember(other.id, id.camille!, "member");
    expect(await page()).toContain(`/id/switch/${other.id}`);
    store.db.prepare("DELETE FROM memberships WHERE workspace_id = ?").run(other.id);
  });

  it("shows a member no private project, no invitation and no menu", async () => {
    store.createInvite(ws, "invite@example.com", "guest", id.camille!, { id: film, role: "client" });
    lib.access.setMember(site, id.lea!, "client", id.camille!);
    lib.access.setOpen(film, false);
    const nora = new Browser(() => base);
    await signInWithCode(nora, mailer, "nora@example.com");
    const html = await page("/id/team", nora);
    expect(html).toContain("lea@example.com · Site (client)");
    for (const hidden of ["Film", "invite@example.com", 'action="/id/team/member"', "data-ask"]) expect(html).not.toContain(hidden);
    lib.access.setOpen(film, true);
    for (const i of store.openInvites(ws)) store.revokeInvite(ws, i.id);
  });

  it("does not count a support account, and gives it no menu", async () => {
    const helper = store.createUser("support@example.com", "Support");
    store.addMember(ws, helper.id, "admin");
    store.db
      .prepare("INSERT INTO support_grants (id, workspace_id, token_hash, role, reason, created_by, created_at, expires_at, user_id) VALUES (?, ?, ?, 'admin', '', ?, ?, ?, ?)")
      .run(randomUUID(), ws, "x", id.camille!, new Date().toISOString(), new Date(Date.now() + 3600_000).toISOString(), helper.id);
    const html = await page();
    expect(html).toContain("Membres · 2");
    expect(html).toContain("Accès temporaire");
    expect(html).not.toContain(`value="${helper.id}"`);
    store.db.prepare("DELETE FROM memberships WHERE user_id = ?").run(helper.id);
    store.db.prepare("DELETE FROM support_grants WHERE user_id = ?").run(helper.id);
  });

  it("turns a guest into a member, an admin, and back into a guest", async () => {
    expect((await act("lea", "member")).status).toBe(302);
    expect(role("lea")).toBe("member");
    expect(usage.snapshot()).toMatchObject({ people: 3, guests: 0 });
    await act("lea", "admin");
    expect(role("lea")).toBe("admin");
    await act("lea", "guest");
    expect(role("lea")).toBe("guest");
    expect(usage.snapshot()).toMatchObject({ people: 2, guests: 1 });
    expect(library.calls).toEqual(["lea@example.com member", "lea@example.com admin", "lea@example.com guest"]);
  });

  it("makes a guest a member at once when they are invited into the team", async () => {
    const sent = mailer.sent.length;
    const res = await camille.post("/id/team/invite", { email: "Lea@example.com" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Léa fait maintenant partie de l");
    expect(role("lea")).toBe("member");
    expect(mailer.sent.length).toBe(sent);
  });

  it("keeps a member of no project from becoming a guest who sees nothing", async () => {
    const refused = await act("nora", "guest");
    expect(refused.status).toBe(400);
    expect(refused.text).toContain("dans aucun projet");
    expect(role("nora")).toBe("member");
    lib.access.setMember(film, id.nora!, "editor", id.camille!);
    expect((await act("nora", "guest")).status).toBe(302);
    expect(role("nora")).toBe("guest");
  });

  it("lets only owners and admins change places, never the owner's nor their own", async () => {
    const nora = new Browser(() => base);
    await signInWithCode(nora, mailer, "nora@example.com");
    expect((await act("lea", "member", nora)).status).toBe(403);
    store.setMemberRole(ws, id.nora!, "admin");
    await act("camille", "member", nora);
    await act("nora", "member", nora);
    expect([role("camille"), role("nora"), role("lea")]).toEqual(["owner", "admin", "guest"]);
  });

  it("changes nothing when the library cannot follow", async () => {
    library.down = true;
    expect((await act("lea", "member")).status).toBe(502);
    expect(role("lea")).toBe("guest");
    expect((await act("lea", "disable")).status).toBe(502);
    // Taken out of the project all the same: only their place in the team waits.
    await camille.post(`/id/projects/${film}/members/role`, { user: id.lea!, role: "remove" });
    expect(lib.access.member(film, id.lea!)).toBeNull();
    expect(role("lea")).toBe("guest");
    expect(await page()).toContain("lea@example.com · aucun projet");
  });

  it("lets a guest go with their last project, and come back with a new invitation", async () => {
    lib.access.setMember(site, id.lea!, "client", id.camille!);
    await camille.post(`/id/projects/${site}/members/role`, { user: id.lea!, role: "remove" });
    expect(role("lea")).toBe("guest");
    const lea = new Browser(() => base);
    await signInWithCode(lea, mailer, "lea@example.com");
    expect((await lea.get(`/id/projects/${film}`)).status).toBe(200);

    await camille.post(`/id/projects/${film}/members/remove`, { user: id.lea! });
    expect(role("lea")).toBeNull();
    expect(library.calls).toEqual(["lea@example.com out"]);
    expect((await lea.get(`/id/projects/${film}`)).status).toBe(302);
    expect(await page()).not.toContain("lea@example.com");

    const again = await camille.post(`/id/projects/${film}/members/invite`, { email: "lea@example.com", role: "client" });
    expect(await again.text()).toContain("Invitation envoyée à <b>lea@example.com");
    const link = /(\/id\/invite\/[A-Za-z0-9_-]+)/.exec(mailer.sent.at(-1)!.text)![1]!;
    await signInWithCode(lea, mailer, "lea@example.com", link);
    expect((await lea.post(link, {})).status).toBe(303);
    expect(role("lea")).toBe("guest");
    expect((await lea.get(`/id/projects/${film}`)).status).toBe(200);
    expect((await lea.get(`/id/projects/${site}`)).status).toBe(404);
  });

  it("does the same from the app, and leaves a member of the team in it", async () => {
    const take = (who: string) =>
      fetch(`${base}/id/api/projects/${film}/members`, { method: "POST", headers: { cookie: camille.cookie, "content-type": "application/json" }, body: JSON.stringify({ user: id[who], role: null }) });
    lib.access.setMember(film, id.nora!, "editor", id.camille!);
    expect((await take("nora")).status).toBe(200);
    expect(role("nora")).toBe("member");
    expect((await take("lea")).status).toBe(200);
    expect(role("lea")).toBeNull();
  });

  it("keeps a guest whose project waits in the archives", async () => {
    const owner = { userId: id.camille!, workspaceId: ws, role: "owner" as const };
    const old = lib.createFolder(owner, { name: "Ancien" }).id;
    lib.access.setMember(old, id.lea!, "client", id.camille!);
    store.db.prepare("UPDATE lib_folders SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), old);
    await camille.post(`/id/projects/${film}/members/remove`, { user: id.lea! });
    expect(role("lea")).toBe("guest");
    store.db.prepare("UPDATE lib_folders SET erased_at = ? WHERE id = ?").run(new Date().toISOString(), old);
  });

  it("takes a guest out of every project at once, with their open invitations", async () => {
    lib.access.setMember(site, id.lea!, "client", id.camille!);
    store.createInvite(ws, "lea@example.com", "guest", id.camille!, { id: site, role: "client" });
    expect((await act("lea", "disable")).status).toBe(302);
    expect(role("lea")).toBeNull();
    expect(lib.access.projectsOfUser(id.lea!)).toEqual([]);
    expect(store.openInvites(ws)).toEqual([]);
  });

  it("lists the people who come for a page only, with what they may do", async () => {
    const share = (ref: string, change: object) =>
      fetch(`${base}/id/api/share/write/${ref}`, { method: "PUT", headers: { cookie: camille.cookie, "content-type": "application/json", origin: config.publicUrl }, body: JSON.stringify({ active: true, lock: "email", ...change }) });
    expect((await share("doc_quote", { allowed: ["sam@example.com"], levels: { "sam@example.com": "suggest" } })).status).toBe(200);
    let html = await page();
    expect(html).toContain("En attente · 1");
    expect(html).toMatch(/sam@example\.com<\/b><small>Seulement « Devis »<\/small><\/div><span class="sh-rtxt">Suggérer/);

    store.db.prepare("UPDATE share_guests SET opened_at = ? WHERE email = 'sam@example.com'").run(new Date().toISOString());
    // Nora does not see this project, but she is in the team: she stays a member, listed once.
    lib.access.setOpen(site, false);
    expect((await share("doc_notes", { allowed: ["sam@example.com", "nora@example.com"] })).status).toBe(200);
    html = await page();
    expect(html).toMatch(/Invités · 2/);
    expect(html).toContain("Seulement « Devis » (suggérer), « Notes » (lire)");
    expect(html.split("nora@example.com")).toHaveLength(2);
    // A page in a sub-folder belongs to its project.
    const project = await page(`/id/projects/${film}/members`);
    expect(project).toContain("Invités de ce projet · 2");
    expect(project).toContain("Seulement « Devis »");
    expect(project).not.toContain("Notes");

    const plan = (await (await camille.get("/id/api/plan")).json()) as { guests: number };
    expect(plan.guests).toBe(2);
    lib.access.setOpen(site, true);
    // Closing the links empties the list.
    for (const ref of ["doc_quote", "doc_notes"]) await share(ref, { active: false });
    expect(await page()).not.toContain("sam@example.com");
  });
});

describe("a person's place in artifact-server", () => {
  it("follows their place in the team", async () => {
    const calls: string[] = [];
    const members = [
      { id: "m1", email: "nora@example.com", status: "active", role: "administrator" },
      { id: "m2", email: "sam@example.com", status: "deactivated", role: "member" },
    ];
    const store = new Store(":memory:");
    const bridge = new ArtifactServerBridge(loadConfig({ DADA_PUBLIC_URL: "http://localhost:4968", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" }), store, {} as never);
    // Without the owner's sign-in: only what is asked once inside.
    Object.assign(bridge, {
      asOwner: (_ws: string, fn: (call: (path: string, init?: RequestInit) => Promise<Response>) => unknown) =>
        fn(async (path, init) => {
          if (init) calls.push(`${path.replace("/api/v1/members", "")} ${init.body ?? ""}`.trim());
          return Response.json({ members });
        }),
    });
    await bridge.admit("ws", "nora@example.com", "Nora", "member");
    await bridge.admit("ws", "nora@example.com", "Nora", "owner");
    await bridge.admit("ws", "sam@example.com", "Sam", "admin");
    await bridge.admit("ws", "lea@example.com", "Léa", "guest");
    expect(calls).toEqual([
      '/m1/role {"role":"member"}',
      '/m2/role {"role":"administrator"}',
      "/m2/activate",
      '{"email":"lea@example.com","displayName":"Léa","role":"member"}',
    ]);
  });
});
