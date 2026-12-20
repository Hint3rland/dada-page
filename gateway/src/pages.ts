/** The door's few screens, French first. Plain HTML, no outside fonts or scripts. */

type Lang = "fr" | "en";

const TEXT = {
  fr: {
    title: "Dada Page",
    homeLead: "L'adresse unique pour relier Claude, ChatGPT ou un autre agent à votre Dada Page.",
    homeHow: "Ajoutez cette adresse comme connecteur dans votre agent :",
    homeMore: "Vous vous connectez, puis vous choisissez votre organisation. Rien n'est gardé ici : chaque demande passe directement vers votre organisation.",
    chooseTitle: (agent: string) => `Relier ${agent} à Dada Page`,
    chooseLead: "Quelle organisation ? Vous vous connecterez ensuite chez elle, avec ses propres règles.",
    orgLabel: "Votre organisation",
    orgHint: "Le nom avant .dadapage.com, ou l'adresse complète.",
    go: "Continuer",
    none: "Pas encore d'organisation ?",
    create: "En créer une",
    not_ours: "Cette adresse n'est pas une organisation Dada Page hébergée. Vérifiez le nom, par exemple « studio » pour studio.dadapage.com.",
    unreachable: "Impossible de joindre cette organisation pour l'instant. Vérifiez le nom ou réessayez dans un moment.",
    errorTitle: "Ça n'a pas marché",
    expired: "Cette connexion a expiré. Recommencez depuis votre agent.",
    unknown_client: "Cet agent n'est pas reconnu. Recommencez depuis votre agent.",
    privacy: "Confidentialité",
    terms: "Conditions",
  },
  en: {
    title: "Dada Page",
    homeLead: "One address to connect Claude, ChatGPT or another agent to your Dada Page.",
    homeHow: "Add this address as a connector in your agent:",
    homeMore: "You sign in, then choose your organization. Nothing is kept here: each request goes straight to your organization.",
    chooseTitle: (agent: string) => `Connect ${agent} to Dada Page`,
    chooseLead: "Which organization? You will then sign in there, under its own rules.",
    orgLabel: "Your organization",
    orgHint: "The name before .dadapage.com, or the full address.",
    go: "Continue",
    none: "No organization yet?",
    create: "Create one",
    not_ours: "This address is not a hosted Dada Page organization. Check the name, for example \"studio\" for studio.dadapage.com.",
    unreachable: "This organization can't be reached right now. Check the name or try again in a moment.",
    errorTitle: "That didn't work",
    expired: "This sign-in expired. Start again from your agent.",
    unknown_client: "This agent is not recognized. Start again from your agent.",
    privacy: "Privacy",
    terms: "Terms",
  },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const LOGO = `<svg viewBox="0 0 240 240" width="40" height="40" aria-hidden="true"><rect width="240" height="240" rx="54" fill="#17132B"/><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z"/><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z"/></g></svg>`;

const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif;background:#fbfaf7;color:#17132b;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
main{width:100%;max-width:420px}h1{font-size:22px;font-weight:600;letter-spacing:-.3px;margin:20px 0 8px}p{margin:0 0 16px;color:#4a4658}
label{display:block;font-size:14px;font-weight:600;margin:20px 0 6px}.field{display:flex;align-items:center;border:1px solid #d9d6cf;border-radius:10px;background:#fff;padding:0 12px}
.field:focus-within{border-color:#17132b}input{flex:1;border:0;outline:0;font:inherit;padding:11px 0;background:transparent;min-width:0}.suffix{color:#8a8696;font-size:15px}
.hint{font-size:13px;color:#8a8696;margin-top:6px}button{margin-top:20px;width:100%;border:0;border-radius:10px;background:#17132b;color:#fff;font:inherit;font-weight:600;padding:12px;cursor:pointer}
.msg{background:#fdf0ed;color:#8c2f1e;border-radius:10px;padding:10px 12px;font-size:14px;margin:16px 0 0}code{display:block;background:#fff;border:1px solid #d9d6cf;border-radius:10px;padding:12px;font-size:14px;word-break:break-all}
.alt{font-size:14px;margin-top:20px;color:#4a4658}a{color:#17132b}footer{margin-top:32px;font-size:13px;color:#8a8696}footer a{color:#8a8696;margin-right:12px}
@media (prefers-color-scheme:dark){body{background:#17132b;color:#f4f3ef}p,.alt{color:#c9c5d3}.field,code{background:#221d3b;border-color:#3a3456}input{color:#f4f3ef}button{background:#f4f3ef;color:#17132b}a{color:#f4f3ef}.msg{background:#3b2020;color:#f3c1b6}}`;

function shell(lang: Lang, body: string): string {
  const t = TEXT[lang];
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="icon" href="/favicon.png"><title>${t.title}</title><style>${CSS}</style></head><body><main>${LOGO}${body}<footer><a href="https://dadapage.com/confidentialite.html">${t.privacy}</a><a href="https://dadapage.com/conditions.html">${t.terms}</a></footer></main></body></html>`;
}

export function page(lang: Lang, kind: "home" | "choose" | "error", data: Record<string, string | undefined>): string {
  const t = TEXT[lang];
  if (kind === "home") {
    return shell(lang, `<h1>${t.title}</h1><p>${t.homeLead}</p><p>${t.homeHow}</p><code>${esc(data.base ?? "")}/mcp</code><p class="alt">${t.homeMore}</p>`);
  }
  if (kind === "choose") {
    const message = data.message && data.message in t ? `<p class="msg" role="alert">${esc(t[data.message as "not_ours"])}</p>` : "";
    const last = data.last ? decodeURIComponent(data.last).replace(/\.dadapage\.com$/, "") : "";
    return shell(
      lang,
      `<h1>${esc(t.chooseTitle(data.agent ?? "Agent"))}</h1><p>${t.chooseLead}</p>${message}
<form method="post" action="/authorize/org"><input type="hidden" name="id" value="${esc(data.id ?? "")}">
<label for="org">${t.orgLabel}</label><div class="field"><input id="org" name="org" value="${esc(last)}" autocomplete="organization" autocapitalize="none" spellcheck="false" required autofocus><span class="suffix">.dadapage.com</span></div>
<div class="hint">${t.orgHint}</div><button type="submit">${t.go}</button></form>
<p class="alt">${t.none} <a href="${esc(data.signup ?? "https://app.dadapage.com")}">${t.create}</a></p>`,
    );
  }
  const message = data.message && data.message in t ? t[data.message as "expired"] : t.expired;
  return shell(lang, `<h1>${t.errorTitle}</h1><p>${esc(message as string)}</p>`);
}
