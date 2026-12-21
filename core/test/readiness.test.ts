import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { assessReadiness, readinessForAgent, skillIsFilled, type ReadinessFacts } from "../src/readiness.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const NOW = new Date("2026-12-21T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

/** A film project like many: a good skill, scenes in folders, a board that waits for people. */
function filmProject(): ReadinessFacts {
  return {
    project: { id: "fld_film", name: "Aube" },
    skill: { content: "---\nname: aube\ndescription: Règles du projet Aube.\n---\n\n# Aube\n\n## Couleurs\n- Noir et ocre.\n" },
    folders: [
      { id: "fld_sb", name: "Storyboard V4", parent_id: "fld_film" },
      { id: "fld_s1", name: "Scène 1", parent_id: "fld_film" },
      { id: "fld_s2", name: "Scène 2", parent_id: "fld_film" },
      { id: "fld_src", name: "Références", parent_id: "fld_film" },
      { id: "fld_trials", name: "Horlogerie", parent_id: "fld_film" },
    ],
    items: [
      { id: "itm_sb1", title: "Planches", folder_id: "fld_sb", kind: "page" },
      { id: "itm_sb2", title: "Notes", folder_id: "fld_sb", kind: "write" },
      { id: "itm_e1", title: "Essai", folder_id: "fld_s1", kind: "page" },
      { id: "itm_f1", title: "Fiche", folder_id: "fld_s1", kind: "write" },
      { id: "itm_c1", title: "Carnet", folder_id: "fld_s1", kind: "sheet" },
      { id: "itm_e2", title: "Essai", folder_id: "fld_s2", kind: "page" },
      { id: "itm_f2", title: "Fiche", folder_id: "fld_s2", kind: "write" },
      // A pile of trials of one kind is a collection, not a set.
      ...Array.from({ length: 21 }, (_, n) => ({ id: `itm_h${n}`, title: `Essai ${n + 1}`, folder_id: "fld_trials", kind: "page" })),
    ],
    sets: [{ folder_id: "fld_sb", item_ids: ["itm_sb1", "itm_sb2"] }],
    theme: null,
    places: null,
    tasks: [
      { id: "tsk_1", title: "Scène 1", status: "todo", assignee: null, holder: null, updated_at: daysAgo(2), waits_for: [{ id: "tsk_2", title: "Repérages" }] },
      { id: "tsk_2", title: "Repérages", status: "doing", assignee: "usr_sam", holder: "usr_sam", updated_at: daysAgo(1), waits_for: [] },
      { id: "tsk_3", title: "Essai scène 2", status: "review", assignee: "agt_x", holder: "agt_x", updated_at: daysAgo(3), waits_for: [] },
      { id: "tsk_4", title: "Essai scène 3", status: "review", assignee: "agt_x", holder: "agt_x", updated_at: daysAgo(0.2), waits_for: [] },
    ],
    proposals: [{ id: "prp_1", title: "Skill · Aube", kind: "skill", created_at: daysAgo(2) }],
  };
}

describe("prêt pour l'équipe", () => {
  it("finds what another person would miss", () => {
    const r = assessReadiness(filmProject(), NOW);
    const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
    expect(r.ready).toBe(false);
    expect(by.skill!.state).toBe("ok");
    expect(by.sources).toMatchObject({ state: "ok", detail: "Les sources sont dans « Références »." });
    expect(by.theme!.state).toBe("warn");
    // The storyboard is a set; each scene holds pages with no tabs between them.
    expect(by.tabs!.state).toBe("todo");
    expect(by.tabs!.things.map((t) => t.title)).toEqual(["Scène 1", "Scène 2"]);
    expect(by.owners!.things.map((t) => t.title)).toEqual(["Scène 1"]);
    expect(by.blocked!.detail).toBe("1 tâche attend, à cause d'une seule : « Repérages ».");
    expect(by.blocked!.things[0]).toMatchObject({ title: "Repérages", note: "débloque 1 tâche", link: "/id/tasks/tsk_2" });
    expect(by.theme!.action).toMatchObject({ label: "Choisir un thème" });
    expect(by.review!.detail).toBe("2 tâches sont finies et attendent ton accord, la plus ancienne depuis 3 jours.");
    expect(by.proposals!.things[0]).toMatchObject({ title: "Skill · Aube", note: "depuis 2 jours", link: "/id/proposals/prp_1" });
    expect(r.summary).toBe("Prêt pour l'équipe : 2 sur 8.");
  });

  it("finds the one task that holds a whole chain", () => {
    const f = filmProject();
    const t = (id: string, title: string, waits: string[] = []) => ({ id, title, status: "todo" as const, assignee: "usr_sam", holder: null, updated_at: daysAgo(1), waits_for: waits.map((w) => ({ id: w, title: w })) });
    f.tasks = [t("valid", "valid"), t("cut", "cut", ["valid"]), t("voice", "voice", ["valid"]), t("s1", "s1", ["cut"]), t("s3", "s3", ["cut"]), t("mix", "mix", ["voice"]), t("edit", "edit", ["s1", "s3", "mix"])];
    const blocked = assessReadiness(f, NOW).checks.find((c) => c.id === "blocked")!;
    expect(blocked.detail).toBe("6 tâches attendent, à cause d'une seule : « valid ».");
    expect(blocked.things).toEqual([{ title: "valid", link: "/id/tasks/valid", note: "débloque 6 tâches" }]);
  });

  it("tells the agent what it can fix itself first", () => {
    const text = readinessForAgent(assessReadiness(filmProject(), NOW), "https://dada.test/id/projects/fld_film/readiness");
    expect(text).toContain("2 of 8 checks pass");
    expect(text.indexOf("make_set")).toBeLessThan(text.indexOf("needs a person"));
    expect(text).toContain('"Scène 1" [task_id tsk_1]');
  });

  it("is ready when everything is in order", () => {
    const f = filmProject();
    f.theme = { name: "Aube nuit", folder_id: "fld_film" };
    f.sets.push({ folder_id: "fld_s1", item_ids: ["itm_e1", "itm_f1", "itm_c1"] }, { folder_id: "fld_s2", item_ids: ["itm_e2", "itm_f2"] });
    f.tasks = f.tasks.filter((t) => t.status === "doing");
    f.proposals = [];
    const r = assessReadiness(f, NOW);
    expect(r).toMatchObject({ ready: true, ok: 8, summary: "Prêt pour l'équipe." });
    expect(readinessForAgent(r, "")).toContain("is ready to hand over");
  });

  it("knows an empty starter skill from a written one", () => {
    expect(skillIsFilled("---\nname: x\n---\n\n# X\n\n## Couleurs\n-\n\n## Ton de voix\n-\n")).toBe(false);
    expect(skillIsFilled("---\nname: x\n---\n\n# X\n\n## Couleurs\n- Bleu nuit\n")).toBe(true);
    const f = filmProject();
    f.skill = null;
    f.tasks = [];
    const r = assessReadiness(f, NOW);
    expect(r.checks.find((c) => c.id === "skill")!.state).toBe("todo");
    expect(r.checks.find((c) => c.id === "owners")!.detail).toContain("vide");
  });
});

const PORT = 4961;
describe("prêt pour l'équipe, in the app and for agents", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  let close: () => void;
  let token = "";
  let projectId = "";
  const call = (path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const camille = store.createUser("camille@studio.test", "Camille");
    store.addMember(ws.id, camille.id, "owner");
    const lib = new Library(store.db);
    const viewer = { userId: camille.id, workspaceId: ws.id, role: "owner" as const };
    const scene = lib.ensurePath(viewer, "Aube/Scène 1");
    projectId = lib.pathOf(scene.id)[0]!.id;
    lib.upsertItem(viewer, { kind: "page", ref: "art_essai", title: "Essai", folderId: scene.id });
    lib.upsertItem(viewer, { kind: "write", ref: "doc_fiche", title: "Fiche", folderId: scene.id });
    await signInWithCode(owner, mailer, "camille@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
  });
  afterAll(() => close());

  it("gives agents the check, with what they can fix", async () => {
    await call(`/id/api/projects/${projectId}/tasks`, { title: "Monter la scène 1" });
    const r = (await (await call(`/id/api/projects/${projectId}/readiness`)).json()) as { ready: boolean; checks: { id: string; state: string }[]; for_agent: string; link: string };
    expect(r.ready).toBe(false);
    expect(r.checks.find((c) => c.id === "tabs")!.state).toBe("todo");
    expect(r.checks.find((c) => c.id === "owners")!.state).toBe("todo");
    expect(r.for_agent).toContain('"Scène 1"');
    expect(r.link).toBe(`${base}/id/projects/${projectId}/readiness`);
  });

  it("shows people the same list in Réglages du projet, and its score on the board", async () => {
    const pageHtml = await (await owner.get(`/id/projects/${projectId}/readiness?embed=1`)).text();
    expect(pageHtml).toContain("Pages reliées en onglets");
    expect(pageHtml).toContain("Copier la demande");
    expect(pageHtml).toContain(">Pour l&#39;équipe<");
    const board = await (await owner.get(`/id/projects/${projectId}?embed=1`)).text();
    expect(board).toMatch(/Prêt pour l&#39;équipe : \d sur 8/);
  });
});
