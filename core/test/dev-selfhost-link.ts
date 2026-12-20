// Local preview of linking a self-hosted Dada Page to an account (hub + one self-host), for UI checks.
// Run: node --import tsx test/dev-selfhost-link.ts  → writes /tmp/devlink/info.json (cookies, ports).
// The hub is on 127.0.0.1 and the self-host on localhost, so each keeps its own session cookie.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Cells } from "../src/cells.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Usage } from "../src/usage.ts";
import { fakeBridge } from "./helpers.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

const HUB = Number(process.env.PORT ?? 4795);
const SELF = HUB + 1;
const bridge = fakeBridge() as unknown as ArtifactServerBridge;

const hConfig = loadConfig({ DADA_PUBLIC_URL: `http://127.0.0.1:${HUB}`, DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
const hStore = new Store(":memory:");
const cells = new Cells(hStore, { orgDomain: "dadapage.com", contentDomain: "dadashare.com", masterKey: randomBytes(32), provisionerSecret: "p", opsAdmins: ["camille@studio.test"], allowHttpLinks: true }, hConfig.publicUrl);
const { app: hApp } = await createApp(hConfig, hStore, { mailer: null, social: [], extensions: [hostedExtension({ billing: null, cells })], bridge });
hApp.listen(HUB, "127.0.0.1");
const camille = hStore.createUser("camille@studio.test", "Camille");
const nord = hStore.createWorkspace("Studio Nord", "pro");
hStore.db.prepare("UPDATE workspaces SET plan_status = 'active' WHERE id = ?").run(nord.id);
hStore.addMember(nord.id, camille.id, "owner");
cells.setStatus(cells.create(nord, camille).id, "ready", { version: "v1.2.0" });

const sConfig = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${SELF}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s" });
const sStore = new Store(":memory:");
const usage = new Usage(sStore, sConfig, () => "v1.2.0", {});
const { app: sApp } = await createApp(sConfig, sStore, { mailer: null, social: [], bridge, usage, linkHub: hConfig.publicUrl });
sApp.listen(SELF, "localhost");
const ws = sStore.createWorkspace("Atelier Léa", "selfhost");
const owner = sStore.createUser("camille@studio.test", "Camille");
sStore.addMember(ws.id, owner.id, "owner");
for (const n of ["Nora", "Sam"]) sStore.addMember(ws.id, sStore.createUser(`${n.toLowerCase()}@studio.test`, n).id, "member");

mkdirSync("/tmp/devlink", { recursive: true });
writeFileSync("/tmp/devlink/info.json", JSON.stringify({ hub: HUB, self: SELF, hubCookie: hStore.createSession(camille.id), selfCookie: sStore.createSession(owner.id) }));
console.log(`hub http://127.0.0.1:${HUB}  self-host http://localhost:${SELF}`);
