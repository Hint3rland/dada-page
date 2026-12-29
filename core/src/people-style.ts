import { tr } from "./lang/index.ts";

/** The people lists (team and project): one column, roles aligned on the right. */
export const peopleStyle = (): string =>
  `<style>
/* Compact, like the share dialog of Google Docs (owner, 18 Dec): one column, roles aligned on the right. */
.share{max-width:600px;padding-top:4px}
.share .sh-invite{display:flex;gap:8px;margin:0 0 4px;align-items:center}
.share .sh-field{flex:1;display:flex;align-items:center;min-width:0;height:36px;border:1px solid var(--d-line-strong,#dcdbd7);border-radius:8px;background:var(--d-bg,#fff);padding:0 4px 0 12px;transition:border-color .12s,box-shadow .12s}
.share .sh-field:focus-within{border-color:var(--d-accent,#2f6feb);box-shadow:0 0 0 3px color-mix(in srgb,var(--d-accent,#2f6feb) 18%,transparent)}
.share .sh-field input{flex:1;min-width:0;margin:0;height:34px;border:0!important;background:none!important;box-shadow:none!important;padding:0;font-size:14px;outline:0}
.share .sh-invite .btn{width:auto;margin:0;height:36px;padding:0 16px;font-size:14px;border-radius:8px}
.share .sh-sent{margin:10px 0 0;display:grid;gap:6px}
.share .sh-sent>div{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:10px;font-size:13.5px;padding:8px 12px;border-radius:8px;background:var(--d-bg-soft,#f1f1ef)}
.share .sh-sent .btn{width:auto;margin:0;flex:none}.share .sh-sent span{display:inline}
.share .sh-bad{color:#c2255c;font-size:13.5px;margin-top:8px}
.share h3{font:500 12px/1 var(--d-font);color:var(--d-ink-3,#a6a5a1);margin:24px 0 4px;text-transform:none;letter-spacing:0}
.share ul{list-style:none;margin:0;padding:0}
.share li,.share .sh-row{display:flex;align-items:center;gap:12px;min-height:44px;padding:4px 0;margin:0;border:0}
.share li>img,.share li>span.av{flex:none}
.share .sh-who{flex:1;min-width:0}
.share .sh-who>b{display:block;margin:0;font-weight:500;font-size:14px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-who>small{display:block;margin:1px 0 0;font-size:12.5px;line-height:1.35;color:var(--d-ink-3,#a6a5a1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-who>small.sh-wrap{white-space:normal}
.share .sh-you{font-weight:400;color:var(--d-ink-3,#a6a5a1)}
.share form{margin:0}.share li>form{margin-left:auto;flex:none}.share form.sh-row{display:flex}.share .sh-row>.sh-who{flex:1}
/* One look for every role on the right: same size, same right edge, a small chevron when it can change. */
.share .sh-rsel,.share .sh-gsel,.share .sh-rtxt{font:400 13.5px/1.2 var(--d-font);color:var(--d-ink-2,#73726e);flex:none}
.share .sh-rsel,.share .sh-gsel{appearance:none;-webkit-appearance:none;width:auto!important;height:auto;min-height:0;margin:0;border:0;box-shadow:none;cursor:pointer;border-radius:6px;padding:6px 26px 6px 8px;background:transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4l2.5 2.5L7.5 4'/%3E%3C/svg%3E") no-repeat right 9px center;text-align:right;text-align-last:right}
.share .sh-rsel:hover,.share .sh-gsel:hover{background-color:var(--d-hover,rgba(55,53,47,.06));color:var(--d-ink,#1f1e1c)}
.share .sh-rtxt{padding:6px 26px 6px 8px;color:var(--d-ink-3,#a6a5a1)}
.share .sh-field .sh-rsel{padding-top:4px;padding-bottom:4px}
.share .sh-gsel{padding-left:0;font-weight:500;color:var(--d-ink,#1f1e1c);font-size:14px;text-align:left;text-align-last:left;max-width:100%}
/* The general access reads as its words plus a chevron; the real select lies over it, invisible. */
.share .sh-pick{position:relative;display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 22px 2px 0;border-radius:6px;cursor:pointer;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4l2.5 2.5L7.5 4'/%3E%3C/svg%3E") no-repeat right 6px center}
.share .sh-pick:hover{background-color:var(--d-hover,rgba(55,53,47,.06))}
.share .sh-pick b{font-weight:500;font-size:14px;color:var(--d-ink,#1f1e1c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-pick select{position:absolute;inset:0;width:100%!important;height:100%;margin:0;opacity:0;cursor:pointer}
.share .sh-ghost{display:inline-flex;flex:none;background:none;align-items:center;justify-content:center;border-radius:50%;border:1px dashed var(--d-line-strong,#dcdbd7);color:var(--d-ink-3,#a6a5a1);font-size:13px}
.share li.sh-pending b{font-weight:400}
.share .sh-x{border:0;background:none;font-size:16px;line-height:1;color:var(--d-ink-3,#a6a5a1);padding:4px 6px;width:auto;margin:0 0 0 -18px;border-radius:6px}
.share .sh-x:hover{background:var(--d-hover,rgba(55,53,47,.06));color:var(--d-ink,#1f1e1c)}
.share .sh-gic{width:28px;height:28px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;background:var(--d-bg-soft,#f1f1ef);color:var(--d-ink-2,#73726e)}
.share .sh-gic svg{width:15px;height:15px}
.share details.roles{margin-top:20px;font-size:13px;color:var(--d-ink-2,#73726e);border-top:1px solid var(--d-line,#ebeae6);padding-top:12px}
.share details.roles summary{cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;padding:4px 6px 4px 0;border-radius:6px}
.share details.roles summary::-webkit-details-marker{display:none}
.share details.roles summary::before{content:"";width:10px;height:10px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5L6.5 5 4 7.5'/%3E%3C/svg%3E") no-repeat center;transition:transform .15s}
.share details.roles[open] summary::before{transform:rotate(90deg)}
.share details.roles summary:hover{color:var(--d-ink,#1f1e1c)}
.share details.roles dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:10px 0 10px 16px}
.share details.roles dt{color:var(--d-ink,#1f1e1c);font-weight:500}
.share details.roles dd{margin:0}
.share details.roles p{margin:0 0 0 16px}
/* Inside Réglages the app paints every field grey: the role menus stay plain text there too. */
.share select.sh-rsel{background-color:transparent!important;height:auto!important;font-size:13.5px!important}
.share select.sh-rsel:hover{background-color:var(--d-hover,rgba(55,53,47,.06))!important}
.share h3{display:flex;align-items:baseline;gap:8px}
.share h3 .sh-h{margin-left:auto;padding-right:26px;color:var(--d-ink-2,#73726e);font-weight:400}
.share h3 .sh-h a{color:inherit;text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--d-line-strong,#dcdbd7)}
.share .sh-tip{font-size:12.5px;line-height:1.45;color:var(--d-ink-3,#a6a5a1);margin:8px 0 0}
.share .sh-tip b{font-weight:500;color:var(--d-ink-2,#73726e)}
.share .sh-foot{margin-top:28px}
.share .sh-tip:empty{display:none}
@media (max-width:560px){.share .sh-invite{flex-wrap:wrap}.share .sh-field{flex-basis:100%}.share .sh-who>small{white-space:normal}}
</style><script>document.addEventListener("click",(e)=>{const b=e.target.closest("[data-copy-text]");if(!b)return;navigator.clipboard.writeText(b.dataset.copyText).then(()=>{b.textContent="${tr("Copié")}";setTimeout(()=>b.textContent="${tr("Copier le lien")}",1500)})});</script>`;
