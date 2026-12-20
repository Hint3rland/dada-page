import { money, OPTIONS, optionKey, seatKey, type Period, type PriceInfo } from "./billing.ts";
import { errorBox, esc } from "./views.ts";

/**
 * Choosing the subscription. Left: one clear price, a switch between the two rhythms, storage, and the
 * trial button. Right: the product itself (real captures, agents at work) and how the trial goes, day by day.
 * Honest by design: the price shown is the price paid, nothing pre-ticked, no countdown.
 */
export function planChooser(opts: {
  action: string;
  orgName: string;
  prices: Map<string, PriceInfo> | null;
  trialDays: number;
  seats: number;
  error?: string;
  note?: string;
  /** A launch offer, e.g. "Prix de lancement" (DADA_OFFRE): the price stays for as long as the subscription runs. */
  launch?: string;
  now?: Date;
  /** A running subscription: the same screen, set to what the team has, to change it. */
  manage?: { period: Period; option: string; trialEnd?: Date | null; portalAction?: string };
}): string {
  const mg = opts.manage;
  const price = (key: string) => opts.prices?.get(key);
  const monthly = (key: string) => {
    const p = price(key);
    return p ? Math.round(p.unit_amount / (p.interval_count || 1)) : null;
  };
  const cur = price(seatKey("month"))?.currency ?? price(seatKey("6m"))?.currency ?? "usd";
  const m6 = monthly(seatKey("6m"));
  const m1 = monthly(seatKey("month"));
  const saving = m6 && m1 && m1 > m6 ? Math.round((1 - m6 / m1) * 100) : 0;
  const trial = opts.trialDays;
  const now = opts.now ?? new Date();
  const day = (n: number) => new Date(now.getTime() + n * 86400_000).toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  const fmt = (c: number | null) => (c === null ? "—" : money(c, cur));

  // What each rhythm shows: the price per person and month, and what is billed when.
  const info: Record<Period, { amount: string; billed: string }> = {
    "6m": { amount: fmt(m6), billed: m6 ? `Facturé ${money(m6 * 6, cur)} par personne tous les 6 mois` : "" },
    month: { amount: fmt(m1), billed: "Facturé chaque mois, sans engagement" },
  };
  const first: Period = mg ? mg.period : m6 ? "6m" : "month";
  const toggle = `<div class="pv-switch" role="radiogroup" aria-label="Rythme de paiement">
<label><input type="radio" name="period" value="6m" data-amount="${esc(info["6m"].amount)}" data-billed="${esc(info["6m"].billed)}"${first === "6m" ? " checked" : ""}${m6 ? "" : " disabled"}><span>Tous les 6 mois${saving ? ` <em>−${saving} %</em>` : ""}</span></label>
<label><input type="radio" name="period" value="month" data-amount="${esc(info.month.amount)}" data-billed="${esc(info.month.billed)}"${first === "month" ? " checked" : ""}><span>Au mois</span></label></div>`;

  const storage = OPTIONS.filter((o) => price(optionKey(o, "6m")) || price(optionKey(o, "month")));
  // Storage is sold for the whole team. Say what it is for, with sizes people can picture.
  const storageInfo: Record<string, { name: string; hint: string }> = {
    storage_500: { name: "500 Go", hint: "≈ 80 h de vidéo HD" },
    storage_1000: { name: "1 To", hint: "≈ 160 h de vidéo HD" },
  };
  // Whole amounts without cents: "14 $", not "14,00 $".
  const short = (c: number) => money(c, cur).replace(/[,.]00(?=\D|$)/, "");
  const tile = (value: string, name: string, amount: string, hint: string, checked = false) =>
    `<label class="pv-tile"><input type="radio" name="option" value="${value}"${checked ? " checked" : ""}><span><b>${name}</b><strong>${amount}</strong><small>${hint}</small></span></label>`;
  const chips = storage.length
    ? `<fieldset class="pv-store"><legend class="pv-sr">Stockage d'équipe</legend>
<ul class="pv-perks">
<li><svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><circle cx="7.5" cy="8" r="1.5"/><path d="M3 15l4.5-4.5 3 3 2.5-2.5L17 15"/></svg>Médiathèque</li>
<li><svg viewBox="0 0 20 20"><path d="M10 2.5l6 2.5v4.5c0 4-2.6 6.8-6 8-3.4-1.2-6-4-6-8V5z"/><path d="M7.5 10l2 2 3.5-3.5"/></svg>Hébergé en Suisse</li>
<li><svg viewBox="0 0 20 20"><circle cx="7" cy="7.5" r="2.5"/><circle cx="13.5" cy="8.5" r="2"/><path d="M2.5 16c.5-2.5 2.3-4 4.5-4s4 1.5 4.5 4M11 13.2c.7-.7 1.5-1 2.5-1 1.8 0 3.2 1.3 3.5 3.3"/></svg>Pour toute l'équipe et ses agents</li></ul>
<div class="pv-tiles">${tile("", "Mon stockage", "Inclus", "Vos fichiers restent sur votre Drive, Dropbox ou disque", !mg?.option)}${storage
        .map((o) => {
          const m = monthly(optionKey(o, "6m")) ?? monthly(optionKey(o, "month"));
          const i = storageInfo[o] ?? { name: o, hint: "" };
          return tile(o, i.name, m ? `${esc(short(m))}<i>/mois</i>` : "", i.hint, mg?.option === o);
        })
        .join("")}</div>
<p class="pv-store-note">Un prix pour toute l'équipe, pas par personne. Modifiable à tout moment.</p></fieldset>`
    : "";

  const cta = mg ? "Enregistrer les changements" : trial ? `Essayer ${trial} jours gratuitement` : "S'abonner";
  // The honest total: what the card is charged on the first payment, for these seats and this storage.
  const amt = (key: string) => price(key)?.unit_amount ?? 0;
  const seats = Math.max(1, opts.seats ?? 1);
  const totals = JSON.stringify({
    "6m": { seat: amt(seatKey("6m")), opt: Object.fromEntries(storage.map((o) => [o, amt(optionKey(o, "6m"))])), every: "puis tous les 6 mois" },
    month: { seat: amt(seatKey("month")), opt: Object.fromEntries(storage.map((o) => [o, amt(optionKey(o, "month"))])), every: "puis chaque mois" },
  });
  const longDay = (d: Date) => d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  const when = mg ? (mg.trialEnd ? `Le ${longDay(mg.trialEnd)}` : "Prochaine facture") : trial ? `Le ${day(trial)}` : "Aujourd'hui";
  const fine = trial ? `0 $ aujourd'hui. Annulable avant le ${day(trial)}, en un clic.` : "Paiement sécurisé par Stripe. Annulable à tout moment.";

  const steps = trial
    ? `<ol class="pv-steps">
<li><b>Aujourd'hui</b><span>Votre espace est prêt. Tout est ouvert.</span></li>
<li><b>${day(Math.max(0, trial - 3))}</b><span>Un e-mail vous rappelle la fin de l'essai.</span></li>
<li><b>${day(trial)}</b><span>Premier paiement. Annulable avant, en un clic.</span></li></ol>`
    : "";

  return `<style>${CSS}</style><div class="pv">
<section class="pv-main">
${opts.note ? `<div class="note">${esc(opts.note)}</div>` : ""}${errorBox(opts.error)}
<form method="post" action="${esc(opts.action)}"${mg ? ` class="pv-manage" data-start="${first}|${esc(mg.option)}"` : ""}>
${mg ? `<p class="pv-kicker">${esc(opts.orgName)}</p>
<h1>Votre abonnement</h1>
${mg.trialEnd ? `<p class="pv-keep">Essai gratuit jusqu'au ${esc(longDay(mg.trialEnd))}.</p>` : ""}` : ""}
<div class="pv-step" data-step="1">
${mg ? "" : `<p class="pv-kicker">${esc(opts.orgName)}${chips ? ` · <span>Étape 1 sur 2</span>` : ""}</p>
<h1>Toute votre équipe et ses agents, au même endroit.</h1>`}
<div class="pv-price">${opts.launch ? `<span class="pv-launch">${esc(opts.launch)}</span>` : ""}
<div class="pv-amount"><b data-amount>${esc(info[first].amount)}</b><span>par personne<br>et par mois</span></div>
<p class="pv-billed" data-billed>${esc(info[first].billed)}</p>
${opts.launch ? `<p class="pv-keep">Ce prix reste le vôtre tant que votre abonnement continue.</p>` : ""}
${toggle}</div>
${chips && !mg ? `<button type="button" class="pv-cta pv-next" data-go="2">Continuer</button><p class="pv-fine">Ensuite : le stockage pour vos médias, si vous en voulez.</p>` : ""}
${chips && mg ? `<h2 class="pv-h2">Stockage</h2>${chips}` : ""}
</div>
${chips && !mg ? `<div class="pv-step" data-step="2">
<p class="pv-kicker">${esc(opts.orgName)} · <span>Étape 2 sur 2</span></p>
<h1>Ajoutez de la place pour vos médias.</h1>
<p class="pv-recap"><span data-recap>${esc(info[first].amount)} par personne et par mois · ${first === "6m" ? "tous les 6 mois" : "au mois"}</span><button type="button" class="pv-back" data-go="1">Modifier</button></p>
${chips}
</div>` : ""}
<div class="pv-end">
<dl class="pv-total" data-total data-totals="${esc(totals)}" data-seats="${seats}" data-when="${esc(when)}" data-cur="${esc(cur)}"${trial ? " data-trial" : ""}></dl>
<button class="pv-cta"${mg ? " data-save disabled" : ""}>${cta}</button>
${mg ? `<p class="pv-fine">Changement au prorata : vous ne payez que la différence.</p>` : trial ? "" : `<p class="pv-fine">${esc(fine)}</p>`}
<ul class="pv-trust"><li>Agents et invités gratuits</li><li>Chiffré, hébergé en Suisse</li><li>Factures avec TVA</li></ul>
</div>
</form>${mg?.portalAction ? `<form method="post" action="${esc(mg.portalAction)}" class="pv-portal"><button class="pv-back">Carte et factures</button><span>·</span><button class="pv-back">Annuler l'abonnement</button></form>` : ""}</section>
<aside class="pv-side" aria-hidden="true">
<div class="pv-stage">
<img class="s1" src="/id/assets/showcase-web.webp" alt="">
<img class="s2" src="/id/assets/showcase-kanban.webp" alt="">
<img class="s3" src="/id/assets/showcase-deck.webp" alt="">
<span class="pv-cur c1"><svg viewBox="0 0 16 16"><path d="M1 1l5.5 14 2-6 6-2z"/></svg>Claude</span>
<span class="pv-cur c2"><svg viewBox="0 0 16 16"><path d="M1 1l5.5 14 2-6 6-2z"/></svg>ChatGPT</span>
<span class="pv-cur c3"><svg viewBox="0 0 16 16"><path d="M1 1l5.5 14 2-6 6-2z"/></svg>Léa</span>
</div>
${trial && !mg ? `<div class="pv-trial"><h2>Votre essai de ${trial} jours</h2>${steps}</div>` : ""}
</aside></div>
<script>(()=>{const f=document.querySelector('.pv form');if(!f)return;const root=f.closest('.pv'),rc=f.querySelector('[data-recap]');if(f.querySelector('[data-step="2"]')){root.classList.add('pv-js');f.addEventListener('click',e=>{const g=e.target.closest('[data-go]');if(!g)return;root.dataset.on=g.dataset.go;window.scrollTo({top:0,behavior:'smooth'});});}const a=f.querySelector('[data-amount]'),b=f.querySelector('[data-billed]');const t=f.querySelector('[data-total]'),T=JSON.parse(t.dataset.totals),n=+t.dataset.seats,fm=new Intl.NumberFormat('fr-FR',{style:'currency',currency:t.dataset.cur.toUpperCase(),currencyDisplay:'narrowSymbol'});const tot=()=>{const p=(f.querySelector('[name=period]:checked')||{}).value||'month',o=(f.querySelector('[name=option]:checked')||{}).value||'',x=T[p];if(!x||!x.seat){t.textContent='';return;}const c=x.seat*n+(o?x.opt[o]||0:0);const row=(k,v,s)=>'<div><dt>'+k+(s?'<small>'+s+'</small>':'')+'</dt><dd>'+v+'</dd></div>';t.innerHTML=(t.hasAttribute('data-trial')?row("Aujourd'hui",fm.format(0),'Essai gratuit'):'')+row(t.dataset.when,fm.format(c/100),(n>1?n+' personnes':'1 personne')+(o?' + stockage':'')+', '+x.every);};const sv=f.querySelector('[data-save]'),st=f.dataset.start;const dirty=()=>{if(!sv)return;const p=(f.querySelector('[name=period]:checked')||{}).value,o=(f.querySelector('[name=option]:checked')||{}).value||'';sv.disabled=(p+'|'+o)===st;};tot();f.addEventListener('change',e=>{dirty();const i=e.target;if(i.name==='period'){a.textContent=i.dataset.amount;b.textContent=i.dataset.billed;if(rc)rc.textContent=i.dataset.amount+' par personne et par mois · '+(i.value==='6m'?'tous les 6 mois':'au mois');}tot();});})();</script>`;
}

const CSS = `
.pv{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);gap:56px;align-items:start;max-width:1120px;margin:8px auto 56px}
@media (max-width:900px){.pv{grid-template-columns:1fr;gap:28px}.pv-side{order:-1}}
.pv-main{padding-top:24px}
.pv-kicker{margin:0 0 10px;color:var(--d-ink-2,#777);font-size:14px}
.pv h1{margin:0 0 28px;font-size:46px;line-height:1.04}
.pv-price{padding:26px 26px 22px;border-radius:20px;border:1px solid var(--d-line,#e6e6e6);background:var(--d-bg,#fff);box-shadow:0 1px 2px rgba(0,0,0,.04),0 12px 32px -12px rgba(0,0,0,.12)}
.pv-launch{display:inline-block;margin-bottom:12px;padding:4px 10px;border-radius:999px;background:var(--d-accent,#e0654a);color:#fff;font-size:12px;font-weight:600;letter-spacing:.02em}
.pv-amount{display:flex;align-items:flex-end;gap:12px}
.pv-amount b{font:400 64px/0.9 var(--d-display,Georgia,serif);letter-spacing:-.01em}
.pv-amount span{padding-bottom:4px;color:var(--d-ink-2,#666);font-size:14px;line-height:1.25}
.pv-billed{margin:10px 0 0;color:var(--d-ink-2,#666);font-size:14px}
.pv-keep{margin:4px 0 0;color:var(--d-accent,#c9533a);font-size:13px}
.pv-switch{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:20px;padding:4px;border-radius:12px;background:var(--d-bg-soft,#f2f2f0)}
.pv-switch label{position:relative;cursor:pointer}
.pv-switch input{position:absolute;opacity:0;pointer-events:none}
.pv-switch span{display:flex;justify-content:center;align-items:center;gap:6px;padding:10px 8px;border-radius:9px;font-size:14px;font-weight:500;color:var(--d-ink-2,#666);transition:background .15s,color .15s}
.pv-switch em{font-style:normal;font-size:12px;font-weight:600;color:var(--d-accent,#c9533a)}
.pv-switch input:checked+span{background:var(--d-bg,#fff);color:var(--d-ink,#111);box-shadow:0 1px 3px rgba(0,0,0,.12)}
.pv-switch input:focus-visible+span{outline:2px solid var(--d-accent,#e0654a);outline-offset:2px}
.pv-store{margin:22px 0 0;padding:0;border:0;min-width:0}
.pv-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.pv-perks{list-style:none;display:flex;flex-wrap:wrap;gap:8px 20px;margin:0 0 16px;padding:0}
.pv-perks li{display:flex;gap:6px;align-items:center;font-size:13.5px;font-weight:500;color:var(--d-ink,#111)}
.pv-perks svg{flex:none;width:18px;height:18px;fill:none;stroke:var(--d-accent,#e0654a);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.pv-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.pv-tile{position:relative;cursor:pointer}
.pv-tile input{position:absolute;opacity:0;pointer-events:none}
.pv-tile span{display:flex;flex-direction:column;gap:4px;height:100%;box-sizing:border-box;padding:14px;border-radius:14px;border:1.5px solid var(--d-line,#e3e3e3);transition:border-color .15s,box-shadow .15s}
.pv-tile b{font-size:13px;font-weight:600;color:var(--d-ink-2,#666)}
.pv-tile strong{font:400 34px/1 var(--d-display,Georgia,serif);color:var(--d-ink,#111);margin:6px 0 4px;font-variant-numeric:tabular-nums}
.pv-tile strong i{font-family:var(--d-sans,Inter,system-ui,sans-serif);font-size:13px;font-weight:400;font-style:normal;color:var(--d-ink-2,#777);margin-left:3px}
.pv-tile small{color:var(--d-ink-2,#777);font-size:12px;line-height:1.35}
.pv-tile input:checked+span{border-color:var(--d-ink,#111);box-shadow:0 0 0 1px var(--d-ink,#111);background:var(--d-bg,#fff)}
.pv-tile input:focus-visible+span{outline:2px solid var(--d-accent,#e0654a);outline-offset:2px}
.pv-store-note{margin:12px 0 0;color:var(--d-ink-2,#777);font-size:12.5px}
@media (max-width:560px){.pv-tiles{grid-template-columns:1fr}}
.pv-cta{display:block;width:100%;margin:24px 0 10px;padding:17px 20px;border:0;border-radius:14px;background:var(--d-accent,#e0654a);color:#fff;font:inherit;font-size:16px;font-weight:600;cursor:pointer;box-shadow:0 10px 24px -10px var(--d-accent,#e0654a);transition:transform .15s}
.pv-cta:hover{transform:translateY(-1px)}
.pv-kicker span{color:var(--d-accent,#c9533a);font-weight:600}
.pv:not(.pv-js) .pv-next,.pv:not(.pv-js) .pv-next+.pv-fine,.pv:not(.pv-js) .pv-back{display:none}
.pv-js .pv-step[data-step="2"],.pv-js .pv-end{display:none}
.pv-js[data-on="2"] .pv-step[data-step="1"]{display:none}
.pv-js[data-on="2"] .pv-step[data-step="2"],.pv-js[data-on="2"] .pv-end{display:block;animation:pv-in .25s ease-out}
@keyframes pv-in{from{opacity:0;translate:12px 0}to{opacity:1;translate:0 0}}
.pv-recap{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:-12px 0 4px;padding:12px 16px;border-radius:12px;background:var(--d-bg-soft,#f2f2f0);font-size:14px}
.pv-back{border:0;background:none;color:var(--d-accent,#c9533a);font:inherit;font-weight:600;cursor:pointer;padding:0}
.pv-js[data-on="2"] .pv-tile span{padding:18px 16px}
.pv-tile input:checked+span b{color:var(--d-ink,#111)}
.pv-total{margin:20px 0 0;padding:0}
.pv-h2{margin:28px 0 0;font-size:16px}
.pv-manage .pv-store{margin-top:10px}
.pv-cta:disabled{opacity:.45;cursor:default;transform:none;box-shadow:none}
.pv-portal{display:flex;justify-content:center;gap:10px;margin:14px 0 0;color:var(--d-ink-2,#999);font-size:13px}
.pv-portal .pv-back{font-weight:500;font-size:13px}
.pv-total:empty{display:none}
.pv-total div{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:10px 4px;border-top:1px solid var(--d-line,#ececec)}
.pv-total div:last-child{border-bottom:1px solid var(--d-line,#ececec)}
.pv-total dt{display:flex;flex-direction:column;font-size:14px;font-weight:500}
.pv-total dt small{color:var(--d-ink-2,#777);font-size:12px;font-weight:400}
.pv-total dd{margin:0;font-size:15px;font-weight:600;font-variant-numeric:tabular-nums}
.pv-fine{margin:0;color:var(--d-ink-2,#777);font-size:13px;text-align:center}
.pv-trust{list-style:none;display:flex;justify-content:center;flex-wrap:wrap;gap:6px 18px;margin:18px 0 0;padding:0;color:var(--d-ink-2,#777);font-size:12px}
.pv-trust li::before{content:"✓ ";color:var(--d-accent,#e0654a)}
.pv-side{position:sticky;top:24px;display:flex;flex-direction:column;gap:22px;padding:28px;border-radius:24px;overflow:hidden;color:#f4efe9;
background:radial-gradient(120% 80% at 100% 0%,rgba(224,101,74,.35),transparent 60%),radial-gradient(80% 60% at 0% 100%,rgba(108,124,255,.25),transparent 60%),#16172a}
.pv-stage{position:relative;height:340px;flex:none}
.pv-stage img{position:absolute;width:60%;aspect-ratio:4/3;object-fit:cover;object-position:top;border-radius:12px;box-shadow:0 24px 48px -16px rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.08);animation:pv-float 7s ease-in-out infinite}
.pv-stage .s1{left:0;top:8px;transform:rotate(-4deg)}
.pv-stage .s2{right:0;top:44px;transform:rotate(3deg);animation-delay:-2s}
.pv-stage .s3{left:18%;top:112px;transform:rotate(-1deg);animation-delay:-4s}
@keyframes pv-float{0%,100%{translate:0 0}50%{translate:0 -6px}}
.pv-cur{position:absolute;display:flex;align-items:flex-start;gap:2px;font-size:12px;font-weight:600;z-index:2;animation:pv-move 9s ease-in-out infinite}
.pv-cur svg{width:16px;height:16px}
.pv-cur.c1{left:58%;top:52px;color:#e8956f}.pv-cur.c1 svg{fill:#e8956f}
.pv-cur.c2{left:20%;top:150px;color:#7ee0b5;animation-delay:-3s}.pv-cur.c2 svg{fill:#7ee0b5}
.pv-cur.c3{left:70%;top:250px;color:#a9b4ff;animation-delay:-6s}.pv-cur.c3 svg{fill:#a9b4ff}
@keyframes pv-move{0%,100%{translate:0 0}33%{translate:18px 10px}66%{translate:-10px 16px}}
@media (prefers-reduced-motion:reduce){.pv-stage img,.pv-cur{animation:none}}
.pv-trial{display:flex;flex-direction:column;gap:16px}
.pv-side h2{margin:0;font:400 28px/1.1 var(--d-display,Georgia,serif);color:#fff}
.pv-steps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.pv-steps li{display:flex;flex-direction:column;gap:4px;padding:14px;border-radius:14px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08)}
.pv-steps b{font-size:14px;color:#fff}
.pv-steps span{font-size:12.5px;line-height:1.4;color:rgba(244,239,233,.7)}
@media (max-width:560px){.pv-steps{grid-template-columns:1fr}.pv-stage{height:240px}.pv h1{font-size:36px}}
`;
