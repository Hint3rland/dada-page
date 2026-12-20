import { describe, expect, it } from "vitest";
import type { LibraryClient } from "../src/library.js";
import { checkRules, withNote } from "../src/rule-checks.js";

const rule = { id: "e-abc123", text: "Tout ce qui a servi est noté.", source: "team" };
const fake = (status: number, data: unknown, sent: unknown[] = []) =>
  ({
    link: (p: string) => `https://dada.example${p}`,
    coreWithStatus: async (_m: string, _p: string, body: unknown) => {
      sent.push(body);
      return { status, data };
    },
  }) as unknown as LibraryClient;

describe("rule checks in the connector", () => {
  it("goes on when every rule is answered, and says when it was out of rule", async () => {
    const sent: unknown[] = [];
    expect(await checkRules(fake(200, { result: "pass" }, sent), { moment: "publish", title: "Affiche", folder: "Nuit Blanche" })).toBe("");
    expect(sent[0]).toMatchObject({ moment: "publish", folder: "Nuit Blanche", checks: [] });
    const out = await checkRules(fake(200, { result: "pass", out_of_rule: true, question: { decided_by: "Camille", decided_note: "Une fois." } }), { moment: "take", title: "", task_id: "t1" });
    expect(out).toContain("out of rule");
    expect(out).toContain("Camille");
  });

  it("lists the rules to answer, gives the question link, and stops when told", async () => {
    await expect(checkRules(fake(422, { result: "missing", missing: [rule], rules: [rule] }), { moment: "publish", title: "x" })).rejects.toThrow(/\[e-abc123\] \(team\) Tout ce qui a servi est noté/);
    await expect(
      checkRules(fake(409, { result: "held", question: { id: "rq_1", status: "open", link: "/id/rules/questions/rq_1" } }), { moment: "publish", title: "x" }),
    ).rejects.toThrow(/https:\/\/dada\.example\/id\/rules\/questions\/rq_1 .*question_id "rq_1"/);
    await expect(
      checkRules(fake(409, { result: "stop", question: { id: "rq_1", status: "rule", decided_by: "Camille", decided_note: "", link: "" } }), { moment: "hand", title: "x" }),
    ).rejects.toThrow(/propose_skill/);
  });

  it("does nothing on an older Dada Page, and adds its note to a result", async () => {
    expect(await checkRules(fake(404, { error: "Not found" }), { moment: "publish", title: "x" })).toBe("");
    expect(withNote({ content: [{ type: "text", text: "Publié." }] }, " Hors règle.")).toEqual({ content: [{ type: "text", text: "Publié. Hors règle." }] });
  });
});
