import { DatabaseSync } from "node:sqlite";
import { existsSync, rmSync } from "node:fs";
import { loadConfig } from "./config.ts";
import { Store } from "./db.ts";
import { accessLink } from "./access-links.ts";
import { fetchArchive, isEmptyInstall, Moves, placeReady, readCode, sendArchive, type Sending } from "./move.ts";
import { emailHash } from "./hub.ts";
import { rebase } from "./move-rebase.ts";
import { StorageQuota } from "./storage-quota.ts";

/**
 * Commands for the server's scripts (deploy/selfhost/restore.sh and move.sh), run inside the core image:
 *   rebase <old domain> <old content domain> <new domain> <new content domain> [owner e-mail]
 *          on /core and /library, nothing running
 *   empty  exits 0 when this install holds nothing yet, 3 otherwise
 *   access <e-mail>   prints a one-time link to choose a password (installs without e-mail)
 *   owners prints the owners' e-mails
 *   sending         prints "<status> <redirect> <new domain> <new content domain>" of the move an owner started
 *   state <status> [message]   writes where it is
 *   ready <version>            asks the new organisation, before the long work, whether it can take everything
 *   send <archive> <version>   sends the archive to the organisation that gave the code
 *   fetch <code> <file>        fetches an archive prepared by a hosted organisation
 */
const [cmd, ...args] = process.argv.slice(2);
const dataDir = process.env.DADA_DATA_DIR ?? "/data";
try {
  if (cmd === "rebase") {
    const [d1, c1, d2, c2, owner] = args as [string, string, string, string, string?];
    const r = rebase({ core: "/core", library: "/library", from: { domain: d1, content: c1 }, to: { domain: d2, content: c2 }, owner: owner || undefined });
    console.log(`People: ${r.people}. Links rewritten: ${r.links}. Pages: ${r.pages}. Files kept with git: ${r.versions}.`);
  } else if (cmd === "empty") {
    const file = `${dataDir}/core.sqlite`;
    if (existsSync(file)) {
      const db = new DatabaseSync(file, { readOnly: true });
      const empty = isEmptyInstall(db);
      db.close();
      if (!empty) process.exitCode = 3;
    }
  } else if (cmd === "access" || cmd === "owners") {
    const store = new Store(dataDir);
    if (cmd === "owners") {
      const ws = store.firstWorkspace();
      for (const m of ws ? store.members(ws.id) : []) if (m.role === "owner" && m.status === "active") console.log(m.email);
    } else {
      const user = store.userByEmail(args[0] ?? "");
      if (!user) throw new Error(`Nobody here with this e-mail: ${args[0] ?? ""}`);
      console.log(accessLink(store, loadConfig().publicUrl, user.id));
    }
  } else if (cmd === "sending" || cmd === "state" || cmd === "redirected" || cmd === "ready" || cmd === "send") {
    const moves = new Moves(dataDir);
    const m = moves.read<Sending>("send.json");
    const note = (change: Partial<Sending>) => moves.write("send.json", { ...m, ...moves.read<Sending>("send.json"), ...change });
    if (cmd === "sending") console.log(m ? `${m.status} ${m.redirect ?? "no"} ${m.to.domain} ${m.to.content}` : "none");
    else if (!m) throw new Error("No move was started. An owner starts it in Réglages > Avancé.");
    else if (cmd === "state") note({ status: args[0] as Sending["status"], message: args[1] });
    else if (cmd === "ready") {
      try {
        await placeReady(readCode(m.code, "in"), args[0] ?? "dev", new StorageQuota(new Store(dataDir), dataDir, false).used());
      } catch (error) {
        note({ status: "failed", message: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    } else if (cmd === "redirected") note({ redirect: args[0] === "on" ? "on" : undefined });
    else {
      const store = new Store(dataDir);
      const ws = store.firstWorkspace();
      const members = ws ? store.members(ws.id).filter((x) => x.status === "active") : [];
      try {
        await sendArchive({
          code: readCode(m.code, "in"),
          file: args[0]!,
          about: { version: args[1] ?? "dev", people: members.length, owners: members.filter((x) => x.role === "owner").map((x) => emailHash(x.email)) },
          progress: (p) => {
            note(p);
            // Arrived whole: a large archive does not keep its room on this server while the new place is made ready.
            if (p.status === "restoring") rmSync(args[0]!, { force: true });
            console.log(p.status === "sending" ? `Sent ${Math.round((p.sent! / p.size!) * 100)} %` : "Everything is sent. The new organisation is being put in place.");
          },
        });
        note({ status: "done", message: undefined });
        console.log(`Done: https://${m.to.domain}`);
      } catch (error) {
        note({ status: "failed", message: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    }
  } else if (cmd === "fetch") {
    await fetchArchive(readCode(args[0] ?? "", "out"), args[1]!, { log: console.log });
  } else throw new Error(`Unknown command: ${cmd}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
