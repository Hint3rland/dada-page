import type Provider from "oidc-provider";
import type { Store } from "./db.ts";
import { authPage, esc, logoSvg } from "./views.ts";
import { tr } from "./lang/index.ts";

/**
 * The end of an agent's sign-in.
 *
 * Agents that run on the person's computer (Claude Code, Codex…) get their sign-in back on a small local
 * address, like http://127.0.0.1:56620/callback. Until now the browser went there, and the agent showed a
 * bare page in plain text: "Authentication complete. You may close this window."
 *
 * Now Dada Page shows its own page instead, and hands the sign-in to the agent from there:
 * - In the background, and the person stays on the Dada Page screen "C'est fait". Chrome asks once
 *   whether this site may reach apps on the computer; the screen says why, under its question.
 * - If the person says no to Chrome, on Firefox, or on any failure: the page goes on to the agent's
 *   address, as before. Nothing is lost, the screen is only plainer.
 */

/** True for an agent's return address on the person's own computer. */
export function isLoopback(location: string): URL | null {
  try {
    const url = new URL(location);
    if (url.protocol !== "http:") return null;
    if (!["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return null;
    if (!url.searchParams.has("code") && !url.searchParams.has("error")) return null;
    return url;
  } catch {
    return null;
  }
}

/** Hooks into the sign-in server: a redirect to the computer becomes a Dada Page screen. */
export function finishOnDadaPage(provider: Provider, store: Store): void {
  provider.use(async (ctx, next) => {
    await next();
    if (ctx.status !== 303 && ctx.status !== 302) return;
    const url = isLoopback(String(ctx.response.get("location") ?? ""));
    if (!url) return;
    const clientName = (ctx.oidc?.client?.clientName as string | undefined) ?? tr("ton agent");
    const accountId = ctx.oidc?.session?.accountId;
    const team = accountId ? store.membershipsOf(accountId)[0] : undefined;
    const workspace = team ? store.workspace(team.workspace_id)?.name : undefined;
    ctx.remove("location");
    ctx.status = 200;
    ctx.type = "html";
    ctx.set("Cache-Control", "no-store");
    // The code is in the page: never send it on as a referrer.
    ctx.set("Referrer-Policy", "no-referrer");
    ctx.body = agentDonePage({ callback: url.href, clientName, workspace, refused: url.searchParams.has("error") });
  });
}

/** The screen. `callback` is where the agent waits for its sign-in. */
export function agentDonePage(opts: { callback: string; clientName: string; workspace?: string; refused?: boolean }): string {
  const agent = esc(opts.clientName);
  const ok = !opts.refused;
  const title = ok ? tr("C'est fait") : tr("Connexion refusée");
  const tick = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
  const cross = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
  const where = opts.workspace ? tr` à <b>${esc(opts.workspace)}</b>` : "";
  const body = tr`<div class="done" data-state="wait">
<div class="done-mark">${logoSvg("width:30px;height:30px")}<span class="done-badge ${ok ? "ok" : "no"}">${ok ? tick : cross}</span></div>
<h1 class="done-title">${ok ? tr`<span class="w">Connexion en cours…</span><span class="d">C'est fait</span>` : tr("Connexion refusée")}</h1>
<p class="lead done-lead">${
    ok
      ? tr`<span class="w">On prévient ${agent}.</span><span class="ask">Ton navigateur va te demander, une seule fois, si Dada Page peut parler à ${agent} sur cet ordinateur. Accepte, et la connexion se terminera ici.</span><span class="d">${agent} est relié${where}. Tu peux fermer cet onglet et retourner dans ${agent}.</span>`
      : tr`${agent} n'a pas accès à Dada Page. Tu peux fermer cet onglet.`
  }</p>
<a class="btn done-lib d" href="/">Ouvrir la bibliothèque</a>
<p class="legal d">Tu peux couper son accès à tout moment dans Agents.</p>
</div>
<style>
.done{display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px}
.done-mark{position:relative;width:64px;height:64px;border-radius:18px;display:grid;place-items:center;box-shadow:0 0 0 1px var(--d-line);background:var(--d-bg);margin-bottom:10px}
.done-badge{position:absolute;right:-8px;bottom:-8px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#fff;box-shadow:0 0 0 3px var(--d-bg)}
.done-badge.ok{background:#1f9d55}.done-badge.no{background:#c2410c}
.done-badge svg{width:17px;height:17px}
.done-title{font-size:28px;margin:0}
.done-lead{margin:0 0 8px;max-width:400px;text-wrap:balance}
.done-lib{width:auto;padding-left:18px;padding-right:18px}
.done[data-state=wait] .d,.done[data-state=done] .w,.done .ask,.done[data-state=done] .ask{display:none}
.done[data-ask][data-state=wait] .ask{display:block;margin-top:10px;font-size:14px;color:var(--d-ink-2)}
.done[data-state=wait] .done-badge{opacity:0;transform:scale(.6)}
.done-badge{transition:opacity .25s,transform .25s}
</style>
<noscript><style>.done .w{display:none}.done .d{display:revert}</style><p class="legal"><a href="${esc(opts.callback)}">Terminer la connexion</a></p></noscript>
<script>(${DELIVER})(${JSON.stringify(opts.callback).replace(/</g, "\\u003c")});</script>`;
  return authPage({ title, body, signedIn: true });
}

/** Runs in the browser. A string, so no build step can add helpers to it. */
const DELIVER = `async function(callback){
  var box=document.querySelector('.done');
  var go=function(){location.replace(callback)};
  var state=null;
  try{state=(await navigator.permissions.query({name:'loopback-network'})).state}catch(e){state=null}
  // The person said no to Chrome's question once: go the plain way, without asking again.
  if(state==='denied')return go();
  // Firefox asks in its own way, with no way to know the answer: go the plain way.
  if(state===null&&/Firefox\\//.test(navigator.userAgent))return go();
  // Chrome asks once whether this site may talk to apps on the computer: say why, under its question.
  if(state==='prompt'&&box)box.setAttribute('data-ask','1');
  var stop=new AbortController();var timer=setTimeout(function(){stop.abort()},state==='prompt'?120000:8000);
  try{
    await fetch(callback,{mode:'no-cors',credentials:'omit',referrerPolicy:'no-referrer',signal:stop.signal,targetAddressSpace:'loopback'});
    clearTimeout(timer);if(box)box.setAttribute('data-state','done');
  }catch(e){clearTimeout(timer);go()}
}`;
