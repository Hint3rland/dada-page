/** Plain server-rendered pages, in the shared Dada look (design/tokens.css). French first; strings sit in one place. */
import { AsyncLocalStorage } from "node:async_hooks";
import { lang, live, tr, trScript } from "./lang/index.ts";

/**
 * Per request: is this page shown inside the app (a frame, or ?embed=1)? Then it draws no header of its own,
 * even after a form's redirect that forgot ?embed=1. Set by a middleware in app.ts.
 */
export const pageScope = new AsyncLocalStorage<{ embed: boolean }>();

export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Product name shown on every page and e-mail. */
export const PRODUCT = process.env.DADA_PRODUCT_NAME?.trim() || "Dada Page";

// The subset of design/tokens.css these pages use. Keep in step with that file.
export const TOKENS = `
:root{color-scheme:light dark;
--d-bg:light-dark(#ffffff,#191919);--d-bg-side:light-dark(#f7f7f5,#202020);--d-bg-soft:light-dark(#f1f1ef,#262626);
--d-hover:light-dark(rgba(55,53,47,.06),rgba(255,255,255,.055));
--d-ink:light-dark(#1f1e1c,#ecebe8);--d-ink-2:light-dark(#73726e,#9b9b98);--d-ink-3:light-dark(#a6a5a1,#6f6f6c);
--d-line:light-dark(#ebeae6,#2f2f2f);--d-line-strong:light-dark(#dcdbd7,#3d3d3d);
--d-accent:#d9634c;--d-accent-soft:light-dark(#fbece8,#3a2420);
--d-primary:light-dark(#1f1e1c,#ecebe8);--d-on-primary:light-dark(#ffffff,#191919);
--d-font:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI",Helvetica,Arial,sans-serif;
--d-display:"Instrument Serif","Iowan Old Style",ui-serif,Georgia,serif;--d-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
--d-radius-sm:4px;--d-radius:6px;--d-radius-lg:10px;
--d-chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4l2.5 2.5L7.5 4'/%3E%3C/svg%3E");
--d-shadow-menu:0 0 0 1px light-dark(rgba(15,15,15,.05),rgba(255,255,255,.07)),0 3px 6px light-dark(rgba(15,15,15,.08),rgba(0,0,0,.3)),0 9px 24px light-dark(rgba(15,15,15,.14),rgba(0,0,0,.4))}`;

const STYLE = `${TOKENS}
*{box-sizing:border-box;min-width:0}
html,body{height:100%}
body{margin:0;background:var(--d-bg);color:var(--d-ink);font:15px/1.55 var(--d-font);-webkit-font-smoothing:antialiased}
a{color:inherit}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
:focus-visible{outline:2px solid var(--d-accent);outline-offset:2px}
.wrap{min-height:100vh;display:grid;grid-template-rows:auto 1fr}
.top{display:flex;align-items:center;gap:8px;padding:14px 20px;font-weight:600;font-size:14.5px}
.top .brand{display:flex;align-items:center;gap:8px;text-decoration:none}
.logo{display:block;flex:none;width:22px;height:22px}
.top nav{margin-left:auto;display:flex;gap:4px;flex-wrap:wrap}
.top nav a{color:var(--d-ink-2);font-weight:400;font-size:14px;text-decoration:none;padding:4px 8px;border-radius:var(--d-radius-sm)}
.top nav a:hover{background:var(--d-hover);color:var(--d-ink)}
h1{font:400 38px/1.1 var(--d-display);letter-spacing:0;margin:0 0 6px;text-wrap:balance}
h2{font:400 25px/1.2 var(--d-display);margin:36px 0 12px}
.lead{color:var(--d-ink-2);margin:0 0 20px}
.lead b{color:var(--d-ink);font-weight:500}
label{display:block;font-size:13px;color:var(--d-ink-2);margin:12px 0 6px}
.in,input[type=email],input[type=text],select{height:42px;border-radius:var(--d-radius);border:0;box-shadow:inset 0 0 0 1px var(--d-line-strong);padding:0 12px;background:var(--d-bg);width:100%;font-size:16px}
.in:focus,input:focus{outline:0;box-shadow:inset 0 0 0 2px var(--d-ink)}
/* Every list draws its own arrow: the browser's sits against the right edge once the border is gone.
   A rule that restyles a list sets background-color, not background, and keeps 24px free on the right. */
select,select.in{appearance:none;-webkit-appearance:none;padding-right:28px;background:var(--d-bg) var(--d-chevron) no-repeat right 10px center;text-overflow:ellipsis;cursor:pointer}
/* A list keeps the focus once a choice is made, so its ring stays thin and grey. */
select:focus,select.in:focus{outline:0;box-shadow:inset 0 0 0 1px var(--d-ink-2)}
.btn,button.btn{display:flex;align-items:center;justify-content:center;gap:10px;height:42px;padding:0 16px;border-radius:var(--d-radius);border:0;background:var(--d-bg);box-shadow:inset 0 0 0 1px var(--d-line-strong);font-weight:500;width:100%;text-decoration:none;color:var(--d-ink)}
.btn:hover{background:var(--d-hover)}
.btn.primary{background:var(--d-primary);color:var(--d-on-primary);box-shadow:none}
.btn.primary:hover{opacity:.9}
.btn.quiet{box-shadow:none;color:var(--d-ink-2);height:36px}
.btn.inline{display:inline-flex;width:auto}
button.ghost{background:none;border:0;color:var(--d-ink-2);padding:4px 8px;border-radius:var(--d-radius-sm)}
button.ghost:hover{background:var(--d-hover);color:var(--d-accent)}
.error{background:var(--d-accent-soft);color:light-dark(#a3261c,#ff9b90);border-radius:var(--d-radius);padding:10px 12px;margin:0 0 4px;font-size:14px}
.note{background:var(--d-bg-side);border-radius:var(--d-radius-lg);padding:12px 14px;margin:16px 0;font-size:14px}
.small{font-size:13px;color:var(--d-ink-2);text-align:center;margin:0}
.small a,.link{color:var(--d-ink);text-decoration:underline;text-decoration-color:var(--d-line-strong);text-underline-offset:3px;background:none;border:0;padding:0;font-size:inherit}
.legal{font-size:12px;color:var(--d-ink-3);text-align:center;margin:8px 0 0}
/* sign-in pages: one centred column */
.mid{display:grid;place-items:center;padding:24px 20px 64px}
.box{width:min(360px,100%);display:flex;flex-direction:column;gap:12px}
.box form{display:flex;flex-direction:column;gap:12px;margin:0}
.box label{margin:0 0 -6px}
.box .center{text-align:center}
.or{display:flex;align-items:center;gap:10px;color:var(--d-ink-3);font-size:13px;margin:4px 0}
.or:before,.or:after{content:"";flex:1;height:1px;background:var(--d-line)}
.code{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.code input{width:100%;height:52px;text-align:center;font:500 22px var(--d-font);border:0;border-radius:var(--d-radius);box-shadow:inset 0 0 0 1px var(--d-line-strong);background:var(--d-bg);padding:0}
.ok{width:44px;height:44px;border-radius:50%;background:var(--d-bg-soft);display:grid;place-items:center;margin-bottom:4px}
.row{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--d-line)}
.row div{flex:1;line-height:1.35}.row small{display:block;color:var(--d-ink-2);font-size:13px}
.sw{appearance:none;width:36px;height:22px;border-radius:99px;background:var(--d-line-strong);position:relative;flex:none;margin:0;cursor:pointer}
.sw:after{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .12s}
.sw:checked{background:var(--d-ink)}.sw:checked:after{left:17px;background:var(--d-bg)}
.who{display:flex;align-items:center;gap:12px;margin-bottom:8px}
.av{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:600;background:#2e6fd8;flex:none}
.apps{display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:8px}
.apps .ic{width:52px;height:52px;border-radius:14px;display:grid;place-items:center;box-shadow:0 0 0 1px var(--d-line);background:var(--d-bg)}
.apps .dots{color:var(--d-ink-3);letter-spacing:3px}
fieldset.pick{border:0;padding:0;margin:0 0 4px;display:flex;flex-direction:column;gap:6px}
fieldset.pick legend{font-weight:600;font-size:14px;margin-bottom:8px;padding:0}
fieldset.pick label{display:flex;align-items:center;gap:10px;margin:0;padding:8px 10px;border-radius:8px;box-shadow:0 0 0 1px var(--d-line);cursor:pointer;font-weight:400}
fieldset.pick label:has(input:checked){box-shadow:0 0 0 1.5px var(--d-ink)}
fieldset.pick input{margin:0;accent-color:var(--d-ink)}
fieldset.pick b{color:var(--d-ink);font-weight:500}
fieldset.pick small{display:block;color:var(--d-ink-2);font-size:12.5px}
fieldset.pick:has(input[value=new]:not(:checked))~#agent_name,fieldset.pick:has(input[value=new]:not(:checked))~label[for=agent_name]{display:none}
fieldset.pick .av-new{width:24px;height:24px;border-radius:28%;display:grid;place-items:center;box-shadow:inset 0 0 0 1px var(--d-line-strong);color:var(--d-ink-2);flex:none}
.perm{list-style:none;padding:0;margin:0 0 8px;display:flex;flex-direction:column;gap:10px}
.perm li{display:flex;gap:10px;align-items:flex-start;font-size:14.5px}
.perm svg{color:var(--d-ink-2);margin-top:2px;flex:none}
/* app pages: a centred reading column */
main.col{width:min(760px,100%);margin:0 auto;padding:40px 24px 80px}
.actions{display:flex;gap:12px;align-items:center;margin-top:20px}
.inline-form{display:flex;gap:12px;align-items:end;flex-wrap:wrap}
.inline-form>div{flex:1 1 200px}.inline-form>.shrink{flex:0 0 auto}
.copy{display:flex;gap:8px;margin-top:8px}
.copy input{font:13px var(--d-mono)}
.copy .btn{width:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
td,th{text-align:left;padding:10px 6px;border-bottom:1px solid var(--d-line)}
th{font-size:12px;color:var(--d-ink-2);font-weight:500}
.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:99px;background:var(--d-bg-soft);color:var(--d-ink-2)}
.tag.red{background:var(--d-accent-soft);color:var(--d-accent)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.card{display:block;border-radius:var(--d-radius-lg);padding:14px 16px;text-decoration:none;box-shadow:0 0 0 1px var(--d-line)}
.card:hover{background:var(--d-hover)}
.card b{display:block;font-weight:500;margin-bottom:2px}
.card span{color:var(--d-ink-2);font-size:14px}
td small{display:block;color:var(--d-ink-2);font-size:13px}
code{font:13px var(--d-mono);background:var(--d-bg-soft);padding:1px 5px;border-radius:4px}
main.col.wide{width:min(1180px,100%)}
main.col.embed{padding-top:24px}
main.col.full.embed{padding:14px 20px 24px}
.pbar{display:flex;align-items:center;gap:14px;height:32px;margin:0 0 12px;color:var(--d-ink-2);font-size:14px}
.tabs.ptabs{margin:0 0 18px}
td .who-cell{display:inline-flex;align-items:center;gap:8px}
p.hint{font-size:13px;color:var(--d-ink-2);margin:8px 0 0}

main.col.full{width:100%;max-width:none;padding-left:28px;padding-right:28px}
.board{display:grid;grid-template-columns:repeat(4,minmax(220px,1fr));gap:12px;align-items:start;overflow-x:auto;padding-bottom:6px}
.lane{background:var(--d-bg-side);border-radius:12px;padding:8px;min-height:96px}
.lane h3{font:500 13px/1 var(--d-font);color:var(--d-ink-2);margin:6px 6px 10px;display:flex;align-items:center;gap:8px}
.lane h3 .n{margin-left:auto;color:var(--d-ink-3);font-weight:400}
.lane h3 i{width:8px;height:8px;border-radius:50%;background:var(--c,#a6a5a1);flex:none}
.tcard{display:block;background:var(--d-bg);border-radius:8px;padding:10px 12px;margin-bottom:6px;box-shadow:0 0 0 1px var(--d-line),0 1px 2px rgba(15,15,15,.04);text-decoration:none;color:inherit}
.tcard:hover{box-shadow:0 0 0 1px var(--d-line-strong),0 2px 6px rgba(15,15,15,.06)}
.tcard b{display:block;font-weight:500;font-size:14px;line-height:1.35}
.tcard .meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--d-ink-2);margin-top:8px}
.tcard .meta:empty{display:none}
.tcard .meta .end{margin-left:auto;display:inline-flex;align-items:center;gap:4px}
details.addtask>summary{list-style:none;cursor:pointer;padding:8px 10px;border-radius:8px;font-size:13px;color:var(--d-ink-2)}
details.addtask>summary::-webkit-details-marker{display:none}
details.addtask>summary:hover{background:var(--d-hover);color:var(--d-ink)}
details.addtask[open]>summary{display:none}
.addform{background:var(--d-bg);border-radius:8px;padding:10px;box-shadow:0 0 0 1px var(--d-line-strong);display:flex;flex-direction:column;gap:8px}
.addform input[type=text]{border:0;padding:2px 0;font-size:14px;background:transparent;box-shadow:none;outline:none}
.addform .row2{display:grid;grid-template-columns:1fr;gap:6px}
.addform select{font-size:12px;padding:4px 24px 4px 6px;height:28px;width:100%;min-width:0;border-radius:6px;margin:0}
.addform .btn{justify-self:end;margin:0}
.props{display:grid;grid-template-columns:140px 1fr;gap:2px 12px;margin:18px 0 22px;font-size:14px;align-items:center}
.props dt{color:var(--d-ink-2);padding:7px 0}
.props dd{margin:0;padding:4px 0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.props form{display:inline-flex;gap:6px;align-items:center;margin:0}
.props select{font-size:13px;padding:5px 26px 5px 8px;height:auto;width:auto;border-radius:6px}
.seg.st a,.seg.st button,.seg.st span{display:block;border:0;background:none;font:inherit;font-size:13px;line-height:20px;margin:0;cursor:pointer;padding:4px 10px;border-radius:6px;color:var(--d-ink-2);box-sizing:border-box;height:28px}
.seg.st .on{background:var(--d-bg);color:var(--d-ink);box-shadow:0 0 0 1px var(--d-line),0 1px 2px rgba(0,0,0,.06)}
.seg.st form{display:block;margin:0}
.seg.st{align-items:center}
/* viewer: big preview + side panel (versions history, proposal) */
main.vw{display:grid;grid-template-columns:minmax(0,1fr) 340px;height:calc(100vh - 61px);margin:0;padding:0;max-width:none;width:100%}
main.vw.embed{height:100vh}
.vw-stage{display:flex;flex-direction:column;min-width:0;background:var(--d-bg-side)}
.vw-bar{display:flex;align-items:center;gap:10px;padding:10px 16px;min-height:52px;border-bottom:1px solid var(--d-line);background:var(--d-bg)}
.vw-bar .ttl{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vw-bar .meta{color:var(--d-ink-2);font-size:13px;white-space:nowrap}
.vw-bar .sp{flex:1}
.seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--d-bg-soft);gap:2px}
.seg a{padding:4px 10px;border-radius:6px;font-size:13px;color:var(--d-ink-2);text-decoration:none;white-space:nowrap}
.seg a.on{background:var(--d-bg);color:var(--d-ink);box-shadow:0 0 0 1px var(--d-line),0 1px 2px rgba(0,0,0,.06)}
.vw-canvas{flex:1;min-height:0;display:flex;gap:16px;padding:20px;overflow:auto}
.vw-canvas .pane{flex:1;display:flex;flex-direction:column;min-width:0;gap:6px}
.vw-canvas .pane>span{font-size:12px;color:var(--d-ink-2);letter-spacing:.02em}
.paper{flex:1;min-height:420px;background:#fff;border-radius:10px;box-shadow:0 0 0 1px var(--d-line),0 2px 10px rgba(0,0,0,.06);overflow:hidden}
.paper iframe{width:100%;height:100%;border:0;display:block;background:#fff}
.paper.text{overflow:auto;background:var(--d-bg)}
.paper .doc{max-width:680px;margin:0 auto;padding:40px 36px;font:16px/1.65 var(--d-serif)}
.paper .doc p{margin:0 0 12px}.paper .doc h3{font:400 21px/1.3 var(--d-display);margin:18px 0 8px}
.vw-side{border-left:1px solid var(--d-line);background:var(--d-bg);overflow:auto;display:flex;flex-direction:column}
.vw-sec{padding:16px 18px;border-bottom:1px solid var(--d-line)}
.vw-sec:last-child{border-bottom:0}
.vw-sec h2{font:600 12px/1 var(--d-font);text-transform:uppercase;letter-spacing:.06em;color:var(--d-ink-3);margin:0 0 10px}
.vw-sec .big{font-size:16px;line-height:1.4;margin:6px 0 0}
.vw-muted{color:var(--d-ink-2);font-size:13px;margin:6px 0 0}
.av{--c:#6b7280;display:inline-grid;place-items:center;border-radius:50%;background:var(--c);color:#fff;font-weight:600;line-height:1;flex:none;box-shadow:0 0 0 2px var(--d-bg)}
.av.agent{border-radius:28%;background:var(--d-bg);color:var(--c);box-shadow:inset 0 0 0 1.5px var(--c),0 0 0 2px var(--d-bg)}
img.av.face{display:inline-block;background:none;border-radius:28%;object-fit:cover;box-shadow:0 0 0 2px var(--d-bg)}
.who-pill img.dot.face{border-radius:28%;background:none;box-shadow:none;padding:0}
.stack{display:flex;align-items:center}.stack .av+.av{margin-left:-6px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px 3px 4px;border-radius:999px;font-size:13px;color:var(--d-ink-2);text-decoration:none;box-shadow:inset 0 0 0 1px var(--d-line)}
.chip.all{padding-left:10px}
.chip.on{background:var(--d-ink);color:var(--d-bg);box-shadow:none}
.chip .av{box-shadow:none}
.day{font-size:12px;color:var(--d-ink-3);margin:14px 0 4px;padding:0 6px}
.day:first-child{margin-top:0}
.row{display:flex;gap:10px;align-items:flex-start;padding:8px 6px;border-radius:8px;text-decoration:none;color:inherit;position:relative}
.row:hover{background:var(--d-hover)}
.row.sel{background:var(--d-bg-soft)}
.row .bd{min-width:0;flex:1}
.row .l1{display:flex;align-items:center;gap:6px;font-size:14px}
.row .l2{font-size:13px;color:var(--d-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row .l2 b{font-weight:500;color:var(--d-ink)}
.row .l3{display:block;font-size:13px;color:var(--d-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row .for{color:var(--d-ink-2)}
.row .tm{margin-left:auto;font-size:12px;color:var(--d-ink-3);white-space:nowrap}
.now{font-size:11px;font-weight:600;padding:1px 6px;border-radius:999px;background:light-dark(#e6f4ea,#1f3326);color:light-dark(#1e7b34,#7fd394)}
.pend{display:block;padding:10px 12px;border-radius:10px;background:var(--d-accent-soft);text-decoration:none;color:inherit;margin-bottom:8px}
.pend:hover{filter:brightness(.98)}
.pend .l1{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--d-ink-2)}
.pend .l1 b{color:var(--d-ink);font-weight:500}
.pend .s{margin-top:4px;font-size:14px}
.pend .st{margin-left:auto;font-size:12px;color:var(--d-accent);font-weight:500}
details.sess>summary{list-style:none;cursor:pointer}
details.sess>summary::-webkit-details-marker{display:none}
details.sess>summary .more{font-size:12px;color:var(--d-ink-2);padding:1px 7px;border-radius:999px;background:var(--d-bg-soft)}
details.sess[open]>summary .more{background:var(--d-ink);color:var(--d-bg)}
details.sess .inner{margin-left:18px;padding-left:12px;border-left:2px solid var(--d-line)}
.status{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px;background:var(--d-bg-soft);color:var(--d-ink-2)}
.status.open{background:var(--d-accent-soft);color:var(--d-accent)}
.status.good{background:light-dark(#e6f4ea,#1f3326);color:light-dark(#1e7b34,#7fd394)}
.byline{display:flex;align-items:center;gap:10px;margin-top:12px;font-size:14px}
.byline .for{color:var(--d-ink-2)}
.byline small{display:block;color:var(--d-ink-2);font-size:12px}
.acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}
.acts form{margin:0}.acts .btn{width:100%;justify-content:center}
.warn{margin-top:12px;font-size:13px;padding:8px 10px;border-radius:8px;background:light-dark(#fff4d6,#3a3220);color:light-dark(#7a5600,#f2c45a)}
.chg{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:1.45}
.chg li{padding:5px 8px;border-radius:6px}
.chg li.del{background:light-dark(#f3f2ef,rgba(255,255,255,.05));color:light-dark(#8b8984,#8a8883);text-decoration:line-through}
.chg li.add{background:light-dark(#e9f0fd,rgba(96,140,255,.17));box-shadow:inset 2px 0 0 light-dark(#2f62c9,#8fb1ff)}
.ppl{display:flex;flex-direction:column;gap:8px}
.ppl div{display:flex;align-items:center;gap:8px;font-size:14px}
.ppl small{color:var(--d-ink-2);margin-left:auto;font-size:12px}
.evs{list-style:none;margin:0;padding:0;font-size:13px;color:var(--d-ink-2);display:flex;flex-direction:column;gap:6px}
.evs b{color:var(--d-ink);font-weight:500}
.vw-links{display:flex;flex-direction:column;gap:6px;font-size:14px}
/* proposal review: changes marked in the work (added = blue underline, removed = grey strike), one per line in the panel */
.rv{--rv-add:light-dark(#2f62c9,#8fb1ff);--rv-add-bg:light-dark(#e9f0fd,rgba(96,140,255,.17));--rv-add-line:light-dark(#8fb0ee,#4f72c4);--rv-del:light-dark(#8b8984,#8a8883);--rv-del-bg:light-dark(#f3f2ef,rgba(255,255,255,.05))}
.rv-side{--rv-add:light-dark(#2f62c9,#8fb1ff);--rv-add-bg:light-dark(#e9f0fd,rgba(96,140,255,.17));--rv-del:light-dark(#8b8984,#8a8883);--rv-del-bg:light-dark(#f3f2ef,rgba(255,255,255,.05))}
.rv ins,.rv-side ins,.chg ins{text-decoration:none;background:var(--rv-add-bg);box-shadow:inset 0 -1.5px 0 var(--rv-add);border-radius:2px;padding:0 1px;color:inherit}
.rv del,.rv-side del,.chg del{color:var(--rv-del);text-decoration:line-through;text-decoration-color:var(--rv-del);background:var(--rv-del-bg);border-radius:2px;padding:0 1px}
.rv-bar{gap:8px;flex-wrap:nowrap}
.rv-bar>*{flex:none}.rv-bar .btn{width:auto}.rv-bar .ttl{flex:0 1 auto;min-width:60px}.rv-bar .rv-by{flex:0 100 auto;min-width:60px}.rv-bar .ttl{min-width:90px}.rv-bar .sp{flex:1}
.rv-hc label.ok,.rv-tri label.ok{width:auto;margin:0}.rv-hc label.ok{height:26px;border-radius:6px;background:none}.rv-tri label.ok{height:20px;border-radius:5px;background:none}
.rv-bar .ttl{min-width:0}
.rv-kind{font-size:12px;color:var(--d-ink-2);background:var(--d-bg-soft);border-radius:5px;padding:1px 7px;white-space:nowrap}
.rv-by{display:flex;align-items:center;gap:7px;color:var(--d-ink-2);font-size:13px;white-space:nowrap;min-width:0}
.rv-by>span{overflow:hidden;text-overflow:ellipsis}
.rv-by .av{box-shadow:none}
.rv-nav{display:flex;align-items:center;gap:2px;font-size:13px;color:var(--d-ink-2);white-space:nowrap}
.rv-nav b{color:var(--d-ink);font-weight:500;padding:0 3px}
.rv .ib{width:28px;height:28px;border-radius:6px;display:grid;place-items:center;color:var(--d-ink-2);text-decoration:none}
.rv .ib:hover{background:var(--d-hover)}
.rv svg,.rv-side svg{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.rv-bar .btn{height:30px;padding:0 12px;font-size:13px;white-space:nowrap;gap:6px}
.rv-bar .btn.primary svg{width:15px;height:15px}
.rv-canvas{position:relative;padding:20px 22px}
.rv-pane{overflow:visible}
.rv-doc,.rv-deck{max-width:720px;width:100%;margin:0 auto;background:var(--d-bg);border-radius:10px;box-shadow:0 0 0 1px var(--d-line);padding:30px 56px 34px 64px;font:16px/1.65 var(--d-serif);color:var(--d-ink)}
.rv-deck{max-width:780px;font:15px/1.5 var(--d-font);padding:24px 32px 28px 8px}
.rv-doc p,.rv-doc blockquote{margin:0 0 10px}
.rv-doc .rv-li{padding-left:18px;position:relative;margin-bottom:4px}
.rv-doc .rv-li:before{content:"";position:absolute;left:4px;top:.72em;width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.55}
.rv-doc .rv-meta{font:13px/1.5 var(--d-font);color:var(--d-ink-2)}
.rv-doc blockquote{border-left:3px solid var(--d-line);padding-left:12px;color:var(--d-ink-2)}
.rv-doc .rv-h{font:600 16px/1.3 var(--d-font);margin:20px 0 6px}
.rv-doc .rv-h.h1{font:400 30px/1.15 var(--d-display);margin:4px 0 12px}
.rv-fold{margin:12px 0;color:var(--d-ink-3);font:12.5px/1.4 var(--d-font)}
.rv-fold>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px}
.rv-fold>summary::-webkit-details-marker{display:none}
.rv-fold>summary:before,.rv-fold>summary:after{content:"";flex:1;height:1px;background:var(--d-line)}
.rv-fold>summary:hover{color:var(--d-ink-2)}
.rv-fold[open]>summary{margin-bottom:10px}
.rv-fold[open]{color:var(--d-ink-2);font:inherit}
.rv-ch{position:relative;border-radius:4px;scroll-margin:80px}
.rv-ch+.rv-ch{margin-top:2px}
.rv-pin{position:absolute;left:-40px;top:3px;width:18px;height:18px;border-radius:50%;font:600 10.5px/18px var(--d-font);text-align:center;background:var(--rv-add-bg);color:var(--rv-add);text-decoration:none}
.rv-ch.t-del .rv-pin{background:var(--rv-del-bg);color:var(--rv-del)}
.rv-ch.cur:before{content:"";position:absolute;left:-14px;top:0;bottom:0;width:2px;border-radius:2px;background:var(--rv-add)}
.rv-ch.cur .rv-pin{background:var(--rv-add);color:var(--d-bg)}
.rv-ch[data-pick="no"],.rv-ch[data-pick="fb"]{opacity:.45}
.rv-hc{display:none}
.picking .rv-hc{align-items:center;position:absolute;right:-8px;top:-34px;z-index:3;display:none;gap:2px;padding:3px;background:var(--d-bg);border:1px solid var(--d-line);border-radius:9px;box-shadow:0 8px 24px rgba(0,0,0,.12);font:500 12.5px var(--d-font)}
.picking .rv-ch:hover .rv-hc,.picking .rv-ch.cur .rv-hc{display:inline-flex}
.rv-hc label{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:6px;color:var(--d-ink-2);cursor:pointer;white-space:nowrap}
.rv-hc label:hover{background:var(--d-hover);color:var(--d-ink)}
.rv-hc svg{width:14px!important;height:14px!important}
.rv-ch[data-pick="ok"] .rv-hc .ok{background:var(--d-ink);color:var(--d-bg)}
.rv-ch[data-pick="fb"] .rv-hc .fb{background:var(--rv-add-bg);color:var(--rv-add)}
.rv-ch[data-pick="no"] .rv-hc .no{background:var(--rv-del-bg);color:var(--d-ink)}
.rv-ticks{position:absolute;right:6px;top:24px;bottom:24px;width:5px;border-radius:3px;background:var(--d-line)}
.rv-ticks a{position:absolute;left:0;right:0;height:4px;margin-top:-2px;border-radius:2px;background:var(--rv-add)}
.rv-ticks a.t-del{background:var(--rv-del)}
.rv-ticks a.cur{left:-2px;right:-2px;height:6px;margin-top:-3px}
.rv-ticks a.off{background:var(--d-ink-3);opacity:.5}
.rv-deckhead{display:flex;gap:10px;align-items:baseline;margin:2px 0 14px;font-size:15px}
.rv-deckhead span{font-size:12.5px;color:var(--d-ink-2)}
.rv-slidewrap{display:flex;gap:10px;align-items:flex-start;margin:8px 0}
.rv-sn{width:52px;flex:none;font-size:12px;color:var(--d-ink-3);padding-top:4px;text-align:right}
.rv-sn em{display:block;font-style:normal;font-size:10.5px;margin-top:2px;color:var(--rv-add)}
.gone .rv-sn em{color:var(--rv-del)}
.rv-slide{flex:1;min-width:0;aspect-ratio:16/9;background:light-dark(#fffdf8,#232220);border-radius:7px;box-shadow:0 0 0 1px var(--d-line);padding:22px 28px;overflow:hidden}
.rv-ch .rv-slide{box-shadow:0 0 0 1.5px var(--rv-add-line)}
.gone .rv-slide{opacity:.7;background:repeating-linear-gradient(-45deg,transparent 0 7px,var(--rv-del-bg) 7px 14px)}
.rv-fold .rv-slide{aspect-ratio:auto;padding:10px 16px;opacity:.7}
.rv-slide .k{font:600 11px var(--d-font);letter-spacing:.07em;text-transform:uppercase;color:var(--d-accent);margin-bottom:4px}
.rv-slide .t{font:400 26px/1.15 var(--d-display);margin-bottom:6px}
.rv-slide .v{font:400 40px/1.1 var(--d-display)}
.rv-slide .s{color:var(--d-ink-2);font-size:14px;margin-bottom:6px}
.rv-slide .q{font:italic 18px/1.4 var(--d-serif);margin-bottom:6px}
.rv-slide .b{font-size:14px;margin-bottom:6px}
.rv-slide ul{margin:6px 0 0;padding-left:18px;font-size:14.5px;line-height:1.55}
.rv-slide .im{margin-top:8px;display:flex;gap:8px;align-items:center;font-size:12px;color:var(--rv-add)}
.rv-slide .im img{max-height:90px;max-width:60%;border-radius:4px;object-fit:cover}
.rv-slide .im.chg img{box-shadow:0 0 0 2px var(--rv-add)}
.rv-notes{margin:4px 0 10px 40px;font-size:12.5px;color:var(--d-ink-2)}
.rv-notes b{font-weight:500;color:var(--d-ink-3);margin-right:4px}
.rv-page{flex:1;min-height:520px}
/* Two pages to compare: each drawn at a desktop width and scaled down to its half (--w and --k set by the script). */
.rv-wide .paper{position:relative}.rv-wide .paper iframe{position:absolute;left:0;top:0;width:var(--w,100%);height:calc(100% / var(--k,1));transform:scale(var(--k,1));transform-origin:0 0}
.rv-media{display:flex;flex-direction:column;gap:14px;margin:0 0 16px}.rv-media h4{margin:0 0 8px;font:600 12px/1.4 var(--d-sans,system-ui);color:var(--d-ink-2)}.rv-media h4 span{color:var(--d-ink-3,#8b8984);font-weight:500}
.rv-media-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}
.rv-media-it{margin:0;display:flex;flex-direction:column;gap:4px}.rv-media-it img,.rv-media-it video{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:6px;background:var(--d-bg-soft)}
.rv-media-it.add img,.rv-media-it.add video{box-shadow:0 0 0 2px #2f62c9}.rv-media-it.del img,.rv-media-it.del video{opacity:.45;filter:grayscale(1)}
.rv-media-it figcaption{font-size:11px;color:var(--d-ink-3,#8b8984);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rv-media-it.del figcaption{text-decoration:line-through}
.rv-media-none{display:flex;align-items:center;justify-content:center;aspect-ratio:16/10;border-radius:6px;background:var(--d-bg-soft);font-size:12px;color:var(--d-ink-2);padding:8px;text-align:center}
.rv-code{margin:0 0 14px;padding:10px 14px;border-radius:8px;background:var(--d-bg-soft);color:var(--d-ink-2);font-size:13px;line-height:1.5}
.rv-side{font-size:13.5px}
.rv-side .vw-sec{padding:14px 16px}
.rv-side .status{margin-bottom:8px}
.rv-side .rv-h{font:500 12px/1.2 var(--d-font)!important;text-transform:none!important;letter-spacing:0!important;color:var(--d-ink-3);margin:0 0 6px!important}
.rv-sum{margin:0;font-size:13.5px;line-height:1.5}
.rv-stat{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:10px;font-size:12.5px;color:var(--d-ink-2)}
.rv-stat b{color:var(--d-ink);font-weight:500}
.rv-list{padding:6px 8px;border-bottom:1px solid var(--d-line)}
.rv-none{padding:0 16px 14px}
.rv-grp{font-size:12px;color:var(--d-ink-3);padding:10px 8px 4px}
.rv-row{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:3px 9px;align-items:start;padding:7px 8px;border-radius:7px}
.rv-row:hover{background:var(--d-hover)}
.rv-row.cur{background:var(--d-bg-soft)}
.rv-n{width:18px;height:18px;border-radius:50%;font:600 10.5px/18px var(--d-font);text-align:center;background:var(--rv-add-bg);color:var(--rv-add);text-decoration:none;margin-top:1px}
.rv-row.t-del .rv-n{background:var(--rv-del-bg);color:var(--rv-del)}
.rv-t{min-width:0;font-size:13px;line-height:1.4;color:var(--d-ink);text-decoration:none}
.rv-t small{display:block;color:var(--d-ink-3);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rv-only{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;line-height:1.45}
.rv-det{margin-top:2px;font-size:12.5px;color:var(--d-ink-2)}.rv-det>summary{cursor:pointer;color:var(--d-ink-3)}.rv-det[open]>summary{margin-bottom:10px}.rv-det .rv-links{margin-top:10px}
.rv-recap:empty{display:none}
.rv-t small.sn{white-space:normal;color:var(--d-ink-2);font-size:12.5px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;margin-top:1px}
.rv-lines{display:flex;flex-direction:column;gap:3px;margin-top:5px;font-size:12.5px;line-height:1.45;color:var(--d-ink-2)}
.rv-line{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rv-more{color:var(--d-ink-3);font-size:12px}
.rv-row:has(input[value="no"]:checked) .rv-t,.rv-row.is-no .rv-t{color:var(--d-ink-3);text-decoration:line-through;text-decoration-color:var(--d-ink-3)}
.rv-tri{display:inline-flex;align-items:center;border:1px solid var(--d-line);border-radius:7px;padding:1px;gap:1px;background:var(--d-bg);position:relative}
.rv-tri input{position:absolute;opacity:0;pointer-events:none;width:1px;height:1px}
.rv-tri label{height:20px;min-width:22px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;color:var(--d-ink-3);cursor:pointer}
.rv-tri label svg{width:13px;height:13px}
.rv-tri label:hover{background:var(--d-hover);color:var(--d-ink)}
.rv-tri input:focus-visible+label{outline:2px solid var(--rv-add);outline-offset:1px}
.rv-tri input[value="ok"]:checked+label{background:var(--d-ink);color:var(--d-bg)}
.rv-tri input[value="fb"]:checked+label{background:var(--rv-add-bg);color:var(--rv-add)}
.rv-tri input[value="no"]:checked+label{background:var(--rv-del-bg);color:var(--d-ink)}
.rv-was{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:6px;color:var(--d-ink-3)}
.rv-was svg{width:13px;height:13px}
.rv-was.ok{color:var(--d-ink)}.rv-was.fb{color:var(--rv-add)}
.rv-note{grid-column:2/4;display:none;width:100%;font:13px/1.4 var(--d-font);padding:6px 8px;border-radius:7px;border:1px solid var(--d-line);background:var(--d-bg);color:var(--d-ink);resize:vertical}
.rv-row:has(input[value="fb"]:checked) .rv-note{display:block}
.rv-said{grid-column:2/4;display:block;font-style:normal;font-size:12px;color:var(--rv-add);margin:0}
.rv-send p{margin:0 0 8px;font-size:12.5px;color:var(--d-ink-2)}
.rv-send textarea{width:100%;font:13px/1.4 var(--d-font);padding:7px 9px;border-radius:8px;border:1px solid var(--d-line);background:var(--d-bg);color:var(--d-ink);resize:vertical;min-height:36px}
.rv-who{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--d-ink-2)}
.rv-who .av{box-shadow:0 0 0 2px var(--d-bg)}
.rv-avs{display:flex;flex:none}.rv-avs>span{display:flex}.rv-avs>span+span{margin-left:-6px}
.rv-foot .evs{margin-top:10px;font-size:12px}
.rv-links{flex-direction:row!important;flex-wrap:wrap;gap:6px 14px!important;font-size:12.5px!important}
.rv-links details{width:100%}
.rv-links summary{cursor:pointer;color:var(--d-ink-2)}
main.vw:has(>.rv){grid-template-columns:minmax(0,1fr)}
.rv-canvas{flex-direction:column;gap:14px}
.rv-view{display:contents}
.rv-panes{display:flex;gap:16px;flex:none;min-height:0}.rv-panes:has(iframe){flex:1 0 auto}
.rv-panes>.pane{flex:1;min-width:0}
.rv-brief,.rv-end{max-width:720px;width:100%;margin:0 auto;font-size:14px}
.rv-brief{display:flex;flex-direction:column;gap:6px}
.rv-brief .rv-sum{margin:0;color:var(--d-ink-2);line-height:1.5}
.rv-brief p{margin:0}
.rv-end{display:flex;flex-direction:column;gap:12px;padding-bottom:28px}
.rv-zn{display:none;flex-direction:column;gap:4px;font-size:12.5px;color:var(--d-ink-2)}
.rv-zn.on{display:flex}
.rv-zn textarea,.rv-ch .rv-note{width:100%;font:13px/1.4 var(--d-font);padding:7px 9px;border-radius:8px;border:1px solid var(--d-line);background:var(--d-bg);color:var(--d-ink);resize:vertical}
.rv-ch .rv-note{display:none;margin:2px 0 10px;grid-column:auto}
.picking .rv-ch[data-pick="fb"] .rv-note{display:block}
.picking .rv-ch .rv-hc{top:auto;right:16px;bottom:-14px;padding:2px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.12)}
.picking .rv-ch:not([data-pick="ok"]) .rv-hc{display:inline-flex}
.picking .rv-ch .rv-hc label{height:24px;padding:0 8px;margin:0}
.rv-ch[data-pick="no"],.rv-ch[data-pick="fb"]{opacity:1}
.rv-ch[data-pick="no"]>:not(.rv-hc):not(.rv-note),.rv-ch[data-pick="fb"]>:not(.rv-hc):not(.rv-note){opacity:.45}
.rv-ch.cur:before,.rv-pin{display:none}
.rv-doc{padding-left:56px!important;padding-right:56px!important}
/* Before and after, level with each other. Grey on the left: what goes away. Blue on the right: what is new. */
.rv-cmp.rv-doc,.rv-cmp.rv-deck{max-width:1180px;padding:0 0 24px!important}
.rv-cols,.rv-rw{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.rv-cols{position:sticky;top:-20px;z-index:4;background:var(--d-bg);border-bottom:1px solid var(--d-line);border-radius:10px 10px 0 0;font:500 12.5px/1.4 var(--d-font);color:var(--d-ink-2)}
.rv-cols span{padding:10px 32px}.rv-cols span+span,.rv-b{border-left:1px solid var(--d-line)}
.rv-a,.rv-b{padding:5px 32px;min-width:0;overflow-wrap:anywhere}
.rv-cmp .rv-fold{margin:6px 0}.rv-cmp .rv-fold>summary{padding:0 32px}
.rv-cmp del{text-decoration:none;color:inherit;background:light-dark(#e4e2dd,rgba(255,255,255,.15))}
.rv-nil{margin:0 0 10px;font:12.5px/1.6 var(--d-font);color:var(--d-ink-3)}
.rv-cmp .rv-slidewrap{margin:6px 0}.rv-cmp .rv-sn{text-align:left;width:46px}.rv-sl{flex:1;min-width:0}
.rv-a .rv-slide{box-shadow:0 0 0 1px var(--d-line)!important}.rv-cmp .rv-slide{aspect-ratio:auto;padding:16px 20px;opacity:1}.rv-cmp .rv-slide .t{font-size:20px}.rv-cmp .rv-slide .v{font-size:28px}.rv-cmp .rv-notes{margin-left:0}
.rv-about{flex:none;margin:0;padding:9px 16px;border-bottom:1px solid var(--d-line);font-size:13px;color:var(--d-ink-2)}.rv-about>summary{cursor:pointer;width:fit-content}.rv-about[open]>summary{margin-bottom:12px}
.rv-canvas:has(iframe) .rv-panes>.pane>span{padding:8px 16px 2px}.rv-canvas:has(iframe) .rv-end{padding:18px 16px 28px;box-sizing:border-box}
.rv-sw{display:inline-flex;align-items:center;gap:9px;margin:0;font-size:13px;font-weight:400;color:var(--d-ink-2);white-space:nowrap;cursor:pointer}.rv-sw .sw{padding:0;border:0}
.rv-dec{margin:0;padding-left:18px;font-size:13px;color:var(--d-ink-2);display:flex;flex-direction:column;gap:4px}
.rv-det{font-size:12.5px;color:var(--d-ink-2)}.rv-det>summary{cursor:pointer;color:var(--d-ink-3);width:fit-content}.rv-det[open]>summary{margin-bottom:10px}.rv-det .rv-links{margin-top:10px;display:flex;flex-wrap:wrap;gap:6px 14px}
.rv.vw-stage{position:relative;min-height:0;height:100%;overflow:hidden}
main.vw:has(>.rv){grid-template-rows:minmax(0,1fr)}
.rv-back{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:7px;color:var(--d-ink-2);text-decoration:none;font-size:17px}.rv-back:hover{background:var(--d-hover);color:var(--d-ink)}
.rv-bar{flex-wrap:wrap;row-gap:8px;padding-top:12px;padding-bottom:12px}
.rv-bar .rv-by{flex:none;min-width:0}.rv-bar .rv-by>span{overflow:visible;color:var(--d-ink);font-weight:500}
.rv-bar .rv-by .av{flex:none}
.rv-bar .rv-sumtop{flex:1 0 100%;order:9;margin:0;color:var(--d-ink-2);font-size:14px;line-height:1.5;white-space:normal}
.rv-canvas{padding:20px 20px 120px}
.rv-canvas:has(iframe){padding:0;gap:0}
.rv-canvas:has(iframe) .rv-panes>.pane{border-radius:0;box-shadow:none}
.rv-canvas.rv-peek{padding-bottom:20px}.rv-canvas.rv-peek:has(iframe){padding:20px 24px}.rv-peek .paper:has(iframe){border-radius:10px;box-shadow:0 0 0 1px var(--d-line)}
.rv-peek-note{margin:0 0 12px;font-size:13px;color:var(--d-ink-2)}
.rv-warn{max-width:720px;margin:0 auto;width:100%}
.rv-float{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);width:min(680px,calc(100% - 32px));z-index:6;background:var(--d-bg);border:1px solid var(--d-line);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.16);padding:7px;display:flex;flex-direction:column;gap:6px}
.rv-float .rv-recap{margin:2px 6px 0;font-size:12.5px;color:var(--d-ink-2)}
.rv-float .rv-recap:empty{display:none}
.rv-fl-row{display:flex;gap:8px;align-items:flex-end}
.rv-fl-btns{display:flex;gap:6px;flex:none}
.rv-fl-for{display:flex;align-items:center;justify-content:space-between;margin:2px 4px 0 8px;font-size:12.5px;color:var(--rv-add,#2f62c9)}
.rv-fl-for[hidden]{display:none}
.rv-fl-done{all:unset;cursor:pointer;font-size:12.5px;color:var(--d-ink-2);padding:2px 8px;border-radius:6px}.rv-fl-done:hover{background:var(--d-hover)}
.rv-float.commenting{border-color:#8fb0ee}
.rv-fl-row textarea{flex:1;min-width:0;height:72px;min-height:72px;max-height:200px;font:13.5px/1.4 var(--d-font);padding:7px 10px;border-radius:9px;border:0;background:var(--d-bg-soft);color:var(--d-ink);resize:none}
.rv-fl-row textarea:focus{outline:none;box-shadow:0 0 0 1.5px var(--d-line)}
.rv-fl-row .btn{height:34px;width:auto;flex:none;padding:0 14px;font-size:13.5px;gap:6px;white-space:nowrap}
.rv-fl-row .btn.primary svg{width:15px;height:15px}
.rv-float .rv-zn{margin:0 4px}
.rv-float .rv-zn textarea{min-height:52px}
.rv-fl-why p{margin:4px 8px;font-size:13px;color:var(--d-ink-2)}
@media (max-width:860px){.rv-bar{flex-wrap:wrap}.rv-doc,.rv-deck{padding:22px 18px 24px 44px}.rv-pin{left:-32px}.rv-ticks{display:none}}
@media (max-width:860px){main.vw{grid-template-columns:1fr;height:auto}.vw-side{border-left:0;border-top:1px solid var(--d-line)}.paper{min-height:60vh}.vw-canvas{flex-direction:column}}

.crumbs{font-size:13px;color:var(--d-ink-2);margin:0 0 6px}.crumbs a{text-decoration:none}.crumbs a:hover{text-decoration:underline}
.tabs{display:flex;gap:2px;margin:14px 0 18px;border-bottom:1px solid var(--d-line)}
.tabs a{padding:8px 10px;font-size:14px;color:var(--d-ink-2);text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.tabs a.on{color:var(--d-ink);border-color:var(--d-ink)}
main.swapping{opacity:.55;transition:opacity .12s ease .08s}
.ftree{border-top:1px solid var(--d-line)}
.ftree .frow,.ftree summary{display:flex;align-items:center;gap:10px;padding:8px 8px 8px calc(8px + var(--d,0) * 22px);border-bottom:1px solid var(--d-line);text-decoration:none;color:var(--d-ink);font-size:14px;cursor:pointer;list-style:none}
.ftree summary::-webkit-details-marker{display:none}
.ftree .frow:hover,.ftree summary:hover{background:var(--d-hover,rgba(0,0,0,.035))}
.ftree .chev{width:12px;color:var(--d-ink-3,#a6a5a1);transition:transform .15s;display:inline-block}
.ftree details[open]>summary .chev{transform:rotate(90deg)}
.ftree .frow{padding-left:calc(30px + var(--d,0) * 22px)}
.ftree .fic{width:22px;height:22px;border-radius:6px;display:inline-grid;place-items:center;font-size:13px;background:rgba(127,127,127,.14);color:var(--d-ink-2)}
.ftree .ft{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ftree summary .ft{font-weight:500}
.ftree .fk{color:var(--d-ink-2);font-size:13px;width:80px}
.ftree .fm{color:var(--d-ink-2);font-size:13px;width:180px;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width:640px){.ftree .fm{display:none}}
/* who did it: a person, or an agent acting for one */
.who-pill{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--d-ink-2);white-space:nowrap}
.who-pill .dot{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font:600 10px/1 var(--d-font);color:#fff;background:#6b7280;flex:none}
.who-pill.agent .dot{background:var(--d-bg-soft);color:var(--d-ink);box-shadow:inset 0 0 0 1px var(--d-line-strong);border-radius:6px}
.who-pill b{font-weight:500;color:var(--d-ink)}
/* task board */
.tag.lock{background:light-dark(#fff4d6,#3a3220);color:light-dark(#8a6100,#f2c45a)}
.tag.wait{background:light-dark(#eef1f6,#252a33);color:light-dark(#4a5a75,#9fb0cc)}
.tag.good{background:light-dark(#e7f5ea,#1f3324);color:light-dark(#1e7a3c,#8ad3a0)}

/* versions timeline */
.tl{position:relative;margin:8px 0 0;padding:0}
.tl:before{content:"";position:absolute;left:15px;top:6px;bottom:6px;width:2px;background:var(--d-line)}
.tl li{list-style:none;position:relative;padding:0 0 18px 44px}
.tl li:before{content:"";position:absolute;left:9px;top:5px;width:14px;height:14px;border-radius:50%;background:var(--d-bg);box-shadow:inset 0 0 0 2px var(--d-ink)}
.tl li.current:before{background:var(--d-ink)}
.tl li .t{font-weight:500}
.tl li .sub{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px;color:var(--d-ink-2);margin-top:2px}
.tl li.prop{padding-left:84px}
.tl li.prop:before{left:49px;box-shadow:inset 0 0 0 2px var(--d-accent);border-radius:4px}
.tl li.prop:after{content:"";position:absolute;left:16px;top:11px;width:34px;height:2px;background:var(--d-accent);opacity:.5}
.tl .bubble{background:var(--d-accent-soft);border-radius:var(--d-radius-lg);padding:10px 12px}
.banner{display:flex;gap:12px;align-items:center;flex-wrap:wrap;background:var(--d-accent-soft);border-radius:var(--d-radius-lg);padding:12px 14px;margin:0 0 18px}
.banner .grow{flex:1}
.btns{display:flex;gap:8px;flex-wrap:wrap}
.btn.sm{height:34px;padding:0 12px;font-size:14px;width:auto;display:inline-flex}
/* side by side */
.sbs{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.sbs figure{margin:0}.sbs figcaption{font-size:13px;color:var(--d-ink-2);margin:0 0 6px}
.sbs iframe{width:100%;height:380px;border:0;border-radius:var(--d-radius-lg);box-shadow:0 0 0 1px var(--d-line);background:#fff}
.diff{font:12.5px/1.5 var(--d-mono);border-radius:var(--d-radius-lg);box-shadow:0 0 0 1px var(--d-line);overflow:auto;max-height:420px;margin:12px 0}
.diff div{padding:0 10px;white-space:pre-wrap;word-break:break-word}
.diff .add{background:light-dark(#e9f0fd,rgba(96,140,255,.17))}.diff .del{background:light-dark(#f3f2ef,rgba(255,255,255,.05));color:light-dark(#8b8984,#8a8883);text-decoration:line-through}
.diff .gap{color:var(--d-ink-3);background:var(--d-bg-side)}
@media (max-width:760px){.sbs{grid-template-columns:1fr}}
/* UI fixes (14 Dec): nothing spills over, nothing gets squeezed, at any width */
.logo,.top .brand{flex:none;white-space:nowrap}
h1,h2,.tcard b,.card b,.props dd,.tl li .t,.vw-sec .big{overflow-wrap:break-word}
.tabs{overflow-x:auto;scrollbar-width:none;border-bottom:0;box-shadow:inset 0 -1px 0 var(--d-line)}
.tabs::-webkit-scrollbar{display:none}
.tabs a{white-space:nowrap;flex:none;margin-bottom:0}
.seg a,.seg.st a,.seg.st button,.seg.st span{white-space:nowrap}
.seg{max-width:100%;overflow-x:auto;scrollbar-width:none}
.btns .btn,.actions .btn,.banner .btn{width:auto;white-space:nowrap}
td .tag{white-space:nowrap}
@media (max-width:1000px){
.top{gap:16px}
.top nav{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent)}
.top nav::-webkit-scrollbar{display:none}
.top nav a{white-space:nowrap;flex:none}
}
@media (max-width:860px){
.vw-bar{flex-wrap:wrap;row-gap:6px}
.vw-bar .sp{display:none}
.vw-bar .seg,.vw-bar .rv-sw{margin-left:auto}
/* One page above the other, each in half of the screen: they scroll together. */
.rv-canvas:has(.rv-is-now) .rv-panes{flex:1 1 0;flex-direction:column;gap:0}.rv-canvas:has(.rv-is-now) .rv-page{min-height:0}.rv-canvas:has(.rv-is-now) .pane:last-child{flex-grow:1.35}
.rv-rw{grid-template-columns:minmax(0,1fr)}.rv-cols{display:none}.rv-b{border-left:0}.rv-cmp{padding-top:8px!important}
.rv-ch>[data-side]:before{content:attr(data-side);display:block;margin:6px 0 2px;font:500 12px/1.4 var(--d-font);color:var(--d-ink-3)}
.rv-a,.rv-b{padding:3px 18px}.rv-a:empty,.t-del>.rv-b,.same>.rv-a,.rv-cmp .rv-nil{display:none}.rv-cmp .rv-fold>summary{padding:0 18px}
}
@media (max-width:640px){
main.col{padding:24px 16px 64px}
main.col.full{padding-left:16px;padding-right:16px}
h1{font-size:32px}
.props{grid-template-columns:92px minmax(0,1fr)}
main.col table{display:block;overflow-x:auto;-webkit-overflow-scrolling:touch}
.top{padding:12px 16px}
}
`;

// Fonts are served by core itself (OFL, from @fontsource): no call to a font service, nothing to block.
export const FONTS = `<style>@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:swap;src:url(/id/assets/inter.woff2) format("woff2")}
@font-face{font-family:"Instrument Serif";font-style:normal;font-weight:400;font-display:swap;src:url(/id/assets/display.woff2) format("woff2")}</style>`;

const SCRIPT = `<script>
(()=>{/* Project tabs switch in place: no full reload, the address follows. */
const sel='[data-swap] a[href],a[data-tab],.skw a.it[href]';const cache=new Map();
const get=u=>{const c=cache.get(u);if(c&&Date.now()-c.t<15000)return c.p;const p=fetch(u,{credentials:'same-origin',headers:{accept:'text/html'}}).then(r=>{if(!r.ok||r.redirected)throw 0;return r.text()});p.catch(()=>cache.delete(u));cache.set(u,{t:Date.now(),p});return p};
const show=(html,url,push)=>{const d=new DOMParser().parseFromString(html,'text/html');const nm=d.querySelector('main'),m=document.querySelector('main');if(!nm||!m)throw 0;
m.className=nm.className;m.innerHTML=nm.innerHTML;document.title=d.title;const up=d.querySelector('link[rel="up"]'),cur=document.querySelector('link[rel="up"]');
if(cur&&up)cur.setAttribute('href',up.getAttribute('href'));else if(up)document.head.appendChild(up.cloneNode());else if(cur)cur.remove();
if(push)history.pushState({swap:1},'',url);try{parent!==window&&parent.postMessage({type:'dada-core-nav',path:location.pathname+location.search,title:d.title,up:up&&up.getAttribute('href')},location.origin)}catch(e){}};
const go=(url,push)=>{const m=document.querySelector('main');m&&m.classList.add('swapping');
return get(url).then(h=>{show(h,url,push);cache.clear()}).catch(()=>{location.href=url})};
document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest(sel);if(!a||e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||a.target)return;
const u=new URL(a.href,location.href);if(u.origin!==location.origin)return;e.preventDefault();if(u.href===location.href)return;go(u.pathname+u.search,true)});
document.addEventListener('pointerover',e=>{const a=e.target.closest&&e.target.closest(sel);if(a&&!a.classList.contains('on')){const u=new URL(a.href,location.href);if(u.origin===location.origin)get(u.pathname+u.search).catch(()=>{})}});
if(!history.state)history.replaceState({swap:1},'');addEventListener('popstate',e=>{if(e.state&&e.state.swap)go(location.pathname+location.search,false)});})();
document.addEventListener('click',e=>{const b=e.target.closest('[data-copy]');if(!b)return;
const i=document.getElementById(b.dataset.copy);const label=b.dataset.label||(b.dataset.label=b.textContent);
const done=()=>{b.textContent='Copié';setTimeout(()=>b.textContent=label,1500)};
navigator.clipboard.writeText(i.value).then(done,()=>{const t=document.createElement('textarea');t.value=i.value;document.body.appendChild(t);t.select();document.execCommand('copy');t.remove();done()})});
(()=>{/* Proposal review: buttons on each change set hidden picks; the Confirm button and the recap follow; J / K move between changes. */
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const picks=()=>$$('.rv-tri[data-n]');const total=()=>picks().length||$$('.rv-ch').length;let cur=0;
const block=n=>document.getElementById('c-'+n);const frame=()=>{const f=$('.rv-is-now iframe');return f&&f.contentWindow};
/* Pages to compare are drawn at a desktop width, then scaled down to their half; on a phone, as they are. */
const fit=()=>$$('.rv-wide .paper').forEach(p=>{const w=p.clientWidth||1,W=innerWidth>860?Math.max(1280,w):w,f=p.querySelector('iframe');p.style.setProperty('--w',W+'px');p.style.setProperty('--k',String(w/W));if(f&&f.contentWindow)f.contentWindow.postMessage({type:'dada-scale',k:w/W},'*')});addEventListener('resize',fit);
const go=(n,scroll)=>{const t=total();if(!t)return;n=Math.max(1,Math.min(t,n));cur=n;
$$('.rv-ch').forEach(b=>b.classList.toggle('cur',+b.dataset.n===n));
if(scroll){const b=block(n);if(b)b.scrollIntoView({block:'center',behavior:'smooth'});const w=frame();if(w)w.postMessage({type:'dada-zone',n},'*');}};
const sync=()=>{let ok=0,fb=0,no=0;
picks().forEach(r=>{const i=r.querySelector('input:checked');if(!i)return;const v=i.value,n=r.dataset.n;if(v==='ok')ok++;else if(v==='fb')fb++;else no++;
const b=block(n);if(b)b.dataset.pick=v;const w=frame();if(w)w.postMessage({type:'dada-pick',n:+n,pick:v},'*');});
if(!picks().length)return;const n=ok+fb+no,btn=$('[data-confirm] span');
if(btn)btn.textContent=!fb&&!no?'Confirmer':ok?'Confirmer '+ok+' sur '+n:'Renvoyer à l’agent';
const p=$('.rv-recap[data-total]');if(p){const parts=[ok+(ok>1?' acceptés':' accepté')];if(fb)parts.push(fb+' commentaire'+(fb>1?'s':''));if(no)parts.push(no+(no>1?' rejetés':' rejeté'));
p.textContent=!fb&&!no?'':parts.join(', ')+'. '+(ok?(ok>1?'L’agent publie seulement les '+ok+' acceptés':'L’agent publie seulement celui accepté')+(fb?' et reçoit tes commentaires.':'.'):'Rien n’est publié : la proposition retourne à l’agent'+(fb?' avec tes commentaires.':'.'));}};
let target=0;const field=n=>$('.rv-float [data-note="'+n+'"]');
const show=n=>{const t=$('.rv-input'),f=field(n);if(!t||!f)return;target=n;t.value=f.value;const bar=$('.rv-fl-for'),fl=$('.rv-float');
if(n){bar.hidden=false;bar.querySelector('span').textContent='Ton commentaire sur « '+(f.dataset.label||('changement '+n))+' »';t.placeholder='Écris ton commentaire pour l’agent…';fl.classList.add('commenting');setTimeout(()=>t.focus(),0);}
else{bar.hidden=true;t.placeholder='Note pour l’agent…';fl.classList.remove('commenting');}};
const set=(n,v)=>{const i=document.getElementById('pk-'+n+'-'+v);if(!i)return;i.checked=true;sync();go(n,false);
if(v==='fb')show(n);else if(target===n)show(0);};
document.addEventListener('input',e=>{if(e.target.classList&&e.target.classList.contains('rv-input')){const f=field(target);if(f)f.value=e.target.value;}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&e.target.classList&&e.target.classList.contains('rv-input')&&target){e.preventDefault();show(0);}});
document.addEventListener('click',e=>{const bk=e.target.closest&&e.target.closest('.rv-back');if(bk&&history.length>1&&document.referrer&&new URL(document.referrer).origin===location.origin){e.preventDefault();history.back();return;}if(e.target.closest&&e.target.closest('.rv-fl-done')){show(0);return;}const l=e.target.closest&&e.target.closest('.rv-hc label');if(l){e.preventDefault();const m=/^pk-(\\d+)-(ok|fb|no)$/.exec(l.htmlFor);if(m)set(+m[1],m[2]);return;}
const b=e.target.closest&&e.target.closest('.rv-ch');if(b&&!e.target.closest('textarea'))go(+b.dataset.n,false);});
addEventListener('message',e=>{const d=e.data,w=frame();if(!d||!w)return;if(d.type==='dada-set'&&e.source===w)set(+d.n,String(d.pick));
/* The two pages scroll together. */
if(d.type==='dada-scroll'){const all=$$('.rv-panes .rv-page iframe').map(f=>f.contentWindow);if(all.includes(e.source))all.forEach(o=>{if(o!==e.source)o.postMessage({type:'dada-scroll',at:+d.at||0},'*')});}});
/* The Compare switch changes the view in place: a note or a choice already made stays. */
document.addEventListener('change',e=>{const s=e.target;if(!s.matches||!s.matches('.rv-sw input'))return;const url=s.checked?s.dataset.on:s.dataset.off;
fetch(url,{credentials:'same-origin'}).then(r=>{if(!r.ok||r.redirected)throw 0;return r.text()}).then(h=>{if(url!==(s.checked?s.dataset.on:s.dataset.off))return;
const n=new DOMParser().parseFromString(h,'text/html').querySelector('.rv-view'),v=$('.rv-view');if(!n||!v)throw 0;v.replaceWith(document.adoptNode(n));cur=0;ready();}).catch(()=>{location.href=url});});
document.addEventListener('keydown',e=>{if(!$('.rv-ch')||e.metaKey||e.ctrlKey||e.altKey||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)||e.target.isContentEditable)return;
if(e.key==='j'||e.key==='J'){e.preventDefault();go((cur||0)+1,true);}else if(e.key==='k'||e.key==='K'){e.preventDefault();go((cur||2)-1,true);}});
const ready=()=>{fit();sync();$$('.rv-page iframe').forEach(f=>f.addEventListener('load',()=>setTimeout(()=>{fit();sync()},150)));};
const init=()=>{if(!$('.rv'))return;target=0;show(0);ready();const h=/^#c-(\\d+)$/.exec(location.hash);if(h)go(+h[1],true);};init();addEventListener('pageshow',init);})();
document.querySelectorAll('.code').forEach(box=>{const ins=[...box.querySelectorAll('input')];
ins.forEach((i,n)=>{i.addEventListener('input',()=>{const v=i.value.replace(/\\D/g,'');if(v.length>1){v.slice(0,6).split('').forEach((c,k)=>{if(ins[k])ins[k].value=c});(ins[Math.min(v.length,5)]).focus();}else{i.value=v;if(v&&ins[n+1])ins[n+1].focus();}
if(ins.every(x=>x.value))box.closest('form').requestSubmit();});
i.addEventListener('keydown',e=>{if(e.key==='Backspace'&&!i.value&&ins[n-1])ins[n-1].focus();});});});
</script>`;

/** Extra links of the old top menu, now gone. The hosted offer still fills it; nothing shows it. */
export const navExtras: { href: string; label: string }[] = [];

function head(title: string): string {
  return `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(PRODUCT)}</title>${FAVICON}${FONTS}<style>${STYLE}</style></head><body>`;
}

/** The Dada Page logo, same drawing as dadapage.com. */
export function logoSvg(style = ""): string {
  return `<svg class="logo" viewBox="0 0 240 240" aria-hidden="true"${style ? ` style="${style}"` : ""}><rect width="240" height="240" rx="54" fill="#17132B"/><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z"/><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z"/></g></svg>`;
}

/** The browser tab icon: the same logo, as a data URL so it does not depend on another service. */
export const FAVICON = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(logoSvg().replace(' class="logo"', ' xmlns="http://www.w3.org/2000/svg"').replace(' aria-hidden="true"', ""))}">`;

const brand = `<a class="brand" href="/">${logoSvg()}${esc(PRODUCT)}</a>`;

/** App pages (team, connect, billing). They show inside the app; alone, they have the logo and one link to the app. */
export function page(opts: { title: string; body: string; user?: { name: string } | null; narrow?: boolean; wide?: boolean; embed?: boolean; viewer?: boolean; full?: boolean; up?: string }): string {
  if (opts.narrow) return authPage({ title: opts.title, body: opts.body });
  if (!opts.embed && pageScope.getStore()?.embed) opts = { ...opts, embed: true };
  // Inside the app (an iframe in the library): no header of our own.
  const main = opts.viewer ? `vw${opts.embed ? " embed" : ""}` : `col${opts.wide ? " wide" : ""}${opts.full ? " full" : ""}${opts.embed ? " embed" : ""}`;
  // The page one level up, for the app's back arrow when this page shows inside it.
  const up = opts.up ? `<link rel="up" href="${esc(opts.up)}">` : "";
  if (opts.embed) return `${head(opts.title)}${up}<main class="${main}">${opts.body}</main>${trScript(SCRIPT)}</body></html>`;
  const nav = opts.user
    ? tr`<nav><a href="/">Ouvrir Dada Page</a></nav>`
    : "";
  return `${head(opts.title)}${up}<div class="wrap"><header class="top">${brand}${nav}</header>
<main class="${main}">${opts.body}</main></div>${trScript(SCRIPT)}</body></html>`;
}

/** Sign-in pages: one short column in the middle, like the mock-ups. */
export function authPage(opts: { title: string; body: string; signedIn?: boolean }): string {
  const right = opts.signedIn ? tr`<nav><a href="/id/logout">Se déconnecter</a></nav>` : "";
  return `${head(opts.title)}<div class="wrap"><header class="top">${brand}${right}</header>
<main class="mid"><div class="box">${opts.body}</div></main></div>${trScript(SCRIPT)}</body></html>`;
}

export function errorBox(message: string | undefined): string {
  return message ? `<div class="error" role="alert">${esc(message)}</div>` : "";
}

export function copyField(id: string, value: string): string {
  return tr`<div class="copy"><input id="${esc(id)}" class="in" readonly value="${esc(value)}"><button type="button" class="btn" data-copy="${esc(id)}">Copier</button></div>`;
}

export const roleLabel: Record<string, string> = live({ owner: "Propriétaire", admin: "Admin", member: "Membre", guest: "Invité" });

export const icons = {
  google: `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`,
  microsoft: `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#f25022" d="M3 3h8.5v8.5H3z"/><path fill="#7fba00" d="M12.5 3H21v8.5h-8.5z"/><path fill="#00a4ef" d="M3 12.5h8.5V21H3z"/><path fill="#ffb900" d="M12.5 12.5H21V21h-8.5z"/></svg>`,
  mail: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg>`,
  check: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`,
  claude: `<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path fill="#d97757" d="M12 2.5l1.6 6.2 6.2-2.5-4.1 5.3 5.8 2.9-6.4.6 1.2 6.4L12 16.6 7.7 21.4l1.2-6.4-6.4-.6 5.8-2.9-4.1-5.3 6.2 2.5z"/></svg>`,
};
