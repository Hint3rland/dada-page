/* Site — shared motion and finishing layer (see motion.css).
   - Scroll reveals: sections and card grids rise in once, staggered.
   - Header: shadow once the page scrolls.
   - Keyboard shortcuts: every <kbd>X</kbd> inside a link opens that link.
   - Before / after sliders: arrow keys, focusable.
   - Copy button: a clear « copied » state.
   Loaded with `defer`. Nothing is hidden unless this script tagged it. */
(function () {
  "use strict";
  var doc = document, root = doc.documentElement;
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ── Header shadow ─────────────────────────────────────────────────────── */
  var header = doc.querySelector("body > header");
  if (header) {
    var ticking = false;
    var onScroll = function () {
      if (ticking) return; ticking = true;
      requestAnimationFrame(function () { ticking = false; header.classList.toggle("mo-scrolled", scrollY > 8); });
    };
    addEventListener("scroll", onScroll, { passive: true }); onScroll();
  }

  /* ── Keyboard shortcuts from the <kbd> hints ───────────────────────────── */
  // One source of truth: the link that shows the key. Header links win.
  var keys = {};
  doc.querySelectorAll("a kbd").forEach(function (k) {
    var key = (k.textContent || "").trim().toLowerCase(), a = k.closest("a");
    if (key.length !== 1 || !a || !a.getAttribute("href")) return;
    if (!keys[key] || a.closest("header")) keys[key] = a;
  });
  doc.addEventListener("keydown", function (e) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    var t = e.target;
    if (t && (/^(input|textarea|select)$/i.test(t.tagName) || t.isContentEditable)) return;
    var a = keys[(e.key || "").toLowerCase()];
    if (!a) return;
    e.preventDefault();
    a.click();
  });

  /* ── Copy button feedback ──────────────────────────────────────────────── */
  doc.querySelectorAll(".url button").forEach(function (b) {
    var label = b.textContent;
    b.addEventListener("click", function () {
      // The page writes to the clipboard and swaps the label; we add the colour.
      b.classList.add("mo-copied");
      setTimeout(function () { b.classList.remove("mo-copied"); b.textContent = label; }, 1400);
    });
  });

  /* ── Before / after sliders: keyboard ──────────────────────────────────── */
  doc.querySelectorAll("[data-ba]").forEach(function (ba) {
    var after = ba.querySelector(".after"), knob = ba.querySelector(".knob");
    if (!after || !knob) return;
    var tags = ba.querySelectorAll(".tag");
    ba.setAttribute("tabindex", "0");
    ba.setAttribute("role", "slider");
    ba.setAttribute("aria-valuemin", "0");
    ba.setAttribute("aria-valuemax", "100");
    ba.setAttribute("aria-valuenow", "50");
    if (tags.length === 2) ba.setAttribute("aria-label", tags[0].textContent.trim() + " / " + tags[1].textContent.trim());
    function cur() { var v = parseFloat(knob.style.left); return isNaN(v) ? 50 : v; }
    function set(p) {
      p = Math.max(0, Math.min(100, p));
      after.style.clipPath = "inset(0 0 0 " + p + "%)"; knob.style.left = p + "%";
      ba.setAttribute("aria-valuenow", String(Math.round(p)));
    }
    ba.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? 10 : 4, p = cur();
      if (e.key === "ArrowLeft" || e.key === "ArrowDown") p -= step;
      else if (e.key === "ArrowRight" || e.key === "ArrowUp") p += step;
      else if (e.key === "Home") p = 0;
      else if (e.key === "End") p = 100;
      else return;
      e.preventDefault(); e.stopPropagation(); set(p);
    });
    // Keep aria in step with pointer drags handled by the page.
    new MutationObserver(function () { ba.setAttribute("aria-valuenow", String(Math.round(cur()))); })
      .observe(knob, { attributes: true, attributeFilter: ["style"] });
  });

  /* ── Swipe rows: dots under each one (the row itself is CSS, mobile only) */
  doc.querySelectorAll("main :is(.cells,.mm,.plans,.pillars,.founders,.csteps,.jobs)").forEach(function (row) {
    var kids = [].slice.call(row.children).filter(function (c) { return c.tagName !== "SCRIPT"; });
    if (kids.length < 2) return;
    // Pages that already add their own dots (.mcar) keep them.
    var nx = row.nextElementSibling;
    if (nx && nx.classList.contains("mcar")) return;
    var dots = doc.createElement("div");
    dots.className = "mo-dots";
    dots.setAttribute("aria-hidden", "true");
    kids.forEach(function () { dots.appendChild(doc.createElement("i")); });
    row.parentNode.insertBefore(dots, row.nextSibling);
    var raf = 0;
    function upd() {
      raf = 0;
      var mid = row.getBoundingClientRect().left + row.clientWidth / 2, best = 0, bd = Infinity;
      kids.forEach(function (k, i) { var r = k.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd) { bd = d; best = i; } });
      [].forEach.call(dots.children, function (d, i) { d.classList.toggle("on", i === best); });
    }
    row.addEventListener("scroll", function () { if (!raf) raf = requestAnimationFrame(upd); }, { passive: true });
    addEventListener("resize", upd);
    upd();
  });

  /* ── Reveals ───────────────────────────────────────────────────────────── */
  if (reduce) return;
  var main = doc.querySelector("main") || doc.body;

  /* ── Text: titles arrive word by word ─────────────────────────────────── */
  // Wrap each word of a title in <span class="mo-w"> (inline elements are
  // walked, gradient-clipped or non-inline ones move as one word), then add
  // .mo-tin to the title to let the words rise in turn.
  function splitWords(el) {
    var i = 0;
    function word(node) {
      var s = doc.createElement("span");
      s.className = "mo-w";
      s.style.setProperty("--wd", Math.min(i++ * 0.045, 0.7).toFixed(3) + "s");
      if (typeof node === "string") s.textContent = node; else s.appendChild(node);
      return s;
    }
    (function walk(n) {
      [].slice.call(n.childNodes).forEach(function (c) {
        if (c.nodeType === 3) {
          // Split on ordinary spaces only: a no-break space keeps "IA ?" together.
          var parts = c.nodeValue.split(/([ \t\n\r]+)/);
          var f = doc.createDocumentFragment();
          parts.forEach(function (p) {
            if (!p) return;
            f.appendChild(/^[ \t\n\r]+$/.test(p) ? doc.createTextNode(p) : word(p));
          });
          n.replaceChild(f, c);
        } else if (c.nodeType === 1 && c.tagName !== "BR") {
          var cs = getComputedStyle(c);
          var clip = cs.webkitBackgroundClip || cs.backgroundClip || "";
          if (cs.display !== "inline" || /text/.test(clip)) {
            var ph = doc.createComment("");
            n.replaceChild(ph, c);
            n.replaceChild(word(c), ph);
          } else walk(c);
        }
      });
    })(el);
    el.classList.add("mo-split");
    return el;
  }
  function textIn(el) { el.classList.add("mo-tin"); }

  // The page title: on load, every page (CSS holds it hidden for a moment,
  // and shows it on its own if this script never runs).
  var h1 = main.querySelector(":is(.hero,.phero,.arthead,.nf) > h1");
  if (h1) splitWords(h1);
  root.classList.add("mo-t");
  if (h1) requestAnimationFrame(function () { requestAnimationFrame(function () { textIn(h1); }); });

  if (!("IntersectionObserver" in window)) return;

  // Grids whose children rise one after the other.
  var GRIDS = ".cells,.jobs,.plans,.packs,.mm,.alist,.pillars,.mcats,.faq,.qa,.casesteps,.casegrid";
  // Blocks that must move as one piece (their scripts measure children).
  var WHOLE = ".exw,.exb,.board,.shot,.cv,.canvas .app";

  var hero = main.querySelector(".hero, .phero, .arthead, .nf");
  var heroKids = hero ? [].slice.call(hero.children) : [];
  var tagged = [];

  function tag(el, delay) {
    if (!el || covered(el) || el.hasAttribute("data-mo")) return;
    if (el.closest("[data-mo]")) return;
    var cs = getComputedStyle(el);
    if (cs.position === "absolute" || cs.position === "fixed" || cs.display === "none") return;
    // Only hide what starts below the fold: anything already painted stays put (no flicker).
    if (el.getBoundingClientRect().top < innerHeight * 0.9) return;
    el.setAttribute("data-mo", "");
    if (delay) el.style.setProperty("--mo-d", delay + "s");
    tagged.push(el);
  }

  root.classList.add("mo");

  // 2) Every section frame: headings and blocks, grids staggered.
  // Pages that already run their own reveal (inline /*reveal*/ script, class
  // .rvl) keep it: we only add the blocks it does not cover, so nothing
  // animates twice.
  function covered(el) { return el.classList.contains("rvl") || el.querySelector(".rvl") || el.closest(".rvl"); }
  main.querySelectorAll(".row > .frame").forEach(function (frame) {
    [].slice.call(frame.children).forEach(function (block) {
      if (hero && (block === hero || block.contains(hero))) {
        // Things after the hero inside the same frame (e.g. the canvas window).
        if (block === hero) return;
        [].slice.call(block.children).forEach(function (c) { if (c !== hero && !c.contains(hero)) tag(c, 0.25); });
        return;
      }
      if (block.matches(WHOLE) || block.querySelector(WHOLE)) { tag(block); return; }
      var grid = block.matches(GRIDS) ? block : null;
      if (grid) {
        [].slice.call(grid.children).forEach(function (c, i) { tag(c, Math.min(i, 6) * 0.07); });
      } else {
        tag(block);
      }
    });
  });

  // Section titles below the fold: words rise when the title comes into view.
  var titles = [].slice.call(main.querySelectorAll(".row > .frame h2")).filter(function (h) {
    return !h.closest(WHOLE) && !h.closest(".cv,.canvas,.board") && h.getBoundingClientRect().top >= innerHeight * 0.9;
  }).map(splitWords);
  var tio = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      textIn(e.target);
      tio.unobserve(e.target);
    });
  }, { rootMargin: "0px 0px -10% 0px", threshold: 0 });
  titles.forEach(function (h) { tio.observe(h); });
  addEventListener("beforeprint", function () { titles.forEach(textIn); });

  // Never hide what is already on screen: reveal it on the next frame instead.
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add("mo-in");
      io.unobserve(e.target);
    });
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0 });
  tagged.forEach(function (el) { io.observe(el); });

  // Printing shows everything.
  function revealAll() { tagged.forEach(function (el) { el.classList.add("mo-in"); }); }
  addEventListener("beforeprint", revealAll);
})();

