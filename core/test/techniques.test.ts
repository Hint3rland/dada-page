import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import type { Media } from "../src/media.ts";
import type { MediaAccess } from "../src/media-access.ts";
import type { Mediatheque } from "../src/mediatheque.ts";
import { Techniques, adviceOn, readRecipe } from "../src/techniques.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * Techniques of a team. Camille owns it, Nora and Sam are members, Léa is a guest of one project.
 * « Vitrines » is open to the team, « Secret » is closed: only Nora is in it (and Camille, who owns the team).
 */
const PORT = 4955;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
type Json = Record<string, any>;

const RECIPE = {
  title: "Du rendu 3D à la vraie photo",
  summary: "Donner à une image 3D l'aspect d'une photo, sans toucher au cadrage.",
  result: "image",
  starts_from: "3D",
  gives: ["Un rendu 3D bien cadré"],
  choices: [
    { name: "La matière", examples: ["verre", "métal", "bois"] },
    { name: "La lumière", examples: ["fin de journée"] },
  ],
  steps: ["Rendre l'objet avec le cadrage final.", "Ne changer que la matière et la lumière."],
  watch: ["Une erreur dans la 3D se retrouve dans la photo."],
  stack: { software: { need: "Un logiciel 3D", tested_with: "Blender 5.2.1, gratuit" }, ai: { tested_with: "Un modèle d'images" }, machine: { need: "Un ordinateur normal suffit" }, cost: { tested_with: "9 crédits par image" } },
  tools: ["Blender"],
  ordinary_computer: true,
  untried: "un visage",
  prompt: "Turn this render into a photograph. Material: [la matière]. Light: [La lumière].",
};

describe("a recipe an agent sends", () => {
  it("is read strictly, and says what would make it easier to use again", () => {
    expect(() => readRecipe({ title: "x" })).toThrow("summary is missing");
    expect(() => readRecipe({ ...RECIPE, result: "danse" })).toThrow("result must be one of");
    const whole = readRecipe(RECIPE);
    expect(adviceOn(whole, ["Vitrines"], true)).toEqual([expect.stringContaining("Not noted: the agent")]);
    const poor = readRecipe({ title: "Les vitrines en photo", summary: "Pour Vitrines.", result: "image", choices: [{ name: "Le lieu" }], prompt: "A photo." });
    const advice = adviceOn(poor, ["Vitrines", "Or"], false).join("\n");
    expect(advice).toContain('still names "Vitrines"');
    expect(advice).toContain("[Le lieu]");
    expect(advice).toContain("There is no step");
    expect(advice).toContain("There is no picture");
    // Part of another word is not the project's name.
    expect(adviceOn(whole, ["Rend"], true).join()).not.toContain("still names");
  });

  it("keeps what is not sent when it changes, line by line for the stack", () => {
    const before = readRecipe(RECIPE);
    const after = readRecipe({ untried: null, stack: { cost: "12 crédits" } }, before);
    expect(after.title).toBe(before.title);
    expect(after.untried).toBeNull();
    expect(after.stack.software).toEqual(before.stack.software);
    expect(after.stack.cost?.tested_with).toBe("12 crédits");
  });
});

describe("the team's techniques", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const team = store.createWorkspace("Studio Nord", "selfhost");
  const people = Object.fromEntries((["Camille", "Nora", "Sam", "Léa"] as const).map((n) => [n, store.createUser(`${n.toLowerCase().replace("é", "e")}@studio.test`, n)]));
  const owner = { userId: people.Camille!.id, workspaceId: team.id, role: "owner" as const };
  const browsers: Record<string, Browser> = {};
  let server: Server;
  let noraAgent = "";
  let windows = "";
  let secret = "";
  let id = "";

  const call = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "x-dada-internal-secret": "s3cret", "x-dada-user": people[who]!.email, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: (await r.json()) as Json };
  };
  const byAgent = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${noraAgent}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as Json };
  };
  const upload = async (who: string, name: string) => (await call(who, "/id/api/media/files", { name, data_base64: PNG })).body as { id: string; url: string };
  const view = async (who: string, path: string) => {
    const r = await browsers[who]!.get(path);
    return { status: r.status, html: await r.text() };
  };

  beforeAll(async () => {
    store.addMember(team.id, people.Camille!.id, "owner");
    store.addMember(team.id, people.Nora!.id, "member");
    store.addMember(team.id, people.Sam!.id, "member");
    store.addMember(team.id, people["Léa"]!.id, "guest");
    windows = lib.createFolder(owner, { name: "Vitrines" }).id;
    secret = lib.createFolder(owner, { name: "Secret" }).id;
    lib.access.setOpen(secret, false);
    lib.access.setMember(secret, people.Nora!.id, "editor", people.Camille!.id);
    lib.access.setMember(windows, people["Léa"]!.id, "client", people.Camille!.id);
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: RESOURCE });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));
    for (const [name, u] of Object.entries(people)) {
      browsers[name] = new Browser(() => base);
      await signInWithCode(browsers[name]!, mailer, u.email);
    }
    noraAgent = await connectAgent(base, browsers.Nora!, RESOURCE, "Aide de Nora");
  });
  afterAll(() => void server?.close());

  it("shows an empty gallery that says how to begin", async () => {
    const { status, html } = await view("Camille", "/id/techniques");
    expect(status).toBe(200);
    expect(html).toContain("Aucun skill pour l'instant");
    expect(html).toContain("Copier cette phrase");
  });

  it("an agent saves one, at the root of the team, with who and with what", async () => {
    const pic = await upload("Nora", "rendu.png");
    const r = await byAgent("/id/api/techniques", { ...RECIPE, picture: pic.url, project_id: windows });
    expect(r.status).toBe(201);
    const t = r.body.technique;
    id = t.id;
    expect(t).toMatchObject({ title: RECIPE.title, version: 1, uses: 0, rating: null, born_in: { id: windows, name: "Vitrines" }, created_by: { name: "Nora" }, can_change: true });
    expect(t.created_agent).toContain("Aide de Nora");
    expect(t.stack.agent.tested_with).toContain("Aide de Nora");
    expect(r.body.advice).toEqual([]);
    // Its picture is its own copy: the first file can go.
    expect(t.picture.url).not.toContain(pic.id);
    expect((await fetch(`${base}${t.picture.url}`)).status).toBe(200);
  });

  it("the whole team sees it, a guest does not", async () => {
    expect((await call("Sam", "/id/api/techniques")).body.techniques.map((t: Json) => t.id)).toEqual([id]);
    expect((await call("Sam", "/id/api/techniques/count")).body).toEqual({ count: 1, team: true });
    expect((await call("Léa", "/id/api/techniques/count")).body).toEqual({ count: 0, team: false });
    expect((await call("Léa", "/id/api/techniques")).status).toBe(403);
    expect((await call("Léa", `/id/api/techniques/${id}`)).status).toBe(403);
    const { status, html } = await view("Léa", "/id/techniques");
    expect(status).toBe(403);
    expect(html).toContain("réservés à l&#39;équipe");
  });

  it("is found by any of its words, without accents", async () => {
    const found = async (q: string) => (await call("Sam", `/id/api/techniques?q=${encodeURIComponent(q)}`)).body.techniques.length;
    expect(await found("metal")).toBe(1);
    expect(await found("Blender lumière")).toBe(1);
    expect(await found("aquarelle")).toBe(0);
  });

  it("does not save the same one twice", async () => {
    const r = await byAgent("/id/api/techniques", { ...RECIPE, title: "du rendu 3d à la vraie photo" });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "exists", error: expect.stringContaining(id) });
  });

  it("asks before the team sees a picture from a closed project", async () => {
    const pic = await upload("Nora", "secret.png");
    const filed = await call("Nora", "/id/api/mediatheque/items", { file_id: pic.id, folder_id: secret });
    expect(filed.status).toBe(201);
    // Its light version is made on the side.
    await expect.poll(async () => (await call("Nora", `/id/api/mediatheque/items/${filed.body.id}`)).body.preview_state, { timeout: 8000 }).not.toMatch(/pending|working/);
    const other = { ...RECIPE, title: "Une autre", picture: pic.id };
    const no = await byAgent("/id/api/techniques", other);
    expect(no.status).toBe(409);
    expect(no.body.code).toBe("closed_picture");
    // Someone who is not in the project cannot use its picture at all, even with the flag.
    expect((await call("Sam", "/id/api/techniques", { ...other, share_picture: true })).status).toBe(404);
    const yes = await byAgent("/id/api/techniques", { ...other, share_picture: true, project_id: secret });
    expect(yes.status).toBe(201);
    // The name of the closed project stays with its people.
    const asSam = (await call("Sam", `/id/api/techniques/${yes.body.technique.id}`)).body.technique;
    expect(asSam.born_in).toBeNull();
    expect(asSam.picture).not.toBeNull();
    expect(asSam.can_change).toBe(false);
    expect((await byAgent(`/id/api/techniques/${yes.body.technique.id}`, undefined, "DELETE")).status).toBe(200);
  });

  it("only its author and the team's leads change it, and the version before stays", async () => {
    const no = await call("Sam", `/id/api/techniques/${id}`, { summary: "x" }, "PATCH");
    expect(no.status).toBe(403);
    expect(no.body.error).toContain("Nora");
    const yes = await call("Camille", `/id/api/techniques/${id}`, { steps: [...RECIPE.steps, "Corriger un seul détail à la fois."], change: "Une étape de plus" }, "PATCH");
    expect(yes.body.technique).toMatchObject({ version: 2, title: RECIPE.title, prompt: RECIPE.prompt });
    expect(yes.body.technique.versions.map((v: Json) => [v.version, v.by, v.change])).toEqual([[2, "Camille", "Une étape de plus"], [1, "Nora", null]]);
    expect((await call("Sam", `/id/api/techniques/${id}?version=1`)).body.technique.steps).toHaveLength(2);
    // The same content again is not a new version.
    expect((await call("Camille", `/id/api/techniques/${id}`, { title: RECIPE.title }, "PATCH")).body.technique.version).toBe(2);
  });

  it("counts a use once, whether it is copied, taken by the agent, or both", async () => {
    await browsers.Nora!.get("/id/techniques");
    const click = await fetch(`${base}/id/api/techniques/${id}/use`, { method: "POST", headers: { cookie: browsers.Nora!.cookie, origin: base, "content-type": "application/json" }, body: "{}" });
    expect(click.status).toBe(200);
    expect((await byAgent(`/id/api/techniques/${id}/use`, { project_id: windows })).body.technique.uses).toBe(1);
    // Another project is another use.
    expect((await byAgent(`/id/api/techniques/${id}/use`, { project_id: secret })).body.technique.uses).toBe(2);
    expect((await call("Sam", `/id/api/techniques/${id}/use`, { project_id: secret })).status).toBe(404);
    expect((await call("Sam", `/id/api/techniques/${id}/use`, {})).body.technique.uses).toBe(3);
  });

  it("keeps stars and tries, and hides what was tried in a closed project", async () => {
    expect((await byAgent(`/id/api/techniques/${id}/rate`, { stars: 6 })).status).toBe(400);
    await byAgent(`/id/api/techniques/${id}/rate`, { stars: 5, subject: "Le mug", project_id: windows });
    await byAgent(`/id/api/techniques/${id}/rate`, { subject: "La montre", words: "Très net", project_id: secret });
    const r = await call("Sam", `/id/api/techniques/${id}/rate`, { stars: 2 });
    // Nora's last stars and Sam's: one voice each.
    expect(r.body.technique.rating).toEqual({ average: 3.5, count: 2 });
    expect(r.body.technique.uses).toBe(3);
    expect(r.body.technique.mine).toEqual({ used: true, stars: 2 });
    expect(r.body.technique.tried_on.map((x: Json) => [x.subject, x.project.name])).toEqual([["Le mug", "Vitrines"]]);
    expect(r.body.technique.tried_elsewhere).toBe(1);
    expect(JSON.stringify(r.body)).not.toContain("La montre");
    expect((await call("Camille", `/id/api/techniques/${id}`)).body.technique.tried_on).toHaveLength(2);
    // Another subject in the same project is another try.
    const more = await byAgent(`/id/api/techniques/${id}/rate`, { subject: "Le vase", project_id: windows });
    expect(more.body.technique.uses).toBe(4);
  });

  it("shows the picture of a try only to those who may see it, whatever project the agent gave", async () => {
    const t = (await byAgent("/id/api/techniques", { ...RECIPE, title: "Un essai discret" })).body.technique.id as string;
    const pic = await upload("Nora", "montre-secrete.png");
    const filed = await call("Nora", "/id/api/mediatheque/items", { file_id: pic.id, folder_id: secret });
    await expect.poll(async () => (await call("Nora", `/id/api/mediatheque/items/${filed.body.id}`)).body.preview_state, { timeout: 8000 }).not.toMatch(/pending|working/);
    await byAgent(`/id/api/techniques/${t}/rate`, { subject: "La montre", picture: pic.id });
    await byAgent(`/id/api/techniques/${t}/rate`, { subject: "La bague", picture: filed.body.id, project_id: windows });
    const seen = async (who: string) => (await call(who, `/id/api/techniques/${t}`)).body.technique.tried_on.map((x: Json) => [x.subject, x.picture !== null]).sort();
    expect(await seen("Sam")).toEqual([["La bague", false], ["La montre", false]]);
    expect(await seen("Nora")).toEqual([["La bague", true], ["La montre", true]]);
    expect((await view("Sam", `/id/techniques/${t}`)).html).not.toContain("montre-secrete");
    // A picture of a project open to the team shows to all.
    const open = await upload("Nora", "vitrine.png");
    await call("Nora", "/id/api/mediatheque/items", { file_id: open.id, folder_id: windows });
    await expect.poll(async () => (await byAgent(`/id/api/techniques/${t}/rate`, { subject: "Le vase", picture: open.id, project_id: windows })).status, { timeout: 8000 }).toBe(200);
    expect(await seen("Sam")).toContainEqual(["Le vase", true]);
    await byAgent(`/id/api/techniques/${t}`, undefined, "DELETE");
  });

  it("a refused change leaves nothing behind", async () => {
    const t = (await byAgent("/id/api/techniques", { ...RECIPE, title: "Un refus propre" })).body.technique.id as string;
    const pic = await upload("Nora", "nouvelle.png");
    const files = () => (store.db.prepare("SELECT COUNT(*) AS n FROM media_files").get() as { n: number }).n;
    const before = files();
    for (const wrong of [{ change: "x".repeat(301) }, { project_id: "fld_none" }]) expect((await byAgent(`/id/api/techniques/${t}`, { summary: "Autre.", picture: pic.id, ...wrong }, "PATCH")).status).toBeGreaterThanOrEqual(400);
    expect(files()).toBe(before);
    expect((await byAgent(`/id/api/techniques/${t}`)).body.technique).toMatchObject({ version: 1, summary: RECIPE.summary, picture: null });
    expect((await byAgent(`/id/api/techniques/${t}`, { summary: "Autre." }, "PATCH")).body.technique).toMatchObject({ version: 2, versions: [{ version: 2 }, { version: 1 }] });
    await byAgent(`/id/api/techniques/${t}`, undefined, "DELETE");
  });

  it("keeps what someone else changed while a picture is copied", async () => {
    const media = { get: (_: unknown, f: string) => ({ id: f, name: "x.png", mime: "image/png", state: "complete" }), duplicate: () => ({ id: "med_copy" }), remove: () => {} };
    const alone = new Techniques(store.db, lib, media as unknown as Media, { byFile: () => null } as unknown as Mediatheque, { openToTeam: () => true } as unknown as MediaAccess);
    const { technique } = await alone.create(owner, { agent: null }, { ...RECIPE, title: "À deux" });
    const picture = alone.change(owner, { agent: null }, technique.id, { picture: `med_${"a".repeat(32)}` });
    await alone.change(owner, { agent: null }, technique.id, { summary: "Le nouveau but." });
    await picture;
    expect(alone.get(owner, technique.id)).toMatchObject({ version: 2, summary: "Le nouveau but." });
    alone.remove(owner, technique.id);
  });

  it("draws the gallery and the page, with the text to paste in any agent", async () => {
    const list = await view("Sam", "/id/techniques");
    expect(list.html).toContain("Utilisé 4 fois");
    expect(list.html).toContain('data-tools="blender"');
    expect(list.html).toContain("Mon ordinateur suffit");
    const { status, html } = await view("Sam", `/id/techniques/${id}?embed=1`);
    expect(status).toBe(200);
    expect(html).toContain('<link rel="up" href="/id/techniques">');
    expect(html).toContain("<mark>la matière</mark>");
    expect(html).toContain("Testé avec Blender 5.2.1, gratuit.");
    expect(html).toContain("Et un essai dans un projet que tu ne vois pas.");
    expect(html).toContain("Suis ce skill avec moi : Du rendu 3D à la vraie photo");
    expect(html).toContain("- La matière : {{0}}");
    expect(html).not.toContain("Secret");
    expect(html).not.toContain("Retirer ce skill");
    expect((await view("Sam", "/id/techniques/tec_none")).status).toBe(404);
    // What the page says after a click is in the person's language too.
    const english = await (await fetch(`${base}/id/techniques/${id}`, { headers: { cookie: `${browsers.Sam!.cookie}; dada-lang=en` } })).text();
    expect(english).toContain('data-done="Copied');
    expect(english).not.toContain("Copié");
    // A link an agent gave opens inside the app.
    const link = await fetch(`${base}/id/techniques/${id}`, { redirect: "manual", headers: { cookie: browsers.Sam!.cookie, "sec-fetch-dest": "document" } });
    expect(link.headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent(`/id/techniques/${id}`)}`);
  });

  it("says what nobody noted, and never lets a text become code", async () => {
    const r = await call("Sam", "/id/api/techniques", { title: "<b>Gras</b>", summary: "Un <script>essai</script>.", result: "text", prompt: "Écris [le ton] <img>", choices: [{ name: "Le ton", examples: ['"><i>'] }] });
    const { html } = await view("Sam", `/id/techniques/${r.body.technique.id}`);
    expect(html).toContain("N'a pas été noté");
    expect(html).not.toContain("<b>Gras</b>");
    expect(html).not.toContain("<script>essai");
    expect(html).not.toContain("<img>");
    await call("Sam", `/id/api/techniques/${r.body.technique.id}`, undefined, "DELETE");
  });

  it("is taken out by its author, and comes back", async () => {
    expect((await call("Sam", `/id/api/techniques/${id}`, undefined, "DELETE")).status).toBe(403);
    expect((await call("Nora", `/id/api/techniques/${id}`, undefined, "DELETE")).body.removed).toEqual({ id, title: RECIPE.title });
    expect((await call("Nora", "/id/api/techniques")).body.techniques).toEqual([]);
    expect((await view("Nora", `/id/techniques?removed=${id}`)).html).toContain("est retiré");
    expect((await view("Sam", `/id/techniques?removed=${id}`)).html).not.toContain("est retiré");
    expect((await call("Sam", `/id/api/techniques/${id}/restore`, {})).status).toBe(404);
    expect((await call("Léa", `/id/api/techniques/${id}/restore`, {})).status).toBe(403);
    expect((await call("Nora", `/id/api/techniques/${id}/restore`, {})).body.technique.uses).toBe(4);
  });
});
