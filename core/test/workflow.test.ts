import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Canvases, type CanvasActor, type CanvasNode, type Op } from "../src/canvas.ts";
import { loadConfig } from "../src/config.ts";
import type { SecretBox } from "../src/connections.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { ShareLinks } from "../src/share-links.ts";
import { moved, stepStates, workflowToMarkdown } from "../src/workflow.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * A workflow: an idea (text) and a photo feed "Affiche" (an image), which feeds "Film" (a video).
 */
const PORT = 4979;
const base = `http://localhost:${PORT}`;
type Json = Record<string, any>;

const put = (node: Json): Op => ({ op: "put", node: node as CanvasNode });
const set = (id: string, change: Json): Op => ({ op: "patch", id, set: change });
const step = (id: string, fields: Json) => put({ id, type: "step", page: "p1", x: 0, y: 0, ...fields });
const arrow = (from: string, to: string, port?: string) => put({ id: `${from}-${to}${port ? `-${port}` : ""}`, type: "arrow", page: "p1", from, to, ...(port ? { port } : {}) });
const FILM: Op[] = [
  step("idea", { title: "Idée", output: "text", ai: false, text: "Un quai, la nuit" }),
  step("photo", { title: "Photo", output: "image", ai: false, src: "https://files.example.com/quai.png", y: 300 }),
  step("poster", { title: "Affiche", output: "image", ai: true, text: "Une affiche sobre", model: "image-1", settings: { ratio: "4:3", seed: 3 }, x: 440 }),
  step("film", { title: "Film", output: "video", ai: true, text: "Un lent travelling", model: "video-1", x: 880 }),
  arrow("idea", "poster", "prompt"),
  arrow("photo", "poster", "image"),
  arrow("poster", "film"),
];

describe("workflow rules", () => {
  let clock = Date.parse("2027-01-02T09:00:00Z");
  const canvases = new Canvases(new Store(":memory:").db, () => new Date(clock));
  const lea: CanvasActor = { userId: "u_lea", userName: "Léa", workspaceId: "ws", agent: null };
  const claude: CanvasActor = { ...lea, agent: "Claude" };
  /** A workflow with the film's steps, and short ways to change it and to ask what is to redo. */
  const film = (ops: Op[] = FILM) => {
    const { id } = canvases.create(lea, { title: "Film", workflow: true }).canvas;
    canvases.apply(lea, id, ops);
    return {
      id,
      do: (...o: Op[]) => canvases.apply(claude, id, o),
      get: (node: string) => canvases.read(lea, id).nodes.find((n) => n.id === node) as Json | undefined,
      sig: (node: string) => canvases.read(lea, id).steps!.sig[node]!,
      redo: () => canvases.read(lea, id).steps!.redo.sort(),
    };
  };
  /** The same, with a result on both AI steps: nothing is to redo. */
  const done = () => {
    const w = film();
    w.do(set("poster", { result: { src: "https://files.example.com/affiche.png" } }));
    w.do(set("film", { result: { src: "https://files.example.com/film.mp4" } }));
    return w;
  };

  it("is a canvas with its own id, its own name, and its steps in the order they run", () => {
    const { canvas, steps } = canvases.create(lea, { workflow: true });
    expect(canvas.id).toMatch(/^wfl_[0-9a-f]{20}$/);
    expect(canvas.title).toBe("Workflow sans titre");
    expect(steps).toEqual({ order: [], sig: {}, redo: [] });
    const w = film();
    expect(canvases.read(lea, w.id).steps).toMatchObject({ order: ["idea", "photo", "poster", "film"], redo: ["poster", "film"] });
    expect(canvases.read(lea, canvases.create(lea, {}).canvas.id)).not.toHaveProperty("steps");
  });

  it("keeps a result up to date until what made it changes, and says which steps follow", () => {
    const w = done();
    expect(w.redo()).toEqual([]);
    expect(w.get("poster")!.result.made).toBe(w.sig("poster"));
    // Moving, renaming and commenting change nothing.
    w.do(set("poster", { x: 900, title: "Grande affiche" }), put({ id: "c1", type: "pin", page: "p1", x: 0, y: 0, step_id: "poster", text: "Plus sombre ?" }));
    expect(w.redo()).toEqual([]);
    // The last step alone.
    w.do(set("film", { text: "Un plan fixe" }));
    expect(w.redo()).toEqual(["film"]);
    // A text at the start: all that comes after it.
    w.do(set("film", { text: "Un lent travelling" }), set("idea", { text: "Un quai, le jour" }));
    expect(w.redo()).toEqual(["film", "poster"]);
    // Put back as it was: nothing to redo. So undoing a change also undoes its mark.
    w.do(set("idea", { text: "Un quai, la nuit" }));
    expect(w.redo()).toEqual([]);
  });

  it("sees a change of model, settings, link, port and file, whatever the order of the settings", () => {
    for (const [change, back] of [
      [set("poster", { model: "image-2" }), set("poster", { model: "image-1" })],
      [set("poster", { settings: { ratio: "1:1", seed: 3 } }), set("poster", { settings: { seed: 3, ratio: "4:3" } })],
      [set("photo", { src: "https://files.example.com/pont.png" }), set("photo", { src: "https://files.example.com/quai.png" })],
      [set("idea-poster-prompt", { port: "style" }), set("idea-poster-prompt", { port: "prompt" })],
      [{ op: "del", id: "photo-poster-image" }, arrow("photo", "poster", "image")],
    ] as [Op, Op][]) {
      const w = done();
      w.do(change);
      expect(w.redo(), JSON.stringify(change)).toEqual(["film", "poster"]);
      w.do(back);
      expect(w.redo(), JSON.stringify(back)).toEqual([]);
    }
  });

  it("marks what follows a new result, and forgets a result taken away", () => {
    const w = done();
    w.do(set("poster", { result: { src: "https://files.example.com/affiche-2.png" } }));
    expect(w.redo()).toEqual(["film"]);
    w.do(set("film", { result: null }));
    expect(w.get("film")).not.toHaveProperty("result");
    expect(w.redo()).toEqual(["film"]);
  });

  it("knows a result made from an older prompt, when the agent says what it started from", () => {
    const w = film();
    const made = w.sig("poster");
    // Léa changes the prompt while the image is being made.
    w.do(set("poster", { text: "Une affiche vive" }));
    w.do(set("poster", { result: { src: "https://files.example.com/affiche.png", made } }));
    expect(w.redo()).toContain("poster");
    w.do(set("poster", { text: "Une affiche sobre" }));
    expect(w.redo()).toEqual(["film"]);
  });

  it("refuses what is not a workflow, and changes nothing when one change is wrong", () => {
    const w = done();
    const before = canvases.read(lea, w.id).canvas.seq;
    const refused: [RegExp, ...Op[]][] = [
      [/not a sticky/, put({ id: "n", type: "sticky", page: "p1", x: 0, y: 0 })],
      [/one page/, put({ id: "p2", type: "page", page: null, name: "Deux" })],
      [/must link two steps/, put({ id: "c", type: "pin", page: "p1", x: 0, y: 0 }), arrow("c", "film")],
      [/receives nothing/, arrow("film", "photo")],
      [/already linked/, put({ id: "twice", type: "arrow", page: "p1", from: "idea", to: "poster", port: "prompt" })],
      [/loop/, arrow("film", "poster", "image")],
      [/loop/, arrow("film", "film")],
      [/output must be/, step("x", { output: "pdf", ai: true })],
      [/ai must be/, step("x", { output: "text" })],
      [/settings must be/, set("poster", { settings: "4:3" })],
      [/model must be text/, set("poster", { model: { id: 1 } })],
      [/only an AI step/, set("idea", { result: { text: "x" } })],
      [/an AI step has no src/, set("film", { src: "https://files.example.com/film.mp4" })],
      [/result must be/, set("film", { result: {} })],
      [/port must be text/, set("poster-film", { port: 2 })],
      ...["javascript:alert(1)", "data:text/html,x", "http://files.example.com/a.png", "//evil.test/a.png", "https://a.test/a b"].flatMap((src): [RegExp, Op][] => [
        [/src must be an https/, set("photo", { src })],
        [/result.src must be an https/, set("film", { result: { src } })],
      ]),
    ];
    for (const [why, ...ops] of refused) expect(() => w.do(set("idea", { text: "Perdu" }), ...ops), JSON.stringify(ops)).toThrow(why);
    expect(canvases.read(lea, w.id).canvas.seq).toBe(before);
    // Nor does a new workflow take a second page, with or without a step on it.
    const { id } = canvases.create(lea, { workflow: true }).canvas;
    const second = put({ id: "p2", type: "page", page: null, name: "Deux" });
    for (const ops of [[second], [second, step("s", { output: "text", ai: false, page: "p2" })], [second, { op: "del" as const, id: "p1" }]]) expect(() => canvases.apply(lea, id, ops)).toThrow(/page/);
    expect(canvases.read(lea, id).nodes.map((n) => n.id)).toEqual(["p1"]);
    // The same two steps may be linked twice, for two inputs. Files of the team have a short address.
    w.do(arrow("photo", "poster", "style"), set("photo", { src: `/id/canvas-files/${"a".repeat(40)}.png` }));
    expect(w.redo()).toEqual(["film", "poster"]);
    // A step stays off a canvas.
    const board = canvases.create(lea, {}).canvas.id;
    expect(() => canvases.apply(lea, board, [FILM[0]!])).toThrow(/goes on a workflow/);
  });

  it("removes a step with its links and its comments", () => {
    const w = done();
    w.do(put({ id: "c1", type: "pin", page: "p1", x: 0, y: 0, step_id: "poster" }), put({ id: "c2", type: "pin", page: "p1", x: 0, y: 0, step_id: "film" }));
    const since = canvases.info(lea, w.id).seq;
    w.do({ op: "del", id: "poster" });
    expect(canvases.changes(lea, w.id, since).nodes.map((n) => n.id).sort()).toEqual(["c1", "idea-poster-prompt", "photo-poster-image", "poster", "poster-film"]);
    expect(w.get("c2")).toBeDefined();
    expect(w.redo()).toEqual(["film"]);
  });

  it("tells open screens which steps are to redo, only when something changed", () => {
    const w = done();
    const { seq } = canvases.info(lea, w.id);
    expect(canvases.changes(lea, w.id, seq)).not.toHaveProperty("steps");
    expect(w.do(set("idea", { text: "Un pont" })).steps!.redo).toEqual(["poster", "film"]);
    expect(canvases.changes(lea, w.id, seq)).toMatchObject({ nodes: [{ id: "idea" }], steps: { redo: ["poster", "film"] } });
  });

  it("goes back to an older version, even when its links ran the other way", () => {
    const w = film([step("a", { output: "text", ai: true, text: "A" }), step("b", { output: "text", ai: true, text: "B" }), arrow("a", "b")]);
    w.do(set("a", { result: { text: "un" } }));
    w.do(set("b", { result: { text: "deux" } }));
    const { n } = canvases.saveVersion(lea, w.id, "De a vers b");
    w.do({ op: "del", id: "a-b" }, arrow("b", "a"));
    expect(w.redo()).toEqual(["a", "b"]);
    expect(canvases.version(lea, w.id, n).steps!.redo).toEqual([]);
    expect(canvases.restore(lea, w.id, n).steps!.redo).toEqual([]);
    expect(w.get("b-a")).toBeUndefined();
  });

  it("loses nothing when someone goes back, then forward again", () => {
    const w = done();
    const { n } = canvases.saveVersion(lea, w.id, "Première affiche");
    w.do(set("idea", { text: "Un pont" }), step("son", { output: "audio", ai: true }), arrow("film", "son"), put({ id: "c1", type: "pin", page: "p1", x: 0, y: 0, step_id: "poster", thread: [{ name: "Léa", text: "Plus sombre ?" }] }));
    w.do(set("poster", { result: { src: "https://files.example.com/affiche-2.png" } }));
    const state = () => canvases.read(lea, w.id).nodes.map(({ seq: _s, updated_by: _b, updated_at: _a, ...node }) => node).sort((a, b) => a.id.localeCompare(b.id));
    const late = state();
    canvases.restore(lea, w.id, n);
    expect(w.redo()).toEqual([]);
    expect(w.get("c1")).toBeUndefined();
    canvases.restore(lea, w.id, canvases.versions(lea, w.id)[0]!.n);
    expect(state()).toEqual(late);
    expect(w.redo()).toEqual(["film", "son"]);
  });

  it("goes back to an older version larger than one change may be", () => {
    const many = Array.from({ length: 600 }, (_, i) => step(`s${i}`, { output: "text", ai: i > 0, text: String(i) }));
    const links = Array.from({ length: 599 }, (_, i) => arrow(`s${i}`, `s${i + 1}`));
    const w = film(many.slice(0, 500));
    w.do(...many.slice(500));
    w.do(...links.slice(0, 500));
    w.do(...links.slice(500));
    const { n } = canvases.saveVersion(lea, w.id, "600 étapes");
    w.do({ op: "del", id: "s300" });
    expect(canvases.restore(lea, w.id, n).steps!.order).toHaveLength(600);
    expect(() => w.do(...many)).toThrow(/At most 500/);
  });

  it("works on after an older version of Dada Page put a note, a page or a link of its own there", () => {
    const db = new Store(":memory:").db;
    const own = new Canvases(db);
    const { id } = own.create(lea, { workflow: true }).canvas;
    own.apply(lea, id, FILM);
    // The older version wrote what a canvas may hold.
    const add = db.prepare("INSERT INTO canvas_nodes (canvas_id, id, type, page_id, data, seq, by_id, by_name, updated_at) SELECT canvas_id, ?, ?, ?, ?, seq, by_id, by_name, updated_at FROM canvas_nodes WHERE canvas_id = ? AND id = 'idea'");
    for (const [nid, type, page, data] of [
      ["n", "sticky", "p1", { x: 0, y: 0, text: "Note" }],
      ["p2", "page", null, { name: "Deux" }],
      ["n2", "sticky", "p2", { x: 0, y: 0 }],
      ["an", "arrow", "p1", { from: "n", to: "film" }],
      ["na", "arrow", "p1", { from: "idea", to: "n" }],
      // A step that ended up on the other page, tied to those of the first.
      ["lost", "step", "p2", { output: "text", ai: true }],
      ["to", "arrow", "p1", { from: "idea", to: "lost" }],
      ["back", "arrow", "p1", { from: "lost", to: "film" }],
    ] as const) add.run(nid, type, page, JSON.stringify({ id: nid, type, page, ...data }), id);
    const read = own.read(lea, id);
    expect(read.nodes.map((n) => n.id).sort()).toEqual(["film", "idea", "idea-poster-prompt", "p1", "photo", "photo-poster-image", "poster", "poster-film"]);
    expect(own.apply(lea, id, [set("idea", { text: "Un pont" })]).steps!.order).toHaveLength(4);
    const { n } = own.saveVersion(lea, id, "Avec une note");
    own.apply(lea, id, [{ op: "del", id: "film" }]);
    expect(own.restore(lea, id, n).steps!.order).toHaveLength(4);
    expect(() => own.apply(lea, id, [set("n", { text: "Encore" })])).toThrow(/not a sticky/);
    // Its own page stays the one it was made with, whichever changed last.
    own.apply(lea, id, [set("p1", { name: "Film" })]);
    expect(own.read(lea, id).nodes.filter((x) => x.type === "page").map((x) => x.id)).toEqual(["p1"]);
    expect(own.read(lea, id).steps!.order).toHaveLength(4);
    // A loop: all the steps are still seen, and removing the link is enough.
    add.run("loop", "arrow", "p1", JSON.stringify({ id: "loop", type: "arrow", page: "p1", from: "film", to: "poster" }), id);
    expect(own.read(lea, id).steps).toMatchObject({ order: ["idea", "photo", "poster", "film"], redo: ["poster", "film"] });
    expect(workflowToMarkdown("Film", own.read(lea, id).nodes)).toContain("## 4. Film");
    expect(() => own.apply(lea, id, [set("idea", { text: "Un quai" })])).toThrow(/loop/);
    expect(own.apply(lea, id, [{ op: "del", id: "loop" }]).steps!.order).toHaveLength(4);
  });

  it("stays up to date when its files take new addresses, and keeps its marks", () => {
    const w = done();
    w.do(set("film", { text: "Un plan fixe" }));
    const before = canvases.read(lea, w.id).nodes;
    const after = moved(before, JSON.parse(JSON.stringify(before).replaceAll("files.example.com", "sud.example.com")) as typeof before);
    expect(stepStates(before).redo).toEqual(["film"]);
    expect(stepStates(after).redo).toEqual(["film"]);
    expect(JSON.stringify(after)).not.toContain("files.example.com");
  });

  it("reads as a text: each step with its model, inputs, prompt and result", () => {
    const w = done();
    w.do(set("film", { text: "Un plan fixe\nsur l'eau" }));
    const text = workflowToMarkdown("Film du quai", canvases.read(lea, w.id).nodes);
    expect(text).toContain("# Film du quai");
    expect(text).toContain("## 3. Affiche\n\n- Modèle : image-1\n- ratio : 4:3\n- seed : 3\n- Reçoit : 1. Idée (prompt)\n- Reçoit : 2. Photo (image)\n\n> Une affiche sobre\n\nRésultat :\n\nhttps://files.example.com/affiche.png");
    expect(text).toContain("## 4. Film\n\n- Modèle : video-1\n- Reçoit : 3. Affiche\n- À refaire\n\n> Un plan fixe\n> sur l'eau");
    expect(text.match(/À refaire/g)).toHaveLength(1);
  });
});

describe("a workflow over HTTP: the same rights as a canvas, and never a public link", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const people = { camille: new Browser(() => base), nora: new Browser(() => base), lea: new Browser(() => base) };
  let close: () => void;
  let token = "";
  let project = "";
  let id = "";
  let item = "";
  let team = "";
  const agent = async (path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as Json };
  };
  const as = async (who: keyof typeof people, path: string, body?: unknown, method = "POST") => {
    const r = await fetch(`${base}${path}`, { headers: { cookie: people[who].cookie, origin: base, "content-type": "application/json" }, ...(body ? { method, body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    team = store.createWorkspace("Studio", "selfhost").id;
    const [camille, nora, lea] = [["camille", "Camille"], ["nora", "Nora"], ["lea", "Léa"]].map(([at, name]) => store.createUser(`${at}@studio.test`, name!));
    store.addMember(team, camille!.id, "owner");
    store.addMember(team, nora!.id, "member");
    store.addMember(team, lea!.id, "guest");
    project = lib.createFolder({ userId: camille!.id, workspaceId: team, role: "owner" }, { name: "Film" }).id;
    lib.access.setOpen(project, false);
    lib.access.setMember(project, lea!.id, "viewer", camille!.id);
    for (const [name, b] of Object.entries(people)) await signInWithCode(b, mailer, `${name}@studio.test`);
    token = await connectAgent(base, people.camille, config.connectorResource!, "Claude Studio");
    const made = await agent("/id/api/canvas", { title: "Film du quai", kind: "workflow", folder_id: project });
    expect(made.status).toBe(201);
    id = made.body.canvas.id;
    item = made.body.item_id;
    expect((await agent(`/id/api/canvas/${id}/ops`, { ops: FILM })).body.steps.redo).toEqual(["poster", "film"]);
  }, 30_000);
  afterAll(() => close());

  it("is filed as a canvas that is called a workflow", async () => {
    expect(id).toMatch(/^wfl_/);
    const tree = (await agent("/id/api/library/tree")).body as { items: Json[] };
    expect(tree.items.find((i) => i.ref === id)).toMatchObject({ kind: "board", title: "Film du quai", url: `/id/canvas/${id}` });
    const html = await (await people.camille.get(`/id/projects/${project}/files`)).text();
    expect(html).toMatch(/k-workflow">⧟<\/span><span class="ft">Film du quai<\/span><span class="fk">Workflow</);
  });

  it("opens in its own page, and is called a workflow where pages are listed", async () => {
    const html = await (await people.camille.get(`/id/canvas/${id}`)).text();
    expect(html).toContain("/id/canvas-app/workflow.js");
    expect(html).not.toContain("/id/canvas-app/board.js");
    expect(html).toContain('"can":"edit"');
    expect(await (await people.lea.get(`/id/canvas/${id}`)).text()).toContain('"can":"view"');
    for (const file of ["workflow.js", "workflow.css"]) expect((await people.camille.get(`/id/canvas-app/${file}`)).status).toBe(200);
    expect((await people.camille.get("/id/canvas-app/workflow.html")).status).toBe(404);
    // A name is text, whatever its signs.
    const odd = (await as("camille", "/id/api/canvas", { title: "Budget $'27 $& $`", folder_id: project, kind: "workflow" })).body.canvas.id as string;
    const boot = /id="boot">(.*?)<\/script>/s.exec(await (await people.camille.get(`/id/canvas/${odd}`)).text())![1]!;
    expect(JSON.parse(boot).title).toBe("Budget $'27 $& $`");
    const missing = await people.camille.get("/id/canvas/wfl_rien");
    expect([missing.status, await missing.text()]).toEqual([404, expect.stringContaining("Ce workflow est introuvable")]);
    // A canvas keeps its own page and its own name.
    const board = (await as("camille", "/id/api/canvas", { title: "Croquis du quai", folder_id: project })).body.canvas.id as string;
    expect(await (await people.camille.get(`/id/canvas/${board}`)).text()).toContain("/id/canvas-app/board.js");
    const set = lib.createFolder({ userId: store.userByEmail("camille@studio.test")!.id, workspaceId: team, role: "owner" }, { name: "Onglets", parentId: project }).id;
    const found = (await as("camille", `/id/api/library/folders/${set}/set/candidates?q=quai`)).body.pages as Json[];
    expect(found.map((p) => [p.title, p.kind])).toEqual([["Croquis du quai", "board"], ["Film du quai", "workflow"]]);
  });

  it("is closed outside its project, and a guest who only reads changes nothing", async () => {
    expect((await as("nora", `/id/api/canvas/${id}`)).status).toBe(404);
    expect((await people.nora.get(`/id/canvas/${id}`)).status).toBe(404);
    const read = await as("lea", `/id/api/canvas/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.steps.redo).toEqual(["poster", "film"]);
    expect((await as("lea", `/id/api/canvas/${id}/ops`, { ops: [set("idea", { text: "x" })] })).status).toBe(403);
    expect((await as("lea", "/id/api/canvas", { kind: "workflow", folder_id: project })).status).toBe(403);
    expect((await as("camille", `/id/api/canvas/${id}/ops`, { ops: [arrow("film", "poster")] })).body).toMatchObject({ error: expect.stringContaining("loop") });
  });

  it("has no public link, and one from an older version stays shut", async () => {
    expect((await as("camille", `/id/api/share/board/${id}`)).body).toMatchObject({ can_link: false, link: null });
    expect((await as("camille", `/id/api/share/board/${id}`, { active: true, lock: "public" }, "PUT")).status).toBe(403);
    expect((await as("camille", `/id/api/share/board/${id}/invite`, { to: ["sam@client.test"], level: "view" }, "POST")).status).toBe(403);
    // A server put back to an older version could have made one: a canvas's link, moved to the workflow.
    const board = (await as("camille", "/id/api/canvas", { title: "Croquis", folder_id: project })).body.canvas.id as string;
    const link = (await as("camille", `/id/api/share/board/${board}`, { active: true, lock: "public" }, "PUT")).body.link.url as string;
    const path = new URL(link).pathname;
    expect((await new Browser(() => base).get(path)).status).toBe(200);
    store.db.prepare("UPDATE share_links SET ref = ? WHERE ref = ?").run(id, board);
    const outside = await new Browser(() => base).get(path);
    expect(outside.status).toBe(404);
    expect(await outside.text()).not.toContain("Un quai, la nuit");
    expect((await as("camille", `/id/api/share/board/${id}`)).body.link).toBeNull();
  });

  it("gives nobody a right through such a link", () => {
    const links = new ShareLinks(store.db, {} as SecretBox);
    const sam = store.createUser("sam@client.test", "Sam").id;
    store.db.prepare("UPDATE share_links SET lock = 'email', allowed = ?, levels = ? WHERE ref = ?").run('["sam@client.test"]', '{"sam@client.test":"edit"}', id);
    links.bind(links.of(team, "board", id)!, "sam@client.test", sam);
    const rights = () => [links.of(team, "board", id)?.active, links.grantsOf(sam).length, links.invited(team).length, links.openRefs(team).size];
    expect(rights()).toEqual([false, 0, 0, 0]);
    // The same link on a canvas gives all of that.
    store.db.prepare("UPDATE share_links SET ref = 'cnv_croquis' WHERE ref = ?").run(id);
    expect(rights()).toEqual([undefined, 1, 1, 1]);
    store.db.prepare("UPDATE share_links SET ref = ? WHERE ref = 'cnv_croquis'").run(id);
  });

  it("leaves as a text, alone and in the project's archive", async () => {
    const formats = (await as("camille", `/id/api/export/${item}`)).body.formats as Json[];
    expect(formats.map((f) => f.format)).toEqual(["md"]);
    const md = await people.camille.get(`/id/export/${item}/md`);
    expect(await md.text()).toContain("## 3. Affiche");
    expect((await people.camille.get(`/id/export/${item}/svg`)).status).toBe(400);
    const zip = unzipSync(new Uint8Array(await (await people.camille.get(`/id/export/${project}/zip`)).arrayBuffer()));
    const name = Object.keys(zip).find((f) => f.endsWith("Film du quai.md"))!;
    expect(strFromU8(zip[name]!)).toContain("Un lent travelling");
  });
});
