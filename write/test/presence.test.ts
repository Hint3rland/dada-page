import { describe, expect, it } from "vitest";
import { whoIsHere } from "../web/presence.js";

const isAgentName = (n: string) => /claude|chatgpt/i.test(n);
const states = (...users: Record<string, string>[]) => new Map(users.map((user, i) => [i + 1, { user }]));
const here = (s: ReturnType<typeof states>, me = 1) => whoIsHere(s, me, isAgentName, new Map());

describe("whoIsHere", () => {
  it("shows an account once, however many tabs it has open", () => {
    const camille = { id: "usr_camille", name: "Camille", color: "#111" };
    const list = here(states(camille, { id: "usr_nora", name: "Nora", color: "#222" }, camille, camille), 3);
    expect(list.map((p) => [p.name, p.me])).toEqual([["Camille", true], ["Nora", false]]);
  });

  it("shows a guest's tabs once, and keeps two people with the same name apart", () => {
    expect(here(states({ name: "Invité 53", color: "#111" }, { name: "Invité 53", color: "#111" }))).toHaveLength(1);
    expect(here(states({ id: "usr_1", name: "Sam", color: "#111" }, { id: "usr_2", name: "Sam", color: "#111" }))).toHaveLength(2);
  });

  it("tells agents from people", () => {
    const list = here(
      states(
        { id: "usr_1", name: "Léa", color: "#111" },
        { id: "agt_0123456789abcdef", name: "Claude de Léa", agent: "true" },
        { id: "usr_2", name: "Claude Martin", color: "#222" },
      ),
    );
    expect(list.map((p) => p.agent)).toEqual([false, true, false]);
    expect(list[1]!.face).toBe("/id/avatars/agt_0123456789abcdef.svg");
  });
});
