import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { ago, Setup } from "../src/setup.ts";

const T0 = new Date("2026-12-15T10:00:00Z");
const later = (min: number) => new Date(T0.getTime() + min * 60_000);

function setup() {
  const store = new Store(":memory:");
  const s = new Setup(store.db);
  const projects: Record<string, { id: string }> = { studio: { id: "fld_studio" } };
  const projectOf = (ref: string) => {
    const p = projects[ref.toLowerCase()];
    if (!p) throw new Error("no project");
    return p;
  };
  return { s, projectOf };
}
const codex = { id: "agt_codex", name: "Codex · pour Camille" };

describe("setup", () => {
  it("knows where a disk is, and says why it is not reachable", () => {
    const { s, projectOf } = setup();
    const r = s.report("ws", codex, { machine: { id: "mac-1", name: "MacBook de Camille" }, places: [{ project: "Studio", id: "vol-dev", name: "Dev", kind: "disk", holds: "rushs et rendus", online: true }] }, projectOf, T0);
    expect(r).toMatchObject({ places: 1, check_requested: false });
    let [dev] = s.places("ws", "fld_studio", later(1));
    expect(dev).toMatchObject({ name: "Dev", kind: "disk", online: true, machine_name: "MacBook de Camille", holds: "rushs et rendus", why: null });

    // Unplugged: the next report says so.
    s.report("ws", codex, { machine: { id: "mac-1" }, places: [{ project: "Studio", id: "vol-dev", online: false }] }, projectOf, later(10));
    [dev] = s.places("ws", "fld_studio", later(11));
    expect(dev).toMatchObject({ online: false, holds: "rushs et rendus" });
    expect(dev!.why).toBe("Dev n'est pas branché sur MacBook de Camille (vu pour la dernière fois il y a 11 min).");

    // Plugged back in by an agent, then nobody looks: we only don't know.
    s.report("ws", codex, { machine: { id: "mac-1", name: "MacBook de Camille" }, places: [{ project: "Studio", id: "vol-dev", online: true }] }, projectOf, later(20));
    [dev] = s.places("ws", "fld_studio", later(60));
    expect(dev).toMatchObject({ online: false, reported_online: true, stale: true });
    expect(dev!.why).toBe("Personne n'a vérifié Dev depuis 40 min : aucune vérification automatique ne tourne sur MacBook de Camille.");

    // With the check script, a silent Mac really is off (or asleep).
    s.report("ws", codex, { machine: { id: "mac-1", app: "dada-check" }, places: [{ project: "Studio", id: "vol-dev", online: true }] }, projectOf, later(20));
    [dev] = s.places("ws", "fld_studio", later(60));
    expect(dev).toMatchObject({ online: false, reported_online: true, stale: false });
    expect(dev!.why).toBe("MacBook de Camille ne répond plus depuis 40 min.");
    expect(s.machines("ws", later(60))[0]).toMatchObject({ present: false, reported_by_name: "Codex · pour Camille" });
  });

  it("asks machines to check again when someone opens the page", () => {
    const { s, projectOf } = setup();
    s.report("ws", codex, { machine: { id: "mac-1" } }, projectOf, T0);
    s.requestCheck("ws", later(1));
    expect(s.report("ws", codex, { machine: { id: "mac-1" } }, projectOf, later(2)).check_requested).toBe(true);
    expect(s.report("ws", codex, { machine: { id: "mac-1" } }, projectOf, later(3)).check_requested).toBe(false);
  });

  it("refuses places without project or id, and removes one", () => {
    const { s, projectOf } = setup();
    expect(() => s.report("ws", codex, { places: [{ id: "x" }] as never }, projectOf)).toThrow(/project/);
    expect(() => s.report("ws", codex, { places: [{ project: "Studio", id: " " }] }, projectOf)).toThrow(/id/);
    s.report("ws", codex, { places: [{ project: "Studio", id: "drive", name: "Drive partagé", kind: "drive" }] }, projectOf, T0);
    expect(s.places("ws", "fld_studio", T0)[0]!.why).toBe("Personne n'a encore dit si Drive partagé est joignable.");
    expect(s.removePlace("ws", "fld_studio", "drive")).toBe(true);
    expect(s.places("ws", "fld_studio")).toEqual([]);
  });

  it("keeps where each place's copy is, the main place, and the software", () => {
    const { s, projectOf } = setup();
    s.report("ws", codex, { places: [
      { project: "Studio", id: "nas", name: "NAS", kind: "server", backup: "Backblaze", backup_at: "2026-12-15T04:00:00Z", default: true },
      { project: "Studio", id: "rushes", name: "Rushes", kind: "disk", backup: "" },
    ] }, projectOf, T0);
    let [nas, rushes] = s.places("ws", "fld_studio", T0);
    expect(nas).toMatchObject({ backup: "Backblaze", backup_at: "2026-12-15T04:00:00.000Z", is_default: true });
    expect(rushes).toMatchObject({ backup: null, is_default: false });
    // A later report that says nothing about the copy keeps it; a new main place takes over.
    s.report("ws", codex, { places: [{ project: "Studio", id: "nas", online: true }, { project: "Studio", id: "rushes", default: true }] }, projectOf, later(5));
    [nas, rushes] = s.places("ws", "fld_studio", later(5));
    expect(nas).toMatchObject({ backup: "Backblaze", is_default: false });
    expect(rushes!.is_default).toBe(true);

    const r = s.report("ws", codex, { machine: { id: "mac-1", name: "Station" }, software: [{ project: "Studio", name: "Blender", version: "4.3", use: "rendus" }] }, projectOf, T0);
    expect(r.software).toBe(1);
    s.report("ws", codex, { software: [{ project: "Studio", name: "blender", who: "Sam" }] }, projectOf, later(1));
    const [b] = s.software("ws", "fld_studio");
    expect(b).toMatchObject({ name: "blender", version: "4.3", use: "rendus", who: "Sam", machine_name: "Station" });
    expect(() => s.report("ws", codex, { software: [{ project: "Studio", name: " " }] }, projectOf)).toThrow(/name/);
    expect(s.removeSoftware("ws", "fld_studio", b!.id)).toBe(true);
    expect(s.software("ws", "fld_studio")).toEqual([]);
  });

  it("says how long ago", () => {
    expect(ago("2026-12-15T09:59:30Z", T0)).toBe("moins d'une minute");
    expect(ago("2026-12-15T07:00:00Z", T0)).toBe("3 h");
    expect(ago("2026-12-13T10:00:00Z", T0)).toBe("2 jours");
  });
});

describe("setup http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4995", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let base = "";
  let close: () => void;
  let cookie = "";
  let projectId = "";
  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("owner@example.com", "Camille", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    cookie = `dada_session=${store.createSession(owner.id)}`;
    projectId = new Library(store.db).createFolder({ userId: owner.id, workspaceId: ws.id, role: "owner" }, { name: "Dada Studio" }).id;
    const { app } = await createApp(config, store);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({
      status: r.status,
      body: (await r.json()) as any,
    }));

  it("takes a report, shows it in the API and in Stockage and Logiciels", async () => {
    const r = await call("POST", "/id/api/setup/report", { machine: { id: "mac-1", name: "MacBook de Camille" }, places: [{ project: "dada studio", id: "vol-dev", name: "Dev", kind: "disk", online: false, holds: "rushs" }] });
    expect(r.status).toBe(200);
    expect((await call("POST", "/id/api/setup/report", { places: [{ project: "Nope", id: "x" }] })).status).toBe(404);

    const s = await call("GET", `/id/api/projects/${projectId}/setup`);
    expect(s.body.places[0]).toMatchObject({ name: "Dev", online: false, machine_name: "MacBook de Camille" });
    expect(s.body.blocked[0]).toMatchObject({ what: "Dev", kind: "place" });
    expect(s.body.machines[0]).toMatchObject({ name: "MacBook de Camille", present: true });

    // The old Setup tab leads to Stockage.
    const old = await fetch(`${base}/id/projects/${projectId}/setup?embed=1`, { headers: { cookie }, redirect: "manual" });
    expect(old.headers.get("location")).toBe(`/id/projects/${projectId}/storage?embed=1`);
    const page = await (await fetch(`${base}/id/projects/${projectId}/storage`, { headers: { cookie } })).text();
    expect(page).toContain("Dossiers liés");
    expect(page).toContain("Dev n'existe qu'à un seul endroit.");
    expect(page).toContain("Aucune copie");
    const part = await (await fetch(`${base}/id/projects/${projectId}/storage?part=1`, { headers: { cookie } })).text();
    expect(part.startsWith('<div id="storage"')).toBe(true);
    // Opening the page asked for a check: the Mac sees it in its next report.
    expect((await call("POST", "/id/api/setup/report", { machine: { id: "mac-1" } })).body.check_requested).toBe(true);
  });

  it("takes reports from the check script, signed with an agent's permanent key", async () => {
    const owner = store.userByEmail("owner@example.com")!;
    const ws = store.membershipsOf(owner.id)[0]!.workspace_id;
    const agent = store.ensureAgent(ws, owner.id, "codex-cli", "Codex");
    const { key } = store.createAgentKey(agent);

    // The script is served as is, with no secret in it.
    const sh = await fetch(`${base}/id/storage/check.sh`);
    expect(sh.status).toBe(200);
    const script = await sh.text();
    expect(script.slice(0, 40)).toBe("#!/bin/sh\n# Dada Page: says which of a p");
    expect(script).not.toContain("dada_ak_");

    // Run it for real: one folder that exists, one that does not.
    const dir = mkdtempSync(join(tmpdir(), "dada-check-"));
    writeFileSync(join(dir, "check.sh"), script);
    writeFileSync(join(dir, "check.conf"), [`url=${base}`, `key=${key}`, "machine=mac-2", "name=Station de \"Nora\"", `place=Dada Studio|rushs-a|${dir}`, "place=Dada Studio|rushs-b|/nope/rushs b", ""].join("\n"));
    await promisify(execFile)("sh", [join(dir, "check.sh")], { env: { ...process.env, DADA_CHECK_CONF: join(dir, "check.conf"), NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
    const s = (await call("GET", `/id/api/projects/${projectId}/setup`)).body;
    expect(s.places.find((x: any) => x.key === "rushs-a")).toMatchObject({ online: true, machine_name: 'Station de "Nora"', stale: false });
    expect(s.places.find((x: any) => x.key === "rushs-b")).toMatchObject({ online: false });
    expect(s.machines.find((m: any) => m.name === 'Station de "Nora"')).toMatchObject({ app: "dada-check", present: true, reported_by_name: "Codex · pour Camille" });

    // A wrong or cut key gets nothing.
    const bad = (k: string) => fetch(`${base}/id/api/setup/report`, { method: "POST", headers: { authorization: `Key ${k}`, "content-type": "application/json" }, body: JSON.stringify({ machine: { id: "x" } }) });
    expect((await bad("dada_ak_nope")).status).toBe(401);
    store.revokeAgentKeys(agent.id);
    expect((await bad(key)).status).toBe(401);

    // The tab offers both asks, and says a check runs.
    const page = await (await fetch(`${base}/id/projects/${projectId}/storage`, { headers: { cookie } })).text();
    expect(page).toContain("Vérifier maintenant");
    expect(page).toContain("Mettre en place avec un agent");
    expect(page).toContain("/id/storage/check.sh");
    expect(page).toContain("Une vérification automatique tourne");
  });

  it("lets a person add and remove places and software from the page", async () => {
    const post = (path: string, fields: Record<string, string>) =>
      fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
    let r = await post(`/id/projects/${projectId}/storage`, { name: "NAS de l'équipe", kind: "server", path: "Studio/", backup: "Backblaze", default: "1" });
    expect(r.status).toBe(302);
    let page = await (await fetch(`${base}/id/projects/${projectId}/storage`, { headers: { cookie } })).text();
    expect(page).toContain("NAS de l&#39;équipe");
    expect(page).toContain("principal");
    const nas = (await call("GET", `/id/api/projects/${projectId}/setup`)).body.places.find((x: any) => x.name === "NAS de l'équipe");
    expect(nas).toMatchObject({ backup: "Backblaze", is_default: true, kind: "server" });
    r = await post(`/id/projects/${projectId}/storage/remove`, { id: nas.id });
    expect(r.status).toBe(302);

    await post(`/id/projects/${projectId}/software`, { name: "Photoshop", version: "2026", use: "Retouche", who: "Sam" });
    page = await (await fetch(`${base}/id/projects/${projectId}/software`, { headers: { cookie } })).text();
    expect(page).toContain("Photoshop");
    expect(page).toContain("Machines");
    expect(page).toContain("MacBook de Camille");
    const sw = (await call("GET", `/id/api/projects/${projectId}/setup`)).body.software;
    expect(sw[0]).toMatchObject({ name: "Photoshop", who: "Sam" });
    await post(`/id/projects/${projectId}/software/remove`, { id: sw[0].id });
    expect((await call("GET", `/id/api/projects/${projectId}/setup`)).body.software).toEqual([]);
  });
});
