import { describe, expect, it } from "vitest";
import { VersionStore } from "../src/versions.ts";

const person = { id: "usr_1", name: "Camille", email: "camille@studio.test" };
const agent = { id: "agt_0123456789abcdef", name: "Claude Studio" };

describe("versions kept with git", () => {
  it("records who saved, and for whom the agent acted", async () => {
    const v = new VersionStore(":memory:");
    const first = await v.record({ workspaceId: "ws_1", kind: "page", ref: "art_1", title: "Note", file: "index.html", content: "<h1>A</h1>", person });
    expect(first?.agent).toBeNull();
    expect(first?.person.name).toBe("Camille");
    const second = await v.record({ workspaceId: "ws_1", kind: "page", ref: "art_1", title: "Note v2", file: "index.html", content: "<h1>B</h1>", person, agent });
    expect(second?.agent).toEqual(agent);
    expect(await v.record({ workspaceId: "ws_1", kind: "page", ref: "art_1", title: "Same", file: "index.html", content: "<h1>B</h1>", person, agent })).toBeNull();
    const list = await v.history("ws_1", "page", "art_1");
    expect(list.map((x) => x.message)).toEqual(["Note v2", "Note"]);
    expect(await v.read("ws_1", "page", "art_1", "index.html", list[1]!.sha)).toBe("<h1>A</h1>");
    // Teams never share a repository.
    expect(await v.history("ws_2", "page", "art_1")).toEqual([]);
  });

  it("folds a writing session into one version per author", async () => {
    const v = new VersionStore(":memory:");
    const base = { workspaceId: "ws_1", kind: "write", ref: "doc_1", title: "Doc", file: "doc.md", person, agent, coalesceMinutes: 10 };
    await v.record({ ...base, content: "# Doc\n\nUn" });
    await v.record({ ...base, content: "# Doc\n\nUn deux" });
    await v.record({ ...base, content: "# Doc\n\nUn deux trois" });
    expect(await v.history("ws_1", "write", "doc_1")).toHaveLength(1);
    // Someone else's edit starts a new version.
    await v.record({ ...base, agent: null, content: "# Doc\n\nUn deux trois quatre" });
    const list = await v.history("ws_1", "write", "doc_1");
    expect(list).toHaveLength(2);
    expect(await v.read("ws_1", "write", "doc_1", "doc.md", list[0]!.sha)).toContain("quatre");
  });

  it("refuses paths that leave the item's folder", async () => {
    const v = new VersionStore(":memory:");
    await expect(v.record({ workspaceId: "ws_1", kind: "page", ref: "..", title: "x", file: "index.html", content: "x", person })).rejects.toThrow();
    await expect(v.record({ workspaceId: "../x", kind: "page", ref: "a", title: "x", file: "index.html", content: "x", person })).rejects.toThrow();
    await expect(v.record({ workspaceId: "ws_1", kind: "page", ref: "a", title: "x", file: ".git", content: "x", person })).rejects.toThrow();
  });
});
