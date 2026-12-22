import { describe, expect, it } from "vitest";
import { Here } from "../src/here.ts";
import { agentSpot } from "../src/sheet-routes.ts";

describe("who is on a page", () => {
  it("keeps a person while their page is open, and lets them go when it closes", () => {
    const here = new Here();
    const leaveA = here.join("ws", "art_1", { id: "usr_camille", name: "Camille" });
    const leaveB = here.join("ws", "art_1", { id: "usr_camille", name: "Camille" });
    here.join("ws", "art_1", { id: "usr_nora", name: "Nora" });
    expect(here.list("ws", "art_1").map((p) => p.name)).toEqual(["Camille", "Nora"]);
    // Two tabs: closing one keeps Camille.
    leaveA();
    expect(here.list("ws", "art_1").some((p) => p.name === "Camille")).toBe(true);
    leaveB();
    expect(here.list("ws", "art_1").map((p) => p.name)).toEqual(["Nora"]);
    // Another team never sees this room.
    expect(here.list("other", "art_1")).toEqual([]);
  });

  it("gives each person one colour, and shows agents until their work is over", () => {
    const here = new Here();
    here.move("ws", "art_1", { id: "usr_camille", name: "Camille", agent: false }, { p: { e: "0", fx: 0, fy: 0 } });
    here.agent("ws", "art_1", { id: "agt_0123456789abcdef", name: "Claude" }, "writing", { slide: "intro" });
    here.agent("ws", "art_1", { id: "agt_0123456789abcdef", name: "Claude" }, "writing");
    const list = here.list("ws", "art_1");
    expect(list.find((p) => p.kind === "agent")).toMatchObject({ name: "Claude", face: "/id/avatars/agt_0123456789abcdef.svg", cursor: { slide: "intro" }, doing: "writing" });
    const other = new Here();
    other.move("ws", "x", { id: "usr_camille", name: "Camille", agent: false }, null);
    expect(other.list("ws", "x")[0]!.color).toBe(list.find((p) => p.kind === "person")!.color);
    here.agentsDone("ws", "art_1");
    expect(here.list("ws", "art_1").map((p) => p.kind)).toEqual(["person"]);
  });

  it("tells the room when something changes, in one go", async () => {
    const here = new Here();
    const seen: number[] = [];
    here.subscribe("ws", "art_1", (list) => seen.push(list.length));
    here.move("ws", "art_1", { id: "usr_camille", name: "Camille", agent: false }, { p: 1 });
    here.move("ws", "art_1", { id: "usr_camille", name: "Camille", agent: false }, { p: 2 });
    here.agent("ws", "art_1", { id: "agt_0123456789abcdef", name: "Claude" }, "reading");
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toEqual([2]);
  });

  it("points at the cell an agent changed last on a sheet", () => {
    expect(agentSpot([{ op: "cell", row: "r1", col: "c2", value: 3 }])).toEqual({ cell: { row: "r1", col: "c2" } });
    expect(agentSpot([{ op: "cell", row: "r1", col: "c2", value: 3 }, { op: "put", item: { id: "r9", type: "row" } }])).toEqual({ cell: { row: "r9" } });
    expect(agentSpot([{ op: "put", item: { id: "v1", type: "view" } }])).toBeUndefined();
  });
});
