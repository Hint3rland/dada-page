/**
 * What the gallery puts in the page: its style and its script (see gallery.ts).
 * The page stays one self-contained file. Without the script, every box is still a plain link.
 *
 * The images come first: on a computer, the buttons show when the pointer is on a box. On a phone, a tap
 * opens the image, and its buttons are there.
 */

/** The drawing of the download button, on a 24 x 24 square. */
export const DOWNLOAD_ICON = "M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14";

/** Boxes keep their proportions and share each row: same height, whatever their shape. --row sets that height. */
export const GALLERY_CSS = `
dada-gallery{display:flex;flex-wrap:wrap;gap:16px 8px;--dg-row:var(--row,250px);--dg-text:var(--theme-text,#1a1a1a);--dg-bg:var(--theme-bg,#fff);--dg-muted:var(--theme-muted,#666);--dg-soft:color-mix(in srgb,var(--dg-text) 7%,var(--dg-bg));color:var(--dg-text);font-size:14px;line-height:1.4}
dada-gallery::after{content:"";flex:1000 0 0}
dada-gallery svg{display:block;flex:none;max-width:none;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
dada-gallery :focus-visible{outline:2px solid var(--dg-text);outline-offset:2px}
.dg-head{display:flex;align-items:center;gap:4px;width:100%;min-height:44px;margin-bottom:-8px}
.dg-count{flex:1;color:var(--dg-muted)}
.dg-item{position:relative;flex:var(--a) 1 calc(var(--a)*var(--dg-row));min-width:0;max-width:min(100%,calc(var(--a)*var(--dg-row)*1.6));margin:0}
.dg-box{position:relative;display:block;aspect-ratio:var(--a);overflow:hidden;border-radius:var(--r,8px);background:var(--dg-soft);color:inherit;text-decoration:none}
.dg-box img{position:absolute;inset:0;display:block;width:100%;height:100%;margin:0;border-radius:0;object-fit:contain}
.dg-none{position:absolute;inset:0;display:grid;place-items:center;padding:12px;overflow:hidden;color:var(--dg-muted);text-align:center;overflow-wrap:anywhere}
.dg-film{position:absolute;left:8px;bottom:8px;display:flex;align-items:center;gap:6px;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,.6);color:#fff;font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}
.dg-film::before{content:"";border:solid transparent;border-width:4px 0 4px 7px;border-left-color:#fff}
.dg-name{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dg-item .dg-name{margin-top:6px;color:var(--dg-muted);font-size:13px}
.dg-btn,.dg-dl:is(a),.dg-dl summary{display:flex;align-items:center;justify-content:center;gap:8px;flex:none;min-width:44px;height:44px;margin:0;padding:0;border:0;border-radius:8px;box-sizing:border-box;background:none;color:inherit;font:inherit;text-decoration:none;white-space:nowrap;cursor:pointer;list-style:none}
.dg-btn.dg-text,.dg-text summary{padding:0 12px}
.dg-dl{position:relative}
.dg-dl summary::-webkit-details-marker{display:none}
.dg-dl[open]{z-index:6}
@media (hover:hover){.dg-btn:hover,.dg-dl:not(.dg-item>*):is(a):hover,.dg-dl:not(.dg-item>*) summary:hover{background:var(--dg-soft)}}
.dg-item>.dg-dl,.dg-check{position:absolute;top:8px;opacity:0;transition:opacity .12s}
.dg-item>.dg-dl{right:8px}
.dg-item>.dg-dl:is(a),.dg-item>.dg-dl summary{min-width:36px;width:36px;height:36px;background:rgba(255,255,255,.94);color:#1a1a1a;box-shadow:0 1px 3px rgba(0,0,0,.2)}
.dg-check{left:2px;top:2px;display:grid;place-items:center;width:44px;height:44px;margin:0;padding:0;border:0;background:none;color:#fff;cursor:pointer}
.dg-check span{display:grid;place-items:center;width:24px;height:24px;border:2px solid #fff;border-radius:50%;box-sizing:border-box;background:rgba(0,0,0,.3);box-shadow:0 0 3px rgba(0,0,0,.4)}
dada-gallery .dg-check svg{width:16px;height:16px;stroke-width:3;visibility:hidden}
.dg-on .dg-check span{border-color:#1a1a1a;background:#1a1a1a;box-shadow:0 0 0 2px #fff}
.dg-on .dg-check svg{visibility:visible}
.dg-on .dg-box{outline:3px solid var(--dg-text);outline-offset:2px}
.dg-picking .dg-check,.dg-item:focus-within>.dg-dl,.dg-item:focus-within>.dg-check,.dg-item>.dg-dl[open]{opacity:1}
@media (hover:hover){.dg-item:hover>.dg-dl,.dg-item:hover>.dg-check{opacity:1}}
@media (hover:none){.dg-item>.dg-dl,dada-gallery:not(.dg-picking) .dg-check{display:none}}
.dg-picking .dg-item>.dg-dl{display:none}
.dg-menu{position:absolute;top:calc(100% + 6px);right:0;display:grid;padding:6px;border-radius:12px;box-sizing:border-box;background:var(--dg-bg);color:var(--dg-text);box-shadow:0 0 0 1px color-mix(in srgb,var(--dg-text) 10%,transparent),0 8px 28px rgba(0,0,0,.2);font-size:14px;line-height:1.35;white-space:nowrap;text-align:left}
.dg-menu.dg-left{right:auto;left:0}
.dg-menu.dg-up{top:auto;bottom:calc(100% + 6px)}
.dg-menu>*{display:flex;align-items:center;justify-content:space-between;gap:28px;min-height:40px;padding:0 10px;box-sizing:border-box;border-radius:7px;color:inherit;text-decoration:none}
.dg-menu>span{color:var(--dg-muted)}
.dg-menu>:focus-visible{outline-offset:-2px}
@media (hover:hover){.dg-menu>a:hover{background:var(--dg-soft)}}
.dg-menu small{color:var(--dg-muted);font-size:13px;font-variant-numeric:tabular-nums}
.dg-tray{--dg-bg:#1f1f1f;--dg-text:#f5f5f5;--dg-muted:#a6a6a6;--dg-soft:#383838;position:fixed;z-index:20;left:50%;bottom:max(20px,env(safe-area-inset-bottom));display:flex;align-items:center;padding:6px;border-radius:14px;box-sizing:border-box;background:var(--dg-bg);color:var(--dg-text);box-shadow:0 0 0 1px rgba(255,255,255,.1),0 6px 24px rgba(0,0,0,.28);white-space:nowrap;transform:translateX(-50%)}
.dg-picked{padding:0 18px 0 12px;font-variant-numeric:tabular-nums}
.dg-away{display:block;color:var(--dg-muted);font-size:12px}
.dg-menu>.dg-away{display:flex;font-size:12px}
.dg-get{display:flex}
.dg-get:not(:empty){margin-right:6px;padding:0 6px;border:solid rgba(255,255,255,.16);border-width:0 1px}
.dg-get a{display:flex;align-items:center;gap:8px;height:44px;padding:0 12px;border-radius:9px;color:inherit;text-decoration:none}
.dg-get small{color:var(--dg-muted);font-size:13px;font-variant-numeric:tabular-nums}
.dg-tray :focus-visible{outline-offset:-2px}
@media (hover:hover){.dg-get a:hover{background:var(--dg-soft)}}
.dg-tray[hidden]{display:none}
.dg-view{--dg-bg:#1f1f1f;--dg-text:#f5f5f5;--dg-muted:#a6a6a6;--dg-soft:#333;width:100vw;height:100vh;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;overflow:hidden;background:#111;color:var(--dg-text)}
.dg-view[open]{display:grid;grid-template:auto minmax(0,1fr) auto/minmax(0,1fr)}
.dg-bar{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;min-height:60px;padding:0 8px 0 20px}
.dg-bar .dg-name{font-size:15px}
.dg-at{color:var(--dg-muted);font-variant-numeric:tabular-nums}
.dg-do{display:flex;justify-content:flex-end;gap:4px}
.dg-stage{position:relative;display:grid;place-items:center;container-type:size;margin:0 72px}
.dg-stage>img,.dg-stage>video{display:block;width:min(100cqw,100cqh*var(--a));max-width:none;height:auto;max-height:100cqh;aspect-ratio:var(--a);margin:0;border-radius:0;object-fit:contain;background:center/contain no-repeat}
.dg-go{position:absolute;z-index:1;top:50%;width:44px;border:0;transform:translateY(-50%)}
.dg-go:disabled{opacity:.25;cursor:default}
.dg-mid{position:relative;display:grid;min-height:0}
.dg-prev{left:14px}.dg-next{right:14px}
.dg-strip{display:flex;gap:4px;padding:14px 16px 16px;overflow-x:auto;scrollbar-width:none}
.dg-strip::-webkit-scrollbar{display:none}
.dg-strip button{position:relative;flex:none;width:calc(48px*clamp(.6,var(--a),1.8));height:48px;margin:0;padding:0;border:0;border-radius:4px;overflow:hidden;background:#333;opacity:.45;cursor:pointer}
.dg-strip button:first-child{margin-left:auto}.dg-strip button:last-child{margin-right:auto}
.dg-strip button[aria-current]{opacity:1;box-shadow:0 0 0 2px #111,0 0 0 4px #fff}
.dg-strip button:focus-visible{outline-offset:-2px}
@media (hover:hover){.dg-strip button:hover{opacity:1}}
.dg-strip img{display:block;width:100%;height:100%;margin:0;border-radius:0;object-fit:cover}
@media (max-width:600px){dada-gallery{--dg-row:var(--row,140px)}.dg-tray{display:grid;grid-template-columns:1fr auto;width:calc(100vw - 24px);max-width:420px}.dg-get{grid-area:2/1/3/3}.dg-get:not(:empty){margin:6px 0 0;padding:6px 0 0;border-width:1px 0 0}.dg-get a{flex:1;justify-content:center;gap:6px;padding:0 6px}.dg-get svg{display:none}.dg-bar{grid-template-columns:minmax(0,1fr) auto;gap:4px;padding-left:16px}.dg-at,.dg-go,.dg-view .dg-text b,.dg-head svg{display:none}.dg-stage{margin:0}.dg-view .dg-text summary,.dg-view .dg-text:is(a){padding:0}.dg-head{gap:0;white-space:nowrap}.dg-head .dg-btn,.dg-head summary{padding:0 8px}}
.dg-text b{font-weight:500}
`.trim();

/** Plain JavaScript, kept short: it travels in every page that has a gallery. No backslash and no "</" inside. */
export const GALLERY_SCRIPT = `
(function(){
  if(window.__dadaGallery)return;window.__dadaGallery=1;
  var T={fr:{play:"Lire le film",see:"Agrandir",open:"Ouvrir",film:"Film",images:["image","images"],films:["film","films"],download:"Télécharger",light:"Version légère",full:"Pleine résolution",source:"Ouvrir l’original",on:"Sur",close:"Fermer",prev:"Précédent",next:"Suivant",pick:"Sélectionner",picked:["sélectionné","sélectionnés"],stop:"Annuler la sélection",away:["original ailleurs, en version légère","originaux ailleurs, en version légère"],bad:"Ce film ne se lit pas ici.",u:["Ko","Mo","Go"]},
         en:{play:"Play the film",see:"Enlarge",open:"Open",film:"Film",images:["image","images"],films:["film","films"],download:"Download",light:"Light version",full:"Full resolution",source:"Open the original",on:"On",close:"Close",prev:"Previous",next:"Next",pick:"Select",picked:["selected","selected"],stop:"Cancel the selection",away:["original elsewhere, light version","originals elsewhere, light version"],bad:"This film cannot be played here.",u:["KB","MB","GB"]}};
  var DOWN="${DOWNLOAD_ICON}",CROSS="M6 6l12 12M18 6L6 18",TICK="M5 12.5l4.5 4.5L19 7.5";
  function words(g){return T[g.dataset.lang]||T.fr}
  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e}
  function web(u){return typeof u==="string"&&/^https?:/i.test(u)?u:null}
  function link(a,href){a.href=href;a.target="_blank";a.rel="noopener";return a}
  function many(n,pair){return n+" "+pair[n>1?1:0]}
  function items(g){return Array.from(g.querySelectorAll(".dg-item"))}
  function nameOf(item){return item.querySelector(".dg-name").textContent}
  function weigh(n,w){
    var k=n>=1e9?2:n>=1e6?1:0,q=k?n/Math.pow(1e3,k+1):Math.max(1,n/1e3),x=k&&q<10?q.toFixed(1):String(Math.round(q));
    return (w===T.fr?x.replace(".",","):x)+" "+w.u[k];
  }
  function icon(d){var s=document.createElementNS("http://www.w3.org/2000/svg","svg"),p=document.createElementNS("http://www.w3.org/2000/svg","path");s.setAttribute("viewBox","0 0 24 24");s.setAttribute("aria-hidden","true");p.setAttribute("d",d);s.append(p);return s}
  function button(cls,label,d,fn){var b=el("button","dg-btn "+cls);b.type="button";b.title=label;b.setAttribute("aria-label",label);b.append(icon(d));b.addEventListener("click",fn);return b}

  // ---------- menus: one open at a time, kept inside the window, closed by a choice, a click elsewhere or Escape ----------
  function shut(but){document.querySelectorAll("details.dg-dl[open]").forEach(function(d){if(d!==but)d.open=false})}
  document.addEventListener("toggle",function(e){
    var d=e.target,m;if(!d.matches||!d.matches("details.dg-dl")||!d.open)return;
    shut(d);m=d.querySelector(".dg-menu");m.className="dg-menu";
    var r=m.getBoundingClientRect();
    if(r.left<4)m.classList.add("dg-left");
    if(r.bottom>innerHeight-4&&d.getBoundingClientRect().top>r.height+8)m.classList.add("dg-up");
  },true);
  document.addEventListener("keydown",function(e){
    if(e.key!=="Escape")return;
    var d=document.querySelector("details.dg-dl[open]"),g=document.querySelector("dada-gallery.dg-picking");
    if(d){e.preventDefault();shut();d.querySelector("summary").focus()}
    else if(g&&!document.querySelector(".dg-view[open]"))picking(g,false);
  },true);

  // ---------- downloads ----------
  // Several media: one .zip made by the server. An original kept elsewhere is replaced by its light version.
  var LETTERS="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  function joined(a,b){return Array.from(a).map(function(c,i){return LETTERS[LETTERS.indexOf(c)^LETTERS.indexOf(b[i])]}).join("")}
  function bulk(g,list){
    var w=words(g),ours=/(^.*[/]id[/]media[/])med_([a-f0-9]{32})(?:~([0-9a-z]+)[.]([-_A-Za-z0-9]{22}))?[/]/,base="",sets={light:[0,[]],full:[0,[]]},away=0;
    function file(a){var m=a&&ours.exec(a.href);if(m)base=m[1];return m?{id:m[2],until:m[3],sign:m[4],a:a,n:Number(a.dataset.bytes)||0}:null}
    list.forEach(function(item){
      var l=file(item.querySelector('.dg-dl[data-v="light"],.dg-dl [data-v="light"]')),f=file(item.querySelector('.dg-dl[data-v="full"],.dg-dl [data-v="full"]'));
      if(!f&&l)away++;
      [["light",l||f],["full",f||l]].forEach(function(p){if(p[1]){sets[p[0]][0]+=p[1].n;sets[p[0]][1].push(p[1])}});
    });
    // A private file's address holds a key. 300 keys would make the address too long: the ones of a same expiry are joined (see openedByJoined in core).
    function ids(k){
      var ends=[],keys=[],seen={},f=sets[k][1].map(function(x){
        if(!x.until)return x.id;
        var n=ends.indexOf(x.until);if(n<0)n=ends.push(x.until)-1;
        if(!seen[x.id])keys[n]=keys[n]?joined(keys[n],x.sign):x.sign;
        seen[x.id]=1;return x.id+"~"+n;
      }).join(",");
      return f+(keys.length?"&k="+keys.map(function(s,n){return ends[n]+"."+s}).join(","):"");
    }
    // Said once, under the choices or beside the count.
    var note=away&&sets.full[1].length?el("small","dg-away",many(away,w.away)):null;
    return {note:note,links:["light","full"].filter(function(k){return sets[k][1].length&&(k==="full"||ids("light")!==ids("full"))}).map(function(k){
      var s=sets[k],title=(document.title||"Dada Page").replace(/[/:*?"<>|]+/g," ").trim().slice(0,80);
      var a=link(el("a",null,w[k]),s[1].length===1?s[1][0].a.href:base+"zip/"+encodeURIComponent(title+" - "+w[k])+".zip?f="+ids(k));
      a.append(el("small",null,weigh(s[0],w)));return a;
    })};
  }
  function gather(g,find){
    var w=words(g),d=el("details","dg-dl dg-text"),s=el("summary"),m=el("span","dg-menu");
    s.append(icon(DOWN),el("b",null,w.download));d.append(s,m);
    // The list is made when the menu opens: media may have been added or picked since.
    s.addEventListener("click",function(){var b=bulk(g,find());m.replaceChildren.apply(m,b.links);if(b.note)m.append(b.note)});
    return d;
  }

  // ---------- picking several media ----------
  function chosen(g){return Array.from(g.querySelectorAll(".dg-on"))}
  function picking(g,on){
    if(!on)chosen(g).forEach(function(i){mark(i,false)});
    g.classList.toggle("dg-picking",on);tell(g);
  }
  function mark(item,on){item.classList.toggle("dg-on",on);item.querySelector(".dg-check").setAttribute("aria-pressed",on)}
  function pick(item){
    var g=item.closest("dada-gallery");g.classList.add("dg-picking");
    mark(item,!item.classList.contains("dg-on"));tell(g);
  }
  function tell(g){
    var n=chosen(g).length,t=g.tray;t.hidden=!g.classList.contains("dg-picking");
    var b=bulk(g,chosen(g)),get=t.children[1];
    t.firstChild.textContent=many(n,words(g).picked);if(b.note)t.firstChild.append(b.note);
    b.links.forEach(function(a){a.prepend(icon(DOWN))});get.replaceChildren.apply(get,b.links);
  }
  function check(g,item){
    if(item.querySelector(".dg-check"))return;
    var b=el("button","dg-check"),s=el("span");b.type="button";b.setAttribute("aria-pressed","false");b.setAttribute("aria-label",words(g).pick+" : "+nameOf(item));
    s.append(icon(TICK));b.append(s);item.append(b);
  }
  function dress(g){
    var w=words(g),head=g.querySelector(".dg-head"),b=el("button","dg-btn dg-text",w.pick),t=el("div","dg-tray");
    items(g).forEach(function(i){check(g,i)});
    b.type="button";b.addEventListener("click",function(){picking(g,!g.classList.contains("dg-picking"))});
    t.hidden=true;t.append(el("span","dg-picked"),el("div","dg-get"),button("",w.stop,CROSS,function(){picking(g,false)}));
    g.tray=t;g.append(t);if(items(g).length>1)head.append(b,gather(g,function(){return items(g)}));
  }

  // ---------- one image or film, large, on a dark background ----------
  var view,now;
  function seen(g){return items(g).filter(function(i){return i.dataset.kind==="image"&&i.querySelector("a.dg-box")||i.hasAttribute("data-plays")})}
  function show(item){
    now=item;var g=item.closest("dada-gallery"),w=words(g),a=item.querySelector("a.dg-box"),all=seen(g),i=all.indexOf(item),name=nameOf(item),small=a.querySelector("img");
    var film=item.hasAttribute("data-plays"),big=el(film?"video":"img"),save=item.querySelector(".dg-dl");
    view.title.textContent=name;view.at.textContent=(i+1)+" / "+all.length;view.prev.disabled=i<1;view.next.disabled=i>all.length-2;
    save=save?save.cloneNode(true):el("span");save.open=false;
    if(save.matches(".dg-dl")){save.classList.add("dg-text");(save.querySelector("summary")||save).append(el("b",null,w.download))}
    view.save.replaceWith(save);view.save=save;
    big.style.setProperty("--a",item.style.getPropertyValue("--a"));
    if(film){
      big.controls=true;big.playsInline=true;big.setAttribute("aria-label",name);if(small)big.poster=small.src;
      // A film the browser cannot read opens in its own tab instead.
      big.onerror=function(){var l=link(el("a","dg-btn dg-text",w.bad+" "+w.open),a.href);if(view.pic===big){big.replaceWith(l);view.pic=l}};
    }else{
      big.alt=name;if(small)big.style.backgroundImage="url("+JSON.stringify(small.src)+")";
      big.onload=function(){big.style.background="none"};
    }
    if(view.pic.pause)view.pic.pause();
    big.src=a.href;view.pic.replaceWith(big);view.pic=big;
    if(film){var p=big.play();if(p)p.catch(function(){})}
    var strip=view.strip;Array.from(strip.children).forEach(function(b,n){
      if(n!==i)return b.removeAttribute("aria-current");
      b.setAttribute("aria-current","true");strip.scrollLeft=b.offsetLeft-strip.offsetLeft-(strip.clientWidth-b.offsetWidth)/2;
    });
  }
  function step(n){var all=seen(now.closest("dada-gallery")),i=all[all.indexOf(now)+n];if(i)show(i)}
  function enlarge(item){
    var g=item.closest("dada-gallery"),w=words(g),x=null;
    if(view)view.box.remove();
    var d=el("dialog","dg-view"),bar=el("div","dg-bar"),mid=el("div","dg-mid"),stage=el("div","dg-stage"),act=el("div","dg-do");
    view={box:d,title:el("span","dg-name"),at:el("span","dg-at"),save:el("span"),pic:el("img"),strip:el("div","dg-strip")};
    view.prev=button("dg-go dg-prev",w.prev,"M15 5l-7 7 7 7",function(){step(-1)});view.next=button("dg-go dg-next",w.next,"M9 5l7 7-7 7",function(){step(1)});
    act.append(view.save,button("",w.close,CROSS,function(){d.close()}));bar.append(view.title,view.at,act);
    stage.append(view.pic);mid.append(view.prev,stage,view.next);d.append(bar,mid,view.strip);
    var all=seen(g);view.strip.hidden=all.length<2;
    all.forEach(function(i){
      var b=el("button"),t=i.querySelector("img");b.type="button";b.setAttribute("aria-label",nameOf(i));b.style.setProperty("--a",i.style.getPropertyValue("--a"));
      if(t){var c=el("img");c.loading="lazy";c.alt="";c.src=t.src;b.append(c)}
      b.addEventListener("click",function(){show(i)});view.strip.append(b);
    });
    d.addEventListener("keydown",function(e){var n=e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0;if(n){e.preventDefault();step(n)}});
    // A click beside the image closes; a finger moved sideways goes to the next one.
    mid.addEventListener("click",function(e){if(e.target===stage||e.target===mid)d.close()});
    stage.addEventListener("touchstart",function(e){x=e.touches.length===1?e.touches[0].clientX:null},{passive:true});
    stage.addEventListener("touchend",function(e){var m=x===null?0:e.changedTouches[0].clientX-x;x=null;if(Math.abs(m)>50)step(m>0?-1:1)});
    d.addEventListener("close",function(){if(view.pic.pause)view.pic.pause();now.querySelector("a.dg-box").focus()});
    g.append(d);d.showModal();show(item);
  }

  document.addEventListener("click",function(e){
    var t=e.target;if(!t.closest)return;
    var menu=t.closest("details.dg-dl"),c=t.closest(".dg-check"),a=t.closest("dada-gallery a.dg-box");
    if(menu&&t.closest("a"))setTimeout(shut);else shut(menu);
    if(c)return pick(c.closest(".dg-item"));
    if(!a||e.defaultPrevented||e.metaKey||e.ctrlKey||e.shiftKey||e.button)return;
    var item=a.closest(".dg-item"),g=a.closest("dada-gallery");
    if(g.classList.contains("dg-picking")){e.preventDefault();pick(item)}
    else if(window.HTMLDialogElement&&seen(g).indexOf(item)>=0){e.preventDefault();enlarge(item)}
  });

  // ---------- media added after the page was published: same box as figure() and download() in the connector ----------
  function saving(u){return !u?null:u.indexOf("/id/media/")>0?u+"?download=1":u.indexOf("/id/api/mediatheque/items/")>0?u:null}
  function download(m,w,name){
    var l=web(m.light),o=web(m.original),light=l===o?null:saving(l),full=saving(o),W=Number(m.width)||0,H=Number(m.height)||0,dims=W&&H?W+" × "+H:"";
    function choice(a,v,href,n){a.dataset.v=v;a.dataset.bytes=Number(n)||0;return link(a,href)}
    function row(e,text,size,n){e.textContent=text;e.append(el("small",null,[size,Number(n)?weigh(Number(n),w):""].filter(Boolean).join(" · ")));return e}
    function named(e){e.title=w.download;e.setAttribute("aria-label",w.download+" : "+name);e.append(icon(DOWN));return e}
    if(!light&&!o&&!m.place)return null;
    if(!light&&full)return named(choice(el("a","dg-dl"),"full",full,m.bytes));
    var d=el("details","dg-dl"),menu=el("span","dg-menu");
    if(light)menu.append(row(choice(el("a"),"light",light,m.light_bytes),w.light,!dims?"":m.kind==="video"&&H>720?"720p":m.kind==="image"&&Math.max(W,H)>2048?"2048 px":dims,m.light_bytes));
    if(full)menu.append(row(choice(el("a"),"full",full,m.bytes),w.full,dims,m.bytes));
    else if(o)menu.append(row(link(el("a"),o),w.source,new URL(o).hostname));
    else if(m.place)menu.append(row(el("span"),w.full,w.on+" "+m.place));
    d.append(named(el("summary")),menu);return d;
  }
  function draw(g,m){
    var w=words(g),film=m.kind==="video",light=web(m.light),thumb=web(m.thumb),href=light||web(m.original),name=String(m.name||"");
    var f=el("figure","dg-item"),box=el(href?"a":"span","dg-box"),t=el("figcaption","dg-name",name),save=download(m,w,name);
    f.dataset.id=m.id;f.dataset.kind=m.kind;if(film&&light)f.setAttribute("data-plays","");f.style.setProperty("--a",Number(m.ratio)||1.5);
    if(href){link(box,href);box.setAttribute("aria-label",(film&&light?w.play:m.kind==="image"?w.see:w.open)+" : "+name)}
    if(thumb){var i=el("img");i.loading="lazy";i.decoding="async";i.alt="";i.src=thumb;box.append(i)}else box.append(el("span","dg-none",name));
    if(film){var s=Number(m.seconds)||0;box.append(el("span","dg-film",s?Math.floor(s/60)+":"+String(s%60).padStart(2,"0"):w.film))}
    t.title=name;f.append(box);if(save)f.append(save);f.append(t);check(g,f);return f;
  }
  function apply(g,list){
    var prefix="gallery:"+g.getAttribute("name")+":",at=g.dataset.at||"",w=words(g);
    list.filter(function(i){return i.scope==="shared"&&i.key.indexOf(prefix)===0}).sort(function(a,b){return a.seq-b.seq}).forEach(function(i){
      var id=i.key.slice(prefix.length),v=i.value,old=items(g).find(function(c){return c.dataset.id===id});
      // The version published since then already knows this media.
      if(old&&!old.added&&i.updated_at<at)return;
      // Nothing new: keep the box as it is, it may be picked or open.
      if(old&&old.added===i.updated_at)return;
      if(!v||v.removed){if(old)old.remove();return}
      v.id=id;var f=draw(g,v);f.added=i.updated_at||true;if(old)old.replaceWith(f);else g.append(f);
    });
    var n=function(k){return items(g).filter(function(i){return i.dataset.kind===k}).length};
    g.querySelector(".dg-count").textContent=[n("image")?many(n("image"),w.images):"",n("video")?many(n("video"),w.films):""].filter(Boolean).join(" · ");
    tell(g);
  }
  function start(){
    var all=Array.from(document.querySelectorAll("dada-gallery")),d=window.dada;
    all.forEach(dress);
    if(!all.length||!d||!d.available)return;
    function take(list){all.forEach(function(g){apply(g,list||[])})}
    // Someone without an account cannot read the page's data: they see the page as it was published.
    d.data.list("gallery:").then(take).then(function(){d.data.watch(take,{prefix:"gallery:"})}).catch(function(){});
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start);else start();
})();
`.trim();
