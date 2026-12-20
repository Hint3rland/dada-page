import { loadConfig } from "./config.ts";
import { Store } from "./db.ts";
import { createApp } from "./app.ts";
import { loadExtensions } from "./extensions.ts";

const config = loadConfig();
const store = new Store(config.dataDir);
// A hosted organisation: the provisioner gives the owner's first access, so nobody has to read the log.
const presetSetup = process.env.DADA_SETUP_TOKEN?.trim();
if (presetSetup && store.userCount() === 0 && !store.getSetting("setup.token")) store.setSetting("setup.token", presetSetup);
const extensions = await loadExtensions(process.env);
if (config.mode === "hosted" && !extensions.length) console.warn("Mode hosted without extensions: no sign-up, subscriptions or organisations. Set DADA_EXTENSIONS.");
const { app, mailer, updates } = await createApp(config, store, { extensions });
if (config.mode === "selfhost") updates.start();

app.listen(config.port, "0.0.0.0", () => {
  console.log(`Dada Page core on :${config.port} — issuer ${config.issuer} — mode ${config.mode} — version ${updates.current} — e-mail ${mailer?.transport ?? "none (passwords)"}${extensions.length ? ` — extensions ${extensions.map((e) => e.name).join(", ")}` : ""}`);
  if (config.mode === "selfhost" && store.workspaceCount() === 0) {
    // Only someone who can read the server's log can claim a new install.
    console.log(`Premier accès (first access): ${config.publicUrl}/id/setup/${store.setupToken()}`);
  }
});
