import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { parseSkill, skillHtml } from "../src/skills.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4997;

describe("skill files", () => {
  it("reads the front matter and renders short Markdown safely", () => {
    const s = parseSkill("---\nname: aube\ndescription: À lire avant tout.\n---\n\n# Aube\n\n## Ton\n- **Court**\n- <b>x</b>\n");
    expect(s).toMatchObject({ name: "aube", description: "À lire avant tout." });
    const html = skillHtml(s.body);
    expect(html).toContain("<h4>Ton</h4>");
    expect(html).toContain("<li><b>Court</b></li>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    const links = skillHtml("- Voir [Pistes de style](/id/library/go/itm_1) et [site](https://aube.test)\n- [x](javascript:alert(1)) [y](//evil.test)\n\n1. Script\n2. Style");
    expect(links).toContain('<a href="/id/library/go/itm_1">Pistes de style</a>');
    expect(links).toContain('<a href="https://aube.test" target="_blank" rel="noopener">site</a>');
    expect(links).not.toContain("javascript:");
    expect(links).not.toContain('href="//evil');
    expect(links).toContain("<ol><li>Script</li><li>Style</li></ol>");
  });
});

describe("shared skills: agents propose, a lead confirms, the skill changes at once", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const member = new Browser(() => base);
  let close: () => void;
  let token = "";
  let memberToken = "";
  let projectId = "";
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET", t = token) =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const skill = (title: string, rules: string) => `---\nname: aube\ndescription: Règles du projet.\n---\n\n# ${title}\n\n## Ton de voix\n${rules}\n`;

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("marie@studio.test", "Marie");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const project = lib.ensurePath({ userId: a.id, workspaceId: ws.id, role: "owner" }, "Aube");
    projectId = project.id;
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(member, mailer, "marie@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
    memberToken = await connectAgent(base, member, config.connectorResource!, "Hermes", "Hermes");
  });
  afterAll(() => close());

  it("starts empty, with a starter in the standard format", async () => {
    const r = (await (await call(`/id/api/skills?project=${projectId}`)).json()) as { team: unknown; project: { skill: unknown }; starter: string };
    expect(r.team).toBeNull();
    expect(r.project.skill).toBeNull();
    expect(r.starter).toMatch(/^---\nname: aube\ndescription: /);
    const tab = await (await owner.get(`/id/projects/${projectId}/skills`)).text();
    expect(tab).toContain("Pas encore d'instructions pour ce projet");
    expect(tab).toContain("Écrire les instructions");
    expect(tab).toContain("Copier la demande pour un agent");
  });

  it("never lets an agent write a skill directly", async () => {
    expect((await call(`/id/api/skills/${projectId}`, { content: skill("Aube", "- Court.") }, "PUT")).status).toBe(403);
  });

  it("goes from an agent's first proposal to the published skill, confirmed by a lead", async () => {
    const made = await call("/id/api/proposals", { kind: "skill", ref: projectId, content: skill("Aube", "- On tutoie l'équipe."), summary: "Premier skill du projet" });
    expect(made.status).toBe(201);
    const { proposal } = (await made.json()) as { proposal: { id: string; title: string } };
    expect(proposal.title).toBe("Instructions · Aube");
    // Not a lead: Marie sees it but cannot confirm. The agent cannot confirm either.
    expect((await member.post(`/id/proposals/${proposal.id}/confirm`, {})).status).toBe(403);
    expect((await call(`/id/api/proposals/${proposal.id}/confirm`, {})).status).toBe(403);
    // The lead hears about it in the inbox.
    const inbox = (await (await owner.get("/id/api/inbox")).json()) as { items: { title: string; reason: string }[] };
    expect(inbox.items.some((i) => i.title === "Instructions · Aube" && i.reason === "confirm")).toBe(true);
    const tab = await (await owner.get(`/id/projects/${projectId}/skills`)).text();
    expect(tab).toContain("Voir la proposition");
    // Confirm: the skill changes now, no push needed.
    expect((await owner.post(`/id/proposals/${proposal.id}/confirm`, {})).status).toBe(302);
    const r = (await (await call(`/id/api/skills?project=${projectId}`)).json()) as { project: { skill: { content: string; version: number; updated_by: string } } };
    expect(r.project.skill.content).toContain("On tutoie l'équipe.");
    expect(r.project.skill).toMatchObject({ version: 1, updated_by: "Claude Studio · pour Camille" });
    const pr = (await (await call(`/id/api/proposals/${proposal.id}`)).json()) as { proposal: { status: string } };
    expect(pr.proposal.status).toBe("pushed");
  });

  it("keeps every version, and shows the skill in the project tab", async () => {
    // A lead edits directly; the old version stays in the history.
    expect((await owner.post(`/id/skills/${projectId}`, { content: skill("Aube", "- On tutoie l'équipe.\n- Phrases courtes.") })).status).toBe(302);
    const tab = await (await member.get(`/id/projects/${projectId}/skills`)).text();
    expect(tab).toContain("Phrases courtes.");
    expect(tab).toContain("Version 2");
    expect(tab).not.toContain(`/id/skills/${projectId}/edit`);
    const history = await (await owner.get(`/id/versions/skill/${projectId}`)).text();
    expect(history).toContain("Instructions · Aube");
    expect(history).toContain("2 versions");
  });

  it("lets any agent propose, remembers refusals, and keeps the team's skill for admins", async () => {
    const made = (await (await call("/id/api/proposals", { kind: "skill", ref: projectId, content: skill("Aube", "- Toujours en anglais."), summary: "Anglais" }, "POST", memberToken)).json()) as { proposal: { id: string } };
    expect((await owner.post(`/id/proposals/${made.proposal.id}/refuse`, {})).status).toBe(302);
    const r = (await (await call(`/id/api/skills?project=${projectId}`)).json()) as { refused: { summary: string }[] };
    expect(r.refused.map((x) => x.summary)).toContain("Anglais");

    const team = (await (await call("/id/api/proposals", { kind: "skill", ref: "team", content: "---\nname: equipe\ndescription: x\n---\n\n# Façon de travailler\n- Une tâche à la fois.\n" })).json()) as { proposal: { id: string } };
    expect((await member.post(`/id/proposals/${team.proposal.id}/confirm`, {})).status).toBe(403);
    expect((await owner.post(`/id/proposals/${team.proposal.id}/confirm`, {})).status).toBe(302);
    const settings = await (await owner.get("/id/settings/skills")).text();
    expect(settings).toContain("Une tâche à la fois.");
    expect((await call("/id/api/proposals", { kind: "skill", ref: "fld_nope", content: "x" })).status).toBe(404);
  });
});
