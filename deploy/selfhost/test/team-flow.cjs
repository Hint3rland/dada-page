// First run with e-mail sign-in (DADA_MAIL_TRANSPORT=log): first-access link, code, name, space open to the
// domain, library, invitation e-mail, the guest joins with a code, a colleague joins through the domain.
const { chromium } = require("playwright");
const { setupLink, lastMail, typeCode } = require("./mail.cjs");
(async () => {
const APP = process.env.APP ?? "https://app.dada.test";
const shots = process.env.SHOTS ?? ".";
const browser = await chromium.launch({ args: ["--no-proxy-server", "--host-resolver-rules=MAP *.dadacontent.test 127.0.0.1, MAP app.dada.test 127.0.0.1"] });
const ctx = () => browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
const step = (s) => console.log("•", s);
let n = 0;
const shot = (page, name) => page.screenshot({ path: `${shots}/${String(++n).padStart(2, "0")}-${name}.png` });

const owner = await (await ctx()).newPage();
await owner.goto(`${APP}/id`);
await shot(owner, "attente-lien-premier-acces");
await owner.goto(setupLink());
step("first-access link → " + owner.url());
await owner.fill("input[name=email]", "owner@studio.test");
await shot(owner, "connexion-proprietaire");
await owner.click("text=Recevoir un code par e-mail");
await owner.waitForURL(/\/id\/login\/code/);
await shot(owner, "code-envoye");
await typeCode(owner, "owner@studio.test");
step("after code → " + owner.url());
await owner.fill("input[name=name]", "Owner Test");
await shot(owner, "prenom");
await owner.click("button");
await owner.waitForURL(/\/id\/space/);
await owner.fill("input[name=workspace]", "Studio Test");
await shot(owner, "creer-espace");
await owner.click("text=Créer l'espace");
await owner.waitForURL(/\/id\/ready/);
await shot(owner, "cest-pret");

await owner.goto(`${APP}/auth/login?returnTo=%2F`);
await owner.waitForLoadState("networkidle");
const session = await owner.evaluate(async () => (await fetch("/api/v1/session")).json());
step("library principal: " + JSON.stringify(session.principal?.displayName + " (" + session.principal?.membershipRole + ")"));

await owner.goto(`${APP}/id/team`);
await owner.fill("input[name=email]", "guest@freelance.test");
await owner.click("button:has-text(\"Inviter\")");
await owner.waitForSelector("#invite");
await shot(owner, "equipe-invitation");
const invite = lastMail("guest@freelance.test");
step("invitation e-mail: " + invite.subject);

const guest = await (await ctx()).newPage();
await guest.goto(invite.link);
await shot(guest, "invitation");
await guest.click("text=Recevoir un code par e-mail");
await typeCode(guest, "guest@freelance.test");
await guest.fill("input[name=name]", "Guest Test");
await guest.click("button");
await guest.waitForURL(/\/id\/invite\//);
await guest.click("text=Rejoindre Studio Test");
await guest.waitForURL(/\/id\?welcome/);
await shot(guest, "invite-a-rejoint");
await guest.goto(`${APP}/auth/login?returnTo=%2F`);
await guest.waitForLoadState("networkidle");
step("guest in library: " + JSON.stringify((await guest.evaluate(async () => (await fetch("/api/v1/session")).json())).principal?.displayName));

const colleague = await (await ctx()).newPage();
await colleague.goto(`${APP}/id/login`);
await colleague.fill("input[name=email]", "sam@studio.test");
await colleague.click("text=Recevoir un code par e-mail");
await typeCode(colleague, "sam@studio.test");
await colleague.fill("input[name=name]", "Sam Test");
await colleague.click("button");
await colleague.waitForLoadState("networkidle");
step("colleague (same domain) → " + colleague.url());

await owner.goto(`${APP}/id/team`);
await shot(owner, "equipe");
await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
