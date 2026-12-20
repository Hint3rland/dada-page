import type { Deck, ThemeName } from "./types.js";

/**
 * Every size on a slide is in cqw (1% of the slide's width), so a slide looks
 * the same in the reading view, in full screen, in a thumbnail and in print.
 * --fit shrinks text when a slide holds too much (set by the page script).
 */

interface Theme {
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  accentInk: string;
  line: string;
  stage: string;
  chrome: string;
  chromeInk: string;
  display: string;
  text: string;
  titleWeight: number;
  titleTracking: string;
}

const SANS = `"Inter", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif`;
const DISPLAY = `"Inter Display", "Inter", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif`;
const SERIF = `"Iowan Old Style", "Charter", "Bitstream Charter", Georgia, "DejaVu Serif", serif`;
const MONO = `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

export const THEME_TOKENS: Record<ThemeName, Theme> = {
  // Clear: white, soft black, one blue. Quiet, like a well-kept document. The default.
  clair: {
    bg: "#FFFFFF",
    ink: "#191919",
    muted: "#787774",
    accent: "#2E6FD8",
    accentInk: "#FFFFFF",
    line: "rgba(55,53,47,.12)",
    stage: "#FFFFFF",
    chrome: "#FFFFFF",
    chromeInk: "#37352F",
    display: `ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", Helvetica, Arial, sans-serif`,
    text: `ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", Helvetica, Arial, sans-serif`,
    titleWeight: 700,
    titleTracking: "-0.02em",
  },
  // Warm paper, black ink, vermilion. Loud titles, collage shapes.
  dada: {
    bg: "#F3EEE4",
    ink: "#161412",
    muted: "#6E665B",
    accent: "#E4422B",
    accentInk: "#161412",
    line: "rgba(22,20,18,.16)",
    stage: "#DED7CA",
    chrome: "#161412",
    chromeInk: "#F3EEE4",
    display: DISPLAY,
    text: SANS,
    titleWeight: 800,
    titleTracking: "-0.035em",
  },
  // Night: near black, warm white, acid green.
  nuit: {
    bg: "#0F1013",
    ink: "#F3F0E8",
    muted: "#9A978F",
    accent: "#C8F135",
    accentInk: "#0F1013",
    line: "rgba(243,240,232,.16)",
    stage: "#050506",
    chrome: "#1B1C20",
    chromeInk: "#F3F0E8",
    display: DISPLAY,
    text: SANS,
    titleWeight: 700,
    titleTracking: "-0.03em",
  },
  // Paper: white, serif titles, cobalt. Calm, for reading decks.
  papier: {
    bg: "#FFFFFF",
    ink: "#141414",
    muted: "#6B6B6B",
    accent: "#2B4FE0",
    accentInk: "#FFFFFF",
    line: "rgba(20,20,20,.14)",
    stage: "#ECEBE8",
    chrome: "#FFFFFF",
    chromeInk: "#141414",
    display: SERIF,
    text: SANS,
    titleWeight: 500,
    titleTracking: "-0.02em",
  },
};

export function themeCss(name: ThemeName): string {
  return tokensCss(THEME_TOKENS[name]);
}

function tokensCss(t: Theme, extra = ""): string {
  return `:root{--bg:${t.bg};--ink:${t.ink};--muted:${t.muted};--accent:${t.accent};--accent-ink:${t.accentInk};--line:${t.line};--stage:${t.stage};--chrome:${t.chrome};--chrome-ink:${t.chromeInk};--display:${t.display};--text:${t.text};--mono:${MONO};--title-weight:${t.titleWeight};--title-tracking:${t.titleTracking}${extra}}`;
}

/**
 * The CSS for a deck's theme: a built-in one, or a team theme laid over the built-in it is based on.
 * `asset` turns a theme file's address into what the page loads (a data: URL, so the page stands alone).
 */
export function deckThemeCss(deck: Deck, asset: (url: string) => string = (u) => u): string {
  const data = deck.theme_data;
  if (!data) return themeCss((deck.theme in THEME_TOKENS ? deck.theme : "clair") as ThemeName);
  const s = data.spec;
  const base = THEME_TOKENS[s.base] ?? THEME_TOKENS.clair;
  const fam = (name: string, fallback: string) => `"${name}", ${fallback}`;
  const t: Theme = {
    ...base,
    bg: s.colors.background,
    ink: s.colors.text,
    muted: s.colors.muted,
    accent: s.colors.accent,
    accentInk: s.colors.on_accent,
    line: s.colors.line,
    display: fam(s.fonts.titles, base.display),
    text: fam(s.fonts.body, base.text),
    titleWeight: s.fonts.title_weight ?? base.titleWeight,
    titleTracking: s.fonts.title_tracking ?? base.titleTracking,
  };
  const chart = (s.colors.chart ?? []).map((c, i) => `;--chart-${i + 1}:${c}`).join("");
  const faces = (s.fonts.files ?? [])
    .map((f) => `@font-face{font-family:"${f.family}";src:url("${asset(f.url)}") format("woff2");font-weight:${f.weight ?? "400"};font-style:${f.style ?? "normal"};font-display:swap}`)
    .join("");
  const cover = s.images?.cover
    ? `.slide[data-layout=title]{background-image:linear-gradient(90deg,var(--bg) 0,var(--bg) 38%,transparent 72%),url("${asset(s.images.cover)}");background-size:cover;background-position:center}.slide[data-layout=title]::before,.slide[data-layout=title]::after{display:none}`
    : "";
  return faces + tokensCss(t, chart) + cover;
}

export const BASE_CSS = String.raw`
/* Team logo on every slide (team themes) */
.slide .brand{position:absolute;height:3.4cqw;width:auto;max-width:18cqw;object-fit:contain;z-index:2}
.slide .brand[data-place=top-right]{top:3.2cqw;right:7cqw}
.slide .brand[data-place=top-left]{top:3.2cqw;left:7cqw}
.slide .foot .brand{position:static;height:2.6cqw;vertical-align:middle;margin:0 0 0 1.4cqw}
.slide .foot .brand[data-place=bottom-left]{margin:0 1.4cqw 0 0}
.slide .foot>span{display:inline-flex;align-items:center}

*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
body{-webkit-font-smoothing:antialiased}

/* ---------- The viewer: one large slide at a time, sliding sideways ---------- */
/* The interface keeps its own neutral colours, whatever the slides' theme. Values shared with the rest of Dada Page (design/tokens.css, --d-*). */
:root{--ui-bg:#FFFFFF;--ui-stage:#F7F7F5;--ui-ink:#1F1E1C;--ui-muted:#73726E;--ui-faint:#A6A5A1;--ui-line:#EBEAE6;--ui-hover:rgba(55,53,47,.06);--ui-active:rgba(55,53,47,.09);--ui-pill:#F1F1EF;--ui-accent:#D9634C;--ui-accent-soft:#FBECE8;--ui-tint:#D9634C;--ui-edit:#D9634C;--ui-font:"Inter",ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;--ui-serif:"Instrument Serif","Iowan Old Style",ui-serif,Georgia,serif}
html,body{height:100%}
body{background:var(--ui-stage);color:var(--ui-ink);font-family:var(--ui-font);overflow:hidden}
.app{height:100vh;height:100dvh;display:grid;grid-template-rows:44px minmax(0,1fr) auto auto}
.top{display:flex;align-items:center;gap:6px;padding:0 10px 0 14px;background:var(--ui-bg);border-bottom:1px solid var(--ui-line);font:400 14px/1 var(--ui-font);min-width:0}
.top .logo{flex:none;width:20px;height:20px;border-radius:5px;background:var(--ui-accent);color:#fff;display:grid;place-items:center;font:400 14px/1 var(--ui-serif)}
.top .name{font:400 18px/1.1 var(--ui-serif);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;margin-left:4px}
.top .count{flex:none;color:var(--ui-muted);font-variant-numeric:tabular-nums;margin-left:6px;padding:4px 7px;background:var(--ui-pill);border-radius:4px;font-size:12px}
.top .grow{flex:1}
.btn{appearance:none;border:0;background:transparent;color:var(--ui-ink);font:400 14px/1 var(--ui-font);height:30px;padding:0 10px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;text-decoration:none;flex:none}
.btn:hover{background:var(--ui-hover)}
.btn:focus-visible,.nav:focus-visible,.thumb:focus-visible{outline:2px solid var(--ui-tint);outline-offset:2px}
.btn.primary{background:var(--ui-ink);color:#fff;font-weight:500;padding:0 12px}
.btn.primary:hover{background:#3a3936}
.btn.blue{background:var(--ui-accent);color:#fff;font-weight:500;padding:0 12px}
.btn.blue:hover{filter:brightness(1.08)}
.btn svg{width:15px;height:15px;flex:none}
.btn[hidden]{display:none}
/* Inside a review page the host puts its own buttons top right: keep ours next to the title. */
/* Inside the library's page view, the app's own bar has the title and buttons: no second bar. */
html.embedded:not(.presenting) .app{grid-template-rows:minmax(0,1fr) auto auto}
html.embedded .top{display:none}
html.embedded.presenting .app{grid-template-rows:minmax(0,1fr) 0 0}

.stage{position:relative;min-height:0}
.track{position:absolute;inset:0;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain}
.track::-webkit-scrollbar{display:none}
.frame{flex:0 0 100%;min-width:0;height:100%;scroll-snap-align:center;scroll-snap-stop:always;container-type:size;display:flex;align-items:center;justify-content:center;padding:0 72px}
.frame .slide{width:min(100cqw - 144px,(100cqh - 56px)*16/9);border-radius:6px;box-shadow:0 0 0 1px rgba(15,15,15,.06),0 6px 24px -6px rgba(15,15,15,.18)}
.frame .notes{display:none}
.nav{position:absolute;top:50%;transform:translateY(-50%);z-index:3;width:40px;height:40px;border-radius:50%;border:1px solid var(--ui-line);background:var(--ui-bg);color:var(--ui-ink);display:grid;place-items:center;cursor:pointer;box-shadow:0 2px 8px rgba(15,15,15,.08);transition:opacity .15s}
.nav svg{width:18px;height:18px}
.nav:hover{background:#fff;box-shadow:0 2px 12px rgba(15,15,15,.14)}
.nav.prev{left:16px}.nav.next{right:16px}
.nav:disabled{opacity:0;pointer-events:none}

.notesbar{background:var(--ui-bg);border-top:1px solid var(--ui-line);font:400 14px/1.5 var(--ui-font)}
.notesbar summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;padding:9px 16px;color:var(--ui-muted)}
.notesbar summary::-webkit-details-marker{display:none}
.notesbar summary::before{content:"";width:0;height:0;border-left:5px solid currentColor;border-top:4px solid transparent;border-bottom:4px solid transparent;transition:transform .15s}
.notesbar[open] summary::before{transform:rotate(90deg)}
.notesbar .t{padding:0 16px 12px 31px;max-height:22vh;overflow:auto;max-width:90ch;color:var(--ui-ink)}
.notesbar .t p{margin:0 0 .5em}
.notesbar .t .empty{color:var(--ui-faint)}

.strip{display:flex;gap:10px;overflow-x:auto;padding:10px 16px 12px;background:var(--ui-bg);border-top:1px solid var(--ui-line);scrollbar-width:thin}
.thumb{flex:none;display:flex;flex-direction:column;gap:5px;align-items:flex-start;appearance:none;border:0;background:none;padding:0;cursor:pointer;font:500 11px/1 var(--ui-font);color:var(--ui-faint)}
.thumb .mini{text-align:left;font:400 16px/1.4 var(--text);color:var(--ink);width:112px;border-radius:4px;overflow:hidden;box-shadow:0 0 0 1px var(--ui-line);pointer-events:none}
.thumb .mini .slide{box-shadow:none;border-radius:0}
.thumb:hover .mini{box-shadow:0 0 0 1px var(--ui-faint)}
.thumb.on{color:var(--ui-ink)}
.thumb.on .mini{box-shadow:0 0 0 2px var(--ui-ink)}

/* In the app's page view: the app bar has the title and buttons; only the save state stays, small, top right. */
html.in-app:not(.presenting) .app{grid-template-rows:minmax(0,1fr) auto auto}
html.in-app .top{position:fixed;top:10px;right:14px;z-index:25;height:34px;padding:0 4px 0 10px;border-radius:9px;background:rgba(255,255,255,.94);box-shadow:0 0 0 1px var(--ui-line),0 4px 14px -6px rgba(15,15,15,.18)}
html.in-app .top > :not(.status):not([data-act=undo]){display:none}
html.in-app.presenting .top{display:none}

/* ---------- Editing text in place (editor page: always on) ---------- */
.status{font:400 13px/1 var(--ui-font);color:var(--ui-faint);margin-right:4px;white-space:nowrap}
.status.saving{color:var(--ui-muted)}
.status.error{color:#B3261E}
.btn[disabled]{opacity:.4;cursor:default;background:none}
html.editing [data-f]{cursor:text;border-radius:.3cqw;outline:1px solid transparent;outline-offset:.4cqw;transition:outline-color .12s}
html.editing .frame [data-f]:hover{outline-color:color-mix(in srgb,var(--ui-edit) 45%,transparent)}
html.editing ::selection{background:color-mix(in srgb,var(--ui-accent) 30%,transparent);color:inherit}
html.editing [data-f]:focus{outline:2px solid var(--ui-edit);outline-offset:.4cqw}
html.editing [data-f]:empty::before{content:"\2026";opacity:.35}
html.editing .notesbar .t{min-height:3.2em}
html.editing .notesbar .t[data-f]{outline-offset:2px;border-radius:4px}
.fmt{position:fixed;z-index:30;display:flex;align-items:center;gap:2px;padding:4px;background:#fff;border-radius:8px;box-shadow:0 0 0 1px rgba(15,15,15,.08),0 6px 20px -4px rgba(15,15,15,.22);font:500 14px/1 var(--ui-font);color:var(--ui-ink)}
.fmt[hidden]{display:none}
.fmt button{appearance:none;border:0;background:none;min-width:30px;height:30px;padding:0 7px;border-radius:6px;font:inherit;color:inherit;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.fmt button:hover{background:var(--ui-hover)}
.fmt button.on{background:var(--ui-hover);color:var(--ui-tint)}
.fmt button svg{width:16px;height:16px}
.fmt .sep{width:1px;height:18px;background:var(--ui-line);margin:0 3px}
.fmt button span{margin-left:6px;font:500 13px/1 var(--ui-font)}
.fmt.commenting button{display:none}
.fmt input.c{width:300px;border-left:0}
.fmt input{width:220px;height:30px;border:0;border-left:1px solid var(--ui-line);padding:0 10px;font:400 13px/1 var(--ui-font);outline:none;background:none;color:var(--ui-ink)}
.fmt input[hidden]{display:none}
.menu{position:fixed;z-index:31;min-width:200px;padding:5px;background:#fff;border-radius:10px;box-shadow:0 0 0 1px rgba(15,15,15,.08),0 10px 30px -6px rgba(15,15,15,.25);font:400 13.5px/1 var(--ui-font);color:var(--ui-ink)}
.menu[hidden]{display:none}
.menu button{display:block;width:100%;text-align:left;appearance:none;border:0;background:none;padding:8px 10px;border-radius:6px;font:inherit;color:inherit;cursor:pointer}
.menu button:hover:not([disabled]),.menu button:focus-visible{background:var(--ui-hover);outline:none}
.menu button[disabled]{opacity:.4;cursor:default}
.menu button.danger{color:#B3261E}
.menu .head{padding:7px 10px 4px;font:500 11.5px/1 var(--ui-font);color:var(--ui-faint)}
.menu .sep{height:1px;background:var(--ui-line);margin:5px 4px}
.thumb{position:relative}
.thumb .more{position:absolute;top:4px;right:4px;width:22px;height:18px;border:0;border-radius:4px;background:rgba(255,255,255,.92);box-shadow:0 0 0 1px var(--ui-line);color:var(--ui-ink);font:700 12px/1 var(--ui-font);cursor:pointer;opacity:0;transition:opacity .12s}
.thumb:hover .more,.thumb.on .more,.thumb .more:focus-visible{opacity:1}
.thumb.dragging{opacity:.4}
.thumb.drop-before .mini{box-shadow:-3px 0 0 0 var(--ui-tint),0 0 0 1px var(--ui-line)}
.thumb.drop-after .mini{box-shadow:3px 0 0 0 var(--ui-tint),0 0 0 1px var(--ui-line)}
.strip .add{flex:none;align-self:flex-start;width:63px;height:63px;margin-top:0;border:1px dashed var(--ui-faint);border-radius:4px;background:none;color:var(--ui-muted);font:300 26px/1 var(--ui-font);cursor:pointer}
.strip .add:hover{background:var(--ui-hover);color:var(--ui-ink)}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(20px);opacity:0;pointer-events:none;background:var(--ui-ink);color:#fff;font:500 13px/1 var(--ui-font);padding:11px 14px;border-radius:8px;transition:all .2s;z-index:20}
.toast.show{opacity:1;transform:translateX(-50%)}
.toast.error{background:#B3261E}

/* ---------- One slide ---------- */
.slide{position:relative;width:100%;aspect-ratio:16/9;container-type:inline-size;overflow:hidden;background:var(--bg);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.08),0 12px 40px -12px rgba(0,0,0,.25);--fit:1}
.slide .in{position:absolute;inset:6.5cqw 7cqw 7.5cqw;display:flex;flex-direction:column;justify-content:safe center;min-height:0}
.slide .foot{position:absolute;left:7cqw;right:7cqw;bottom:3cqw;display:flex;justify-content:space-between;font:500 1cqw/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.slide p{margin:0 0 .7em}
.slide p:last-child{margin-bottom:0}
.slide a{color:inherit;text-decoration-color:var(--accent);text-underline-offset:.15em}
.slide code{font-family:var(--mono);font-size:.88em;background:var(--line);padding:.05em .3em;border-radius:.2em}
.slide strong{font-weight:700}
.kicker{display:inline-block;align-self:flex-start;font:600 calc(1.25cqw*var(--fit))/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--accent);margin-bottom:2.2cqw}
.title{font-family:var(--display);font-weight:var(--title-weight);letter-spacing:var(--title-tracking);line-height:1.02;margin:0;font-size:calc(4.6cqw*var(--fit));text-wrap:balance}
.sub{font-size:calc(2cqw*var(--fit));line-height:1.35;color:var(--muted);margin-top:2cqw;max-width:62cqw;text-wrap:pretty}
.body{font-size:calc(1.9cqw*var(--fit));line-height:1.45;text-wrap:pretty}

/* title */
.slide[data-layout=title] .in{justify-content:safe flex-end}
.slide[data-layout=title] .title{font-size:calc(8cqw*var(--fit));max-width:78cqw;line-height:.95}
.slide[data-layout=title] .sub{font-size:calc(2.3cqw*var(--fit))}
.slide[data-layout=title] .by{margin-top:3.2cqw;font:500 calc(1.3cqw*var(--fit))/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}

/* section */
.slide[data-layout=section]{background:var(--accent);color:var(--accent-ink)}
.slide[data-layout=section] .kicker{color:inherit;opacity:.75}
.slide[data-layout=section] .title{font-size:calc(7cqw*var(--fit));max-width:80cqw}
.slide[data-layout=section] .sub{color:inherit;opacity:.8}
.slide[data-layout=section] .foot{color:inherit;opacity:.6}

/* bullets */
.slide[data-layout=bullets] .in{justify-content:flex-start}
.slide[data-layout=bullets] .title{margin-bottom:4cqw;max-width:80cqw}
.list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:calc(1.6cqw*var(--fit));font-size:calc(2.2cqw*var(--fit));line-height:1.35;max-width:80cqw}
.list li{position:relative;padding-left:3cqw;text-wrap:pretty}
.list li::before{content:"";position:absolute;left:0;top:.42em;width:.62em;height:.62em;background:var(--accent)}

/* columns */
.slide[data-layout=columns] .in{justify-content:flex-start}
.slide[data-layout=columns] .title{margin-bottom:4.5cqw;max-width:80cqw}
.cols{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:3.5cqw}
.col{border-top:.35cqw solid var(--accent);padding-top:2cqw}
.col h3{margin:0 0 1.2cqw;font-family:var(--display);font-weight:var(--title-weight);letter-spacing:-.01em;font-size:calc(2.1cqw*var(--fit));line-height:1.1}
.col .body{font-size:calc(1.6cqw*var(--fit));color:var(--muted)}

/* quote */
.slide[data-layout=quote] blockquote{margin:0;position:relative;font-family:var(--display);font-weight:var(--title-weight);letter-spacing:-.02em;font-size:calc(4.2cqw*var(--fit));line-height:1.12;max-width:80cqw;text-wrap:balance}
.slide[data-layout=quote] blockquote::before{content:"“";position:absolute;left:-.05em;top:-.62em;font-size:2.6em;line-height:1;color:var(--accent)}
.slide[data-layout=quote] .who{margin-top:3.2cqw;font:500 calc(1.4cqw*var(--fit))/1.3 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}

/* stat */
.slide[data-layout=stat] .value{font-family:var(--display);font-weight:800;letter-spacing:-.05em;line-height:.85;font-size:calc(19cqw*var(--fit));color:var(--accent)}
.slide[data-layout=stat] .label{margin-top:2.5cqw;font-size:calc(2.6cqw*var(--fit));line-height:1.25;max-width:60cqw;text-wrap:balance}
.slide[data-layout=stat] .sub{font-size:calc(1.7cqw*var(--fit))}

/* image, full bleed */
.slide[data-layout=image] .bleed{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.slide[data-layout=image] .scrim{position:absolute;inset:auto 0 0 0;height:55%;background:linear-gradient(to top,rgba(0,0,0,.72),rgba(0,0,0,0))}
.slide[data-layout=image] .in{justify-content:safe flex-end;color:#fff}
.slide[data-layout=image] .title{font-size:calc(5cqw*var(--fit));max-width:70cqw}
.slide[data-layout=image] .sub{color:rgba(255,255,255,.85)}
.slide[data-layout=image] .kicker{color:#fff;opacity:.85}
.slide[data-layout=image] .foot{color:rgba(255,255,255,.7)}
.slide[data-layout=image].plain .scrim{display:none}

/* image + text */
.slide[data-layout=image_text] .split{position:absolute;inset:0;display:grid;grid-template-columns:1fr 1fr}
.slide[data-layout=image_text] .split.left{direction:rtl}
.slide[data-layout=image_text] .split>*{direction:ltr}
.slide[data-layout=image_text] .pic{position:relative;overflow:hidden;background:var(--line)}
.slide[data-layout=image_text] .pic img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.slide[data-layout=image_text] .txt{display:flex;flex-direction:column;justify-content:safe center;padding:6.5cqw 5.5cqw 7.5cqw 7cqw;min-height:0}
.slide[data-layout=image_text] .title{font-size:calc(3.8cqw*var(--fit));margin-bottom:2.4cqw}
.slide[data-layout=image_text] .body{font-size:calc(1.7cqw*var(--fit));color:var(--muted)}
.slide[data-layout=image_text] .foot{left:auto;right:3cqw}
.slide[data-layout=image_text] .foot span:first-child{display:none}
.caption{margin-top:1.6cqw;font:500 calc(1.1cqw*var(--fit))/1.3 var(--mono);color:var(--muted)}

/* free html */
.slide[data-layout=html] .free{position:absolute;inset:0;font-size:1.6cqw}

/* Dada theme: collage shapes on title slides */
html[data-theme=dada] .slide[data-layout=title]::before{content:"";position:absolute;width:34cqw;height:34cqw;border-radius:50%;background:var(--accent);right:-7cqw;top:-9cqw}
html[data-theme=dada] .slide[data-layout=title]::after{content:"";position:absolute;width:22cqw;height:3.2cqw;background:var(--ink);right:22cqw;top:7cqw;transform:rotate(-8deg)}
html[data-theme=dada] .slide[data-layout=section]::after{content:"";position:absolute;width:20cqw;height:20cqw;border:.6cqw solid var(--accent-ink);border-radius:50%;right:-5cqw;top:-7cqw;opacity:.9}
html[data-theme=nuit] .slide[data-layout=title]::before{content:"";position:absolute;right:7cqw;top:6.5cqw;width:6cqw;height:6cqw;background:var(--accent);border-radius:50%}
html[data-theme=papier] .slide[data-layout=title] .title{font-style:italic}
/* Clear theme: calm. No colour fields, small blue touches, round bullets, no mono labels. */
html[data-theme=clair] .slide[data-layout=section]{background:#F7F7F5;color:var(--ink)}
html[data-theme=clair] .slide[data-layout=section] .kicker{color:var(--accent);opacity:1}
html[data-theme=clair] .slide[data-layout=section] .sub{color:var(--muted);opacity:1}
html[data-theme=clair] .slide[data-layout=section] .foot{color:var(--muted);opacity:1}
html[data-theme=clair] .kicker{font:600 calc(1.3cqw*var(--fit))/1 var(--text);letter-spacing:0;text-transform:none}
html[data-theme=clair] .slide .foot,html[data-theme=clair] .slide[data-layout=title] .by,html[data-theme=clair] .slide[data-layout=quote] .who,html[data-theme=clair] .slide .caption{font-family:var(--text);letter-spacing:0;text-transform:none}
html[data-theme=clair] .list li::before{width:.36em;height:.36em;top:.56em;left:.6cqw;border-radius:50%;background:var(--ink)}
html[data-theme=clair] .col{border-top:1px solid var(--line)}
html[data-theme=clair] .slide[data-layout=stat] .value{font-weight:700;letter-spacing:-.04em}
html[data-theme=clair] .slide[data-layout=quote] blockquote{font-weight:600}
html[data-theme=clair] .slide[data-layout=quote] blockquote::before{color:var(--muted)}

/* ---------- Presenting: the same viewer, full screen, chrome hidden ---------- */
html.presenting body{background:#000}
html.presenting .app{grid-template-rows:0 minmax(0,1fr) 0 0}
html.presenting .top,html.presenting .notesbar,html.presenting .strip,html.presenting .nav{display:none}
html.presenting .frame{padding:0}
html.presenting .frame .slide{width:min(100cqw,100cqh*16/9);box-shadow:none;border-radius:0;cursor:pointer}
.progress{display:none}
html.presenting .progress{display:block;position:fixed;left:0;bottom:0;height:3px;background:var(--accent);transition:width .25s ease;z-index:5}
.hud{display:none}
html.presenting .hud{display:flex;position:fixed;right:18px;bottom:14px;gap:6px;z-index:6;opacity:0;transition:opacity .3s;font:500 13px/1 var(--ui-font);color:#fff}
html.presenting .hud.show{opacity:1}
.hud button{appearance:none;border:0;background:rgba(255,255,255,.14);color:#fff;font:inherit;padding:9px 12px;border-radius:8px;cursor:pointer;backdrop-filter:blur(8px)}
.hud .count{padding:9px 6px;opacity:.8}
.speaker{display:none}
html.presenting.show-notes .speaker{display:block;position:fixed;left:50%;bottom:24px;transform:translateX(-50%);width:min(860px,90vw);max-height:34vh;overflow:auto;background:rgba(20,20,22,.92);color:#f3f0e8;border-radius:14px;padding:18px 22px;font:400 17px/1.5 var(--ui-font);z-index:7;backdrop-filter:blur(10px)}
.speaker .h{font:500 13px/1 var(--ui-font);opacity:.6;margin-bottom:10px}
.speaker p{margin:0 0 .6em}

/* ---------- Small screens ---------- */
@media (max-width:700px){
  .frame{padding:0 12px}
  .frame .slide{width:min(100cqw - 24px,(100cqh - 24px)*16/9)}
  .nav{display:none}
  .top .btn span{display:none}
  .thumb .mini{width:84px}
}

/* ---------- Print / PDF: one slide per page ---------- */
@page{size:1600px 900px;margin:0}
@media print{
  html,body{background:#fff;height:auto;overflow:visible}
  .app{display:block;height:auto}
  .top,.notesbar,.strip,.nav,.hud,.progress,.speaker,.toast{display:none!important}
  .stage,.track{position:static;display:block;overflow:visible}
  .frame{display:block;height:auto;padding:0;container-type:normal;break-after:page;page-break-after:always}
  .frame .slide{width:1600px;box-shadow:none;border-radius:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
}
`;
