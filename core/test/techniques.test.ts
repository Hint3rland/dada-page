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
import { refuseSecrets } from "../src/technique-secrets.ts";
import { readStages, saidIn, remarksOn } from "../src/technique-stages.ts";
import { Techniques, adviceOn, readRecipe, type Recipe, type Stage } from "../src/techniques.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * Techniques of a team. Camille owns it, Nora and Sam are members, Léa is a guest of one project.
 * « Vitrines » is open to the team, « Secret » is closed: only Nora is in it (and Camille, who owns the team).
 */
const PORT = 4955;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** Another picture: what a technique already has is not copied again. */
const PNG_2 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM8EWXDwMDAxMDAwMDAAAARHgFi9cbRPQAAAABJRU5ErkJggg==";
const PNG_3 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMUiVrAwMDAxMDAwMDAAAAMRgESCxsD7wAAAABJRU5ErkJggg==";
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

/** One stage, as an agent sends it. */
const LIGHT = {
  title: "Poser la lumière",
  result: "Une image fixe de l'objet, éclairée.",
  why: "Une seule lampe donne une ombre nette, et l'œil croit à la photo.",
  how: [{ name: "Lampe", value: "40 W, à 30 cm, à gauche" }],
  trap: "Deux lampes : l'ombre se dédouble.",
  approval: "La personne, sur l'image fixe.",
};

describe("a recipe an agent sends", () => {
  it("is read strictly, and says what would make it easier to use again", () => {
    expect(() => readRecipe({ title: "x" })).toThrow("summary is missing");
    expect(() => readRecipe({ ...RECIPE, result: "danse" })).toThrow("result must be one of");
    const whole = readRecipe(RECIPE);
    expect(adviceOn(whole, ["Vitrines"], true)).toEqual([expect.stringContaining("a flat list of steps"), expect.stringContaining("Not noted: the agent, how long it takes")]);
    const poor = readRecipe({ title: "Les vitrines en photo", summary: "Pour Vitrines.", result: "image", choices: [{ name: "Le lieu" }], prompt: "A photo." });
    const advice = adviceOn(poor, ["Vitrines", "Or"], false).join("\n");
    expect(advice).toContain('still names "Vitrines"');
    expect(advice).toContain("[Le lieu]");
    expect(advice).toContain("There is no stage");
    expect(advice).toContain("There is no picture");
    // Part of another word is not the project's name.
    expect(adviceOn(whole, ["Rend"], true).join()).not.toContain("still names");
  });

  it("keeps what is not sent when it changes, line by line for the stack", () => {
    const before = readRecipe(RECIPE) as Recipe;
    const after = readRecipe({ untried: null, stack: { cost: "12 crédits" } }, before);
    expect(after.title).toBe(before.title);
    expect(after.untried).toBeNull();
    expect(after.stack.software).toEqual(before.stack.software);
    expect(after.stack.cost?.tested_with).toBe("12 crédits");
  });
});

describe("the stages an agent sends", () => {
  const about = { tools: ["Blender"], names: ["Vitrines"], visual: true };
  const read = (stages: unknown, before?: Stage[]) => readStages(stages, before) as Stage[];

  it("are refused in one go, with every question that has no answer", () => {
    const said = (stages: unknown) => {
      try {
        readStages(stages);
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    };
    const all = said([{ title: "Poser la lumière", result: "Une image fixe" }, { ...LIGHT, title: "Autre", trap: "" }]);
    expect(all).toContain("Nothing was saved");
    for (const q of ["why", "how", "trap", "approval"]) expect(all).toContain(`Stage 1 "Poser la lumière", ${q}:`);
    expect(all).toContain('Stage 2 "Autre", trap:');
    expect(all).not.toContain('Stage 2 "Autre", why:');
    // « Nobody noted it » is an answer, never for what it makes.
    expect(read([{ ...LIGHT, trap: "not noted", approval: "Pas noté." }])[0]).toMatchObject({ trap: null, approval: null });
    expect(said([{ ...LIGHT, result: "not noted" }])).toContain("result: what comes out?");
    expect(said([{ ...LIGHT, how: [{ name: "Lampe" }] }])).toContain("how.value is missing");
    expect(said(Array.from({ length: 13 }, (_, i) => ({ ...LIGHT, title: `Étape ${i}` })))).toContain("12 at most");
  });

  it("change one by one, keep their id, and are never lost in silence", () => {
    const [light, photo] = read([LIGHT, { ...LIGHT, title: "Passer en photo" }]) as [Stage, Stage];
    expect(light.id).toMatch(/^st_[a-f0-9]{10}$/);
    // Only what is sent changes; the other stage stays, in its place.
    const one = read([{ id: photo.id, trap: "Les bords bougent." }], [light, photo]);
    expect(one).toEqual([light, { ...photo, trap: "Les bords bougent." }]);
    // The same title is the same stage.
    expect(read([{ ...LIGHT, why: "Une autre raison, plus claire que la première." }], [light, photo])[0]!.id).toBe(light.id);
    // The whole list gives the order; a new one needs it.
    expect(read([{ id: photo.id }, { id: light.id }], [light, photo]).map((s) => s.id)).toEqual([photo.id, light.id]);
    expect(() => read([{ ...LIGHT, title: "Nouvelle" }], [light, photo])).toThrow("send the whole list");
    expect(read([{ id: light.id }, { ...LIGHT, title: "Nouvelle" }, { id: photo.id }], [light, photo]).map((s) => s.title)).toEqual([light.title, "Nouvelle", photo.title]);
    expect(read([{ id: light.id, remove: true }], [light, photo])).toEqual([photo]);
    expect(() => read([{ id: "st_0000000000" }], [light])).toThrow("There is no stage st_0000000000");
    expect(() => read([{ id: light.id }, { id: light.id }], [light])).toThrow("twice");
  });

  it("come back when they are vague, and only those just written", () => {
    const remarks = (stage: object, known: Stage[] = []) => remarksOn(read([stage], known), known, about).join("\n");
    expect(remarks(LIGHT)).toContain("There is one stage only");
    expect(remarks(LIGHT)).not.toContain("no number");
    expect(remarks({ ...LIGHT, how: [{ name: "Carte", value: "Une carte fine" }] })).toContain("there is no number");
    expect(remarks({ ...LIGHT, how: [{ name: "Lampe", value: "40 W" }, { name: "Carte", value: "Une carte fine" }] })).toContain('"Carte" says "fine", with no number');
    // A word with its number, and a word inside another one, are clear.
    expect(remarks({ ...LIGHT, how: [{ name: "Carte", value: "Fine : 0,2 mm" }, { name: "Fin", value: "Définir la finition" }] })).not.toContain('" says "');
    expect(remarks({ ...LIGHT, why: "C'est mieux." })).toContain("is not a reason yet");
    expect(remarks({ ...LIGHT, trap: "Oublier de relancer Blender." })).toContain("uses Blender, and nothing to start from");
    expect(remarks({ ...LIGHT, files: [{ name: "a.py", text: "import bpy\nbpy.open('/Users/someone/film.blend')" }] })).toContain('a.py, line 2: "/Users/someone/film.blend" exists on one computer only');
    expect(remarks({ ...LIGHT, files: [{ name: "a.py", text: "# Vitrines" }] })).toContain('still names "Vitrines"');
    expect(remarks(LIGHT)).toContain("No picture in stage 1");
    const known = read([{ ...LIGHT, why: "Court." }]);
    expect(remarksOn(read([{ id: known[0]!.id }], known), known, about)).toEqual([]);
  });

  it("never carry a key or a password", () => {
    const keys = ["KEY = 'sk-" + "a1B2".repeat(8) + "'", 'password = "' + "correcthorse" + '9"', "-----BEGIN " + "PRIVATE KEY-----"];
    const loose = ["API_KEY=9f8a7b6c5d4e3f2a", "mot de passe : supersecret123", "curl -H 'Authorization: Bearer " + "a1b2".repeat(6) + "'", "render --api-key 9f8a7b6c5d4e3f2a", "https://camille:supersecret@client.test/scene.zip",
      "Mot de passe : supersecret123.", "password: supersecret123...", "API_KEY=9f8a7b6c5d4e3f2a. Then render.", "render --api-key \"9f8a7b6c5d4e3f2a\"", "cli --token 'supersecret12345'", "TOKEN=hf_" + "a1B2".repeat(8), "AUTH_TOKEN=\"aB3+cD4/eF5gH6iJ7kL8==\"", "TOKEN=a1B2c3D4/e5F6+g7H8=", "TOKEN=\"a1b2c3d4e5f6g7h8i9j0.k1l2m3n4o5p6q7r8\"", "BOT_TOKEN=\"" + "123456789:" + "AAbCdEfG".repeat(4) + "abc\"", "robot: " + "123456789:" + "AAbCdEfG".repeat(4) + "abc", "cli --token supersecret123", "cli --auth-token=supersecret123", "token: 9f8a7b6c5d4e3f2a.", "token: a1b2c3d4e5f6g7h8i9j0.k1l2m3n4o5p6q7r8", "token: aB3c+D4e/F5gH6iJ7kL8mN9oP0qR1s==", 'token = "aB3cD-4eF_5gH6-iJ7kL_8mN9"', "token: 6F2C1D3E-1A2B-4C3D-9E8F-0123456789AB", "TOKEN=app1:1a2b3c4d5e6f7g8h", "--auth-token app1:1a2b3c4d5e6f7g8h", "ACCESS_TOKEN=123456.aB1cD2eF3gH4iJ5kL6mN7", "token: a1b2c3d4e5f6g.k_1l2m3n4o5p6q7r8", "token: aB3+cD4/eF5gH6iJ7kL8mN==", "--CF-TOKEN supersecret123", "cli --token=supersecret123", "cli --token=\"supersecret12345\"", "cli --auth-token='supersecret-abcdef'", "secret: https://example.test/api_key=9f8a7b6c5d4e3f2a", "{\"token\": \"9f8a7b6c5d4e3f2a\"}", "password: token: 9f8a7b6c5d4e3f2a", "API_KEY=v1.a1b2c3d4e5f6", "BOT_TOKEN=MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.a1B2c3D4e5F6g7H8", "k: SG." + "a1B2c3D4e5F6g7H8." + "k1L2".repeat(8),
      "FAL_KEY=6f2c1d3e-1a2b-4c3d-9e8f-0123456789ab:9f8a", "Clé d'API : 9f8a7b6c5d4e3f2a", "sk-ant-" + "api03-" + "a1B2-c3_D4".repeat(4)];
    const check = (stage: object) => () => refuseSecrets(saidIn(read([{ ...LIGHT, ...stage }])));
    for (const key of [...keys, ...loose]) {
      expect(check({ files: [{ name: "a.py", text: `import os\n${key}` }] }), key).toThrow("a.py, line 2, holds what looks like a key");
      // Wherever it is written.
      for (const field of ["title", "result", "why", "trap", "approval"]) expect(check({ [field]: key.slice(0, 60) }), `${field} ${key}`).toThrow("Stage 1 holds what looks like a key");
      expect(check({ prompt: key }), key).toThrow("The prompt of stage 1 holds");
      expect(check({ how: [{ name: "Commande", value: key }] }), key).toThrow("Stage 1, how holds");
      expect(check({ files: [{ name: "a.py", text: "x = 1", note: key }] }), key).toThrow("Stage 1 holds");
    }
    // The name of a setting says what its value is.
    expect(check({ how: [{ name: "API key", value: "9f8a7b6c5d4e3f2a" }] })).toThrow("Stage 1, how holds");
    for (const fine of ['key = os.environ["API_KEY"]\ntoken = ""\nsecret = "{your key here}"', "token = process.env.RENDER_TOKEN_2", "api_key = load_secret_v2024()", "API_KEY=$RENDER_KEY_2024", "max_tokens: 4096", "password: ask the person", "Key light: 40 W at 30 cm", "token: <your token 2024>",
      'shape_key = "mouth_open_01"', 'chroma_key = "green_screen"', 'primary_key = "workspace_id"', 'hot_key = "ctrl+shift+p"', 'file_key = "aBcD1234efGh5678IjKl90"', 'token: "color-primary-500"', "--design-token color-primary-500", "token: backgroundPrimary500", 'token = "assets/render01/beauty"', "token = getRenderToken2024()", 'token: "assets/3d/lighting"', 'token: "font/2xl/semibold"', "token: icon/24px/chevron", "--design-token grid/12col/desktop", "token = myService.getRender3DToken()", "api_key = config_v2_auth.render.v2Key", "api_key = process.env.RENDER_2D_3D_KEY", "secret = os.environ.APP_2FA_3D_KEY", "api_key = get2d3dRenderKey()", "token = render3dScene.get2dLayer()", 'token = "font-2xl-12px-semiBoldText"', "secret: https://example.test/page-2024", "private_key: ~/.ssh/id_ed25519", 'service_key = "./service-account-2.json"', "password: /run/secrets/db_password_1", "secret: \"administrator's password is in 1Password\"", "--design-token=color-primary-500", "password = config_v2_auth.password", "password = config_v2_auth.password2", "api_key = my_service_v2.getKey2()", "token = process.env.RENDER_3D_TOKEN_KEY", "component_key: 9f8a7b6c5d4e3f2a9f8a7b6c5d4e3f2a9f8a7b6c"]) {
      expect(check({ files: [{ name: "a.py", text: fine }], why: fine, how: [{ name: "Réglage", value: fine }] }), fine).not.toThrow();
    }
  });

  it("are read for keys in no time, whatever the file holds", () => {
    const long = ["-", "--a", "a-", "a1-", "a1", "sk-", "sk-a1-", "token=", "TOKEN=", "token=a", "token=a-", "token=a1-", "token=\"", "token ", "--token ", "secret=", "secret=a", "secret=a1 ", "secret='", "--secret a1 ", "api_key", "Bearer ", "Bearer a/", "://a:", "eyJ.", "-eyJ", "SG.a-", "token:a1.", "secret=a1aaaaaaaaaa.a.a1 ", "secret:", "password=a.b"].map((x) => ["a.txt", x.repeat(200_000 / x.length)] as const);
    for (const one of long) {
      const before = performance.now();
      refuseSecrets([one]);
      expect(performance.now() - before, one[1].slice(0, 12)).toBeLessThan(500);
    }
    const open = performance.now();
    refuseSecrets([["a.txt", `token="${"a".repeat(200_000)}`]]);
    expect(performance.now() - open).toBeLessThan(500);
    // The first one is told, whatever its kind.
    expect(() => refuseSecrets([["a.txt", `\nk = AKIA${"A1".repeat(8)}\n\npassword = "correcthorse9"`]])).toThrow("a.txt, line 2,");
    expect(() => refuseSecrets([["a.txt", `\npassword = "correcthorse9"\n\nk = AKIA${"A1".repeat(8)}`]])).toThrow("a.txt, line 2,");
    // A long key is still one.
    expect(() => refuseSecrets([["a.txt", `token=${"a1B2".repeat(100)}`]])).toThrow("holds what looks like a key");
  });

  it("give each file a name of its own, and take the same one in two stages", () => {
    const has = (name: string, file: string) => ({ file, name, note: null, bytes: 1 });
    const [one, two] = read([LIGHT, { ...LIGHT, title: "Passer en photo" }]) as [Stage, Stage];
    const known = [one, { ...two, files: [has("lumiere.py", `med_${"a".repeat(32)}`)] }];
    expect(read([{ id: one.id, files: [{ file: `med_${"a".repeat(32)}` }] }], known)[0]!.files).toMatchObject([{ name: "lumiere.py" }]);
    const twice = [{ ...LIGHT, files: [{ name: "a.py", text: "x = 1" }] }, { ...LIGHT, title: "Passer en photo", files: [{ name: "A.py", text: "x = 2" }] }];
    expect(() => read(twice)).toThrow('Two files are called "A.py"');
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
  const upload = async (who: string, name: string, data = PNG) => (await call(who, "/id/api/media/files", { name, data_base64: data })).body as { id: string; url: string };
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
    expect(r.body.advice).toEqual([expect.stringContaining("a flat list of steps"), expect.stringContaining("how long it takes")]);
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

  describe("written in stages", () => {
    const files = () => (store.db.prepare("SELECT COUNT(*) AS n FROM media_files").get() as { n: number }).n;
    const text = async (url: string) => {
      const r = await fetch(`${base}${url}`);
      return { type: r.headers.get("content-type"), policy: r.headers.get("content-security-policy"), body: await r.text() };
    };
    const { steps: _steps, watch: _watch, prompt: _prompt, ...rest } = RECIPE;
    const SCRIPT = "import bpy\nPOWER = 40\n";
    let t = "";
    let stages: Json[] = [];
    const staged = async (more: Json = {}) => {
      const [good, bad] = [await upload("Nora", "nette.png"), await upload("Nora", "double.png", PNG_2)];
      return {
        ...rest,
        title: "Éclairer un petit objet",
        time: "2 heures",
        stages: [
          { ...LIGHT, files: [{ name: "lumiere.py", text: SCRIPT, note: "Pose la lampe" }], accepted: { picture: good.url, caption: "Une seule ombre" }, refused: { picture: bad.id, caption: "Deux ombres" } },
          { ...LIGHT, title: "Passer en photo", prompt: "A photo of [La matière] {{0}}", accepted: { picture: good.id, label: "Après" } },
        ],
        ...more,
      };
    };

    it("is saved with its own pictures and files, or not at all", async () => {
      const input = await staged();
      const before = files();
      const thin = { ...input, stages: [{ ...input.stages[0], why: undefined }, { ...input.stages[1], how: [{ name: "Carte", value: "fine" }] }] };
      const no = await byAgent("/id/api/techniques", thin);
      expect([no.status, no.body.code]).toEqual([422, "incomplete"]);
      const vague = await byAgent("/id/api/techniques", { ...thin, stages: [input.stages[0], thin.stages[1]] });
      expect([vague.status, vague.body.code]).toEqual([422, "unclear"]);
      expect(vague.body.error).toContain('Stage 2 "Passer en photo", how: there is no number');
      expect(vague.body.error).toContain("checked: true");
      const key = await byAgent("/id/api/techniques", { ...input, checked: true, stages: [{ ...input.stages[0], files: [{ name: "a.py", text: `K = "AKIA${"A1".repeat(8)}"` }] }] });
      expect([key.status, key.body.code]).toEqual([422, "secret"]);
      // A file that does not exist, after others were copied: nothing stays behind.
      expect((await byAgent("/id/api/techniques", { ...input, stages: [input.stages[0], { ...input.stages[1], files: [{ file: `med_${"0".repeat(32)}` }] }] })).status).toBe(404);
      expect(files()).toBe(before);

      const r = await byAgent("/id/api/techniques", input);
      expect(r.status).toBe(201);
      expect(r.body.advice).toEqual([expect.stringContaining("There is no picture")]);
      t = r.body.technique.id;
      stages = r.body.technique.stages;
      expect(stages).toMatchObject([
        { title: LIGHT.title, why: LIGHT.why, how: LIGHT.how, files: [{ name: "lumiere.py", note: "Pose la lampe", text: true, bytes: SCRIPT.length }], accepted: { caption: "Une seule ombre", label: null }, refused: { caption: "Deux ombres" }, gaps: [] },
        { title: "Passer en photo", prompt: "A photo of [La matière] {{0}}", accepted: { label: "Après" }, refused: null },
      ]);
      // The same picture twice is one copy. The script opens as a text, never as something a browser runs.
      expect(files()).toBe(before + 3);
      expect(await text(stages[0]!.files[0].url)).toMatchObject({ type: "text/plain; charset=utf-8", policy: expect.stringContaining("sandbox"), body: SCRIPT });
      expect((await call("Sam", `/id/api/techniques/${t}/file?name=Lumiere.py`)).body.file).toMatchObject({ name: "lumiere.py", text: SCRIPT });
      expect((await call("Sam", `/id/api/techniques/${t}/file?name=autre.py`)).body.error).toContain("Its files: lumiere.py");
      expect((await call("Léa", `/id/api/techniques/${t}/file?name=lumiere.py`)).status).toBe(403);
      expect((await call("Sam", "/id/api/techniques?q=petit")).body.techniques).toMatchObject([{ id: t, stage_count: 2, file_count: 1, made_again: 0 }]);
    });

    it("changes one stage without losing the others, nor copying twice", async () => {
      const before = files();
      const [light, photo] = stages as [Json, Json];
      const key = await byAgent(`/id/api/techniques/${t}`, { prompt: `Use AKIA${"A1".repeat(8)}` }, "PATCH");
      expect([key.status, key.body.code]).toEqual([422, "secret"]);
      const one = await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: light.id, trap: "Un mur clair renvoie la lumière." }], change: "Le mur" }, "PATCH");
      expect(one.body.technique).toMatchObject({ version: 2, stages: [{ id: light.id, trap: "Un mur clair renvoie la lumière.", why: LIGHT.why, files: [{ name: "lumiere.py" }] }, { id: photo.id }] });
      // The same script, the same picture sent again: nothing new.
      const again = await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: light.id, files: [{ name: "lumiere.py", text: SCRIPT, note: "Pose la lampe" }], accepted: { picture: light.accepted.url, caption: "Une seule ombre" } }] }, "PATCH");
      expect(again.body.technique.version).toBe(2);
      expect(files()).toBe(before);
      const next = await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: light.id, files: [{ name: "lumiere.py", text: "POWER = 60\n" }] }], checked: true }, "PATCH");
      expect(next.body.technique.version).toBe(3);
      // The version before still has its own script.
      const old = (await call("Sam", `/id/api/techniques/${t}?version=2`)).body.technique.stages[0].files[0];
      expect((await text(old.url)).body).toBe(SCRIPT);
      // An agent that only knows the flat list does not break the stages.
      const flat = await byAgent(`/id/api/techniques/${t}`, { steps: ["Tout refaire."] }, "PATCH");
      expect([flat.status, flat.body.error]).toEqual([400, expect.stringContaining("written in stages")]);
      expect((await byAgent(`/id/api/techniques/${t}`, { untried: "le verre" }, "PATCH")).body.technique).toMatchObject({ version: 4, untried: "le verre", stages: [{ id: light.id }, { id: photo.id }] });
    });

    it("asks before the team gets a file or a picture of a closed project", async () => {
      const pic = await upload("Nora", "plan-secret.png", PNG_3);
      const filed = await call("Nora", "/id/api/mediatheque/items", { file_id: pic.id, folder_id: secret });
      await expect.poll(async () => (await call("Nora", `/id/api/mediatheque/items/${filed.body.id}`)).body.preview_state, { timeout: 8000 }).not.toMatch(/pending|working/);
      const send = (who: "agent" | "Camille", more: Json) => {
        const body = { stages: [{ id: stages[1]!.id, ...more.stage }], ...more.with };
        return who === "agent" ? byAgent(`/id/api/techniques/${t}`, body, "PATCH") : call(who, `/id/api/techniques/${t}`, body, "PATCH");
      };
      const before = files();
      expect((await send("agent", { stage: { files: [{ file: pic.id }] } })).body.code).toBe("closed_file");
      expect((await send("agent", { stage: { refused: { picture: pic.id } } })).body.code).toBe("closed_picture");
      // One yes is not the other.
      expect((await send("agent", { stage: { files: [{ file: pic.id }] }, with: { share_picture: true } })).body.code).toBe("closed_file");
      expect(files()).toBe(before);
      // Someone who is not in the project cannot take its file, whatever they say.
      expect((await call("Sam", "/id/api/techniques", { ...(await staged({ title: "Le plan" })), checked: true, share_files: true, stages: [{ ...LIGHT, files: [{ file: filed.body.id }] }] })).status).toBe(404);
      const yes = await send("agent", { stage: { files: [{ file: pic.id, name: "plan.png", note: "Le cadrage" }] }, with: { share_files: true, checked: true } });
      expect(yes.body.technique.stages[1].files).toMatchObject([{ name: "plan.png", note: "Le cadrage", text: false }]);
      const [mine] = yes.body.technique.stages[1].files;
      expect(mine.id).not.toBe(pic.id);
      // The name it had is not told, neither in its address nor when it is downloaded.
      expect(mine.url).toMatch(/\/plan\.png$/);
      const shown = await send("agent", { stage: { refused: { picture: pic.id } }, with: { share_picture: true, checked: true } });
      expect(shown.body.technique.stages[1].refused.url).toMatch(/\/picture\.\w+$/);
      expect(JSON.stringify(shown.body)).not.toContain("plan-secret");
      // Sent without a name, it takes its own: two files cannot end with the same one.
      const twin = await upload("Nora", "lumiere.py.png", PNG_3);
      const left = files();
      const renamed = (await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: stages[0]!.id, files: [{ name: "lumiere.py.png", text: "x = 1" }] }], checked: true }, "PATCH")).body.technique;
      expect(renamed.stages[0].files).toMatchObject([{ name: "lumiere.py.png" }]);
      const clash = await send("agent", { stage: { files: [{ file: twin.id }] }, with: { share_files: true, checked: true } });
      expect([clash.status, clash.body.error]).toEqual([400, expect.stringContaining("Two files are called")]);
      expect(files()).toBe(left + 1);
      await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: stages[0]!.id, files: [{ name: "lumiere.py", text: "POWER = 60\n" }] }, { id: stages[1]!.id, refused: null }], checked: true }, "PATCH");
    });

    it("takes the script another stage has, and refuses another one under the same name", async () => {
      const made = (await byAgent("/id/api/techniques", { ...(await staged({ title: "Le partage" })), stages: [{ ...LIGHT, files: [] }, { ...LIGHT, title: "Passer en photo", files: [{ name: "lumiere.py", text: SCRIPT }] }], checked: true })).body.technique;
      const first = (text: string) => byAgent(`/id/api/techniques/${made.id}`, { stages: [{ id: made.stages[0].id, files: [{ name: "Lumiere.py", text }] }], checked: true }, "PATCH");
      const before = files();
      const clash = await first("x = 2");
      expect([clash.status, clash.body.error]).toEqual([400, expect.stringContaining('Two files are called "lumiere.py"')]);
      expect(files()).toBe(before);
      // Its name is the one it has, whatever the capitals.
      const same = await first(SCRIPT);
      expect(same.body.technique.stages[0].files).toMatchObject([{ id: made.stages[1].files[0].id, name: "lumiere.py" }]);
      expect(files()).toBe(before);
      // The same when both stages send it at once.
      const both = ["rendu.py", "Rendu.py"].map((name, i) => ({ id: made.stages[i].id, files: [{ name, text: "x = 3" }] }));
      const two = (await byAgent(`/id/api/techniques/${made.id}`, { stages: both, checked: true }, "PATCH")).body.technique;
      expect(two.stages.map((s: Json) => s.files[0].name)).toEqual(["rendu.py", "rendu.py"]);
      expect(files()).toBe(before + 1);
      await byAgent(`/id/api/techniques/${made.id}`, undefined, "DELETE");
    });

    it("reads a long text that was sent before, to its end", async () => {
      const line = "00:01.000 --> 00:02.000\n";
      const key = "API_KEY=9f8a7b6c5d4e3f2a\n";
      const send = async (name: string, body: string) => {
        const { id: file } = await upload("Nora", name, Buffer.from(body).toString("base64"));
        return { file, r: await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: stages[1]!.id, files: [{ file }] }], share_files: true, checked: true }, "PATCH") };
      };
      const before = (await call("Nora", `/id/api/techniques/${t}`)).body.technique.version;
      // In the last lines, and where one piece ends and the next begins.
      for (const above of [30_000, Math.floor((256 * 1024 - 7) / line.length)]) {
        const { r } = await send("voix.vtt", `WEBVTT\n${line.repeat(above)}${key}`);
        expect([r.status, r.body.code]).toEqual([422, "secret"]);
        expect(r.body.error).toContain(`voix.vtt, line ${above + 2}, holds`);
      }
      expect((await send("voix.srt", `1\n${key}`)).r.body.code).toBe("secret");
      expect((await send("plan.svg", `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${key} --></svg>`)).r.body.code).toBe("secret");
      expect((await call("Nora", `/id/api/techniques/${t}`)).body.technique.version).toBe(before);
    });

    it("keeps what was missing on its stage, until a version answers it", async () => {
      const rate = (who: string, body: Json) => call(who, `/id/api/techniques/${t}/rate`, body);
      const r = await rate("Sam", { subject: "Une tasse", stuck: [{ stage: 1, missing: "La taille de la lampe" }, { stage: "passer en photo", missing: "Le format de l'image" }] });
      expect(r.body.technique).toMatchObject({ made_again: 1, stages: [{ gaps: [{ missing: "La taille de la lampe", by: "Sam", solved: null }] }, { gaps: [{ missing: "Le format de l'image" }] }] });
      // Said twice, kept once.
      await rate("Sam", { stuck: [{ stage: stages[0]!.id, missing: "la taille de la lampe" }] });
      expect((await call("Nora", `/id/api/techniques/${t}`)).body.technique.stages[0].gaps).toHaveLength(1);
      const key = "API_KEY=9f8a7b6c5d4e3f2a";
      for (const body of [{ stuck: [{ stage: 1, missing: key }] }, { words: key }, { subject: key }]) expect((await rate("Sam", body)).body.code).toBe("secret");
      expect((await rate("Sam", { stuck: [{ stage: 7, missing: "x" }] })).body.error).toContain('1. "Poser la lumière"');
      expect((await rate("Sam", { stuck: [{ stage: 1, missing: "La lampe de Vitrines" }] })).status).toBe(422);
      expect((await rate("Léa", { stuck: [{ stage: 1, missing: "x" }] })).status).toBe(403);

      const gap = r.body.technique.stages[0].gaps[0].id;
      expect((await call("Sam", `/id/api/techniques/${t}`, { solved: [gap] }, "PATCH")).status).toBe(403);
      expect((await byAgent(`/id/api/techniques/${t}`, { solved: ["gap_none"] }, "PATCH")).status).toBe(400);
      const light = (await call("Nora", `/id/api/techniques/${t}`)).body.technique.stages[0];
      const fixed = await byAgent(`/id/api/techniques/${t}`, { stages: [{ id: light.id, how: [...light.how, { name: "Taille", value: "5 cm" }] }], solved: [gap] }, "PATCH");
      const { version } = fixed.body.technique;
      expect(fixed.body.technique.stages[0].gaps).toMatchObject([{ solved: { version } }]);
      // Missing again after that, even said twice in one go: it is open again, once.
      const gapsOf = async () => (await call("Nora", `/id/api/techniques/${t}`)).body.technique.stages[0].gaps;
      await rate("Sam", { stuck: [{ stage: 1, missing: "La taille de la lampe" }, { stage: 1, missing: "la taille de la lampe" }] });
      expect(await gapsOf()).toMatchObject([{ solved: { version } }, { solved: null }]);
      await byAgent(`/id/api/techniques/${t}`, { solved: [(await gapsOf())[1].id], untried: "le verre fin" }, "PATCH");
      // What belongs to no stage is given to the next agent too.
      await rate("Sam", { stuck: [{ missing: "Le temps de rendu" }] });

      const { html } = await view("Nora", `/id/techniques/${t}`);
      expect(html).toContain("L'agent de Sam a bloqué ici : La taille de la lampe. Corrigé le ");
      expect(html).toContain("L'agent de Sam a bloqué ici : Le format de l&#39;image. Pas encore corrigé.");
      expect(html).toContain("1 manque signalé");
    });

    it("shows each stage, and gives the whole of it to an agent that is not connected", async () => {
      const { html } = await view("Sam", `/id/techniques/${t}?embed=1`);
      for (const said of ["1. Poser la lumière", "Pourquoi", "Le piège", "Qui dit oui", "40 W, à 30 cm, à gauche", "Refusé", "Accepté", "Après", "lumiere.py", "<mark>La matière</mark>", "2 heures", "9 crédits par image", "Refait une fois."]) expect(html).toContain(said);
      const given = /<textarea hidden class="tq-text"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)![1]!;
      expect(given).toContain("Le piège : Un mur clair renvoie la lumière.");
      expect(given).toMatch(new RegExp(`- lumiere.py : ${base}/id/media/med_[a-f0-9]{32}/lumiere.py`));
      expect(given).toContain("Il manquait à un autre agent : Le format de l&#39;image");
      expect(given).toContain("Il manquait à un autre agent : Le temps de rendu");
      expect(html).toContain("Il reçoit les 2 étapes");
      const list = (await view("Sam", "/id/techniques")).html;
      expect(list).toContain("2 étapes, 2 fichiers. Refait une fois.");
      // A first technique turned into stages: its flat list goes, and the agent is told where it stays.
      const old = (await byAgent("/id/api/techniques", { ...RECIPE, title: "Une ancienne" })).body.technique.id as string;
      const turned = await byAgent(`/id/api/techniques/${old}`, { stages: [LIGHT], checked: true }, "PATCH");
      expect(turned.body.technique).toMatchObject({ version: 2, steps: [], watch: [], stages: [{ title: LIGHT.title }] });
      expect(turned.body.advice[0]).toContain("Version 1 keeps it");
      expect((await view("Sam", `/id/techniques/${old}`)).html).toContain("Il reçoit l'étape");
      // A prompt for the whole next to those of the stages: the agent is asked about it, and may take it out.
      const twice = (await byAgent("/id/api/techniques", { ...RECIPE, title: "Deux consignes" })).body.technique.id as string;
      const both = await byAgent(`/id/api/techniques/${twice}`, { stages: [{ ...LIGHT, prompt: "Une photo de [la matière]." }], checked: true }, "PATCH");
      expect(both.body.advice.join()).toContain("prompt: null");
      expect((await byAgent(`/id/api/techniques/${twice}`, { prompt: null }, "PATCH")).body.technique.prompt).toBeNull();
      // No text of a stage becomes code.
      const bad = "<img src=x onerror=1>";
      const risky = await byAgent(`/id/api/techniques/${twice}`, { time: bad, stages: [{ ...LIGHT, title: bad, result: bad, why: bad, trap: bad, approval: bad, how: [{ name: bad, value: bad }], files: [{ name: "a.py", text: "x = 1", note: bad }], accepted: { picture: `med_${/med_([a-f0-9]{32})/.exec(stages[0]!.accepted.url)![1]}`, caption: bad, label: "<i>Après</i>" }, remove: undefined }, { id: both.body.technique.stages[0].id, remove: true }], checked: true }, "PATCH");
      expect(risky.status, JSON.stringify(risky.body)).toBe(200);
      await call("Sam", `/id/api/techniques/${twice}/rate`, { stuck: [{ stage: 1, missing: bad }] });
      const page = (await view("Sam", `/id/techniques/${twice}`)).html;
      expect(page).toContain("&lt;img src=x onerror=1&gt;");
      expect(page).not.toMatch(/<img src=x|<i>Après/);
      for (const x of [old, twice, t]) await byAgent(`/id/api/techniques/${x}`, undefined, "DELETE");
    });
  });

  it("keeps what someone else changed while a picture is copied", async () => {
    const media = { get: (_: unknown, f: string) => ({ id: f, name: "x.png", mime: "image/png", state: "complete" }), duplicate: () => ({ id: "med_copy" }), remove: () => {} };
    const alone = new Techniques(store.db, lib, media as unknown as Media, { byFile: () => null } as unknown as Mediatheque, { openToTeam: () => true, mayTake: () => true } as unknown as MediaAccess);
    const { technique } = await alone.create(owner, { agent: null }, { ...RECIPE, title: "À deux" });
    const picture = alone.change(owner, { agent: null }, technique.id, { picture: `med_${"a".repeat(32)}` });
    await alone.change(owner, { agent: null }, technique.id, { summary: "Le nouveau but." });
    await picture;
    expect(alone.get(owner, technique.id)).toMatchObject({ version: 2, summary: "Le nouveau but." });
    alone.remove(owner, technique.id);
  });

  it("draws the gallery and the page, with the text to paste in any agent", async () => {
    const list = await view("Sam", "/id/techniques");
    expect(list.html).toContain("Refait 3 fois.");
    expect(list.html).toContain("dis à ton agent");
    // A short list needs no search.
    expect(list.html).not.toContain("tq-find");
    const { status, html } = await view("Sam", `/id/techniques/${id}?embed=1`);
    expect(status).toBe(200);
    expect(html).toContain('<link rel="up" href="/id/techniques">');
    expect(html).toContain("<mark>la matière</mark>");
    expect(html).toContain("<dd>Blender 5.2.1, gratuit.</dd>");
    expect(html).toContain("Et un essai dans un projet que tu ne vois pas.");
    expect(html).toContain("Suis ce skill avec moi : Du rendu 3D à la vraie photo");
    expect(html).toContain("- La matière : {{0}}");
    expect(html).not.toContain("Secret");
    expect(html).not.toContain("Retirer ce skill");
    expect((await view("Sam", "/id/techniques/tec_none")).status).toBe(404);
    // What the page says after a click is in the person's language too.
    const english = await (await fetch(`${base}/id/techniques/${id}`, { headers: { cookie: `${browsers.Sam!.cookie}; dada-lang=en` } })).text();
    expect(english).toContain("Copy for my agent");
    expect(english).not.toContain("Copié");
    // A link an agent gave opens inside the app.
    const link = await fetch(`${base}/id/techniques/${id}`, { redirect: "manual", headers: { cookie: browsers.Sam!.cookie, "sec-fetch-dest": "document" } });
    expect(link.headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent(`/id/techniques/${id}`)}`);
  });

  it("does not fill the page with what nobody noted, and never lets a text become code", async () => {
    const r = await call("Sam", "/id/api/techniques", { title: "<b>Gras</b>", summary: "Un <script>essai</script>.", result: "text", prompt: "Écris [le ton] <img>", choices: [{ name: "Le ton", examples: ['"><i>'] }] });
    const { html } = await view("Sam", `/id/techniques/${r.body.technique.id}`);
    expect(/<article[\s\S]*<\/article>/.exec(html)![0]).not.toMatch(/pas été noté|undefined|null/);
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
