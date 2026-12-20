import { money, OPTIONS, optionKey, PERIODS, seatKey, type Period, type PriceInfo } from "./billing.ts";
import { errorBox, esc } from "./views.ts";

/**
 * Choosing the subscription: two rhythms as cards (the 6-month one shows its saving), storage as chips,
 * and on the side how the trial works, day by day, and what is included. Prices come from Stripe.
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
}): string {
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

  const periods = PERIODS.filter((p) => price(seatKey(p)));
  const rhythm: Record<Period, { title: string; sub: string }> = {
    "6m": { title: "Tous les 6 mois", sub: m6 ? `${money(m6 * 6, cur)} par personne tous les 6 mois` : "" },
    month: { title: "Au mois", sub: "Sans engagement, arrêtez quand vous voulez" },
  };
  const cards = (periods.length ? periods : PERIODS)
    .map((p, i) => {
      const m = monthly(seatKey(p));
      const badge = p === "6m" && saving ? `<span class="pv-badge">−${saving} %</span>` : "";
      return `<label class="pv-card"><input type="radio" name="period" value="${p}"${i === 0 ? " checked" : ""}>
<span class="pv-radio" aria-hidden="true"></span>
<span class="pv-what"><b>${rhythm[p].title}</b>${badge}<small>${esc(rhythm[p].sub)}</small></span>
<span class="pv-price">${trial ? `<b>0 $</b><small>aujourd'hui</small><small>puis ${m ? esc(money(m, cur)) : "—"} / pers. / mois</small>` : `<b>${m ? esc(money(m, cur)) : "—"}</b><small>par personne et par mois</small>`}</span></label>`;
    })
    .join("");

  const storage = OPTIONS.filter((o) => price(optionKey(o, "6m")) || price(optionKey(o, "month")));
  const storageLabel: Record<string, string> = { storage_500: "500 Go", storage_1000: "1 To" };
  const chips = storage.length
    ? `<div class="pv-store"><div class="pv-store-head"><b>Stockage</b><small>Médiathèque et sauvegarde de vos fichiers, en Suisse</small></div>
<div class="pv-chips"><label class="pv-chip"><input type="radio" name="option" value="" checked><span>Sans</span></label>${storage
        .map((o) => {
          const m = monthly(optionKey(o, "6m")) ?? monthly(optionKey(o, "month"));
          return `<label class="pv-chip"><input type="radio" name="option" value="${o}"><span>${storageLabel[o] ?? o}<small>${m ? `+${esc(money(m, cur))} / mois` : ""}</small></span></label>`;
        })
        .join("")}</div></div>`
    : "";

  const cta = trial ? `Essayer ${trial} jours gratuitement` : "S'abonner";
  const fine = trial
    ? `Rien n'est prélevé aujourd'hui. Le ${day(trial)}, l'abonnement démarre, sauf si vous l'annulez avant. Paiement sécurisé par Stripe.`
    : "Paiement sécurisé par Stripe. Annulable à tout moment.";
  const steps = trial
    ? `<h2>Comment marche l'essai</h2><ol class="pv-steps">
<li><i>1</i><div><b>Aujourd'hui</b><span>Votre espace est prêt dans une minute. Tout est ouvert : pages, decks, docs, canvas, sheets, agents.</span></div></li>
<li><i>2</i><div><b>${day(Math.max(0, trial - 2))}</b><span>On vous envoie un rappel par e-mail.</span></div></li>
<li><i>3</i><div><b>${day(trial)}</b><span>Premier paiement. Annulez avant en un clic, sans frais.</span></div></li></ol>`
    : "";
  const included = `<h2>Inclus</h2><ul class="pv-incl">
<li>Pages Web, Decks, Docs, Canvas et Sheets</li><li>Claude, ChatGPT et vos autres agents, sans limite</li><li>Votre espace à part, chiffré, hébergé en Suisse</li><li>Commentaires, versions et partage par lien</li><li>Les agents et les invités ne comptent pas comme personnes</li></ul>`;

  return `<style>${CSS}</style><div class="pv">
<section class="pv-main"><p class="pv-kicker">${esc(opts.orgName)}</p>
<h1>Toute votre équipe et ses agents, au même endroit.</h1>
<p class="pv-lead">${trial ? `Essayez ${trial} jours gratuitement. ` : ""}Vous ne payez que pour les personnes de l'équipe.</p>
${opts.launch ? `<div class="pv-launch"><b>${esc(opts.launch)}</b><span>Ce prix reste le vôtre tant que votre abonnement continue.</span></div>` : ""}
${opts.note ? `<div class="note">${esc(opts.note)}</div>` : ""}${errorBox(opts.error)}
<form method="post" action="${esc(opts.action)}"><div class="pv-cards">${cards}</div>${chips}
<button class="pv-cta">${cta}</button><p class="pv-fine">${esc(fine)}</p>
<ul class="pv-trust"><li>Données chiffrées avec la clé de votre organisation</li><li>Au mois : sans engagement</li><li>Factures avec TVA, pour votre comptabilité</li></ul></form></section>
<aside class="pv-side">${steps}${included}</aside></div>`;
}

const CSS = `
.pv{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:56px;align-items:start;max-width:980px;margin:24px auto 64px}
@media (max-width:820px){.pv{grid-template-columns:1fr;gap:32px}}
.pv-kicker{margin:0 0 6px;color:var(--d-ink-2,#777);font-size:14px}
.pv h1{margin:0 0 8px;font-size:44px;line-height:1.05}
.pv-lead{margin:0 0 24px;color:var(--d-ink-2,#666);font-size:17px}
.pv-cards{display:flex;flex-direction:column;gap:10px}
.pv-card{position:relative;display:flex;align-items:center;gap:14px;padding:18px 20px;border:1px solid var(--d-line,#e6e6e6);border-radius:14px;cursor:pointer;background:var(--d-bg,#fff);transition:border-color .15s,box-shadow .15s}
.pv-card:hover{border-color:var(--d-line-strong,#cfcfcf)}
.pv-card:has(input:checked){border-color:var(--d-ink,#111);box-shadow:0 0 0 1px var(--d-ink,#111)}
.pv-card input,.pv-chip input{position:absolute;opacity:0;pointer-events:none}
.pv-radio{flex:none;width:18px;height:18px;border-radius:50%;border:1.5px solid var(--d-line-strong,#bbb)}
.pv-card:has(input:checked) .pv-radio{border:5px solid var(--d-ink,#111)}
.pv-card:has(input:focus-visible){outline:2px solid var(--d-accent,#e0654a);outline-offset:2px}
.pv-what{flex:1;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.pv-what b{font-size:16px;font-weight:600}
.pv-what small{flex-basis:100%;color:var(--d-ink-2,#777);font-size:13px}
.pv-badge{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--d-accent-soft,#fde9e4);color:var(--d-accent,#c9533a)}
.pv-price{display:flex;flex-direction:column;align-items:flex-end;text-align:right}
.pv-price b{font-size:20px;font-weight:600;letter-spacing:-.01em}
.pv-price small{color:var(--d-ink-2,#777);font-size:12px}
.pv-store{margin:18px 0 0;padding:16px 20px;border-radius:14px;background:var(--d-bg-soft,#f6f6f4)}
.pv-store-head{display:flex;flex-direction:column;margin-bottom:10px}
.pv-store-head small{color:var(--d-ink-2,#777);font-size:13px}
.pv-chips{display:flex;gap:8px;flex-wrap:wrap}
.pv-chip{position:relative;cursor:pointer}
.pv-chip span{display:flex;flex-direction:column;padding:8px 14px;border-radius:10px;border:1px solid var(--d-line,#e3e3e3);background:var(--d-bg,#fff);font-weight:500}
.pv-chip small{font-weight:400;color:var(--d-ink-2,#777);font-size:12px}
.pv-chip:has(input:checked) span{border-color:var(--d-ink,#111);box-shadow:0 0 0 1px var(--d-ink,#111)}
.pv-cta{display:block;width:100%;margin:22px 0 10px;padding:15px 20px;border:0;border-radius:12px;background:var(--d-primary,#111);color:var(--d-on-primary,#fff);font:inherit;font-size:16px;font-weight:600;cursor:pointer}
.pv-cta:hover{opacity:.9}
.pv-launch{display:flex;flex-direction:column;gap:2px;margin:0 0 20px;padding:12px 16px;border-radius:12px;background:var(--d-accent-soft,#fde9e4)}
.pv-launch b{color:var(--d-accent,#c9533a);font-size:14px}
.pv-launch span{font-size:13px;color:var(--d-ink,#222)}
.pv-trust{list-style:none;display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;margin:16px 0 0;padding:0;color:var(--d-ink-2,#777);font-size:12px}
.pv-trust li::before{content:"✓ ";color:var(--d-accent,#e0654a)}
.pv-fine{margin:0;color:var(--d-ink-2,#888);font-size:13px;text-align:center}
.pv-side{padding:28px;border-radius:18px;background:var(--d-bg-soft,#f6f6f4)}
.pv-side h2{margin:0 0 14px;font-size:15px;font-weight:600;font-family:var(--d-font,inherit)}
.pv-side h2+*{margin-bottom:28px}
.pv-steps{list-style:none;margin:0;padding:0;position:relative}
.pv-steps li{display:flex;gap:14px;padding-bottom:18px;position:relative}
.pv-steps li:not(:last-child)::before{content:"";position:absolute;left:13px;top:28px;bottom:2px;width:2px;background:var(--d-line,#e3e3e3)}
.pv-steps i{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--d-ink,#111);color:var(--d-bg,#fff);font-style:normal;font-size:13px;font-weight:600}
.pv-steps div{display:flex;flex-direction:column;gap:2px}
.pv-steps span{color:var(--d-ink-2,#666);font-size:14px}
.pv-incl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.pv-incl li{position:relative;padding-left:26px;font-size:14px}
.pv-incl li::before{content:"";position:absolute;left:2px;top:4px;width:12px;height:7px;border-left:2px solid var(--d-accent,#e0654a);border-bottom:2px solid var(--d-accent,#e0654a);transform:rotate(-45deg)}
`;
