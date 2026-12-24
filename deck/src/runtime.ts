/**
 * The small script inside every deck page. Plain browser JavaScript, no library,
 * because published pages cannot load scripts from other websites.
 * - Viewer: one large slide at a time in a sideways scroller, arrows, thumbnails, notes.
 * - Present: the same viewer full screen; keyboard, click and swipe.
 * - Edit (only when the page was served with a save address): click a text, change it, save.
 * - Fit: shrinks text on a slide that holds too much.
 */
export const RUNTIME_JS = String.raw`
(function(){
  var root=document.documentElement;
  var track=document.querySelector('.track');
  var frames=[].slice.call(document.querySelectorAll('.track .frame'));
  var strip=document.querySelector('.strip');
  var counts=[].slice.call(document.querySelectorAll('.count'));
  var progress=document.querySelector('.progress');
  var hud=document.querySelector('.hud');
  var notesT=document.querySelector('.notesbar .t');
  var speakerT=document.querySelector('.speaker .t');
  var toastEl=document.querySelector('.toast');
  var W={}; try{ W=JSON.parse(document.getElementById('dada-deck-words').textContent); }catch(e){}
  var deck=null; try{ deck=JSON.parse(document.getElementById('dada-deck-source').textContent); }catch(e){}
  var current=0, hideTimer=null, thumbs=[];
  // Inside someone else's page (a review page), make room for its buttons. Not in our own editor frame.
  if(root.getAttribute('data-save-url')!=='parent'){ try{ if(window.self!==window.top) root.classList.add('embedded'); }catch(e){ root.classList.add('embedded'); } }

  // ---------- text that holds too much shrinks ----------
  function fit(slide){
    var box=slide.querySelector('.in,.txt');
    if(!box) return 0;
    var f=1; slide.style.setProperty('--fit','1');
    var tol=Math.max(4,box.clientHeight*0.012);
    for(var i=0;i<14 && (box.scrollHeight>box.clientHeight+tol || box.scrollWidth>box.clientWidth+tol);i++){
      f=f*0.93; slide.style.setProperty('--fit',f.toFixed(3));
    }
    return f;
  }
  function fitAll(){
    frames.forEach(function(fr,k){
      var f=fit(fr.querySelector('.slide'));
      var t=thumbs[k]&&thumbs[k].querySelector('.slide'); if(t&&f) t.style.setProperty('--fit',f.toFixed(3));
    });
  }

  // ---------- thumbnails ----------
  function miniOf(fr){
    var mini=document.createElement('div'); mini.className='mini';
    var copy=fr.querySelector('.slide').cloneNode(true);
    copy.querySelectorAll('[data-f]').forEach(function(n){ n.removeAttribute('data-f'); n.removeAttribute('contenteditable'); n.removeAttribute('spellcheck'); });
    copy.querySelectorAll('[id]').forEach(function(n){ n.removeAttribute('id'); });
    copy.setAttribute('aria-hidden','true');
    mini.appendChild(copy);
    return mini;
  }
  function refreshThumb(k){
    var t=thumbs[k], fr=frames[k]; if(!t||!fr) return;
    var f=fit(fr.querySelector('.slide'));
    var m=miniOf(fr); t.replaceChild(m,t.querySelector('.mini'));
    if(f) m.querySelector('.slide').style.setProperty('--fit',f.toFixed(3));
  }
  var dragFrom=-1;
  function buildStrip(){
    if(!strip) return;
    strip.innerHTML=''; thumbs=[];
    var edit=editing();
    frames.forEach(function(fr,k){
      var b=document.createElement('div'); b.className='thumb'; b.tabIndex=0; b.setAttribute('role','button');
      b.setAttribute('aria-label',(k+1)+' / '+frames.length);
      var n=document.createElement('span'); n.className='num'; n.textContent=String(k+1);
      b.appendChild(miniOf(fr)); b.appendChild(n);
      b.addEventListener('click',function(){ go(k); });
      b.addEventListener('keydown',function(e){ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); go(k); } });
      if(edit){
        var more=document.createElement('button'); more.type='button'; more.className='more'; more.textContent='…';
        more.setAttribute('aria-label',W.slideMenu||''); more.title=W.slideMenu||'';
        more.addEventListener('click',function(e){ e.stopPropagation(); go(k); slideMenu(more,k); });
        b.appendChild(more);
        b.draggable=true;
        b.addEventListener('dragstart',function(e){ dragFrom=k; b.classList.add('dragging'); try{ e.dataTransfer.setData('text/plain',String(k)); e.dataTransfer.effectAllowed='move'; }catch(err){} });
        b.addEventListener('dragend',function(){ b.classList.remove('dragging'); thumbs.forEach(function(t){ t.classList.remove('drop-before','drop-after'); }); });
        b.addEventListener('dragover',function(e){
          if(dragFrom<0) return; e.preventDefault();
          var r=b.getBoundingClientRect(), after=e.clientX>r.left+r.width/2;
          thumbs.forEach(function(t){ t.classList.remove('drop-before','drop-after'); });
          b.classList.add(after?'drop-after':'drop-before');
        });
        b.addEventListener('drop',function(e){
          e.preventDefault(); if(dragFrom<0) return;
          var r=b.getBoundingClientRect(), after=e.clientX>r.left+r.width/2;
          var to=k+(after?1:0); if(dragFrom<to) to--; var from=dragFrom; dragFrom=-1;
          moveTo(from,to);
        });
      }
      strip.appendChild(b); thumbs.push(b);
    });
    if(edit){
      var add=document.createElement('button'); add.type='button'; add.className='add'; add.textContent='+';
      add.setAttribute('aria-label',W.addSlide||''); add.title=W.addSlide||'';
      add.addEventListener('click',function(){ openMenu(add,[{head:W.addAfter}].concat(layoutItems(current))); });
      strip.appendChild(add);
    }
    thumbs.forEach(function(t,k){ t.classList.toggle('on',k===current); });
  }

  // ---------- moving between slides ----------
  function width(){ return track.clientWidth||1; }
  function go(i,instant){
    i=Math.max(0,Math.min(frames.length-1,i));
    track.scrollTo({left:i*width(),behavior:instant?'auto':'smooth'});
    setCurrent(i);
  }
  function setCurrentForce(){ var c=current; current=-1; setCurrent(Math.max(0,c)); }
  function setCurrent(i){
    if(i===current) return;
    if(notesT&&editing()){ var was=notesT.getAttribute('data-slide'); if(was&&touched[was]) notesStash[was]=textOf(notesT,'notes'); }
    current=i;
    counts.forEach(function(c){ c.textContent=(i+1)+' / '+frames.length; });
    thumbs.forEach(function(t,k){ t.classList.toggle('on',k===i); });
    var on=thumbs[i]; if(on&&strip){ var l=on.offsetLeft-strip.clientWidth/2+on.clientWidth/2; strip.scrollTo({left:l,behavior:'smooth'}); }
    document.querySelectorAll('.nav.prev').forEach(function(b){ b.disabled=i===0; });
    document.querySelectorAll('.nav.next').forEach(function(b){ b.disabled=i===frames.length-1; });
    if(progress) progress.style.width=((i+1)/frames.length*100)+'%';
    showNotes();
    var id=frames[i].getAttribute('data-id');
    try{ history.replaceState(null,'','#'+(presenting()?'present/':'')+id); }catch(e){}
    tell({type:'dada-deck:slide',id:id});
  }
  var notesStash={};
  function showNotes(){
    var src=frames[current].querySelector('.notes');
    var html=src?src.innerHTML.trim():'';
    if(speakerT) speakerT.innerHTML=html||'<p style="opacity:.6">—</p>';
    if(!notesT) return;
    if(editing()){
      var id=frames[current].getAttribute('data-id');
      notesT.setAttribute('data-f','notes');
      notesT.setAttribute('data-slide',id);
      var v=notesStash[id]!==undefined?notesStash[id]:raw(id,'notes');
      notesT.innerHTML=blk(v);
      if(!presenting()) notesT.setAttribute('contenteditable','true');
    }else{
      notesT.removeAttribute('data-f'); notesT.removeAttribute('contenteditable');
      notesT.innerHTML=html||'<p class="empty">'+(W.noNotes||'')+'</p>';
    }
  }
  var scrollT=null;
  track.addEventListener('scroll',function(){
    clearTimeout(scrollT);
    scrollT=setTimeout(function(){ setCurrent(Math.round(track.scrollLeft/width())); },60);
  },{passive:true});

  // ---------- presenting ----------
  function presenting(){ return root.classList.contains('presenting'); }
  function present(){
    if(editing()){ if(document.activeElement&&document.activeElement.blur) document.activeElement.blur(); setEditable(false); hideFmt(); }
    root.classList.add('presenting');
    if(root.requestFullscreen && !document.fullscreenElement){ root.requestFullscreen().catch(function(){}); }
    setTimeout(function(){ go(current,true); fitAll(); },60);
    poke();
  }
  function stop(){
    root.classList.remove('presenting','show-notes');
    if(editing()) setEditable(true);
    if(document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function(){});
    setTimeout(function(){ go(current,true); fitAll(); },60);
  }
  function poke(){ if(!hud) return; hud.classList.add('show'); clearTimeout(hideTimer); hideTimer=setTimeout(function(){hud.classList.remove('show');},1800); }

  // ---------- editing in place (editor page only) ----------
  // No mode: in the editor page every text is editable at once. Changes save by themselves a moment
  // after typing stops, as a new version. "Annuler" (⌘⇧Z) brings back the text before the last save.
  var saveUrl=root.getAttribute('data-save-url');
  var baseVersion=root.getAttribute('data-base-version');
  var host=saveUrl==='parent'; // edits go to the page around this frame
  var statusEl=document.querySelector('.status');
  var undoBtn=document.querySelector('[data-act=undo]');
  var fmt=document.querySelector('.fmt');
  var menu=document.querySelector('.menu');
  var touched={}; // slideId -> true when one of its texts changed since the last save
  var undoStack=[]; // [{id, fields}] the values before each save
  var saving=false, again=false, saveT=null, unsavedNow=false;
  function tell(msg){ if(host&&window.parent!==window) window.parent.postMessage(msg,'*'); }
  function editing(){ return root.classList.contains('editing'); }
  function slideData(id){ return deck&&deck.slides.filter(function(s){return s.id===id;})[0]; }
  function raw(id,path){
    var s=slideData(id); if(!s) return '';
    var parts=path.split('.'), v=s;
    for(var i=0;i<parts.length && v!=null;i++) v=v[parts[i]];
    return v==null?'':String(v);
  }
  function esc(t){ return String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  // The same light formatting as the server: **bold**, *italic*, code, [link](https://…).
  function inl(t){
    var codes=[], o=esc(t).replace(/\x60([^\x60]+)\x60/g,function(m,c){ codes.push(c); return '\u0000'+(codes.length-1)+'\u0000'; });
    o=o.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,function(m,l,u){ return /^(https?:\/\/|mailto:)/i.test(u.replace(/&amp;/g,'&'))?'<a href="'+u+'" target="_blank" rel="noopener noreferrer">'+l+'</a>':m; });
    o=o.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g,'$1<em>$2</em>');
    return o.replace(/\u0000(\d+)\u0000/g,function(m,i){ return '<code>'+codes[+i]+'</code>'; }).replace(/\n/g,'<br>');
  }
  function blk(t){ return t.split(/\n\s*\n/).map(function(p){return p.trim();}).filter(Boolean).map(function(p){ return '<p>'+inl(p)+'</p>'; }).join(''); }
  function isBlock(path){ return path==='body'||path==='notes'||/^columns\.\d+\.body$/.test(path); }
  function isFree(path){ return /^html\./.test(path); }
  // What a person typed (rich text) back to the deck's light formatting.
  function md(node){
    var out='';
    node.childNodes.forEach(function(n){
      if(n.nodeType===3){ out+=n.nodeValue.replace(/ /g,' '); return; }
      if(n.nodeType!==1) return;
      var tag=n.tagName, inner=md(n);
      var st=n.style||{}, bold=tag==='B'||tag==='STRONG'||(+st.fontWeight>=600)||st.fontWeight==='bold', it=tag==='I'||tag==='EM'||st.fontStyle==='italic';
      if(tag==='BR'){ out+='\n'; return; }
      if(tag==='A'&&n.getAttribute('href')&&inner.trim()){ out+='['+inner+']('+n.getAttribute('href')+')'; return; }
      if(tag==='CODE'){ out+='\x60'+inner+'\x60'; return; }
      if(bold&&inner.trim()) inner='**'+inner.trim()+'**'+(/\s$/.test(inner)?' ':'');
      if(it&&inner.trim()) inner='*'+inner.trim()+'*'+(/\s$/.test(inner)?' ':'');
      if(tag==='P'||tag==='DIV'||tag==='LI'){ out+=(out&&!/\n$/.test(out)?'\n':'')+inner+'\n'; return; }
      out+=inner;
    });
    return out;
  }
  function textOf(el,path){
    var t=md(el).replace(/\*\*\*\*/g,'');
    t=isBlock(path)?t.replace(/\n{2,}/g,'\n\n').replace(/\n(?!\n)/g,'\n\n').replace(/\n{3,}/g,'\n\n'):t.replace(/\n+/g,' ');
    return t.replace(/[ \t]+\n/g,'\n').trim();
  }
  function fieldOf(el){
    var fr=el.closest('.frame');
    var id=fr?fr.getAttribute('data-id'):el.getAttribute('data-slide');
    return {id:id,path:el.getAttribute('data-f')};
  }
  // ---------- free HTML slides ----------
  // Their texts have no field of their own. Each one gets a number (data-f="html.3") and a link to the same
  // text in a copy of the slide's HTML. Only the texts a person changes are written into that copy, so the
  // rest of the slide is saved as the agent wrote it.
  var free={}; // slideId -> {box, copy, texts:[{el, node, last}], changed}
  var INLINE=/^(A|ABBR|B|BR|CITE|CODE|DEL|EM|I|INS|KBD|MARK|Q|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|WBR)$/;
  var NO_TEXT=/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SVG|MATH|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|TEXTAREA|SELECT|BUTTON|INPUT)$/i;
  function onlyInline(el){ return [].every.call(el.querySelectorAll('*'),function(n){ return INLINE.test(n.tagName); }); }
  // The texts of a slide, in order: an element that holds words, or loose words beside blocks and images.
  function textsIn(node,out){
    var kids=[].slice.call(node.childNodes);
    var words=kids.some(function(n){ return n.nodeType===3&&n.nodeValue.trim(); });
    if(words&&node.nodeType===1&&!node.classList.contains('free')&&onlyInline(node)){ out.push(node); return out; }
    kids.forEach(function(n){
      if(n.nodeType===3){ if(n.nodeValue.trim()) out.push(n); }
      else if(n.nodeType===1&&!NO_TEXT.test(n.tagName)) textsIn(n,out);
    });
    return out;
  }
  function wrapText(n){ var w=document.createElement('span'); n.parentNode.replaceChild(w,n); w.appendChild(n); return w; }
  function prepareFree(id){
    var s=slideData(id), fr=frames.filter(function(f){return f.getAttribute('data-id')===id;})[0];
    var box=fr&&fr.querySelector('.slide .free'); if(!s||!s.html||!box) return;
    var t=document.createElement('template'); t.innerHTML=s.html;
    var there=textsIn(t.content,[]), here=textsIn(box,[]);
    delete free[id];
    if(there.length!==here.length) return; // the slide's own script rewrote it: leave it to the agent
    var f=free[id]={copy:t,texts:[],changed:false};
    here.forEach(function(n,k){
      if(n.nodeType!==there[k].nodeType||n.textContent!==there[k].textContent) return;
      var el=n.nodeType===3?wrapText(n):n;
      el.setAttribute('data-f','html.'+k);
      f.texts.push({el:el,node:there[k],last:el.innerHTML});
    });
  }
  function freeHtml(id){
    var f=free[id]; if(!f) return undefined;
    f.texts.forEach(function(x){
      var now=x.el.innerHTML; if(now===x.last) return;
      if(x.node.nodeType===3) x.node=wrapText(x.node);
      // The browser leaves a line break of its own at the end after Enter.
      x.node.innerHTML=x.el.textContent.trim()?(/<br>$/.test(x.last)?now:now.replace(/<br>$/,'')):'';
      x.last=now; f.changed=true;
    });
    return f.changed?f.copy.innerHTML:undefined;
  }
  function editableEls(){ return [].slice.call(document.querySelectorAll('.track .slide [data-f]')); }
  function setEditable(on){
    editableEls().forEach(function(el){ if(on){ el.setAttribute('contenteditable','true'); el.setAttribute('spellcheck','true'); } else el.removeAttribute('contenteditable'); });
    if(notesT){ if(on) notesT.setAttribute('contenteditable','true'); else notesT.removeAttribute('contenteditable'); }
  }
  function startEdit(){
    if(!saveUrl||!deck||editing()) return;
    root.classList.add('editing');
    deck.slides.forEach(function(s){ if(s.layout==='html') prepareFree(s.id); });
    setEditable(true);
    var nb=document.querySelector('.notesbar'); if(nb) nb.open=true;
    showNotes(); buildStrip(); setCurrentForce(); status('');
  }
  function status(kind,msg){
    if(!statusEl) return;
    statusEl.className='status'+(kind?' '+kind:'');
    statusEl.textContent=msg!==undefined?msg:kind==='saving'?(W.saving||''):kind==='error'?'':(W.allSaved||'');
  }
  var toastT=null;
  function toast(msg,bad){
    if(!toastEl) return;
    toastEl.textContent=msg; toastEl.className='toast show'+(bad?' error':'');
    clearTimeout(toastT); toastT=setTimeout(function(){ toastEl.classList.remove('show'); },bad?6000:2500);
  }
  function markDirty(){ unsavedNow=true; tell({type:'dada-deck:dirty',dirty:true}); clearTimeout(saveT); saveT=setTimeout(save,900); }
  document.addEventListener('input',function(e){
    var el=e.target; if(!editing()||!el.closest) return;
    el=el.closest('[data-f]'); if(!el) return;
    var f=fieldOf(el); if(!f.id) return;
    touched[f.id]=true; markDirty();
  });
  document.addEventListener('focusout',function(e){
    var el=e.target; if(!editing()||!el.matches||!el.matches('[data-f]')) return;
    if(unsavedNow){ clearTimeout(saveT); save(); }
  });
  // One slide's fields as they read now on screen (lists and columns are read whole, in order).
  function fieldsNow(id){
    var fr=frames.filter(function(f){return f.getAttribute('data-id')===id;})[0]; if(!fr) return {};
    var s=slideData(id)||{}, fields={};
    fr.querySelectorAll('.slide [data-f]').forEach(function(el){
      var path=el.getAttribute('data-f');
      if(/^(bullets|columns|html)\./.test(path)) return;
      fields[path]=textOf(el,path);
    });
    var lis=fr.querySelectorAll('.slide [data-f^="bullets."]');
    if(lis.length||s.bullets) fields.bullets=[].map.call(lis,function(el){ return textOf(el,'bullets'); }).filter(function(b){ return b!==''; });
    if(s.columns) fields.columns=s.columns.map(function(c,k){
      var h=fr.querySelector('[data-f="columns.'+k+'.heading"]'), b=fr.querySelector('[data-f="columns.'+k+'.body"]');
      var o={body:b?textOf(b,'columns.'+k+'.body'):c.body}; if(h) o.heading=textOf(h,'heading'); else if(c.heading) o.heading=c.heading; return o;
    });
    var html=freeHtml(id); if(html!==undefined) fields.html=html;
    if(notesT&&notesT.getAttribute('data-slide')===id) fields.notes=textOf(notesT,'notes');
    else if(notesStash[id]!==undefined) fields.notes=notesStash[id];
    // Only what changed.
    Object.keys(fields).forEach(function(k){ if(JSON.stringify(fields[k])===JSON.stringify(s[k]===undefined?(k==='bullets'?[]:''):s[k])) delete fields[k]; });
    return fields;
  }
  function send(payload){
    return host
      ? new Promise(function(resolve){
          function onReply(e){
            if(e.source!==window.parent||!e.data||e.data.type!=='dada-deck:saved') return;
            window.removeEventListener('message',onReply);
            resolve({ok:!!e.data.ok,b:e.data});
          }
          window.addEventListener('message',onReply);
          tell({type:'dada-deck:save',payload:payload});
        })
      : fetch(saveUrl,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
          .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(b){ return {ok:r.ok,b:b}; }); });
  }
  function save(extraOps,thenReloadAt,skipUndo){
    if(!saveUrl) return Promise.resolve(false);
    if(saving){ again=true; return Promise.resolve(false); }
    clearTimeout(saveT);
    var edits=[], before=[];
    Object.keys(touched).forEach(function(id){
      var fields=fieldsNow(id); if(!Object.keys(fields).length) return;
      var s=slideData(id), prev={};
      Object.keys(fields).forEach(function(k){ prev[k]=s[k]===undefined?'':JSON.parse(JSON.stringify(s[k])); });
      edits.push({op:'update_slide',id:id,fields:fields}); before.push({id:id,fields:prev,now:fields});
    });
    touched={};
    if(extraOps) edits=edits.concat(extraOps);
    if(!edits.length){ unsavedNow=false; tell({type:'dada-deck:dirty',dirty:false}); status(''); return Promise.resolve(true); }
    saving=true; status('saving');
    return send({base_version:baseVersion,edits:edits}).then(function(res){
      saving=false;
      if(!res.ok){ status('error',(W.failed||'')+' '+(res.b.error||'?')); toast((W.failed||'')+' '+(res.b.error||'?'),true); return false; }
      if(res.b.version_id) baseVersion=res.b.version_id;
      tell({type:'dada-deck:changed',version_number:res.b.version_number});
      before.forEach(function(c){ var s=slideData(c.id); Object.keys(c.now).forEach(function(k){ if(c.now[k]===''||(Array.isArray(c.now[k])&&!c.now[k].length&&k!=='bullets')) delete s[k]; else s[k]=c.now[k]; }); });
      if(before.length&&!skipUndo){ undoStack.push(before.map(function(c){ return {id:c.id,fields:c.fields}; })); }
      if(undoBtn) undoBtn.disabled=!undoStack.length;
      before.forEach(function(c){ delete notesStash[c.id]; });
      unsavedNow=false; tell({type:'dada-deck:dirty',dirty:false}); status('');
      refreshThumb(current);
      if(thenReloadAt){ reloadAt(thenReloadAt); return true; }
      if(again){ again=false; save(); }
      return true;
    }).catch(function(err){ saving=false; status('error',(W.failed||'')+' '+err.message); return false; });
  }
  function reloadAt(id){
    status('saving',W.changing||'');
    if(host){ tell({type:'dada-deck:reload',id:id}); return; }
    location.replace(location.pathname+location.search+'#'+id); location.reload();
  }
  // Puts saved values back on screen (used by undo).
  function showField(id,path,value){
    var fr=frames.filter(function(f){return f.getAttribute('data-id')===id;})[0]; if(!fr) return;
    if(path==='bullets'){
      var ul=fr.querySelector('.slide ul'); if(!ul) return;
      ul.innerHTML=(value||[]).map(function(b,k){ return '<li data-f="bullets.'+k+'" contenteditable="true">'+inl(b)+'</li>'; }).join('');
      return;
    }
    if(path==='columns'){ (value||[]).forEach(function(c,k){ showField(id,'columns.'+k+'.heading',c.heading||''); showField(id,'columns.'+k+'.body',c.body||''); }); return; }
    if(path==='html'){
      var box=fr.querySelector('.slide .free'), s=slideData(id); if(!box||!s) return;
      box.innerHTML=value||''; s.html=value||''; prepareFree(id); setEditable(true); return;
    }
    var el=fr.querySelector('[data-f="'+path+'"]'); if(el) el.innerHTML=isBlock(path)?blk(value||''):inl(value||'');
    if(path==='notes'&&id===frames[current].getAttribute('data-id')) showNotes();
  }
  function undo(){
    if(!undoStack.length||saving) return;
    var last=undoStack.pop();
    last.forEach(function(c){ Object.keys(c.fields).forEach(function(k){ showField(c.id,k,c.fields[k]); }); });
    fitAll();
    var ops=last.map(function(c){ return {op:'update_slide',id:c.id,fields:c.fields}; });
    save(ops,null,true).then(function(ok){
      if(!ok) return;
      last.forEach(function(c){ var s=slideData(c.id); Object.keys(c.fields).forEach(function(k){ if(c.fields[k]==='') delete s[k]; else s[k]=c.fields[k]; }); });
      if(undoBtn) undoBtn.disabled=!undoStack.length;
    });
  }
  // Lists: Enter adds a point after this one, Backspace in an empty point removes it.
  document.addEventListener('keydown',function(e){
    var el=e.target; if(!editing()||!el.matches||!el.matches('[data-f][contenteditable]')) return;
    var path=el.getAttribute('data-f');
    if(e.key==='Enter'&&!e.shiftKey){
      if(/^bullets\./.test(path)){
        e.preventDefault();
        var li=document.createElement('li'); li.setAttribute('data-f','bullets.new'); li.setAttribute('contenteditable','true'); li.innerHTML='<br>';
        el.parentNode.insertBefore(li,el.nextSibling); renumber(el.parentNode); li.focus();
        touched[fieldOf(el).id]=true; markDirty(); return;
      }
      if(isFree(path)){ e.preventDefault(); document.execCommand('insertLineBreak'); return; }
      if(!isBlock(path)){ e.preventDefault(); el.blur(); return; }
    }
    if(e.key==='Backspace'&&/^bullets\./.test(path)&&el.textContent===''){
      var ul=el.parentNode, prev=el.previousElementSibling||el.nextElementSibling;
      if(ul.children.length>1){ e.preventDefault(); touched[fieldOf(el).id]=true; el.remove(); renumber(ul); if(prev){ prev.focus(); caretEnd(prev); } markDirty(); }
    }
  },true);
  function renumber(ul){ [].forEach.call(ul.children,function(li,k){ li.setAttribute('data-f','bullets.'+k); }); }
  function caretEnd(el){ try{ var r=document.createRange(); r.selectNodeContents(el); r.collapse(false); var sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }catch(err){} }
  // Pasted text arrives as plain text.
  document.addEventListener('paste',function(e){
    var el=e.target&&e.target.closest&&e.target.closest('[data-f][contenteditable]'); if(!el) return;
    e.preventDefault(); var t=(e.clipboardData||window.clipboardData).getData('text/plain');
    document.execCommand('insertText',false,isBlock(el.getAttribute('data-f'))?t:t.replace(/\s*\n\s*/g,' '));
  });

  // ---------- format bar, above the text being edited ----------
  var fmtField=null, savedRange=null;
  function placeFmt(){
    if(!fmt||!fmtField) return;
    var sel=window.getSelection(), r=null;
    if(sel.rangeCount&&fmtField.contains(sel.anchorNode)){ var rr=sel.getRangeAt(0).getBoundingClientRect(); if(rr.width||rr.height) r=rr; }
    var box=r||fmtField.getBoundingClientRect();
    fmt.hidden=false;
    var w=fmt.offsetWidth, h=fmt.offsetHeight;
    var x=Math.max(8,Math.min(window.innerWidth-w-8,box.left+box.width/2-w/2));
    var y=box.top-h-10; if(y<52) y=Math.min(window.innerHeight-h-8,(r||fmtField.getBoundingClientRect()).bottom+10);
    fmt.style.left=x+'px'; fmt.style.top=y+'px';
    var heavy=+getComputedStyle(fmtField).fontWeight>=600; // titles are bold already
    fmt.querySelector('[data-fmt=bold]').hidden=heavy;
    fmt.querySelector('[data-fmt=bold]').classList.toggle('on',document.queryCommandState('bold'));
    fmt.querySelector('[data-fmt=italic]').classList.toggle('on',document.queryCommandState('italic'));
  }
  function hideFmt(){ if(fmt){ fmt.hidden=true; fmt.classList.remove('commenting'); fmt.querySelectorAll('input').forEach(function(i){ i.hidden=true; i.value=''; }); } fmtField=null; commentOn=null; }
  document.addEventListener('focusin',function(e){
    if(!editing()) return;
    var el=e.target.closest&&e.target.closest('[data-f][contenteditable]');
    if(el){ fmtField=el; placeFmt(); }
  });
  document.addEventListener('selectionchange',function(){ if(fmtField&&document.activeElement===fmtField) placeFmt(); });
  document.addEventListener('focusout',function(e){
    setTimeout(function(){ var a=document.activeElement; if(fmt&&!fmt.contains(a)&&!(a&&a.closest&&a.closest('[data-f][contenteditable]'))) hideFmt(); },0);
  });
  track.addEventListener('scroll',function(){ if(fmtField) placeFmt(); },{passive:true});
  function linkMode(){
    var sel=window.getSelection(); if(!fmtField||!sel.rangeCount) return;
    savedRange=sel.getRangeAt(0).cloneRange();
    var i=fmt.querySelector('input.l'); i.hidden=false; i.focus();
  }
  // ---------- comments (saved by the page around, as real library comments pinned to the text) ----------
  var commentOn=null, commentQuote='';
  function commentMode(target){
    if(!fmt||!fmt.querySelector('[data-fmt=comment]')) return;
    var sel=window.getSelection();
    commentOn=target||fmtField; if(!commentOn) return;
    commentQuote=(sel.rangeCount&&commentOn.contains(sel.anchorNode)&&!sel.isCollapsed?String(sel):commentOn.innerText).replace(/\s+/g,' ').trim().slice(0,300);
    if(!fmtField){ fmtField=commentOn; placeFmt(); }
    fmt.classList.add('commenting');
    var i=fmt.querySelector('input.c'); i.hidden=false; i.focus();
  }
  function selectorOf(el){
    var fr=el.closest('.frame'); if(!fr) return null;
    var base='#slide-'+fr.getAttribute('data-id');
    var f=el.getAttribute('data-f');
    // A text of a free slide has no field in the published page: point at the slide, the quote says which text.
    return f&&!isFree(f)?base+' [data-f="'+f+'"]':base+' > section';
  }
  function sendComment(body){
    var el=commentOn; if(!el||!body) return;
    var payload={selector:selectorOf(el),tag:el.tagName.toLowerCase(),quote:commentQuote,body:body,slide:(el.closest('.frame')||{}).getAttribute&&el.closest('.frame').getAttribute('data-id')};
    if(!host){ toast((W.failed||'')+' ?',true); return; }
    function onReply(e){
      if(e.source!==window.parent||!e.data||e.data.type!=='dada-deck:commented') return;
      window.removeEventListener('message',onReply);
      if(e.data.ok) toast(W.commented||''); else toast((W.failed||'')+' '+(e.data.error||'?'),true);
    }
    window.addEventListener('message',onReply);
    tell({type:'dada-deck:comment',payload:payload});
  }
  if(fmt){
    fmt.addEventListener('mousedown',function(e){ if(e.target.tagName!=='INPUT') e.preventDefault(); });
    fmt.querySelectorAll('[data-fmt]').forEach(function(b){
      b.addEventListener('click',function(){
        var a=b.getAttribute('data-fmt');
        if(a==='link') return linkMode();
        if(a==='comment') return commentMode();
        document.execCommand(a==='clear'?'removeFormat':a,false,null);
        if(a==='clear') document.execCommand('unlink',false,null);
        placeFmt();
      });
    });
    var cinput=fmt.querySelector('input.c');
    cinput.addEventListener('keydown',function(e){
      if(e.key==='Escape'){ e.preventDefault(); var back=commentOn; hideFmt(); if(back&&back.isContentEditable) back.focus(); return; }
      if(e.key!=='Enter'||!cinput.value.trim()) return;
      e.preventDefault(); sendComment(cinput.value.trim()); var back2=commentOn; hideFmt(); if(back2&&back2.isContentEditable) back2.focus();
    });
    var input=fmt.querySelector('input.l');
    input.addEventListener('keydown',function(e){
      if(e.key==='Escape'){ e.preventDefault(); input.hidden=true; if(fmtField){ fmtField.focus(); } return; }
      if(e.key!=='Enter') return;
      e.preventDefault();
      var url=input.value.trim(); if(url&&!/^(https?:|mailto:)/i.test(url)) url='https://'+url;
      var field=fmtField; input.hidden=true; input.value='';
      if(!field) return;
      field.focus();
      var sel=window.getSelection(); if(savedRange){ sel.removeAllRanges(); sel.addRange(savedRange); }
      if(url){ if(sel.isCollapsed) document.execCommand('insertHTML',false,'<a href="'+esc(url)+'">'+esc(url)+'</a>'); else document.execCommand('createLink',false,url); }
      else document.execCommand('unlink',false,null);
    });
  }

  // ---------- slides by hand: add, duplicate, delete, move ----------
  function newId(){ return 's'+Date.now().toString(36).slice(-5)+Math.random().toString(36).slice(2,4); }
  var TEMPLATES={
    title:function(){ return {layout:'title',title:W.tTitle,subtitle:W.tSub}; },
    bullets:function(){ return {layout:'bullets',title:W.tTitle,bullets:[W.tPoint1,W.tPoint2]}; },
    columns:function(){ return {layout:'columns',title:W.tTitle,columns:[{heading:W.tLeft,body:W.tText},{heading:W.tRight,body:W.tText}]}; },
    quote:function(){ return {layout:'quote',quote:W.tQuote,author:W.tAuthor}; },
    section:function(){ return {layout:'section',title:W.tSection}; },
    stat:function(){ return {layout:'stat',value:W.tValue,label:W.tLabel}; }
  };
  var LAYOUTS=[['title','lTitle'],['bullets','lBullets'],['columns','lColumns'],['quote','lQuote'],['section','lSection'],['stat','lStat']];
  function idAt(k){ return frames[k]&&frames[k].getAttribute('data-id'); }
  function change(ops,goTo){ save(ops,goTo); }
  function addAfter(k,layout){ var s=TEMPLATES[layout](); s.id=newId(); change([{op:'insert_slide',after:idAt(k)||undefined,slide:s}],s.id); }
  function duplicate(k){ var s=JSON.parse(JSON.stringify(slideData(idAt(k)))); s.id=newId(); change([{op:'insert_slide',after:idAt(k),slide:s}],s.id); }
  function removeAt(k){ if(frames.length<2) return; var stay=idAt(k+1)||idAt(k-1); change([{op:'delete_slide',id:idAt(k)}],stay); }
  function moveTo(k,to){ // to = index it should end up at
    if(to<0||to>=frames.length||to===k) return;
    var ids=frames.map(function(f){return f.getAttribute('data-id');}); var id=ids.splice(k,1)[0]; ids.splice(to,0,id);
    change([{op:'move_slide',id:id,after:to===0?null:ids[to-1]}],id);
  }
  function openMenu(anchor,items){
    if(!menu) return;
    menu.innerHTML='';
    items.forEach(function(it){
      if(it==='-'){ var hr=document.createElement('div'); hr.className='sep'; menu.appendChild(hr); return; }
      if(it.head){ var h=document.createElement('div'); h.className='head'; h.textContent=it.head; menu.appendChild(h); return; }
      var b=document.createElement('button'); b.type='button'; b.setAttribute('role','menuitem'); b.textContent=it.label;
      if(it.danger) b.className='danger'; if(it.disabled) b.disabled=true;
      b.addEventListener('click',function(e){ e.stopPropagation(); closeMenu(); it.run(); });
      menu.appendChild(b);
    });
    menu.hidden=false;
    var r=anchor.getBoundingClientRect(), mh=menu.offsetHeight, mw=menu.offsetWidth;
    menu.style.left=Math.max(8,Math.min(window.innerWidth-mw-8,r.left))+'px';
    menu.style.top=Math.max(8,r.top-mh-6)+'px';
    var first=menu.querySelector('button:not([disabled])'); if(first) first.focus();
  }
  function closeMenu(){ if(menu) menu.hidden=true; }
  document.addEventListener('mousedown',function(e){ if(menu&&!menu.hidden&&!menu.contains(e.target)&&!(e.target.closest&&e.target.closest('.more,.add'))) closeMenu(); });
  function layoutItems(k){ return LAYOUTS.map(function(l){ return {label:W[l[1]],run:function(){ addAfter(k,l[0]); }}; }); }
  function slideMenu(anchor,k){
    openMenu(anchor,[{head:W.addAfter}].concat(layoutItems(k)).concat(['-',
      {label:W.duplicate,run:function(){ duplicate(k); }},
      {label:W.moveUp,disabled:k===0,run:function(){ moveTo(k,k-1); }},
      {label:W.moveDown,disabled:k===frames.length-1,run:function(){ moveTo(k,k+1); }},
      '-',{label:W.remove,danger:true,disabled:frames.length<2,run:function(){ removeAt(k); }}]));
  }
  // The page around the deck (the library's page view, or our editor page) can drive it:
  // {type:'dada-deck:present'}, {type:'dada-deck:print'}, {type:'dada-deck:go', id}.
  window.addEventListener('message',function(e){
    if(e.source!==window.parent||window.parent===window||!e.data) return;
    if(e.data.type==='dada-deck:present'){ if(!presenting()) present(); return; }
    if(e.data.type==='dada-deck:print'){ window.print(); return; }
    if(e.data.type==='dada-deck:in-app'){ root.classList.add('in-app'); setTimeout(function(){ go(current,true); fitAll(); },60); return; }
    if(e.data.type==='dada-deck:go'){
      var at=frames.findIndex(function(f){return f.getAttribute('data-id')===e.data.id;});
      if(at>=0) go(at,true);
    }
  });
  window.addEventListener('beforeunload',function(e){ if(unsavedNow&&!saving){ save(); e.preventDefault(); e.returnValue=W.unsaved||''; } });

  // ---------- keyboard, buttons, touch ----------
  document.addEventListener('keydown',function(e){
    var inText=e.target&&e.target.isContentEditable;
    if((e.metaKey||e.ctrlKey)&&(e.key==='s'||e.key==='S')&&editing()){ e.preventDefault(); save(); return; }
    if(inText&&(e.metaKey||e.ctrlKey)&&(e.key==='k'||e.key==='K')&&editing()){ e.preventDefault(); linkMode(); return; }
    if(inText||(e.target&&e.target.tagName==='INPUT')){ if(e.key==='Escape'&&e.target.blur) e.target.blur(); return; }
    if(e.metaKey||e.ctrlKey||e.altKey) return;
    var k=e.key;
    if(k==='ArrowRight'||k==='PageDown'||(presenting()&&(k===' '||k==='Enter'||k==='ArrowDown'))){ e.preventDefault(); go(current+1); }
    else if(k==='ArrowLeft'||k==='PageUp'||(presenting()&&(k==='Backspace'||k==='ArrowUp'))){ e.preventDefault(); go(current-1); }
    else if(k==='Home'){ go(0); } else if(k==='End'){ go(frames.length-1); }
    else if(k==='Escape'){ if(presenting()) stop(); }
    else if(k==='p'||k==='P'||k==='F5'){ if(!presenting()){ e.preventDefault(); present(); } }
    else if((k==='c'||k==='C')&&editing()&&!presenting()){ e.preventDefault(); var fr=frames[current]; commentMode(fr.querySelector('.slide [data-f="title"]')||fr.querySelector('.slide')); }
    else if(k==='n'||k==='N'){ if(presenting()) root.classList.toggle('show-notes'); else { var nb=document.querySelector('.notesbar'); if(nb) nb.open=!nb.open; } }
    else if(k==='f'||k==='F'){ if(presenting()&&root.requestFullscreen&&!document.fullscreenElement) root.requestFullscreen().catch(function(){}); }
    if(presenting()) poke();
  });
  document.addEventListener('fullscreenchange',function(){ setTimeout(function(){ go(current,true); fitAll(); },80); });
  document.addEventListener('mousemove',function(){ if(presenting()) poke(); });
  document.querySelectorAll('[data-act]').forEach(function(b){
    b.addEventListener('click',function(e){
      e.stopPropagation();
      var a=b.getAttribute('data-act');
      if(a==='present') present();
      else if(a==='print') window.print();
      else if(a==='export'){
        // The editor page around the deck shows the export menu (PowerPoint, PDF, Markdown); alone, print.
        if(window.parent!==window){ var r=b.getBoundingClientRect(); window.parent.postMessage({type:'dada-deck:export',rect:{top:r.top,bottom:r.bottom,left:r.left,right:r.right}},'*'); }
        else window.print();
      }
      else if(a==='prev') go(current-1); else if(a==='next') go(current+1);
      else if(a==='notes') root.classList.toggle('show-notes');
      else if(a==='stop') stop();
      else if(a==='undo') undo();
    });
  });
  frames.forEach(function(fr){
    fr.querySelector('.slide').addEventListener('click',function(e){
      if(!presenting() || e.target.closest('a')) return;
      var r=this.getBoundingClientRect();
      go(e.clientX<r.left+r.width*0.3?current-1:current+1); poke();
    });
  });

  var resizeT=null;
  window.addEventListener('resize',function(){ clearTimeout(resizeT); resizeT=setTimeout(function(){ go(current,true); fitAll(); },120); });
  function start(){
    buildStrip();
    fitAll();
    var h=decodeURIComponent(location.hash.slice(1));
    var wantPresent=h.indexOf('present/')===0;
    var id=wantPresent?h.slice(8):h;
    var at=frames.findIndex(function(f){return f.getAttribute('data-id')===id;});
    current=-1; go(at<0?0:at,true);
    if(saveUrl) startEdit();
    if(window.parent!==window) window.parent.postMessage({type:'dada-deck:ready',slides:frames.length,title:deck&&deck.title},'*');
    if(wantPresent) present();
  }
  var started=false;
  function once(){ if(!started){ started=true; start(); } }
  if(document.fonts&&document.fonts.ready) document.fonts.ready.then(once);
  window.addEventListener('load',once);
  setTimeout(once,1500);
})();
`;
