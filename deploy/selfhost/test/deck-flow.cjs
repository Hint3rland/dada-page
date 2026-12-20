// Deck editing end to end: the owner signs in, an agent creates a deck through the connector,
// the owner opens /id/deck/<id>, changes a title in place and saves; the agent then reads the new text.
// Run on a fresh stack (DADA_MAIL_TRANSPORT=log, DADA_CADDY_GLOBAL=local_certs), after or instead of team-flow.cjs.
const { chromium } = require("playwright");
const crypto = require("crypto");
const { setupLink, typeCode } = require("./mail.cjs");
const APP = "https://app.dada.test";
const RES = `${APP}/connect/mcp`;
const shots = process.env.SHOTS ?? ".";
const log = (...a) => console.log("•", ...a);
(async () => {
  const browser = await chromium.launch({ args: ["--no-proxy-server", "--host-resolver-rules=MAP *.dadacontent.test 127.0.0.1, MAP app.dada.test 127.0.0.1"] });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  // 1. Owner account (skipped when it already exists).
  await page.goto(`${APP}/id`);
  const link = setupLink();
  if (link && !process.env.SKIP_SETUP) {
    await page.goto(link);
    await page.fill("input[name=email]", "owner@studio.test");
    await page.click("text=Recevoir un code par e-mail");
    await typeCode(page, "owner@studio.test");
    if (await page.locator("input[name=name]").count()) { await page.fill("input[name=name]", "Owner Test"); await page.click("button"); }
    if (/\/id\/space/.test(page.url())) { await page.fill("input[name=workspace]", "Studio Test"); await page.click("text=Créer l'espace"); }
    log("owner ready:", page.url());
  }

  // 2. Agent sign-in (OAuth, same browser session so no second code).
  const prm = await (await fetch(`${APP}/.well-known/oauth-protected-resource/connect/mcp`)).json();
  const as = await (await fetch(`${prm.authorization_servers[0]}/.well-known/openid-configuration`)).json();
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const reg = await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const url = new URL(as.authorization_endpoint);
  Object.entries({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, scope: "openid email profile offline_access mcp", code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "x", resource: RES, prompt: "consent" }).forEach(([k, v]) => url.searchParams.set(k, v));
  let code = null;
  const grab = (u) => { if (u && u.startsWith("https://claude.ai/")) code = new URL(u).searchParams.get("code") ?? code; };
  page.on("request", (r) => grab(r.url()));
  page.on("response", (r) => grab(r.headers()["location"]));
  await page.route("https://claude.ai/**", (route) => route.fulfill({ body: "ok" }));
  await page.goto(url.toString());
  if (await page.locator("input[name=email]").count()) { await page.fill("input[name=email]", "owner@studio.test"); await page.click("text=Recevoir un code par e-mail"); await typeCode(page, "owner@studio.test"); }
  await page.waitForSelector("button[value=allow]");
  await page.click("button[value=allow]");
  await page.waitForTimeout(1500);
  const tok = await (await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource: RES }) })).json();
  if (!tok.access_token) throw new Error("token: " + JSON.stringify(tok));
  const H = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${tok.access_token}` };
  let id = 0;
  const rpc = async (method, params) => { const t = await (await fetch(RES, { method: "POST", headers: H, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).text(); const m = t.match(/data: (.*)/); return JSON.parse(m ? m[1] : t); };
  const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); if (r.result?.isError || r.error) throw new Error(name + ": " + JSON.stringify(r.result?.content ?? r.error)); return r.result.structuredContent; };
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });

  if (process.env.OLD_HTML) { // publish an old-style deck page, to test scripts/upgrade-decks.ts
    const old = await call("publish_page", { title: "Ancien deck", html: require("fs").readFileSync(process.env.OLD_HTML, "utf8") });
    log("old deck:", old.page_id); await browser.close(); return;
  }
  // 3. The agent creates a deck; the "deck" tag is set.
  const made = await call("create_deck", { deck: { title: "Aube, film d'animation", slides: [
    { id: "titre", layout: "title", title: "Aube", subtitle: "Un film d'animation" },
    { id: "idee", layout: "bullets", title: "L'idée", bullets: ["Un robot qui rêve", "Une ville qui dort"] },
    { id: "fin", layout: "section", title: "Merci" },
  ] } });
  log("create_deck:", made.deck_id, "edit_link:", made.edit_link ?? "(none on first version)");

  // 4. The owner opens the editor, changes the title of slide 2 and a bullet, saves.
  await page.goto(`${APP}/id/deck/${made.deck_id}#idee`);
  const frame = page.frameLocator("iframe");
  await frame.locator(".frame#slide-idee").waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${shots}/deck-editeur-lecture.png` });
  const title = frame.locator("#slide-idee [data-f=title]");
  await title.click();
  await page.keyboard.press("End");
  await page.keyboard.type(", en deux mots");
  const bullet = frame.locator('#slide-idee [data-f="bullets.1"]');
  await bullet.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" la nuit");
  await page.screenshot({ path: `${shots}/deck-editeur-modif.png` });
  await page.keyboard.press("Tab"); // leaving the text saves it (it also saves by itself a moment after typing)
  await page.waitForTimeout(3000);
  log("status:", await frame.locator(".status").innerText());
  await page.screenshot({ path: `${shots}/deck-editeur-enregistre.png` });

  // 4b. Add a slide by hand (+ at the end of the thumbnails).
  await frame.locator(".strip .add").click();
  await frame.locator(".menu button", { hasText: "Citation" }).click();
  await page.waitForTimeout(4000);
  log("slides after adding one:", await frame.locator(".track .frame").count());

  // 4c. Inside the app: the editor framed by the library's page view. Click, type, comment; no "Modifier" step.
  await page.goto(`${APP}/id`);
  await page.evaluate((id) => {
    window.__msgs = [];
    window.addEventListener("message", (e) => window.__msgs.push(e.data && e.data.type));
    document.body.innerHTML = `<iframe id="v" src="/id/deck/${id}#idee" style="width:1200px;height:720px;border:0"></iframe>`;
  }, made.deck_id);
  const inner = page.frameLocator("#v").frameLocator("iframe");
  await inner.locator(".frame#slide-idee").waitFor();
  await page.waitForTimeout(1000);
  const t2 = inner.locator("#slide-idee [data-f=title]");
  await t2.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" !");
  await page.waitForTimeout(2500);
  log("in app, status:", await inner.locator(".status").innerText());
  // Select a word, then "Commenter" in the small bar.
  await t2.dblclick();
  await inner.locator('.fmt [data-fmt="comment"]').click();
  await inner.locator(".fmt input.c").fill("Plus court ?");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${shots}/deck-dans-app.png` });
  // The C key: a comment on the current slide.
  await inner.locator(".stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await inner.locator(".fmt input.c").fill("Et une image ici");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  log("parent got:", JSON.stringify(await page.evaluate(() => [...new Set(window.__msgs)])));
  const withComments = await call("read_deck", { deck_id: made.deck_id });
  log("comments:", JSON.stringify(withComments.comments_by_slide ?? withComments.comments));

  // 5. The agent reads it back: the person's words are there.
  const back = await call("read_deck", { deck_id: made.deck_id });
  const s = back.deck.slides.find((x) => x.id === "idee");
  log("after save:", JSON.stringify({ title: s.title, bullets: s.bullets, slides: back.deck.slides.length, version: back.version_id !== made.version_id ? "new" : "SAME" }));
  const page2 = await call("list_pages", {}).catch(() => null);
  if (page2) log("tags:", JSON.stringify((page2.pages ?? []).filter((p) => p.page_id === made.deck_id).map((p) => p.tags)));
  // 5b. A new, empty deck made by hand from the app.
  await page.goto(`${APP}/id`);
  const fresh = await page.evaluate(async () => { const r = await fetch("/id/deck/new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Mon deck" }) }); return { status: r.status, body: await r.json() }; });
  log("new deck:", JSON.stringify(fresh));
  if (fresh.body.edit_url) { await page.goto(APP + fresh.body.edit_url); await page.frameLocator("iframe").locator(".track .frame").first().waitFor(); await page.waitForTimeout(800); await page.screenshot({ path: `${shots}/deck-vide.png` }); }

  // 6. The same deck in the library's page view (what people see from the library).
  await page.goto(`${APP}/auth/login?returnTo=%2F`);
  await page.waitForLoadState("networkidle");
  if (made.review_link) {
    await page.goto(made.review_link);
    await page.waitForTimeout(4000);
    await page.screenshot({ path: `${shots}/deck-vue-bibliotheque.png` });
  }
  await browser.close();
  if (s.title !== "L'idée, en deux mots !" || s.bullets[1] !== "Une ville qui dort la nuit") process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
