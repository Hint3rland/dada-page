/**
 * What the gallery puts in the page: its style and its script (see gallery.ts).
 * The page stays one self-contained file. Without the script, every box is still a plain link.
 */

/** Boxes keep their proportions and share each row: same height, whatever their shape. --row sets that height. */
export const GALLERY_CSS = `
dada-gallery{display:flex;flex-wrap:wrap;gap:20px 12px;--dg-row:var(--row,250px);--dg-soft:color-mix(in srgb,var(--theme-text,#1a1a1a) 6%,var(--theme-bg,#fff));color:var(--theme-text,#1a1a1a)}
dada-gallery::after{content:"";flex:1000 0 0}
.dg-item{flex:var(--a) 1 calc(var(--a)*var(--dg-row));min-width:0;max-width:min(100%,calc(var(--a)*var(--dg-row)*1.6));margin:0}
.dg-box{position:relative;display:block;aspect-ratio:var(--a);overflow:hidden;border-radius:var(--r,10px);background:var(--dg-soft);color:inherit;text-decoration:none}
.dg-box::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--theme-text,#1a1a1a) 10%,transparent);pointer-events:none}
.dg-box img,.dg-box video{position:absolute;inset:0;display:block;width:100%;height:100%;margin:0;border-radius:0;object-fit:contain}
.dg-box video{background:#000}
a.dg-box:focus-visible,.dg-original:focus-visible,.dg-view button:focus-visible{outline:2px solid var(--theme-text,#1a1a1a);outline-offset:2px}
.dg-none{position:absolute;inset:0;display:grid;place-items:center;padding:12px;overflow:hidden;color:var(--theme-muted,#666);font-size:14px;text-align:center;overflow-wrap:anywhere}
.dg-film{position:absolute;left:8px;bottom:8px;display:flex;align-items:center;gap:6px;padding:3px 8px;border-radius:6px;background:rgba(0,0,0,.65);color:#fff;font-size:13px;line-height:1.4;font-variant-numeric:tabular-nums}
.dg-film::before{content:"";border:solid transparent;border-width:5px 0 5px 8px;border-left-color:#fff}
.dg-item figcaption{display:grid;margin-top:8px;font-size:14px;line-height:1.4}
.dg-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dg-original{justify-self:start;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--theme-muted,#666);text-underline-offset:3px}
@media (hover:hover){a.dg-original:hover{color:inherit}}
@media (pointer:coarse){a.dg-original{padding:6px 0 12px}}
.dg-view{width:100vw;height:100vh;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:var(--theme-bg,#fff);color:var(--theme-text,#1a1a1a)}
.dg-view[open]{display:grid;grid-template-rows:auto minmax(0,1fr)}
.dg-bar{display:flex;align-items:center;gap:4px;padding:8px 8px 8px 16px;font-size:15px}
.dg-bar .dg-name{flex:1;min-width:0}
.dg-bar .dg-original{flex:none;margin-right:8px;padding:0;font-size:14px}
.dg-view button{display:grid;place-items:center;flex:none;width:44px;height:44px;padding:0;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer}
.dg-view button:disabled{opacity:.3;cursor:default}
@media (hover:hover){.dg-view button:not(:disabled):hover{background:var(--dg-soft,rgba(128,128,128,.12))}}
.dg-view svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dg-view img{width:100%;height:100%;min-height:0;padding:0 16px 16px;box-sizing:border-box;object-fit:contain}
`.trim();

/** Plain JavaScript, kept short: it travels in every page that has a gallery. No backslash and no "</" inside. */
export const GALLERY_SCRIPT = `
(function(){
  if(window.__dadaGallery)return;window.__dadaGallery=1;
  var T={fr:{original:"Original",on:"Original sur",play:"Lire le film",see:"Agrandir",open:"Ouvrir",film:"Film",close:"Fermer",prev:"Image précédente",next:"Image suivante",u:["Ko","Mo","Go"]},
         en:{original:"Original",on:"Original on",play:"Play the film",see:"Enlarge",open:"Open",film:"Film",close:"Close",prev:"Previous image",next:"Next image",u:["KB","MB","GB"]}};
  function words(g){return T[g.dataset.lang]||T.fr}
  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e}
  function web(u){return typeof u==="string"&&/^https?:/i.test(u)?u:null}

  // Films: nothing is asked before a click. One plays at a time; one that leaves the screen stops.
  var seen=window.IntersectionObserver&&new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting&&!document.fullscreenElement)e.target.pause()})});
  function play(a){
    var v=el("video"),box=el("span","dg-box"),img=a.querySelector("img");
    v.controls=true;v.playsInline=true;v.preload="auto";if(img)v.poster=img.src;v.src=a.href;
    v.setAttribute("aria-label",a.closest(".dg-item").querySelector(".dg-name").textContent);
    v.addEventListener("play",function(){document.querySelectorAll("dada-gallery video").forEach(function(o){if(o!==v)o.pause()})});
    // A film the browser cannot read: the box comes back as a plain link.
    v.addEventListener("error",function(){box.replaceWith(a);a.closest(".dg-item").removeAttribute("data-plays")});
    box.append(v);a.replaceWith(box);v.focus();if(seen)seen.observe(v);
    var p=v.play();if(p)p.catch(function(){});
  }

  // Images: seen large over the page, with the arrow keys to go from one to the next.
  var view,now;
  function icon(d){var s=document.createElementNS("http://www.w3.org/2000/svg","svg"),p=document.createElementNS("http://www.w3.org/2000/svg","path");s.setAttribute("viewBox","0 0 24 24");s.setAttribute("aria-hidden","true");p.setAttribute("d",d);s.append(p);return s}
  function button(label,d,fn){var b=el("button");b.type="button";b.title=label;b.setAttribute("aria-label",label);b.append(icon(d));b.addEventListener("click",fn);return b}
  function images(){return Array.from(now.closest("dada-gallery").querySelectorAll('.dg-item[data-kind="image"] a.dg-box'))}
  function show(a){
    now=a;var item=a.closest(".dg-item"),all=images(),i=all.indexOf(a),name=item.querySelector(".dg-name").textContent,o=item.querySelector("a.dg-original"),small=a.querySelector("img");
    view.title.textContent=name;view.link.hidden=!o;if(o){view.link.href=o.href;view.link.textContent=o.textContent}
    view.prev.disabled=i<1;view.next.disabled=i>all.length-2;
    var big=el("img");big.alt=name;if(small)big.style.background="center/contain no-repeat content-box url("+JSON.stringify(small.src)+")";
    big.onload=function(){big.style.background="none"};big.src=a.href;view.pic.replaceWith(big);view.pic=big;
  }
  function step(n){var all=images(),a=all[all.indexOf(now)+n];if(a)show(a)}
  function enlarge(a){
    var w=words(a.closest("dada-gallery"));
    if(view)view.box.remove();
    var d=el("dialog","dg-view"),bar=el("div","dg-bar");view={box:d,title:el("span","dg-name"),link:el("a","dg-original"),pic:el("img")};
    view.link.target="_blank";view.link.rel="noopener";
    view.prev=button(w.prev,"M15 5l-7 7 7 7",function(){step(-1)});view.next=button(w.next,"M9 5l7 7-7 7",function(){step(1)});
    bar.append(view.title,view.link,view.prev,view.next,button(w.close,"M6 6l12 12M18 6L6 18",function(){d.close()}));d.append(bar,view.pic);
    d.addEventListener("keydown",function(e){if(e.key==="ArrowLeft")step(-1);else if(e.key==="ArrowRight")step(1)});
    d.addEventListener("close",function(){now.focus()});
    a.closest("dada-gallery").append(d);show(a);d.showModal();
  }
  document.addEventListener("click",function(e){
    var a=e.target.closest&&e.target.closest("dada-gallery a.dg-box");
    if(!a||e.defaultPrevented||e.metaKey||e.ctrlKey||e.shiftKey||e.button)return;
    var item=a.closest(".dg-item");
    if(item.hasAttribute("data-plays")){e.preventDefault();play(a)}
    else if(item.dataset.kind==="image"&&window.HTMLDialogElement){e.preventDefault();enlarge(a)}
  });

  // Media added after the page was published. Same box as figure() in the connector.
  function draw(g,m){
    var w=words(g),film=m.kind==="video",light=web(m.light),original=web(m.original),thumb=web(m.thumb),href=light||original,name=String(m.name||"");
    var f=el("figure","dg-item"),box=el(href?"a":"span","dg-box"),cap=el("figcaption"),t=el("span","dg-name",name),n=Number(m.bytes)||0;
    f.dataset.id=m.id;f.dataset.kind=m.kind;if(film&&light)f.setAttribute("data-plays","");f.style.setProperty("--a",Number(m.ratio)||1.5);
    if(href){box.href=href;box.target="_blank";box.rel="noopener";box.setAttribute("aria-label",(film&&light?w.play:m.kind==="image"?w.see:w.open)+" : "+name)}
    if(thumb){var i=el("img");i.loading="lazy";i.decoding="async";i.alt="";i.src=thumb;box.append(i)}else box.append(el("span","dg-none",name));
    if(film){var s=Number(m.seconds)||0;box.append(el("span","dg-film",s?Math.floor(s/60)+":"+String(s%60).padStart(2,"0"):w.film))}
    t.title=name;cap.append(t);
    if(original){
      var k=n>=1e9?2:n>=1e6?1:0,q=k?n/Math.pow(1e3,k+1):Math.max(1,n/1e3),x=k&&q<10?q.toFixed(1):String(Math.round(q));
      var o=el("a","dg-original",w.original+" · "+(w===T.fr?x.replace(".",","):x)+" "+w.u[k]);o.href=original;o.target="_blank";o.rel="noopener";cap.append(o);
    }else if(m.place)cap.append(el("span","dg-original",w.on+" "+m.place));
    f.append(box,cap);return f;
  }
  function apply(g,items){
    var prefix="gallery:"+g.getAttribute("name")+":",at=g.dataset.at||"";
    items.filter(function(i){return i.scope==="shared"&&i.key.indexOf(prefix)===0}).sort(function(a,b){return a.seq-b.seq}).forEach(function(i){
      var id=i.key.slice(prefix.length),v=i.value,old=Array.from(g.children).find(function(c){return c.dataset.id===id});
      // The version published since then already knows this media.
      if(old&&!old.added&&i.updated_at<at)return;
      if(!v||v.removed){if(old)old.remove();return}
      v.id=id;var f=draw(g,v);f.added=true;if(old)old.replaceWith(f);else g.append(f);
    });
  }
  function start(){
    var all=Array.from(document.querySelectorAll("dada-gallery")),d=window.dada;
    if(!all.length||!d||!d.available)return;
    function take(items){all.forEach(function(g){apply(g,items||[])})}
    // Someone without an account cannot read the page's data: they see the page as it was published.
    d.data.list("gallery:").then(take).then(function(){d.data.watch(take,{prefix:"gallery:"})}).catch(function(){});
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start);else start();
})();
`.trim();
