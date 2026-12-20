// Local preview of the hosted offer's organisation pages (control plane + one organisation), for UI checks.
// Run: node --import tsx test/dev-orgs.ts  → writes /tmp/devorgs/info.json (cookies, ports).
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Cells } from "../src/cells.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Support } from "../src/support.ts";
import { Usage } from "../src/usage.ts";
import { fakeBridge } from "./helpers.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

const CONTROL = Number(process.env.PORT ?? 4791);
const ORG = CONTROL + 1;
const bridge = fakeBridge() as unknown as ArtifactServerBridge;

// Control plane
const cConfig = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${CONTROL}`, DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
const cStore = new Store(":memory:");
const cells = new Cells(cStore, { orgDomain: "dadapage.com", contentDomain: "dadapage.site", masterKey: randomBytes(32), provisionerSecret: "p", opsAdmins: ["camille@studio.test"] }, cConfig.publicUrl);
const { app: cApp } = await createApp(cConfig, cStore, { mailer: null, social: [], extensions: [hostedExtension({ billing: null, cells })], bridge });
cApp.listen(CONTROL);
const camille = cStore.createUser("camille@studio.test", "Camille");
const orgs = [
  ["Studio Nord", "ready", 4, 3],
  ["Atelier Sud", "ready", 12, 7],
  ["Collectif Léa & Sam", "creating", 0, 0],
] as const;
const made = orgs.map(([name, status, people, agents], i) => {
  const ws = cStore.createWorkspace(name, i === 1 ? "pro" : "free");
  if (i === 1) cStore.db.prepare("UPDATE workspaces SET plan_status = 'active' WHERE id = ?").run(ws.id);
  cStore.addMember(ws.id, camille.id, "owner");
  const cell = cells.create(ws, camille);
  cells.setStatus(cell.id, status, status === "ready" ? { version: "v1.1.0", disk_bytes: (i + 1) * 1_800_000_000 } : {});
  if (status === "ready") {
    const day = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    const tools: Record<string, unknown>[] = [];
    for (let d = 0; d < 7; d++) {
      tools.push({ day: day(d), tool: "publish_page", client: "Claude", calls: 14 * (i + 1) + d, errors: d === 2 ? 2 : 0, ms_total: 21000 * (i + 1) });
      tools.push({ day: day(d), tool: "edit_deck", client: "Claude", calls: 9 * (i + 1), errors: i === 1 && d < 3 ? 4 : 0, ms_total: 9000 });
      tools.push({ day: day(d), tool: "list_tasks", client: "ChatGPT", calls: 22, errors: 0, ms_total: 2200 });
      tools.push({ day: day(d), tool: "add_media", client: "autre", calls: 5 * i, errors: i, ms_total: 40000 });
    }
    cells.recordUsage(cells.byId(cell.id)!, { tools, snapshot: { version: "v1.1.0", people, agents, agents_active_7d: agents - 1, items: { page: 40 * (i + 1), deck: 6, write: 12, sheet: 3 }, folders: 9, storage_bytes: 0 } });
  }
  return { ws, cell };
});
cells.recordSupport(cells.byId(made[1]!.cell.id)!, { grant: "sup_1a2b3c4d5e6f", link: `https://${made[1]!.cell.app_host}/id/support/enter/xyz`, role: "member", reason: "Le deck « Lancement » ne s'ouvre plus", expires_at: new Date(Date.now() + 20 * 3600_000).toISOString() });

// One organisation's own install
const oConfig = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${ORG}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s" });
const oStore = new Store(":memory:");
const env = { DADA_USAGE_UPSTREAM: `http://localhost:${CONTROL}/id/cells/usage`, DADA_SUPPORT_UPSTREAM: `http://localhost:${CONTROL}/id/cells/support`, DADA_CELL_ID: "cell_demo", DADA_CELL_TOKEN: "dct_demo" };
const usage = new Usage(oStore, oConfig, () => "v1.1.0", env, (async () => new Response("{}")) as unknown as typeof fetch);
const support = new Support(oStore, oConfig, bridge, env, (async () => new Response("{}")) as unknown as typeof fetch);
const { app: oApp } = await createApp(oConfig, oStore, { mailer: null, social: [], bridge, usage, support });
oApp.listen(ORG);
const ws = oStore.createWorkspace("Studio Nord", "selfhost");
const owner = oStore.createUser("camille@studio.test", "Camille");
oStore.addMember(ws.id, owner.id, "owner");
for (const n of ["Nora", "Léa", "Sam"]) oStore.addMember(ws.id, oStore.createUser(`${n.toLowerCase().replace("é", "e")}@studio.test`, n).id, "member");
for (const [k, n] of [["page", 41], ["deck", 6], ["write", 12], ["sheet", 3]] as const)
  for (let j = 0; j < n; j++) oStore.db.prepare("INSERT INTO lib_items (id, workspace_id, kind, ref, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', ?, '2026-12-19', '2026-12-19')").run(`${k}${j}`, ws.id, k, `${k}${j}`, owner.id);
usage.record([
  { tool: "publish_page", client: "Claude", calls: 48, errors: 1, ms_total: 71000 },
  { tool: "edit_deck", client: "Claude", calls: 21, errors: 0, ms_total: 19000 },
  { tool: "list_tasks", client: "ChatGPT", calls: 30, errors: 0, ms_total: 2900 },
  { tool: "add_media", client: "Claude", calls: 12, errors: 2, ms_total: 88000 },
  { tool: "read_comments", client: "ChatGPT", calls: 9, errors: 0, ms_total: 1200 },
]);
usage.lastPush = { at: new Date().toISOString(), ok: true };
const g = await support.create(ws, owner, 24, "member", "Un deck ne s'ouvre plus");
const entered = await support.enter(g.link.split("/").pop()!);
for (const p of ["/", "/id/library", "/id/projects", "/id/library/items?folder=fld_123"]) support.note(entered!.grant.id, `GET ${p}`);
const old = await support.create(ws, owner, 1, "admin", "Vérifier l'import des médias");
await support.end(old.grant, "Camille");

mkdirSync("/tmp/devorgs", { recursive: true });
writeFileSync(
  "/tmp/devorgs/info.json",
  JSON.stringify({ control: CONTROL, org: ORG, controlCookie: `dada_session=${cStore.createSession(camille.id)}`, orgCookie: `dada_session=${oStore.createSession(owner.id)}`, creatingWs: made[2]!.ws.id }),
);
console.log(`control http://localhost:${CONTROL}  org http://localhost:${ORG}`);
