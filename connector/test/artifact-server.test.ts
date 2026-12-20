import { describe, expect, it } from "vitest";
import { parseRpcBody } from "../src/artifact-server.js";

describe("parseRpcBody", () => {
  it("reads plain JSON", () => {
    expect(parseRpcBody('{"jsonrpc":"2.0","id":1,"result":{}}').id).toBe(1);
  });
  it("reads a one-event SSE stream", () => {
    expect(parseRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{}}\n\n').id).toBe(2);
  });
  it("fails on an empty answer", () => {
    expect(() => parseRpcBody("event: message\n\n")).toThrow();
  });
});
