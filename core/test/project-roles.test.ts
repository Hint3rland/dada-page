import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { roleIdFrom, roleSetFrom, mergeRoles, cleanRoleSet } from "../src/project-access.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4987;

describe("roles in a project", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const ws = store.createWorkspace("Studio", "selfhost");
  const owner = store.createUser("o@studio.test", "Olivia");
  const member = store.createUser("m@studio.test", "Max");
  const guest = store.createUser("g@client.test", "Gaby");
  store.addMember(ws.id, owner.id, "owner");
  store.addMember(ws.id, member.id, "member");
  store.addMember(ws.id, guest.id, "guest");
  const as = (u: { id: string }, role: "owner" | "member" | "guest") => ({ userId: u.id, workspaceId: ws.id, role });
  const project = lib.createFolder(as(owner, "owner"), { name: "Clip" });
  const other = lib.createFolder(as(owner, "owner"), { name: "Autre" });
  lib.upsertItem(as(owner, "owner"), { kind: "page", ref: "art_loose", title: "Hors projet" });
  lib.upsertItem(as(owner, "owner"), { kind: "page", ref: "art_clip", title: "Brief", folderId: project.id });

  it("gives every team member the editor role on an open project, and nothing to a guest", () => {
    expect(lib.roleAt(as(owner, "owner"), project.id)).toBe("lead");
    expect(lib.roleAt(as(member, "member"), project.id)).toBe("editor");
    expect(lib.roleAt(as(guest, "guest"), project.id)).toBeNull();
    expect(lib.tree(as(guest, "guest")).items).toHaveLength(0);
  });

  it("lets a guest see only the project they were added to, nothing outside it", () => {
    lib.access.setMember(project.id, guest.id, "client", owner.id);
    const tree = lib.tree(as(guest, "guest"));
    expect(tree.folders.map((f) => f.name)).toEqual(["Clip"]);
    expect(tree.items.map((i) => i.title)).toEqual(["Brief"]);
    expect(lib.allowed(as(guest, "guest"), project.id, "comment")).toBe(true);
    expect(lib.allowed(as(guest, "guest"), project.id, "edit")).toBe(false);
    expect(() => lib.upsertItem(as(guest, "guest"), { kind: "page", ref: "art_g", title: "Essai", folderId: project.id })).toThrow(/read and comment/);
    expect(() => lib.createFolder(as(guest, "guest"), { name: "Mon projet" })).toThrow(/Guests/);
    expect(lib.visibleFolders(as(guest, "guest")).has(other.id)).toBe(false);
  });

  it("can give a team member a lower role, and hides a private project from the others", () => {
    lib.access.setMember(project.id, member.id, "viewer", owner.id);
    expect(lib.roleAt(as(member, "member"), project.id)).toBe("viewer");
    expect(() => lib.createFolder(as(member, "member"), { name: "Sous-dossier", parentId: project.id })).toThrow(/read and comment/);
    lib.access.setOpen(other.id, false);
    expect(lib.visibleFolders(as(member, "member")).has(other.id)).toBe(false);
    expect(lib.visibleFolders(as(owner, "owner")).has(other.id)).toBe(true);
    lib.access.setMember(other.id, member.id, "lead", owner.id);
    expect(lib.roleAt(as(member, "member"), other.id)).toBe("lead");
  });

  it("treats roles as data: a project adds its own role and changes a template", () => {
    const base = lib.access.baseFor(ws.id, project.id);
    const wanted = base.roles.map((r) => (r.id === "viewer" ? { ...r, can: [...r.can, "comment" as const] } : r));
    wanted.push({ id: "monteur", label: "Monteur", description: "Monte les vidéos.", can: ["view", "edit", "tasks"] });
    const set = roleSetFrom(base, { roles: wanted.filter((r) => r.id !== "client") });
    expect(set.roles.map((r) => r.id)).toEqual(["viewer", "monteur"]);
    expect(set.removed).toEqual(["client"]);
    lib.access.saveRoleSet(ws.id, project.id, set, owner.id);
    lib.access.setMember(project.id, member.id, "monteur", owner.id);
    expect(lib.allowed(as(member, "member"), project.id, "edit")).toBe(true);
    expect(lib.allowed(as(member, "member"), project.id, "assign")).toBe(false);
    // The other project keeps the team's roles.
    expect(lib.access.rolesFor(ws.id, other.id).roles.some((r) => r.id === "monteur")).toBe(false);
    // A role removed later leaves the people who held it with "view" only.
    lib.access.saveRoleSet(ws.id, project.id, { roles: [], removed: ["monteur"] }, owner.id);
    expect([...lib.capsAt(as(member, "member"), project.id)]).toEqual(["view"]);
  });

  it("refuses broken role sets with a plain message", () => {
    expect(() => cleanRoleSet({ roles: [{ id: "x y", label: "X", can: ["view"] }] })).toThrow(/lowercase/);
    expect(() => cleanRoleSet({ roles: [{ id: "chef", label: "Chef", can: ["fly"] }] })).toThrow(/unknown rights fly/);
    expect(() => cleanRoleSet({ roles: [{ id: "lead", label: "Boss", can: ["view"] }] })).toThrow(/every right/);
    expect(() => cleanRoleSet({ roles: [], removed: ["lead"] })).toThrow(/cannot be removed/);
    expect(cleanRoleSet({ roles: [{ id: "chef", label: "Chef", can: ["edit"] }] }).roles[0]!.can).toEqual(["view", "edit"]);
    expect(roleIdFrom("Monteur vidéo", new Set(["monteur-video"]))).toBe("monteur-video-2");
    expect(mergeRoles(null, { roles: [], team_role: "nope" }).teamRole).toBe("editor");
  });
});

describe("inviting people into a project", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const member = new Browser(() => base);
  const client = new Browser(() => base);
  let close: () => void;
  let projectId = "";
  let otherId = "";
  let wsId = "";

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    wsId = ws.id;
    const o = store.createUser("olivia@studio.test", "Olivia");
    const m = store.createUser("max@studio.test", "Max");
    store.addMember(ws.id, o.id, "owner");
    store.addMember(ws.id, m.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: o.id, workspaceId: ws.id, role: "owner" as const };
    projectId = lib.createFolder(viewer, { name: "Clip Aurore" }).id;
    otherId = lib.createFolder(viewer, { name: "Interne" }).id;
    lib.upsertItem(viewer, { kind: "page", ref: "art_brief", title: "Brief", folderId: projectId });
    await signInWithCode(owner, mailer, "olivia@studio.test");
    await signInWithCode(member, mailer, "max@studio.test");
  });
  afterAll(() => close());

  it("shows the project's Partage page, and says whose members they are", async () => {
    const page = await (await owner.get(`/id/projects/${projectId}/members`)).text();
    expect(page).toContain("Clip Aurore · Partage");
    expect(page).toContain("Olivia");
    expect(page).toContain("Max");
    // The organisation's name, not « Équipe »: that word is the organisation's own page.
    expect(page).toContain("<h3>Membres de Studio · 2</h3>");
    expect(page).not.toContain("Équipe · ");
  });

  it("adds a team member at once with the role chosen, and that role holds", async () => {
    const res = await owner.post(`/id/projects/${projectId}/members/invite`, { email: "max@studio.test", role: "viewer" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("est ajouté au projet");
    const created = await member.post(`/id/projects/${projectId}/tasks`, { title: "Essai" });
    expect(created.status).toBe(403);
    const board = await (await member.get(`/id/projects/${projectId}`)).text();
    expect(board).not.toContain("Nouvelle tâche");
    // Only a lead manages members.
    expect((await member.post(`/id/projects/${projectId}/members/open`, { open: "0" })).status).toBe(403);
  });

  it("sends someone outside the team a link; they join as a client and see only this project", async () => {
    const sentBefore = mailer.sent.length;
    const res = await owner.post(`/id/projects/${projectId}/members/invite`, { email: "chloe@marque.test", role: "client" });
    const html = await res.text();
    expect(html).toContain("Invitation envoyée à <b>chloe@marque.test");
    const mail = mailer.sent.at(-1)!;
    expect(mailer.sent.length).toBe(sentBefore + 1);
    expect(mail.subject).toContain("Clip Aurore");
    const link = /(\/id\/invite\/[A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
    expect(await (await owner.get(`/id/projects/${projectId}/members`)).text()).toContain("Invitation envoyée · valable");

    // Chloé has no account: the invitation lets her sign in with a code.
    await signInWithCode(client, mailer, "chloe@marque.test", link);
    const invite = await (await client.get(link)).text();
    expect(invite).toContain("Rejoins le projet");
    expect(invite).toContain("comme client");
    const joined = await client.post(link, {});
    expect(joined.status).toBe(303);
    const { path } = await client.follow(joined);
    // A new person gives their first name first, then lands in the project.
    expect(decodeURIComponent(path)).toContain(`/id/projects/${projectId}`);

    // The same link later opens the project again.
    expect(decodeURIComponent((await client.get(link)).headers.get("location")!)).toContain(`/id/projects/${projectId}`);

    const user = store.userByEmail("chloe@marque.test")!;
    expect(store.membership(wsId, user.id)?.role).toBe("guest");
    const projects = (await (await client.get("/id/api/projects")).json()) as { projects: { id: string }[] };
    expect(projects.projects.map((p) => p.id)).toEqual([projectId]);
    expect((await client.get(`/id/projects/${otherId}`)).status).toBe(404);
    const team = await (await client.get("/id/team")).text();
    expect(team).toContain("Tu es invité dans ce projet");
    expect(team).not.toContain("max@studio.test");
    expect((await client.post(`/id/projects/${projectId}/tasks`, { title: "Non" })).status).toBe(403);
  });

  it("does not lower a team member's place when they accept a project invitation", async () => {
    const lib = new Library(store.db);
    const max = store.userByEmail("max@studio.test")!;
    const { token } = store.createInvite(wsId, "max@studio.test", "guest", store.userByEmail("olivia@studio.test")!.id, { id: otherId, role: "commenter" });
    const res = await member.post(`/id/invite/${token}`, {});
    expect(res.status).toBe(303);
    expect(store.membership(wsId, max.id)?.role).toBe("member");
    expect(lib.access.member(otherId, max.id)?.role).toBe("commenter");
  });

  it("makes a project private: only the people added see it", async () => {
    expect((await owner.post(`/id/projects/${otherId}/members/open`, { open: "0" })).status).toBe(302);
    // Max was added as commenter, so he still sees it; remove him and he does not.
    const max = store.userByEmail("max@studio.test")!;
    expect((await member.get(`/id/projects/${otherId}`)).status).toBe(200);
    expect((await owner.post(`/id/projects/${otherId}/members/remove`, { user: max.id })).status).toBe(302);
    expect((await member.get(`/id/projects/${otherId}`)).status).toBe(404);
  });

  it("answers the members list as JSON for the app and agents", async () => {
    const out = (await (await owner.get(`/id/api/projects/${projectId}/members`)).json()) as {
      open: boolean;
      your_role: string;
      members: { email: string; role: string }[];
    };
    expect(out.your_role).toBe("lead");
    expect(out.members.find((m) => m.email === "chloe@marque.test")?.role).toBe("client");
    expect(out.members.find((m) => m.email === "max@studio.test")?.role).toBe("viewer");
  });

  it("lets a lead add a role from the Roles page, and give it", async () => {
    const page = await (await owner.get(`/id/projects/${projectId}/roles`)).text();
    expect(page).toContain("Responsable");
    expect(page).toContain("Nouveau rôle");
    const n = (/name="n" value="(\d+)"/.exec(page) ?? [])[1]!;
    const form = new URLSearchParams({ n, team_role: "editor", label_new: "Monteur vidéo", desc_new: "Monte les vidéos" });
    // Keep every role as it is: send each row's id, label and rights back.
    const rows = [...page.matchAll(/name="id_(\d+)" value="([^"]+)"/g)];
    for (const [, i, id] of rows) {
      form.append(`id_${i}`, id!);
      form.append(`label_${i}`, (new RegExp(`name="label_${i}" value="([^"]*)"`).exec(page) ?? [])[1]!.replace(/&#39;/g, "'"));
      for (const c of page.matchAll(new RegExp(`name="can_${i}" value="(\\w+)" checked`, "g"))) form.append(`can_${i}`, c[1]!);
    }
    form.append("can_new", "edit");
    form.append("can_new", "tasks");
    const res = await fetch(`${base}/id/projects/${projectId}/roles`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: owner.cookie },
      body: form,
    });
    const html = await res.text();
    expect(html).toContain("Rôles enregistrés.");
    expect(html).toContain('value="monteur-video"');
    const max = store.userByEmail("max@studio.test")!;
    expect((await owner.post(`/id/projects/${projectId}/members/role`, { user: max.id, role: "monteur-video" })).status).toBe(302);
    const json = (await (await member.get(`/id/api/projects/${projectId}/members`)).json()) as { your_role: string; your_rights: string[] };
    expect(json.your_role).toBe("monteur-video");
    expect(json.your_rights).toEqual(["view", "edit", "tasks"]);
    // Someone holds it: it cannot be removed until their role changes.
    const roles = (await (await owner.get(`/id/api/projects/${projectId}/roles`)).json()) as { roles: { id: string; people: number }[] };
    expect(roles.roles.find((r) => r.id === "monteur-video")?.people).toBe(1);
  });

  it("turns an agent's role change into a proposal that a lead confirms", async () => {
    const token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
    const call = (path: string, body?: unknown) =>
      fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const now = (await (await call(`/id/api/projects/${projectId}/roles`)).json()) as { roles: { id: string; label: string; description: string; can: string[] }[]; you_change_directly: boolean; rights: unknown[] };
    expect(now.you_change_directly).toBe(false);
    expect(now.rights).toHaveLength(9);
    const wanted = [...now.roles.map(({ id, label, description, can }) => ({ id, label, description, can })), { id: "etalonneur", label: "Étalonneur", description: "Couleur.", can: ["view", "comment", "edit"] }];
    const sent = (await (await call(`/id/api/projects/${projectId}/roles`, { roles: wanted, summary: "Ajouter l'étalonneur" })).json()) as { saved: boolean; proposal: { id: string } };
    expect(sent.saved).toBe(false);
    expect((await (await call(`/id/api/projects/${projectId}/roles`)).json() as { roles: { id: string }[] }).roles.some((r) => r.id === "etalonneur")).toBe(false);
    // The agent cannot confirm its own proposal; Max (no settings right) cannot either.
    expect((await call(`/id/api/proposals/${sent.proposal.id}/confirm`, {})).status).toBe(403);
    expect((await member.post(`/id/proposals/${sent.proposal.id}/confirm`, {})).status).toBe(403);
    const ok = await owner.post(`/id/proposals/${sent.proposal.id}/confirm`, {});
    expect(ok.status).toBeLessThan(400);
    const after = (await (await owner.get(`/id/api/projects/${projectId}/roles`)).json()) as { roles: { id: string }[]; open_proposals: unknown[] };
    expect(after.roles.some((r) => r.id === "etalonneur")).toBe(true);
    expect(after.open_proposals).toHaveLength(0);
    // Removing a role someone holds is refused.
    const drop = await owner.post(`/id/projects/${projectId}/roles`, { n: "1", id_0: "lead", label_0: "Responsable", team_role: "editor" });
    expect(await drop.text()).toContain("change d'abord leur rôle");
  });
});
