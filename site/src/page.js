(function(){
  var still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Fond pointillé : il s'éclaire autour du curseur.
  document.querySelectorAll(".canvas").forEach(function(c){
    c.addEventListener("pointermove", function(e){
      var r = c.getBoundingClientRect();
      c.style.setProperty("--mx", (e.clientX - r.left) + "px");
      c.style.setProperty("--my", (e.clientY - r.top) + "px");
      c.style.setProperty("--glow", "1");
    });
    c.addEventListener("pointerleave", function(){ c.style.setProperty("--glow", "0"); });
  });

  // Héros : Léa demande, l'agent répond, la version 4 arrive.
  var slide = document.getElementById("heroSlide"), chip = document.getElementById("verChip");
  var reply = document.getElementById("cmReply"), ok = document.getElementById("cmOk");
  if (slide) { function heroEnd(){ reply.classList.add("on"); ok.classList.add("on"); slide.classList.add("v3"); chip.textContent = "Version 4"; }
  if (still) heroEnd(); else {
    var hs = 0;
    setInterval(function(){
      hs = (hs + 1) % 6;
      reply.classList.toggle("on", hs >= 2); ok.classList.toggle("on", hs >= 3);
      slide.classList.toggle("v3", hs >= 2); chip.textContent = hs >= 2 ? "Version 4" : "Version 3";
    }, 1600);
  }
  }

})();
/*navactive*/(function(){
var links=[].slice.call(document.querySelectorAll("header nav a")),spy=[];
links.forEach(function(a){var h=a.getAttribute("href");if(h.charAt(0)!=="#")return;var s=document.getElementById(h.slice(1));if(s)spy.push([a,s])});
function upd(){var y=innerHeight*0.35;spy.forEach(function(p){var r=p[1].getBoundingClientRect(),on=r.top<y&&r.bottom>y;if(p[1].id==="top")on=scrollY<innerHeight*0.6;p[0].classList.toggle("on",on)})}
addEventListener("scroll",upd,{passive:true});upd();
})();
/*reveal*/(function(){
if(!("IntersectionObserver" in window)||(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches))return;
var sel=".head,.cells>.cell,.final,.note";
var els=[].slice.call(document.querySelectorAll(sel)).filter(function(e){var r=e.getBoundingClientRect();return r.top>innerHeight*0.9;});
if(!els.length)return;document.documentElement.classList.add("js-rvl");
els.forEach(function(e){var p=e.parentNode,i=[].indexOf.call(p.children,e);e.classList.add("rvl");e.style.setProperty("--d",(Math.min(i,5)*0.07)+"s");});
var io=new IntersectionObserver(function(es){es.forEach(function(x){if(x.isIntersecting){x.target.classList.add("rvl-in");io.unobserve(x.target);}});},{rootMargin:"0px 0px -8% 0px"});
els.forEach(function(e){io.observe(e);});
})();
/*anneau*/(function(){
var r=document.getElementById("ring");if(!r)return;
var src=[].slice.call(r.querySelectorAll(".rg-i"));
/* deux tours de cartes pour un anneau plein, comme la référence */
src.forEach(function(e){var w=e.querySelector(".win");if(w){var a=e.dataset.a||"Agent",box=document.createElement("span");box.className="agc-box";box.setAttribute("aria-hidden","true");box.innerHTML='<span class="agc"><i></i><svg viewBox="0 0 18 22"><path d="M2 1.5v16.2l4.3-4.1 2.9 6.6 2.9-1.3-2.9-6.5h6.1z"/></svg><b></b></span>';var g=box.firstChild;g.dataset.a=a;g.lastChild.textContent=a;w.appendChild(box)}});
src.forEach(function(e){var c=e.cloneNode(true);c.setAttribute("aria-hidden","true");c.tabIndex=-1;r.appendChild(c)});
var it=[].slice.call(r.querySelectorAll(".rg-i")),n=it.length,still=window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches;
var pos=0,fl=0,snap=null,lt=0,v=still?0:0.0022,hover=false,drag=null,moved=0,born=still?1:0,seen=still;
function ang(s){var a=Math.abs(s);return (s<0?-1:1)*62*(1-Math.exp(-a*0.6))}
function geo(s,W){var steps=24,x=0,z=0,du=Math.abs(s)/steps;for(var k=0;k<steps;k++){var t=ang((k+.5)*du)*Math.PI/180;x+=W*1.06*Math.cos(t)*du;z-=W*1.06*Math.sin(t)*du}return [s<0?-x:x,z]}
function ease(t){return 1-Math.pow(1-t,3)}
function draw(){var W=it[0].offsetWidth;it.forEach(function(e,i){
 var s=((i-pos)%n+n)%n;if(s>n/2)s-=n;
 var b=Math.max(0,Math.min(1,born*1.6-Math.abs(s)*0.12)),eb=ease(b),ss=s*eb;
 var g=geo(ss,W),a=ang(ss),hide=Math.abs(s)>4.6;
 e.style.transform="translate3d("+g[0].toFixed(1)+"px,"+(40*(1-eb)).toFixed(1)+"px,"+(g[1]-260*(1-eb)).toFixed(1)+"px) rotateY("+(-a).toFixed(2)+"deg)";
 e.style.opacity=hide?0:Math.min(eb,1-Math.max(0,Math.abs(s)-3.6));
 e.style.zIndex=100-Math.round(Math.abs(s)*10);e.style.pointerEvents=hide?"none":"";
 e.classList.toggle("on",Math.abs(s)<.5)})}
var last=performance.now();function tick(now){var dt=Math.min(64,now-last);last=now;
 if(seen&&born<1)born=Math.min(1,born+dt/1400);
 if(drag===null&&fl){pos+=fl*dt;fl*=Math.pow(.94,dt/16);if(Math.abs(fl)<.0006){fl=0;snap=Math.round(pos)}}
 else if(drag===null&&snap!==null){pos+=(snap-pos)*Math.min(1,dt/90);if(Math.abs(snap-pos)<.002){pos=snap;snap=null}}
 else if(!hover&&drag===null&&born>=1)pos+=v*dt/16;draw();requestAnimationFrame(tick)}
draw();requestAnimationFrame(tick);
if(!seen){var io=new IntersectionObserver(function(es){if(es[0].isIntersecting){seen=true;io.disconnect()}},{threshold:.25});io.observe(r)}
r.addEventListener("pointerenter",function(){hover=true});r.addEventListener("pointerleave",function(e){hover=false;if(e.pointerType==="mouse"){drag=null;r.classList.remove("drag")}});
r.addEventListener("pointerdown",function(e){drag=e.clientX;moved=0;fl=0;snap=null;lt=performance.now();r.classList.add("drag")});
/* au doigt, le glissé va plus vite et l'anneau continue sur son élan, puis se cale sur une carte */
addEventListener("pointermove",function(e){if(drag===null)return;var d=e.clientX-drag,t=performance.now(),dt=Math.max(8,t-lt);drag=e.clientX;lt=t;moved+=Math.abs(d);var dp=d/(it[0].offsetWidth*1.1)*(e.pointerType==="mouse"?1:1.8);pos-=dp;fl=fl*.4+(-dp/dt)*.6});
function up(){if(drag!==null){drag=null;r.classList.remove("drag");if(performance.now()-lt>120)fl=0;fl=Math.max(-.012,Math.min(.012,fl));if(!fl)snap=Math.round(pos)}}
addEventListener("pointerup",up);addEventListener("pointercancel",up);
var EN=document.documentElement.lang==="en";
var NAME={web:"Web",deck:"Deck",doc:"Doc",canvas:"Canvas",sheet:"Sheet"};
var LINE=EN?{web:"A free Web page: HTML, scripts, video. Shared with a link that never changes.",deck:"A slide deck, to edit by hand and export to PowerPoint or PDF.",doc:"A document written together. The agent suggests, the team accepts or rejects.",canvas:"An infinite board to lay every option side by side.",sheet:"A sheet with Table, Kanban and Timeline views. Agents fill it in."}:{web:"Une page Web libre : HTML, scripts, vidéo. Partagée par un lien qui ne change jamais.",deck:"Une présentation en slides, à retoucher à la main et à exporter en PowerPoint ou PDF.",doc:"Un document écrit à plusieurs. L'agent suggère, l'équipe accepte ou refuse.",canvas:"Un tableau infini pour poser toutes les pistes côte à côte.",sheet:"Un tableau avec vues Tableau, Kanban et Frise. Les agents le remplissent."};
var q=document.getElementById("qv"),tw=null,tm=[];
function clear(){clearInterval(tw);tm.forEach(clearTimeout);tm=[]}
/* la page se construit : la demande s'écrit, puis la page apparaît bande par bande */
function build(e){clear();var w=q.querySelector(".qv-w"),lv=e.querySelector(".lv");
 if(lv){var t0=q.querySelector(".qv-txt"),p0=e.dataset.p,j=0;q.querySelector(".qv-who").textContent=(EN?"Asked to ":"Demande à ")+e.dataset.a;q.classList.remove("done");
  w.innerHTML='<div class="bd lvq" style="aspect-ratio:4/3"></div>';var box=w.firstChild,c=lv.cloneNode(true);box.appendChild(c);
  if(still){t0.textContent=p0;box.classList.add("all");q.classList.add("done");return}
  t0.textContent="";tw=setInterval(function(){t0.textContent=p0.slice(0,++j);if(j>=p0.length){clearInterval(tw);box.classList.add("grow");tm.push(setTimeout(function(){q.classList.add("done")},1400))}},22);return}
 var img=e.querySelector("img").getAttribute("src"),B=7,h="";
 for(var k=0;k<B;k++)h+='<i style="top:'+(k*100/B)+'%;height:'+(100/B+.4)+'%;background-image:url('+img+');background-position:0 '+(k*100/(B-1))+'%"></i>';
 w.innerHTML='<div class="bd" style="aspect-ratio:4/3">'+h+'<span class="bd-cur">'+e.dataset.a+'</span></div>';
 var bd=w.firstChild,cur=bd.querySelector(".bd-cur"),txt=q.querySelector(".qv-txt"),p=e.dataset.p,i=0;
 q.querySelector(".qv-who").textContent=(EN?"Asked to ":"Demande à ")+e.dataset.a;q.classList.remove("done");
 if(still){txt.textContent=p;bd.classList.add("all");q.classList.add("done");return}
 txt.textContent="";tw=setInterval(function(){txt.textContent=p.slice(0,++i);if(i>=p.length){clearInterval(tw);
  [].forEach.call(bd.querySelectorAll("i"),function(b,k){tm.push(setTimeout(function(){b.classList.add("in");cur.style.top=((k+1)*100/B)+"%"},250+k*260))});
  tm.push(setTimeout(function(){q.classList.add("done")},250+B*260+300))}},22)}
it.forEach(function(e){e.addEventListener("click",function(){if(moved>6)return;var k=e.dataset.k;
 q.querySelector(".qv-t .fic").innerHTML=e.querySelector(".rg-l .fic").innerHTML;
 q.querySelector(".qv-t b").textContent=e.dataset.t+" · "+NAME[k];
 q.querySelector(".qv-t p").textContent=(EN?"Made by ":"Créé par ")+e.dataset.a+". "+LINE[k];
 var l=q.querySelector(".qv-t .btn");l.textContent=(EN?"See the format ":"Voir le format ")+NAME[k]+" →";l.href=(document.querySelector('a[href$="formats/web.html"]')||{getAttribute:function(){return "formats/web.html"}}).getAttribute("href").replace("web.html",k+".html");
 q.dataset.k=k;q.showModal();build(e)})});
q.addEventListener("close",function(){if(!q.open)clear()});
q.addEventListener("click",function(e){if(e.target===q)q.close()});
})();
/*formats*/(function(){
var t=[].slice.call(document.querySelectorAll(".fms .fm[data-f]"));if(!t.length)return;
t.forEach(function(a){a.addEventListener("click",function(e){e.preventDefault();var k=a.dataset.f;
 t.forEach(function(x){var on=x===a;x.classList.toggle("on",on);x.setAttribute("aria-selected",on?"true":"false")});
 [].forEach.call(document.querySelectorAll(".fpn"),function(p){p.classList.remove("on");if(p.dataset.f===k){void p.offsetWidth;p.classList.add("on")}})})});
})();
/*scene*/(function(){
var sc=document.getElementById("scene");if(!sc)return;
var ins=document.getElementById("scIns"),ver=document.getElementById("scVer"),word=document.documentElement.lang==="en"?"soft and bright":"douce et lumineuse",st=0,timer=null,typing=null;
var still=window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches;
function set(n){st=n;for(var i=1;i<=5;i++)sc.classList.toggle("s"+i,i<=n)}
function reset(){set(0);ins.textContent="";ver.textContent="Version 3";ver.classList.remove("new")}
function type(cb){var i=0;clearInterval(typing);typing=setInterval(function(){ins.textContent=word.slice(0,++i);if(i>=word.length){clearInterval(typing);cb&&cb()}},70)}
function accept(){clearTimeout(timer);sc.classList.add("s5");ver.textContent="Version 4";ver.classList.add("new");timer=setTimeout(run,3200)}
function refuse(){clearTimeout(timer);ins.textContent="";sc.classList.remove("s2","s3","s4");timer=setTimeout(run,1800)}
function run(){reset();
 timer=setTimeout(function(){set(1);
 timer=setTimeout(function(){set(2);type(function(){
 timer=setTimeout(function(){set(3);
 timer=setTimeout(function(){set(4);
 timer=setTimeout(accept,3200)},1600)},700)})},1500)},700)}
document.getElementById("scOk").addEventListener("click",accept);
document.getElementById("scNo").addEventListener("click",refuse);
if(still){set(4);ins.textContent=word;return}
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting&&!st){run();io.disconnect()}})},{threshold:.35});io.observe(sc);
})();
/*prix*/(function(){
var t=document.querySelector(".prt");if(!t)return;var c=t.closest(".prc");
t.addEventListener("click",function(e){var b=e.target.closest("button");if(!b)return;var p=b.dataset.p;
 [].forEach.call(t.children,function(x){x.classList.toggle("on",x===b)});
 [].forEach.call(c.querySelectorAll("[data-"+p+"]"),function(x){x.textContent=x.getAttribute("data-"+p)})});
})();
