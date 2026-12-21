import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { checklistsOf, decidersOf, rulesFor } from "../src/rule-checks.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4981;

const TEAM = `---
name: equipe
description: Façon de travailler.
---

# Façon de travailler

## Avant de publier
- Tout ce qui a servi est noté : modèle de l'agent, effort, logiciels.

## En prenant une tâche
- La tâche dit ce qui est attendu, avec les liens.

## En rendant une tâche
- Une note dit ce qui a été fait, avec les liens.

## Hors règle
- Les admins peuvent laisser passer.
`;

describe("checklists in a skill", () => {
  it("reads each section's lines, with stable ids", () => {
    const team = checklistsOf(TEAM);
    expect(team.publish).toEqual(["Tout ce qui a servi est noté : modèle de l'agent, effort, logiciels."]);
    expect(team.take).toHaveLength(1);
    expect(team.hand).toHaveLength(1);
    const project = checklistsOf("# Aube\n\n### Avant de publier ###\n1. Rangé dans le dossier de sa piste.\n- [ ] Lien vers la fiche en haut.\n\n## Ton\n- Court.\n");
    expect(project.publish).toEqual(["Rangé dans le dossier de sa piste.", "Lien vers la fiche en haut."]);
    const rules = rulesFor(team, project, "publish");
    expect(rules.map((r) => r.source)).toEqual(["team", "project", "project"]);
    expect(rulesFor(team, project, "publish")[1]!.id).toBe(rules[1]!.id);
    expect(rules[0]!.id).toMatch(/^e-[0-9a-f]{6}$/);
  });

  it("reads who may let an agent go on, the project's word first", () => {
    const team = checklistsOf(TEAM);
    expect(decidersOf(team, null)).toBe("admins");
    expect(decidersOf(team, checklistsOf("## Hors règle\n- Tout le monde.\n"))).toBe("members");
    expect(decidersOf(checklistsOf("# x"), null)).toBe("leads");
  });
});

describe("rule checks: agents answer each rule, a person decides when one blocks", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const member = new Browser(() => base);
  let close: () => void;
  let token = "";
  let projectId = "";
  let taskId = "";
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET", t = token) =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  type Result = { result: string; rules: { id: string; text: string }[]; missing?: { id: string }[]; question?: { id: string; status: string; link: string } };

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
    projectId = lib.ensurePath({ userId: a.id, workspaceId: ws.id, role: "owner" }, "Nuit Blanche").id;
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(member, mailer, "nora@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
    expect((await owner.post("/id/skills/team", { content: TEAM })).status).toBe(302);
    const t = (await (await call(`/id/api/projects/${projectId}/tasks`, { title: "Affiche" })).json()) as { task: { id: string } };
    taskId = t.task.id;
  });
  afterAll(() => close());

  it("gives the checklist for a moment", async () => {
    const r = (await (await call(`/id/api/rule-checks?moment=publish&project=${projectId}`)).json()) as Result & { deciders: string };
    expect(r.rules.map((x) => x.text)).toEqual(["Tout ce qui a servi est noté : modèle de l'agent, effort, logiciels."]);
    expect(r.deciders).toBe("admins");
  });

  it("refuses when a line has no answer, and passes when all are answered", async () => {
    const missing = await call("/id/api/rule-checks", { moment: "publish", folder: "Nuit Blanche", title: "Affiche v1", checks: [] });
    expect(missing.status).toBe(422);
    const m = (await missing.json()) as Result;
    expect(m.missing).toHaveLength(1);
    expect((await call("/id/api/rule-checks", { moment: "publish", folder: "Nuit Blanche", title: "Affiche v1", checks: [{ rule: m.rules[0]!.id, status: "na" }] })).status).toBe(400);
    const ok = (await (await call("/id/api/rule-checks", { moment: "publish", folder: "Nuit Blanche", title: "Affiche v1", checks: [{ rule: m.rules[0]!.id, status: "ok" }] })).json()) as Result;
    expect(ok.result).toBe("pass");
  });

  it("holds a blocked line, asks an admin, and lets the agent go on once, marked out of rule", async () => {
    const list = (await (await call(`/id/api/rule-checks?moment=take&task_id=${taskId}`)).json()) as Result;
    const checks = [{ rule: list.rules[0]!.id, status: "blocked", note: "La tâche n'a pas de lien vers le brief." }];
    const held = await call("/id/api/rule-checks", { moment: "take", task_id: taskId, title: "Affiche", checks });
    expect(held.status).toBe(409);
    const h = (await held.json()) as Result;
    expect(h.result).toBe("held");
    const qid = h.question!.id;
    // The admin hears about it; a plain member cannot answer.
    const inbox = (await (await owner.get("/id/api/inbox")).json()) as { items: { title: string; reason: string }[] };
    expect(inbox.items.some((i) => i.title === "Affiche" && i.reason === "confirm")).toBe(true);
    const pageText = await (await owner.get(`/id/rules/questions/${qid}`)).text();
    expect(pageText).toContain("Mettre à jour la règle");
    expect(pageText).toContain("Continuer quand même, cette fois");
    expect((await member.post(`/id/rules/questions/${qid}/allow`, {})).status).toBe(403);
    expect((await call(`/id/api/rule-questions/${qid}/allow`, {})).status).toBe(403);
    // Still open: the agent waits.
    expect((await call("/id/api/rule-checks", { moment: "take", task_id: taskId, title: "Affiche", checks, question_id: qid })).status).toBe(409);
    expect((await owner.post(`/id/rules/questions/${qid}/allow`, { note: "OK pour cette fois." })).status).toBe(302);
    const go = (await (await call("/id/api/rule-checks", { moment: "take", task_id: taskId, title: "Affiche", checks, question_id: qid })).json()) as Result & { out_of_rule: boolean };
    expect(go).toMatchObject({ result: "pass", out_of_rule: true });
    // Once only.
    expect((await call("/id/api/rule-checks", { moment: "take", task_id: taskId, title: "Affiche", checks, question_id: qid })).status).toBe(409);
    const events = (await (await call(`/id/api/tasks/${taskId}`)).json()) as { events: { kind: string; detail: string }[] };
    expect(events.events.some((e) => e.kind === "hors_regle" && e.detail.includes("Camille"))).toBe(true);
    const log = (await (await call(`/id/api/projects/${projectId}/rule-checks`)).json()) as { checks: { question_id: string | null }[] };
    expect(log.checks.some((c) => c.question_id === qid)).toBe(true);
  });

  it("stops the agent when the person says to update the rule or not to go on", async () => {
    const list = (await (await call(`/id/api/rule-checks?moment=hand&task_id=${taskId}`)).json()) as Result;
    const checks = [{ rule: list.rules[0]!.id, status: "blocked", note: "Aucun lien possible : le résultat est sur un disque." }];
    const h = (await (await call("/id/api/rule-checks", { moment: "hand", task_id: taskId, title: "Affiche", checks })).json()) as Result;
    expect((await owner.post(`/id/rules/questions/${h.question!.id}/rule`, {})).status).toBe(302);
    const r = await call("/id/api/rule-checks", { moment: "hand", task_id: taskId, title: "Affiche", checks, question_id: h.question!.id });
    expect(r.status).toBe(409);
    expect(((await r.json()) as Result).result).toBe("stop");
  });

  it("lets everyone decide when the project's skill says so", async () => {
    expect((await owner.post(`/id/skills/${projectId}`, { content: "---\nname: nuit-blanche\ndescription: x\n---\n\n# Nuit Blanche\n\n## Hors règle\n- Tout le monde.\n" })).status).toBe(302);
    const list = (await (await call(`/id/api/rule-checks?moment=publish&project=${projectId}`)).json()) as Result;
    const h = (await (await call("/id/api/rule-checks", { moment: "publish", project: projectId, title: "Affiche v2", checks: [{ rule: list.rules[0]!.id, status: "blocked", note: "Pas d'accès au logiciel." }] })).json()) as Result;
    expect((await member.post(`/id/rules/questions/${h.question!.id}/refuse`, {})).status).toBe(302);
  });

  it("holds a page Dada Page found off the theme, for the admins only, even when members may decide", async () => {
    const list = (await (await call(`/id/api/rule-checks?moment=publish&project=${projectId}`)).json()) as Result;
    const checks = [{ rule: list.rules[0]!.id, status: "ok" }];
    const found = [{ rule: "d-theme", note: "Polices EB Garamond, 4 couleurs." }, { rule: "d-unknown", note: "x" }];
    const held = await call("/id/api/rule-checks", { moment: "publish", project: projectId, title: "Découpage", checks, found });
    expect(held.status).toBe(409);
    const h = (await held.json()) as Result & { question: { blocked: { id: string; source: string }[] } };
    expect(h.question.blocked.map((r) => [r.id, r.source])).toEqual([["d-theme", "dada"]]);
    const pageText = await (await owner.get(`/id/rules/questions/${h.question.id}`)).text();
    expect(pageText).toContain("Mettre à jour le thème du projet");
    expect(pageText).toContain("Vérifié par Dada Page");
    // The project lets everyone decide its own rules, but Dada Page's checks stay with the admins.
    expect((await member.post(`/id/rules/questions/${h.question.id}/allow`, {})).status).toBe(403);
    expect((await owner.post(`/id/rules/questions/${h.question.id}/allow`, { note: "Page de présentation client." })).status).toBe(302);
    const go = (await (await call("/id/api/rule-checks", { moment: "publish", project: projectId, title: "Découpage", checks, found, question_id: h.question.id })).json()) as Result & { out_of_rule: boolean };
    expect(go).toMatchObject({ result: "pass", out_of_rule: true });
  });
});
