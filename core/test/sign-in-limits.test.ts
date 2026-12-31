import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store, validEmail } from "../src/db.ts";
import type { Mail, Mailer } from "../src/mail.ts";
import type { SocialProvider } from "../src/social.ts";
import { CappedStore, onPrivateNetwork } from "../src/visitors.ts";
import { Browser, fakeBridge, listen } from "./helpers.ts";

/** Keeps every e-mail, and writes nothing in the test's log. */
class QuietMailer implements Mailer {
  readonly transport = "log";
  sent: Mail[] = [];
  async send(mail: Mail) {
    this.sent.push(mail);
  }
}

/** Far longer than any address. */
const LONG = `a@${".".repeat(50_000)}@`;
/** Much more than these checks need, even on a busy machine. */
const QUICK = 1_000;
const timed = async <T>(run: () => T | Promise<T>) => {
  const start = performance.now();
  const result = await run();
  return { result, ms: performance.now() - start };
};

async function core(env: Record<string, string>, opts: { mailer: Mailer | null; social?: SocialProvider[]; hub?: { url: string; cellId: string; cellToken: string } }) {
  const store = new Store(":memory:");
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", ...env });
  const { app } = await createApp(config, store, { social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, ...opts });
  const server = await listen(app);
  return { store, ...server, browser: (ip?: string) => new Browser(() => server.url, ip) };
}

describe("e-mail addresses", () => {
  it("accepts the addresses people have", () => {
    const longest = `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(59)}.example`;
    for (const email of [
      "camille@studio.test",
      "camille+pages@studio.test",
      "nora.o'neil@mail.eu.studio.test",
      "léa@café.test",
      "sam@localhost.x",
      "  sam@studio.test  ",
      longest,
      `${"a".repeat(254 - "@studio.test".length)}@studio.test`,
    ])
      expect(validEmail(email), email).toBe(true);
    expect(longest).toHaveLength(254);
  });

  it("refuses what is not one", () => {
    for (const email of ["", "@", "camille", "camille@", "@studio.test", "camille@studio", "camille@.test", "camille@studio.", "a@b@studio.test", "cam ille@studio.test", "camille@stu\tdio.test"]) expect(validEmail(email), email).toBe(false);
    expect(validEmail(`${"a".repeat(255 - "@studio.test".length)}@studio.test`)).toBe(false);
  });

  it("answers the same as the check it replaces", () => {
    const before = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
    const letters = ["a", "@", ".", " ", "é"];
    // Every text of up to 6 of these letters.
    for (let n = 0; n <= 6; n++)
      for (let i = 0; i < letters.length ** n; i++) {
        const text = Array.from({ length: n }, (_, k) => letters[Math.floor(i / letters.length ** k) % letters.length]).join("");
        if (validEmail(text) !== before.test(text.trim())) expect.fail(JSON.stringify(text));
      }
  });

  it("answers at once on a very long text", async () => {
    const { result, ms } = await timed(() => validEmail(LONG));
    expect(result).toBe(false);
    expect(ms).toBeLessThan(QUICK);
  });
});

describe("very long addresses in the forms", () => {
  let c: Awaited<ReturnType<typeof core>>;
  let owner: Browser;
  beforeAll(async () => {
    c = await core({}, { mailer: null });
    owner = c.browser();
    await owner.get(`/id/setup/${c.store.setupToken()}`);
    await owner.post("/id/setup/owner", { name: "Camille", email: "camille@studio.test", password: "long-enough-pw" });
    await owner.post("/id/space", { workspace: "Studio", next: "/id" });
  });
  afterAll(() => c.close());

  it("are refused at once when inviting to the team", async () => {
    const { result, ms } = await timed(() => owner.post("/id/team/invite", { email: LONG, role: "member" }));
    expect(result.status).toBe(400);
    expect(await result.text()).toContain("Adresse email invalide");
    expect(ms).toBeLessThan(QUICK);
    expect(await (await owner.post("/id/team/invite", { email: "nora+studio@mail.studio.test", role: "member" })).text()).toContain("Envoie-lui ce lien");
  });

  it("are refused at once when inviting to a project", async () => {
    const made = await fetch(`${c.url}/id/api/library/folders`, { method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "Site" }) });
    const project = ((await made.json()) as { id: string }).id;
    const { result, ms } = await timed(() => owner.post(`/id/projects/${project}/members/invite`, { email: LONG, role: "viewer" }));
    expect(await result.text()).toContain("Adresse e-mail invalide");
    expect(ms).toBeLessThan(QUICK);
  });

  it("are refused at once with a password", async () => {
    const { result, ms } = await timed(() => c.browser().post("/id/login/password", { email: LONG, password: "nope", next: "/id" }));
    expect(result.status).toBe(401);
    expect(ms).toBeLessThan(QUICK);
  });
});

/** As in signin.ts: codes sent, or failed tries, for one visitor in 15 minutes. */
const MOST = 60;
/** What our Caddy adds when another web server stands in front: the address it sees, on the private network. */
const GATEWAY = "172.18.0.1";

describe("sign-in requests per visitor (hosted, open to sign-up)", () => {
  let c: Awaited<ReturnType<typeof core>>;
  const mailer = new QuietMailer();
  const google: SocialProvider = { id: "google", label: "Google", clientId: "google-client", clientSecret: "s", discovery: "http://127.0.0.1:1/none" };
  beforeAll(async () => void (c = await core({ DADA_MODE: "hosted" }, { mailer, social: [google] })));
  afterAll(() => c.close());
  afterEach(() => vi.useRealTimers());

  let n = 0;
  const ask = (b: Browser) => b.post("/id/login/email", { email: `person-${++n}@studio.test`, next: "/id/team" });
  /** Asks for codes until the limit, each for another address. */
  const useUp = async (from: (i: number) => string) => {
    for (let i = 0; i < MOST; i++) expect((await ask(c.browser(from(i)))).status, `request ${i + 1}`).toBe(303);
  };

  it("refuses very long addresses at once, and sends nothing", async () => {
    const before = mailer.sent.length;
    const { result, ms } = await timed(() => c.browser("203.0.113.1").post("/id/login/email", { email: LONG, next: "/id" }));
    expect(result.status).toBe(400);
    expect(await result.text()).toContain("pas l&#39;air valide");
    expect(ms).toBeLessThan(QUICK);
    expect(mailer.sent).toHaveLength(before);
  });

  it("stops one visitor who asks for many codes, not the next one, and forgets after 15 minutes", async () => {
    await useUp(() => "203.0.113.10");
    const before = mailer.sent.length;
    const b = c.browser("203.0.113.10");
    const refused = await ask(b);
    expect(refused.status).toBe(429);
    const html = await refused.text();
    expect(html).toContain("Trop de codes demandés. Attends quelques minutes.");
    // The form is still there, filled in.
    expect(html).toContain(`value="person-${n}@studio.test"`);
    expect(html).toContain('value="/id/team"');
    expect(mailer.sent).toHaveLength(before);

    expect((await ask(c.browser("203.0.113.11"))).status).toBe(303);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 14 * 60_000 });
    expect((await ask(b)).status).toBe(429);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await ask(b)).status).toBe(303);
  });

  it("counts a code sent again, and keeps the code page open", async () => {
    const b = c.browser("203.0.113.20");
    const flow = new URL((await ask(b)).headers.get("location")!, "http://x").searchParams.get("f")!;
    for (let i = 1; i < MOST; i++) await ask(b);
    const again = await b.post("/id/login/resend", { flow });
    expect(again.status).toBe(429);
    const html = await again.text();
    expect(html).toContain("Trop de codes demandés");
    expect(html).toContain(`value="${flow}"`);
    // Wrong codes have their own count: the code already received still works.
    const code = /(?:code de connexion : )(\d{3}) (\d{3})/.exec(mailer.sent.at(-MOST)!.text)!;
    // The browser that asked last holds another code's cookie: put the first one back.
    b.cookie = `dada_login=${flow}`;
    expect((await b.post("/id/login/code", { flow, code: code[1]! + code[2]! })).status).toBe(303);
  });

  it("does not count pages opened", async () => {
    const b = c.browser("203.0.113.30");
    for (let i = 0; i < MOST + 5; i++) expect((await b.get("/id/login")).status).toBe(200);
    expect((await ask(b)).status).toBe(303);
  });

  it("stops one visitor who tries many codes", async () => {
    const b = c.browser("203.0.113.40");
    for (let i = 0; i < MOST; i++) expect((await b.post("/id/login/code", { flow: `lgn_${i}`, code: "000000" })).status).toBe(400);
    const refused = await b.post("/id/login/code", { flow: "lgn_x", code: "000000" });
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain("Trop d&#39;essais. Attends quelques minutes.");
    expect((await c.browser("203.0.113.41").post("/id/login/code", { flow: "lgn_x", code: "000000" })).status).toBe(400);
  });

  it("stops one visitor who tries many links, without closing the forms to them", async () => {
    const b = c.browser("203.0.113.50");
    for (let i = 0; i < MOST; i++) expect((await b.get(`/id/login/link/none-${i}`)).status).toBe(400);
    expect((await b.get("/id/login/link/none")).status).toBe(429);
    expect((await b.get("/id/oauth/google/callback?state=x")).status).toBe(429);
    expect((await ask(b)).status).toBe(303);
  });

  it("counts a visitor by the address our proxies saw", async () => {
    // Another web server in front that adds to the header instead of replacing it.
    await useUp((i) => `198.51.100.${i}, 203.0.113.60, ${GATEWAY}`);
    expect((await ask(c.browser(`198.51.100.200, 203.0.113.60, ${GATEWAY}`))).status).toBe(429);
    expect((await ask(c.browser(`10.0.0.7, 203.0.113.60, ${GATEWAY}`))).status).toBe(429);
    expect((await ask(c.browser(`203.0.113.60`))).status).toBe(429);
    expect((await ask(c.browser(`198.51.100.200, 203.0.113.61, ${GATEWAY}`))).status).toBe(303);
  });

  it("counts the many addresses of one IPv6 line as one visitor", async () => {
    await useUp((i) => `2001:db8:1:1::${i + 1}`);
    expect((await ask(c.browser("2001:db8:1:1::ffff"))).status).toBe(429);
    expect((await ask(c.browser("2001:db8:2:1::1"))).status).toBe(303);
  });

  it("leaves more room when the address may stand for many people", async () => {
    // A private address: an office's own network, or visitors a server in front does not name.
    for (let i = 0; i <= MOST; i++) expect((await ask(c.browser(GATEWAY))).status).toBe(303);
  });
});

describe("sign-in requests per visitor (passwords)", () => {
  let c: Awaited<ReturnType<typeof core>>;
  beforeAll(async () => {
    c = await core({}, { mailer: null });
    c.store.createWorkspace("Studio", "selfhost");
    c.store.createUser("nora@studio.test", "Nora", "a-long-password");
  });
  afterAll(() => c.close());

  it("stops one visitor who tries many addresses, not the next one", async () => {
    const b = c.browser("203.0.113.10");
    for (let i = 0; i < MOST; i++) expect((await b.post("/id/login/password", { email: `person-${i}@studio.test`, password: "nope", next: "/id" })).status).toBe(401);
    const refused = await b.post("/id/login/password", { email: "nora@studio.test", password: "a-long-password", next: "/id" });
    expect(refused.status).toBe(429);
    const html = await refused.text();
    expect(html).toContain("Trop d&#39;essais. Attends quelques minutes.");
    expect(html).toContain('name="password"');
    expect((await c.browser("203.0.113.11").post("/id/login/password", { email: "nora@studio.test", password: "a-long-password", next: "/id" })).status).toBe(303);
  });

  it("does not count the right password", async () => {
    for (let i = 0; i < MOST + 5; i++) expect((await c.browser("203.0.113.20").post("/id/login/password", { email: "nora@studio.test", password: "a-long-password", next: "/id" })).status).toBe(303);
  });
});

describe("a hosted organisation, whose sign-in is the hub's", () => {
  it("keeps sending people to the hub, however many times", async () => {
    const c = await core({}, { mailer: new QuietMailer(), hub: { url: "http://hub.test", cellId: "cell_1", cellToken: "secret" } });
    const b = c.browser("203.0.113.10");
    for (let i = 0; i < MOST + 5; i++) expect((await b.get("/id/hub/start?next=%2Fid")).headers.get("location")).toContain("http://hub.test/id/hub/sso?cell=cell_1");
    c.close();
  });
});

describe("the counts kept in memory", () => {
  const store = (most: number) => {
    const s = new CappedStore(most);
    s.init({ windowMs: 1_000 });
    return s;
  };
  afterEach(() => vi.useRealTimers());

  it("starts again after the window, and drops the visitors who left", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = store(100);
    for (let i = 0; i < 50; i++) s.increment(`v${i}`);
    expect(s.increment("v0").totalHits).toBe(2);
    expect(s.size).toBe(50);
    vi.setSystemTime(Date.now() + 1_001);
    expect(s.increment("v0").totalHits).toBe(1);
    expect(s.size).toBe(1);
  });

  it("never keeps more than its limit: the oldest go first", () => {
    const s = store(3);
    for (const v of ["a", "b", "c", "d"]) s.increment(v);
    expect(s.size).toBe(3);
    expect(s.increment("d").totalHits).toBe(2);
    expect(s.increment("a").totalHits).toBe(1);
  });

  it("forgets a visitor whose only request did not count", () => {
    const s = store(3);
    s.increment("a");
    s.decrement("a");
    s.decrement("a");
    expect(s.size).toBe(0);
  });

  it("knows the addresses of a private network", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.18.0.1", "192.168.1.4", "::1", "fd00::1", "fe80::1", "::ffff:172.18.0.1"]) expect(onPrivateNetwork(ip), ip).toBe(true);
    for (const ip of ["203.0.113.10", "172.32.0.1", "2001:db8::1", "::ffff:203.0.113.10", "unknown", "", undefined]) expect(onPrivateNetwork(ip), String(ip)).toBe(false);
  });
});
