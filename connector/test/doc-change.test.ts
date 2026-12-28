import express from "express";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { mountExportSource } from "../src/export-source.js";
import { WriteBridge } from "../src/write-bridge.js";

/** Core renames or erases a document through the connector, the only one that knows where Dada Doc is. */
describe("a document changed from its card", () => {
  const seen: string[] = [];
  let status = 200;
  let write: Server;
  let connector: Server;
  let base = "";
  const listen = async (server: Server) => {
    await new Promise<void>((done) => server.listen(0, () => done()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const ask = (method: string, path: string, body?: unknown, secret = "s3cret") =>
    fetch(`${base}/internal/doc/${path}`, { method, headers: { "x-dada-internal-secret": secret, authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.status);

  beforeAll(async () => {
    const stand = express();
    stand.use(express.json());
    stand.use((req, res) => {
      seen.push(`${req.method} ${req.path} ${req.get("x-dada-internal-secret")} ${JSON.stringify(req.body ?? {})}`);
      res.status(status).json({});
    });
    write = createServer(stand);
    const app = express();
    mountExportSource(app, { internalSecret: "s3cret", clientFor: () => ({}) as ArtifactServerClient, write: new WriteBridge(new URL(await listen(write))) });
    connector = createServer(app);
    base = await listen(connector);
  });
  afterAll(() => {
    write.close();
    connector.close();
  });

  it("passes the change on, only for core", async () => {
    expect(await ask("DELETE", "doc-1", undefined, "guess")).toBe(401);
    expect(await ask("PUT", "doc-1/title", { title: "Note 2" })).toBe(200);
    expect(await ask("DELETE", "doc-1")).toBe(200);
    expect(seen).toEqual(['PUT /internal/docs/doc-1/title s3cret {"title":"Note 2"}', "DELETE /internal/docs/doc-1 s3cret {}"]);
  });

  it("says when Dada Doc refused", async () => {
    status = 500;
    expect(await ask("DELETE", "doc-1")).toBe(502);
  });
});
