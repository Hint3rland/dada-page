import { escapeHtml } from "./markup.js";
import { renderDeck } from "./render.js";
import type { Deck, Lang } from "./types.js";

/** A text inside a script: "<" is written so that it cannot close the script. */
const inScript = (text: string) => JSON.stringify(text).replace(/</g, "\\u003c");

/**
 * The editable deck page, served on the app's own address with the person's session.
 *
 * Slides may hold free HTML written by an agent, so the deck never runs with the app's origin:
 * it runs in a sandboxed frame (scripts only, no same-origin), and this small trusted page around it
 * receives the edits by postMessage and saves them with an ordinary same-origin POST.
 */
export function renderEditorPage(input: {
  deck: Deck;
  /** The version the edits apply to. */
  versionId: string;
  /** Same-origin address that takes POST {base_version, edits} and answers {version_number} or {error}. */
  saveUrl: string;
  /** Optional link to the page where people comment. */
  commentsUrl?: string;
  /** Same-origin address that takes POST {selector, tag, quote, body, slide} and saves a comment. */
  commentUrl?: string;
  /** Language of the buttons: the person's. The deck's own when left out. */
  ui?: Lang;
}): string {
  const ui = input.ui ?? input.deck.lang;
  const deckHtml = renderDeck(input.deck, {
    ui,
    edit: { saveUrl: "parent", baseVersion: input.versionId, comments: !!input.commentUrl },
    links: { comments: input.commentsUrl },
  });
  const unsaved = ui === "en" ? "Some changes are not saved." : "Des modifications ne sont pas enregistrées.";
  return `<!DOCTYPE html>
<html lang="${input.deck.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escapeHtml(input.deck.title)}</title>
<style>html,body{margin:0;height:100%;background:#F7F7F5}body{display:flex;flex-direction:column;height:100vh;height:100dvh}iframe{display:block;border:0;width:100%;flex:1;min-height:0}</style>
</head>
<body>
<!--dada:banner-->
<iframe id="deck" title="${escapeHtml(input.deck.title)}" sandbox="allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox" allow="fullscreen" srcdoc="${escapeHtml(deckHtml)}"></iframe>
<script>
(function(){
  var frame=document.getElementById('deck');
  var saveUrl=${inScript(input.saveUrl)};
  var commentUrl=${inScript(input.commentUrl ?? "")};
  var inApp=false; try{ inApp=window.self!==window.top; }catch(err){ inApp=true; }
  function post(url,body){
    return fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(b){ return {ok:r.ok,b:b}; }); });
  }
  function up(msg){ if(inApp) window.parent.postMessage(msg,'*'); }
  var dirty=false, ready=false;
  function send(msg){ frame.contentWindow.postMessage(msg,'*'); }
  frame.addEventListener('load',function(){
    ready=true;
    var h=decodeURIComponent(location.hash.slice(1));
    if(inApp) send({type:'dada-deck:in-app'});
    send({type:'dada-deck:go',id:h.replace(/&?edit$/,'')});
  });
  window.addEventListener('message',function(e){
    // From the app's page view around this page: drive the deck.
    if(inApp&&e.source===window.parent&&e.data&&/^dada-deck:(present|print|go)$/.test(e.data.type)){ send({type:e.data.type,id:e.data.id}); return; }
    if(e.source!==frame.contentWindow||!e.data||typeof e.data.type!=='string') return;
    var d=e.data;
    if(d.type==='dada-deck:slide'&&typeof d.id==='string'){ try{ history.replaceState(null,'','#'+encodeURIComponent(d.id)); }catch(err){} }
    else if(d.type==='dada-deck:dirty'){ dirty=!!d.dirty; }
    else if(d.type==='dada-deck:reload'){ dirty=false; if(typeof d.id==='string'){ try{ history.replaceState(null,'','#'+encodeURIComponent(d.id)); }catch(err){} } location.reload(); }
    else if(d.type==='dada-deck:save'){
      post(saveUrl,d.payload)
        .then(function(res){
          send({type:'dada-deck:saved',ok:res.ok,version_number:res.b.version_number,version_id:res.b.version_id,error:res.b.error});
          if(res.ok) up({type:'dada-deck:saved',version_number:res.b.version_number});
        })
        .catch(function(err){ send({type:'dada-deck:saved',ok:false,error:err.message}); });
    }
    else if(d.type==='dada-deck:comment'&&commentUrl){
      post(commentUrl,d.payload)
        .then(function(res){ send({type:'dada-deck:commented',ok:res.ok,error:res.b.error}); if(res.ok) up({type:'dada-deck:commented'}); })
        .catch(function(err){ send({type:'dada-deck:commented',ok:false,error:err.message}); });
    }
    else if(d.type==='dada-deck:ready'){ up(d); }
    else if(d.type==='dada-deck:export'){
      // Dada Page adds its export menu to this page (<meta name="dada-export">); without it, print.
      var m=document.querySelector('meta[name="dada-export"]');
      var box=frame.getBoundingClientRect(), r=d.rect||{};
      if(m&&window.dadaExportMenu) window.dadaExportMenu.open(m.getAttribute('content'),{top:box.top+(r.top||0),bottom:box.top+(r.bottom||0),left:box.left+(r.left||0),right:box.left+(r.right||0)},m.getAttribute('data-project')||'');
      else send({type:'dada-deck:print'});
    }
  });
  window.addEventListener('beforeunload',function(e){ if(dirty){ e.preventDefault(); e.returnValue=${JSON.stringify(unsaved)}; } });
})();
</script>
</body>
</html>
`;
}
