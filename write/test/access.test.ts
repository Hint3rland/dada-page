import { afterEach, describe, expect, it, vi } from "vitest";
import { Access, docPlaces } from "../server/access.js";

describe("docPlaces", () => {
  it("keeps only documents, with the project above their folder", () => {
    const places = docPlaces({
      folders: [
        { id: "p1", parent_id: null },
        { id: "f1", parent_id: "p1" },
        { id: "f2", parent_id: "f1" },
      ],
      items: [
        { kind: "write", ref: "doc-camille", folder_id: "f2" },
        { kind: "write", ref: "doc-nora", folder_id: null },
        { kind: "page", ref: "page-lea", folder_id: "f1" },
        { kind: "write", ref: "doc-sam", folder_id: "hidden" },
      ],
    });
    expect(places.get("doc-camille")).toEqual({ folderId: "f2", projectId: "p1" });
    expect(places.get("doc-nora")).toEqual({ folderId: null, projectId: null });
    expect(places.has("page-lea")).toBe(false);
    expect(places.get("doc-sam")?.projectId).toBe(null);
  });
});

describe("visibleDocs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks core as the person, or as the person behind the agent", async () => {
    const asked: Record<string, string>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> }) => {
      asked.push(init.headers);
      return Response.json({ folders: [], items: [{ kind: "write", ref: "doc-camille", folder_id: null }] });
    });
    const access = new Access("http://core", "s3cret");
    expect([...(await access.visibleDocs({ cookie: "dada_session=nora" }))!.keys()]).toEqual(["doc-camille"]);
    expect([...(await access.visibleDocs({ user: "usr_nora" }))!.keys()]).toEqual(["doc-camille"]);
    expect(asked).toEqual([{ cookie: "dada_session=nora" }, { "x-dada-user": "usr_nora", "x-dada-internal-secret": "s3cret" }]);
  });

  it("gives nothing when nobody is named or core refuses", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    const access = new Access("http://core");
    expect(await access.visibleDocs({ cookie: "dada_session=old" })).toBeNull();
    expect(await access.visibleDocs({ cookie: undefined })).toBeNull();
    expect(await access.visibleDocs({ user: undefined })).toBeNull();
  });
});
