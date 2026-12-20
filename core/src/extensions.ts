import { pathToFileURL } from "node:url";
import { isAbsolute, resolve } from "node:path";
import type express from "express";
import type { Config } from "./config.ts";
import type { Store, User, Workspace } from "./db.ts";
import type { Mailer } from "./mail.ts";
import type { PageContext } from "./app.ts";

/**
 * A way to add routes to core without changing it.
 * A self-hosted install runs with none. Our hosted site adds its subscriptions and organisations this way,
 * from a separate package, on top of the same core.
 */

export interface ExtensionApi {
  config: Config;
  store: Store;
  mailer: Mailer | null;
  /** The helpers core's own pages use: sessions, forms, the current person and team. */
  ctx: PageContext;
}

export interface ExtensionHooks {
  /** Mounted before the sign-in routes. */
  early?: express.Router;
  /** Mounted right after the sign-in routes. */
  routes?: express.Router;
  /** Where to send someone who just created a team space, instead of core's own page. */
  afterSpace?: (ws: Workspace, user: User) => string | null;
}

export interface CoreExtension {
  name: string;
  setup(api: ExtensionApi): ExtensionHooks | Promise<ExtensionHooks>;
}

/** Load the extensions named in DADA_EXTENSIONS: module paths, separated by commas. */
export async function loadExtensions(env: NodeJS.ProcessEnv = process.env): Promise<CoreExtension[]> {
  const list = (env.DADA_EXTENSIONS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const out: CoreExtension[] = [];
  for (const spec of list) {
    const url = spec.startsWith(".") || isAbsolute(spec) ? pathToFileURL(resolve(spec)).href : spec;
    const mod = (await import(url)) as { default?: CoreExtension; extension?: CoreExtension };
    const ext = mod.default ?? mod.extension;
    if (!ext || typeof ext.setup !== "function") throw new Error(`DADA_EXTENSIONS: ${spec} exports no extension`);
    out.push(ext);
  }
  return out;
}
