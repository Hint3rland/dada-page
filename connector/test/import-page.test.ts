import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactServerClient } from "../src/artifact-server.js";
import { mountExportSource } from "../src/export-source.js";

const servers: Server[] = [];
const listen = (server: Server) =>
  new Promise<string>((done) => {
    servers.push(server);
    server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });

/** The connector's import route, in front of a library that keeps the bytes it receives. */
async function setup() {
  const stored: Buffer[] = [];
  let library = "";
  library = await listen(
    createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      if (req.method === "PUT") {
        stored.push(body);
        return res.end();
      }
      const { id, params } = JSON.parse(body.toString("utf8"));
      const structuredContent =
        params.name === "artifact_create_upload"
          ? { uploadId: "u1", uploadGrant: { token: "grant" }, files: [{ path: "index.html", uploadUrl: `${library}/upload` }] }
          : { artifact: { id: "p1", name: "Repérages", accessSetting: "account_required" }, version: { id: "v1", number: 1 }, links: { review: "/review/p1" } };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent } }));
    }),
  );
  const app = express();
  mountExportSource(app, { internalSecret: "secret", clientFor: (token) => new ArtifactServerClient({ baseUrl: library, token }) });
  const connector = await listen(createServer(app));
  const send = (body: string | Buffer) =>
    fetch(`${connector}/internal/import/page`, {
      method: "POST",
      headers: { "x-dada-internal-secret": "secret", authorization: "Bearer nora", "content-type": "text/html", "x-dada-title": encodeURIComponent("Repérages") },
      body: body as BodyInit,
    });
  return { stored, send };
}

describe("a page received from another organisation", () => {
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  it("reaches the library byte for byte, never turned into text on the way", async () => {
    const { stored, send } = await setup();
    // Not valid UTF-8 on purpose: turning it into text and back would change it.
    const page = Buffer.concat([Buffer.from("<!doctype html><p>Déjà → 😀</p>"), Buffer.from([0xff, 0xfe])]);
    const res = await send(page);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ref: "p1", title: "Repérages" });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.equals(page)).toBe(true);
  });

  it("refuses an empty page", async () => {
    const { stored, send } = await setup();
    expect((await send(" \n ")).status).toBe(400);
    expect(stored).toHaveLength(0);
  });
});
