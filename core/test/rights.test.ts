import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { fakeBridge } from "./helpers.ts";

/** What Dada Write asks core before it opens a document. */
describe("GET /id/api/library/rights", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const team = store.createWorkspace("Studio Nord", "selfhost");
  const camille = store.createUser("camille@studio.test", "Camille");
  const nora = store.createUser("nora@studio.test", "Nora");
  const lea = store.createUser("lea@client.test", "Léa");
  const sam = store.createUser("sam@elsewhere.test", "Sam");
  let server: Server;
  let base = "";

  beforeAll(async () => {
    store.addMember(team.id, camille.id, "owner");
    store.addMember(team.id, nora.id, "member");
    store.addMember(team.id, lea.id, "guest");
    const other = store.createWorkspace("Ailleurs", "selfhost");
    store.addMember(other.id, sam.id, "owner");
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    const closed = lib.createFolder(owner, { name: "Privé" });
    const open = lib.createFolder(owner, { name: "Ouvert" });
    lib.access.setOpen(closed.id, false);
    lib.access.setMember(open.id, lea.id, "viewer", camille.id);
    lib.upsertItem(owner, { kind: "write", ref: "doc-closed", title: "Contrat", folderId: closed.id });
    lib.upsertItem(owner, { kind: "write", ref: "doc-open", title: "Brief", folderId: open.id });
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const { app } = await createApp(config, store, { mailer: new LogMailer(), bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(0, () => done())));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const ask = async (user: string, ref: string) => {
    const r = await fetch(`${base}/id/api/library/rights?kind=write&ref=${ref}`, { headers: { "x-dada-internal-secret": "s3cret", "x-dada-user": user } });
    return (await r.json()) as { filed: boolean; rights: string[] };
  };

  it("follows the person's role in the project", async () => {
    expect((await ask(camille.id, "doc-closed")).rights).toContain("edit");
    expect((await ask(nora.id, "doc-open")).rights).toContain("edit");
    expect((await ask(lea.id, "doc-open")).rights).toEqual(["view"]);
  });

  it("gives nothing on a project the person is not in", async () => {
    expect((await ask(nora.id, "doc-closed")).rights).toEqual([]);
    expect((await ask(lea.id, "doc-closed")).rights).toEqual([]);
    expect((await ask(sam.id, "doc-open")).rights).toEqual([]);
  });

  it("leaves a document not filed yet to the team, not to guests", async () => {
    expect(await ask(nora.id, "doc-new")).toMatchObject({ filed: false, rights: expect.arrayContaining(["view", "edit"]) });
    expect((await ask(lea.id, "doc-new")).rights).toEqual([]);
  });

  it("refuses a caller who is not signed in", async () => {
    expect((await fetch(`${base}/id/api/library/rights?kind=write&ref=doc-open`)).status).toBe(401);
  });
});
