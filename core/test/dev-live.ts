// Local core for checking the agent's draft live on a page (20 Dec 2026).
// Run: node --import tsx test/dev-live.ts  → writes /tmp/devlive/info.json (cookie, agent token, folder, port).
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = Number(process.env.PORT ?? 4781);
const base = `http://localhost:${PORT}`;
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
const mailer = new LogMailer();
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
app.listen(PORT);

const ws = store.createWorkspace("Studio Nord", "selfhost");
const a = store.createUser("camille@studio.test", "Camille");
store.addMember(ws.id, a.id, "owner");
const lib = new Library(store.db);
const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
const folder = lib.ensurePath(viewer, "Film Nord/Écriture");

const owner = new Browser(() => base);
await signInWithCode(owner, mailer, "camille@studio.test");
const token = await connectAgent(base, owner, config.connectorResource!, "Claude");
mkdirSync("/tmp/devlive", { recursive: true });
writeFileSync("/tmp/devlive/info.json", JSON.stringify({ port: PORT, cookie: owner.cookie, token, folder: folder.id }));
console.log(`core on ${base}`);
