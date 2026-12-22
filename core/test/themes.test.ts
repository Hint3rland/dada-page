import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library, type Viewer } from "../src/library.ts";
import { cleanSvg, themeCss, Themes } from "../src/themes.ts";
import { isPrivateAddress } from "../src/themes-routes.ts";

const FILES = "https://pages.example.com/id/theme-files";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 9, 9]);

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const owner = store.createUser("owner@example.com", "Owner", "owner-password");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  store.addMember(ws.id, owner.id, "owner");
  store.addMember(ws.id, lea.id, "member");
  const lib = new Library(store.db);
  const themes = new Themes(store.db, FILES);
  const as = (userId: string, role: Viewer["role"] = "member"): Viewer => ({ userId, workspaceId: ws.id, role });
  return { store, lib, themes, owner: as(owner.id, "owner"), lea: as(lea.id) };
}

describe("themes", () => {
  it("ships four themes, clair by default", () => {
    const { themes, lea } = setup();
    expect(themes.list(lea).map((t) => t.id)).toEqual(["clair", "dada", "nuit", "papier"]);
    expect(themes.resolve(lea, {})).toMatchObject({ id: "clair", applied_from: "default" });
    expect(themes.get(lea, "Papier").spec.fonts.titles).toBe("Iowan Old Style");
    expect(() => themes.update(lea, "dada", { spec: { colors: { accent: "#000000" } } }, "agent")).toThrow(/copy/);
  });

  it("lets an agent make a draft from another theme and add versions", () => {
    const { themes, lea } = setup();
    const t = themes.create(lea, { name: "Client A", based_on: "papier", spec: { colors: { accent: "#FF5500" }, guidance: "Accent pour un seul chiffre par slide." } }, "agent");
    expect(t).toMatchObject({ status: "draft", version: 1, based_on: "papier", created_via: "agent" });
    expect(t.spec.fonts.titles).toBe("Iowan Old Style");
    expect(t.spec.colors.accent).toBe("#FF5500");
    const v2 = themes.update(lea, t.id, { spec: { colors: { accent: "#FF6600" }, guidance: null } }, "agent");
    expect(v2.version).toBe(2);
    expect(v2.spec.guidance).toBeUndefined();
    expect(themes.get(lea, t.id, 1).spec.colors.accent).toBe("#FF5500");
    // Same values: no new version.
    expect(themes.update(lea, t.id, { spec: { colors: { accent: "#FF6600" } } }, "agent").version).toBe(2);
    expect(() => themes.update(lea, t.id, { spec: {}, expected_version: 1 }, "agent")).toThrow(/version 2/);
    expect(() => themes.create(lea, { name: "client a" }, "agent")).toThrow(/already/);
    expect(() => themes.create(lea, { name: "X", spec: { colors: { accent: "red; background:url(x)" } } }, "agent")).toThrow(/colour/);
    expect(() => themes.create(lea, { name: "Y", spec: { fonts: { titles: "Inter, sans-serif" } } }, "agent")).toThrow(/family/);
    expect(() => themes.create(lea, { name: "Z", spec: { logo: { url: "https://evil.example/logo.png" } } }, "agent")).toThrow(/add_theme_file/);
  });

  it("names who proposed a theme and duplicates any theme as a draft", () => {
    const { themes, lea, owner } = setup();
    const t = themes.create(lea, { name: "Client B", spec: { colors: { accent: "#123456" } } }, "agent");
    expect(t.created_by_name).toBe("Léa");
    expect(themes.list(lea).find((x) => x.id === t.id)?.created_by_name).toBe("Léa");
    themes.approve(owner, t.id);
    const c1 = themes.duplicate(owner, t.id, {}, "app");
    expect(c1).toMatchObject({ name: "Client B (copie)", status: "draft", based_on: t.id, created_by_name: "Owner" });
    expect(c1.spec.colors.accent).toBe("#123456");
    expect(themes.duplicate(owner, t.id, {}, "app").name).toBe("Client B (copie 2)");
    expect(themes.duplicate(lea, "papier", { name: "Mon papier" }, "agent")).toMatchObject({ name: "Mon papier", based_on: "papier" });
  });

  it("offers an update when a document's theme changed, until the person hides it", () => {
    const { themes, lib, lea, owner } = setup();
    const t = themes.create(lea, { name: "Client C" }, "agent");
    // Up to date, and the default theme never replaces a chosen one.
    expect(themes.offer(lea, { id: t.id, version: 1 }, [])).toBeNull();
    expect(themes.offer(lea, { id: "dada", version: 1 }, [])).toBeNull();
    themes.update(lea, t.id, { spec: { colors: { accent: "#00AA00" } } }, "agent");
    expect(themes.offer(lea, { id: t.id, version: 1 }, [])).toMatchObject({ kind: "newer", from: { version: 1 }, to: { id: t.id, version: 2 } });
    // An admin picks a theme for a project: decks there are offered it.
    themes.approve(owner, t.id);
    const project = lib.createFolder(owner, { name: "Film" });
    themes.assign(owner, project.id, t.id);
    expect(themes.offer(lea, { id: "clair", version: 1 }, [project.id])).toMatchObject({ kind: "other", scope: "folder", to: { name: "Client C" } });
    themes.assign(owner, null, "papier");
    expect(themes.offer(lea, { id: "clair", version: 1 }, [])).toMatchObject({ kind: "other", scope: "team", to: { id: "papier" } });
    // "Ne plus me le proposer": per person and document, and it comes back from the settings.
    themes.dismissOffer(lea, "art_12345678");
    expect(themes.isDismissed(lea, "art_12345678")).toBe(true);
    expect(themes.isDismissed(owner, "art_12345678")).toBe(false);
    expect(themes.dismissed(lea)).toHaveLength(1);
    themes.restoreOffer(lea, "art_12345678");
    expect(themes.isDismissed(lea, "art_12345678")).toBe(false);
  });

  it("writes the theme as CSS every brick can load", () => {
    const { themes, lea } = setup();
    const font = themes.addFile(lea, { kind: "font", bytes: WOFF2 });
    const t = themes.create(lea, { name: "Client D", based_on: "papier", spec: { colors: { accent: "#FF5500" }, fonts: { titles: "Brand Serif", files: [{ family: "Brand Serif", url: font.url }] } } }, "agent");
    const css = themeCss(t);
    expect(css).toContain("--theme-accent:#FF5500");
    expect(css).toContain('--theme-font-titles:"Brand Serif", "Iowan Old Style"');
    expect(css).toContain("--theme-chart-1:");
    expect(css).toContain(`@font-face{font-family:"Brand Serif";src:url("${font.url}")`);
    expect(themeCss(themes.get(lea, "clair"))).toContain("--theme-font-body:\"Inter\"");
  });

  it("stores files by content and accepts only our addresses in a theme", () => {
    const { themes, lea } = setup();
    const logo = themes.addFile(lea, { kind: "logo", bytes: PNG });
    expect(logo.url).toMatch(new RegExp(`^${FILES}/[a-f0-9]{40}\\.png$`));
    expect(themes.addFile(lea, { kind: "logo", bytes: PNG }).url).toBe(logo.url);
    expect(themes.file(logo.name)?.mime).toBe("image/png");
    const font = themes.addFile(lea, { kind: "font", bytes: WOFF2 });
    expect(() => themes.addFile(lea, { kind: "font", bytes: PNG })).toThrow(/WOFF2/);
    expect(() => themes.addFile(lea, { kind: "logo", bytes: new TextEncoder().encode("hello") })).toThrow(/SVG, PNG/);
    const t = themes.create(lea, { name: "Marque", spec: { logo: { url: logo.url, place: "top-right" }, fonts: { titles: "Brand", files: [{ family: "Brand", url: font.url, weight: "100 900" }] } } }, "agent");
    expect(t.spec.logo).toEqual({ url: logo.url, place: "top-right" });
    expect(() => themes.update(lea, t.id, { spec: { logo: { url: font.url } } }, "agent")).toThrow(/image/);
  });

  it("cleans scripts out of SVG", () => {
    const svg = cleanSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="javascript:x"><rect/></a><foreignObject><p>x</p></foreignObject></svg>`);
    expect(svg).not.toMatch(/onload|script|javascript|foreignObject/i);
    expect(svg).toContain("<rect/>");
  });

  it("keeps approving and choosing the team's theme for admins", () => {
    const { themes, lib, lea, owner } = setup();
    const t = themes.create(lea, { name: "Client A", based_on: "dada" }, "agent");
    expect(() => themes.assign(owner, null, t.id)).toThrow(/draft/);
    expect(() => themes.approve(lea, t.id)).toThrow(/owner or admin/);
    themes.approve(owner, t.id);
    expect(() => themes.update(lea, t.id, { spec: { colors: { accent: "#000000" } } }, "agent")).toThrow(/approved/);
    expect(() => themes.assign(lea, null, t.id)).toThrow(/owner or admin/);

    const project = lib.ensurePath(lea, "Client A");
    const sub = lib.ensurePath(lea, "Client A/Pitch");
    themes.assign(owner, project.id, t.id);
    expect(themes.resolve(lea, { folderChain: [sub.id, project.id] })).toMatchObject({ id: t.id, applied_from: "folder" });
    expect(themes.resolve(lea, { folderChain: [] })).toMatchObject({ id: "clair", applied_from: "default" });
    themes.assign(owner, null, "nuit");
    expect(themes.resolve(lea, {})).toMatchObject({ id: "nuit", applied_from: "team" });
    expect(themes.resolve(lea, { theme: "papier", folderChain: [sub.id] })).toMatchObject({ id: "papier", applied_from: "asked" });

    expect(() => themes.delete(owner, t.id)).toThrow(/project/);
    themes.setLocked(owner, t.id, true);
    expect(() => themes.update(owner, t.id, { spec: {} }, "app")).toThrow(/locked/);
    themes.setLocked(owner, t.id, false);
    themes.assign(owner, project.id, null);
    themes.delete(owner, t.id);
    expect(themes.list(lea)).toHaveLength(4);
  });

  it("knows private network addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2a00:1450::1"]) expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe("themes http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  let base = "";
  let close: () => void;
  let cookie = "";
  const store = new Store(":memory:");

  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("owner@example.com", "Owner", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    cookie = `dada_session=${store.createSession(owner.id)}`;
    const { app } = await createApp(config, store);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-dada-internal-secret": "s3cret" }) =>
    fetch(`${base}/id/api/themes${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }).then(
      async (r) => ({ status: r.status, body: (await r.json()) as any }),
    );

  it("lets the agent create, read and resolve, but not approve", async () => {
    expect((await call("GET", "/", undefined, {})).status).toBe(401);
    const file = await call("POST", "/files", { kind: "logo", data_base64: Buffer.from(PNG).toString("base64") });
    expect(file.status).toBe(200);
    const served = await fetch(file.body.url.replace("http://localhost:4997", base));
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("access-control-allow-origin")).toBe("*");

    const created = await call("POST", "/", { name: "Client A", based_on: "papier", spec: { logo: { url: file.body.url } } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: "draft", created_via: "agent" });
    const id = created.body.id;
    expect((await call("PATCH", `/${id}`, { spec: { colors: { accent: "#123456" } } })).body.version).toBe(2);
    expect((await call("GET", `/${id}`)).body.versions).toHaveLength(2);
    expect((await call("GET", `/resolve?theme=${encodeURIComponent("Client A")}`)).body).toMatchObject({ id, applied_from: "asked" });
    expect((await call("GET", "/resolve")).body).toMatchObject({ id: "clair" });
    expect((await call("POST", `/${id}/approve`)).status).toBe(403);
    expect((await call("POST", "/files", { kind: "logo", url: "https://127.0.0.1/x.png" })).body.error).toMatch(/Could not download/);

    // The owner, in the app.
    const app = { cookie, origin: base };
    expect((await call("POST", `/${id}/approve`, {}, app)).body.status).toBe("approved");
    expect((await call("PUT", "/assign", { folder_id: null, theme_id: id }, app)).body.team).toBe(id);
    expect((await call("GET", "/resolve")).body).toMatchObject({ id, applied_from: "team" });
    expect((await call("PATCH", `/${id}`, { spec: { colors: { accent: "#000000" } } })).status).toBe(403);
    const list = await call("GET", "/");
    expect(list.body.team).toBe(id);
    expect(list.body.themes).toHaveLength(5);

    // The CSS of the theme that applies, for Doc, Canvas and pages.
    const css = await fetch(`${base}/id/api/themes/resolve?format=css`, { headers: { cookie } });
    expect(css.headers.get("content-type")).toMatch(/text\/css/);
    expect(JSON.parse(css.headers.get("x-dada-theme")!)).toMatchObject({ id, applied_from: "team" });
    expect(await css.text()).toContain("--theme-accent:");

    // A Canvas board carries the team's theme too.
    const made = await fetch(`${base}/id/api/canvas`, { method: "POST", headers: { cookie, origin: "http://localhost:4997", "content-type": "application/json" }, body: JSON.stringify({ title: "Idées" }) });
    expect(made.status, await made.clone().text()).toBeLessThan(300);
    const board = await (await fetch(`${base}/id/canvas/${((await made.json()) as any).canvas.id}`, { headers: { cookie } })).text();
    expect(board).toMatch(/<style id="dada-theme">[^<]*--theme-accent:/);

    const page = await fetch(`${base}/id/settings/themes`, { headers: { cookie } });
    const html = await page.text();
    expect(html).toContain("Client A");
    // "Copier pour l'agent": the theme's id and how to change it, so no screenshot is needed.
    expect(html).toContain(`data-copy="agent-${id}"`);
    expect(html).toMatch(new RegExp(`Thème : « Client A » \\(id ${id}\\), version \\d+, validé`));
    expect(html).toContain("add_theme_file");
    expect(html).toContain(`Thème de l&#39;équipe : « Client A » (id ${id})`);
  });
});
