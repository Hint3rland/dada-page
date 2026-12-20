import { describe, expect, it } from "vitest";
import { docPlaces } from "../server/access.js";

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
