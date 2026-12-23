import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import type { SocialProvider } from "../src/social.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/** A stand-in Google: discovery, keys and a token endpoint that hands back whatever ID token the test sets. */
async function fakeIdp() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const app = express();
  let base = "";
  let claims: Record<string, unknown> = {};
  let nonce = "";
  app.get("/.well-known/openid-configuration", (_req, res) =>
    res.json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` }),
  );
  app.get("/jwks", (_req, res) => res.json({ keys: [jwk] }));
  app.post("/token", express.urlencoded({ extended: false }), async (req, res) => {
    if (!req.body.code_verifier) return res.status(400).json({ error: "invalid_request" });
    const idToken = await new SignJWT({ ...claims, nonce })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(base)
      .setAudience("google-client")
      .setSubject("g-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    res.json({ id_token: idToken, access_token: "x", token_type: "Bearer" });
  });
  const server = await listen(app);
  base = server.url;
  return {
    ...server,
    setClaims: (c: Record<string, unknown>) => (claims = c),
    setNonce: (n: string) => (nonce = n),
  };
}

describe("passwordless sign-in (self-host with e-mail)", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const bridge = fakeBridge();
  let base = "";
  let idp: Awaited<ReturnType<typeof fakeIdp>>;
  const closers: (() => void)[] = [];
  const browser = () => new Browser(() => base);
  const owner = browser();

  beforeAll(async () => {
    idp = await fakeIdp();
    closers.push(idp.close);
    const google: SocialProvider = { id: "google", label: "Google", clientId: "google-client", clientSecret: "s", discovery: `${idp.url}/.well-known/openid-configuration` };
    const { app } = await createApp(config, store, { mailer, bridge: bridge as unknown as ArtifactServerBridge, social: [google] });
    const core = await listen(app);
    closers.push(core.close);
    base = core.url;
  });
  afterAll(() => closers.forEach((c) => c()));

  it("asks for the first-access link before anyone can claim the install", async () => {
    const b = browser();
    expect((await b.get("/id")).headers.get("location")).toBe("/id/login?next=%2Fid");
    expect(await (await b.get("/id/login")).text()).toContain("lien de premier accès");
    expect((await b.post("/id/login/email", { email: "intruder@evil.test", next: "/id" })).status).toBe(403);
    expect(mailer.sent).toHaveLength(0);
  });

  it("creates the owner: link, code, name, space open to the domain", async () => {
    const link = await owner.get(`/id/setup/${store.setupToken()}`);
    expect(link.headers.get("location")).toBe("/id/login?next=%2Fid");
    expect(await (await owner.get("/id/login?next=%2Fid")).text()).toContain("Crée le compte propriétaire");

    const signed = await signInWithCode(owner, mailer, "chris@studio.test", "/id");
    expect(signed.path).toBe("/id/welcome?next=%2Fid");
    expect(mailer.sent[0]!.html).toContain("Se connecter à Dada Page");

    const named = await owner.post("/id/welcome", { name: "Chris", next: "/id" });
    expect(named.headers.get("location")).toBe("/id/space?next=%2Fid");
    expect(await (await owner.get("/id/space")).text()).toContain("@studio.test");

    const made = await owner.post("/id/space", { workspace: "Studio", open: "on", next: "/id" });
    expect(made.headers.get("location")).toBe("/id/ready");
    expect(await (await owner.get("/id/ready")).text()).toContain("Relier Claude");
    const ws = store.firstWorkspace()!;
    expect(ws.allowed_domain).toBe("studio.test");
    expect(store.getSetting("setup.token")).toBeNull();
    expect((await owner.get("/id")).headers.get("location")).toBe("/");
  });

  it("refuses a wrong code, then a used-up flow", async () => {
    const b = browser();
    const start = await b.post("/id/login/email", { email: "chris@studio.test", next: "/id" });
    const flow = new URL(start.headers.get("location")!, base).searchParams.get("f")!;
    for (let i = 0; i < 4; i++) expect((await b.post("/id/login/code", { flow, code: "000000" })).status).toBe(400);
    const last = await b.post("/id/login/code", { flow, code: "000000" });
    expect(await last.text()).toContain("essais. Demande un nouveau code");
    expect(store.loginFlow(flow)).toBeNull();
  });

  it("opens the e-mail link only in the browser that asked", async () => {
    const asker = browser();
    await asker.post("/id/login/email", { email: "chris@studio.test", next: "/id/team" });
    const link = /(\/id\/login\/link\/\S+)/.exec(mailer.sent.at(-1)!.text)![1]!;
    const elsewhere = await browser().get(link);
    expect(await elsewhere.text()).toContain("Ouvre le lien sur le bon appareil");
    const here = await asker.get(link);
    expect(here.headers.get("location")).toBe("/id/team");
    expect((await asker.get(link)).status).toBe(400);
  });

  it("lets a colleague at the same domain in, and turns strangers away", async () => {
    const colleague = browser();
    const signed = await signInWithCode(colleague, mailer, "sam@studio.test");
    expect(signed.path).toBe("/id/welcome?next=%2Fid");
    const named = await colleague.post("/id/welcome", { name: "Sam", next: "/id" });
    expect(named.headers.get("location")).toBe("/id");
    expect(bridge.admitted).toContain("sam@studio.test");
    expect(store.membership(store.firstWorkspace()!.id, store.userByEmail("sam@studio.test")!.id)?.role).toBe("member");

    const stranger = await signInWithCode(browser(), mailer, "who@elsewhere.test");
    expect(stranger.status).toBe(403);
    expect(stranger.text).toContain("Demande un lien");
  });

  it("invites by e-mail; the guest proves the address with a code", async () => {
    const res = await owner.post("/id/team/invite", { email: "lea@freelance.test", role: "member" });
    expect(await res.text()).toContain("Invitation envoyée par e-mail");
    const invite = mailer.sent.at(-1)!;
    expect(invite.subject).toBe("Chris t'invite dans l'espace Studio");
    const path = new URL(/(http\S+\/id\/invite\/\S+)/.exec(invite.text)![1]!).pathname;

    const guest = browser();
    const page = await (await guest.get(path)).text();
    expect(page).toContain("Chris</b> t'invite dans l'espace <b");
    expect(page).toContain("Continuer avec Google");

    const signed = await signInWithCode(guest, mailer, "lea@freelance.test", path);
    expect(signed.path).toBe(`/id/welcome?next=${encodeURIComponent(path)}`);
    expect((await guest.post("/id/welcome", { name: "Léa", next: path })).headers.get("location")).toBe(path);
    // The code proved the address: the invitation sent to it is taken at once, no click needed.
    expect(bridge.admitted).toContain("lea@freelance.test");
    expect(store.membership(store.firstWorkspace()!.id, store.userByEmail("lea@freelance.test")!.id)?.role).toBe("member");
    // Back on the link, now used: the team, not "Invitation expirée".
    const back = await guest.get(path);
    expect(back.headers.get("location")).toBe("/id");
    expect((await guest.get("/id")).headers.get("location")).toBe("/");
    expect((await guest.post(path, {})).headers.get("location")).toBe("/id");

    // Later, signed out: sign in, then the team. The page does not say whose link it was.
    const later = browser();
    const out = await later.get(path);
    expect(out.headers.get("location")).toBe(`/id/login?next=${encodeURIComponent(path)}`);
    const again = await signInWithCode(later, mailer, "lea@freelance.test", path);
    expect(again.path).toBe(path);
    expect((await later.get(path)).headers.get("location")).toBe("/id");
  });

  it("keeps a closed door for expired and unknown links, and for people who are not in the team", async () => {
    const ws = store.firstWorkspace()!;
    const chris = store.userByEmail("chris@studio.test")!;
    const lea = store.userByEmail("lea@freelance.test")!;
    const closed = async (b: Browser, path: string) => {
      const res = await b.get(path);
      expect(res.status).toBe(404);
      const html = await res.text();
      expect(html).toContain("Invitation expirée");
      expect(html).not.toContain("lea@freelance.test");
    };
    await closed(browser(), "/id/invite/unknown");

    const old = store.createInvite(ws.id, "lea@freelance.test", "member", chris.id);
    store.db.prepare("UPDATE invites SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", old.invite.id);
    await closed(browser(), `/id/invite/${old.token}`);

    const used = store.createInvite(ws.id, "lea@freelance.test", "member", chris.id);
    store.markInviteAccepted(used.invite.id);
    const member = browser();
    await signInWithCode(member, mailer, "lea@freelance.test");
    expect((await member.get(`/id/invite/${used.token}`)).headers.get("location")).toBe("/id");
    // An old link opened by someone who is in the team leads there too.
    expect((await member.get(`/id/invite/${old.token}`)).headers.get("location")).toBe("/id");

    // Removed from the team: the used link opens nothing.
    store.setMemberStatus(ws.id, lea.id, "disabled");
    await signInWithCode(member, mailer, "lea@freelance.test", `/id/invite/${used.token}`);
    await closed(member, `/id/invite/${used.token}`);
    store.setMemberStatus(ws.id, lea.id, "active");
  });

  it("signs in with Google when the address is verified", async () => {
    const b = browser();
    const start = await b.get("/id/oauth/google?next=%2Fid%2Fteam");
    const auth = new URL(start.headers.get("location")!);
    expect(auth.origin).toBe(idp.url);
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    idp.setNonce(auth.searchParams.get("nonce")!);

    idp.setClaims({ email: "Chris@Studio.test", email_verified: true, name: "Chris" });
    const back = await b.get(`/id/oauth/google/callback?code=abc&state=${auth.searchParams.get("state")}`);
    expect(back.headers.get("location")).toBe("/id/team");
    // The same state can't be played twice.
    expect((await b.get(`/id/oauth/google/callback?code=abc&state=${auth.searchParams.get("state")}`)).status).toBe(400);
  });

  it("refuses an address Google did not verify", async () => {
    const b = browser();
    const auth = new URL((await b.get("/id/oauth/google?next=%2Fid")).headers.get("location")!);
    idp.setNonce(auth.searchParams.get("nonce")!);
    idp.setClaims({ email: "chris@studio.test", email_verified: false });
    const back = await b.get(`/id/oauth/google/callback?code=abc&state=${auth.searchParams.get("state")}`);
    expect(back.status).toBe(400);
    expect(await back.text()).toContain("pas pu confirmer ton adresse");
  });
});

describe("self-host without e-mail", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  const bridge = fakeBridge();
  let base = "";
  let close = () => {};
  const browser = () => new Browser(() => base);

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer: null, bridge: bridge as unknown as ArtifactServerBridge, social: [] });
    const core = await listen(app);
    close = core.close;
    base = core.url;
  });
  afterAll(() => close());

  it("uses the first-access link, a password, and invitation links", async () => {
    const owner = browser();
    const form = await owner.get(`/id/setup/${store.setupToken()}`);
    expect(await form.text()).toContain("Mot de passe (10 caractères minimum)");
    const made = await owner.post("/id/setup/owner", { name: "Chris", email: "chris@studio.test", password: "long-enough-pw" });
    expect(made.headers.get("location")).toBe("/id/space");
    expect((await owner.post("/id/space", { workspace: "Studio", next: "/id" })).headers.get("location")).toBe("/id/ready");

    const invited = await (await owner.post("/id/team/invite", { email: "lea@freelance.test", role: "member" })).text();
    expect(invited).toContain("Envoie-lui ce lien");
    const path = new URL(/value="(http[^"]+\/id\/invite\/[^"]+)"/.exec(invited)![1]!).pathname;

    const guest = browser();
    expect(await (await guest.get(path)).text()).toContain("Choisis un mot de passe");
    const joined = await guest.post(path, { name: "Léa", password: "lea-password-1" });
    expect(joined.headers.get("location")).toBe("/id");

    const again = browser();
    expect(await (await again.get("/id/login")).text()).toContain('name="password"');
    expect((await again.post("/id/login/password", { email: "lea@freelance.test", password: "nope", next: "/id" })).status).toBe(401);
    expect((await again.post("/id/login/password", { email: "lea@freelance.test", password: "lea-password-1", next: "/id/team" })).headers.get("location")).toBe("/id/team");

    const guesser = browser();
    for (let i = 0; i < 5; i++) {
      expect((await guesser.post("/id/login/password", { email: "chris@studio.test", password: `guess-${i}`, next: "/id" })).status).toBe(401);
    }
    const locked = await guesser.post("/id/login/password", { email: "chris@studio.test", password: "long-enough-pw", next: "/id" });
    expect(locked.status).toBe(429);
    expect(await locked.text()).toContain("Trop d");
  });
});

describe("password accounts for reviewers, next to e-mail codes", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  let base = "";
  let close = () => {};

  beforeAll(async () => {
    process.env["DADA_PASSWORD_ACCOUNTS"] = "review@studio.test:a-long-review-secret,short@studio.test:tiny";
    const { app } = await createApp(config, store, { mailer: new LogMailer(), bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    delete process.env["DADA_PASSWORD_ACCOUNTS"];
    const core = await listen(app);
    close = core.close;
    base = core.url;
  });
  afterAll(() => close());

  it("lets only the listed accounts in with a password", async () => {
    const b = new Browser(() => base);
    const login = await (await b.get("/id/login")).text();
    expect(login).toContain("Recevoir un code par e-mail");
    expect(login).toContain("/id/login?password=1");
    expect(await (await b.get("/id/login?password=1")).text()).toContain('name="password"');
    // A short secret is ignored; an address that is not listed cannot use a password.
    expect(store.userByEmail("short@studio.test")).toBeNull();
    expect((await b.post("/id/login/password", { email: "camille@studio.test", password: "a-long-review-secret", next: "/id" })).status).toBe(401);
    expect((await b.post("/id/login/password", { email: "review@studio.test", password: "wrong-secret-here", next: "/id" })).status).toBe(401);
    const ok = await b.post("/id/login/password", { email: "review@studio.test", password: "a-long-review-secret", next: "/id" });
    expect(ok.status).toBe(303);
  });
});
