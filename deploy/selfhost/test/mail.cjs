// Reads what core "sent" in DADA_MAIL_TRANSPORT=log mode, from `docker compose logs core`.
const { execSync } = require("child_process");
const path = require("path");
const logs = () => execSync("docker compose logs --no-log-prefix core", { cwd: path.join(__dirname, ".."), encoding: "utf8" });
exports.setupLink = () => [...logs().matchAll(/https:\/\/\S+\/id\/setup\/[\w-]+/g)].at(-1)?.[0];
exports.lastMail = (to) => {
  const all = [...logs().matchAll(/\[mail\] to=(\S+) subject="([^"]*)"\n([\s\S]*?)\n\[\/mail\]/g)].filter((m) => m[1] === to);
  const m = all.at(-1);
  if (!m) return null;
  const code = /code de connexion : (\d{3}) (\d{3})/.exec(m[3]);
  return { subject: m[2], text: m[3], code: code ? code[1] + code[2] : null, link: /(https:\/\/\S+)/.exec(m[3])?.[1] };
};
/** Type the 6-digit code from the latest e-mail into the page. */
exports.typeCode = async (page, email) => {
  await page.waitForURL(/\/id\/login\/code/);
  let mail = null;
  for (let i = 0; i < 20 && !mail?.code; i++) { mail = exports.lastMail(email); if (!mail?.code) await page.waitForTimeout(250); }
  await page.locator(".code input").first().fill(mail.code); // the page spreads a pasted code over the six boxes
  await page.waitForLoadState("networkidle");
};
