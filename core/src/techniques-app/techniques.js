// The gallery and the page of one technique. No words here: the server writes them in the person's language.
(() => {
  const $ = (s, from = document) => from.querySelector(s);
  const $$ = (s, from = document) => [...from.querySelectorAll(s)];
  const plain = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").toLowerCase().trim();
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let timer;
  const toast = (words) => {
    $(".tq-toast")?.remove();
    const d = document.createElement("div");
    d.className = "tq-toast";
    d.setAttribute("role", "status");
    d.textContent = words;
    document.body.append(d);
    clearTimeout(timer);
    timer = setTimeout(() => d.remove(), 3600);
  };
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      t.style.cssText = "position:fixed;opacity:0";
      document.body.append(t);
      t.select();
      document.execCommand("copy");
      t.remove();
    }
  };
  const send = (path, method = "POST", body) =>
    fetch(`/id/api/techniques/${path}`, { method, credentials: "same-origin", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => {
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || String(r.status));
      return out;
    });
  const embed = new URLSearchParams(location.search).get("embed") === "1";
  const go = (path) => location.assign(path + (embed ? (path.includes("?") ? "&" : "?") + "embed=1" : ""));

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-copy-this]");
    if (b) copy(b.dataset.copyThis).then(() => toast(b.dataset.done));
    const back = e.target.closest("[data-restore]");
    if (back) send(`${back.dataset.restore}/restore`).then(() => go("/id/techniques"), (error) => toast(error.message));
  });

  // A film card plays without sound under the pointer.
  document.addEventListener("pointerover", (e) => {
    const c = e.target.closest?.("[data-film]");
    if (!c || calm || e.pointerType !== "mouse" || c.querySelector(".is-playing")) return;
    const v = document.createElement("video");
    Object.assign(v, { muted: true, loop: true, playsInline: true, src: c.dataset.film, className: "is-playing" });
    c.firstElementChild.after(v);
    v.play().catch(() => v.remove());
    c.addEventListener("pointerleave", () => (v.pause(), v.remove()), { once: true });
  });

  // ---------- the gallery ----------
  const grid = $(".tq-grid");
  if (grid) {
    const cards = $$(".tq-card", grid);
    const on = { result: "", from: "", tool: "", machine: "", sort: "uses", q: "" };
    const pop = $(".tq-pop");
    const opener = $(".tq-filter > button");
    const active = $(".tq-on");
    const draw = () => {
      const words = plain(on.q).split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const c of cards) {
        const d = c.dataset;
        const ok = (!on.result || d.result === on.result) && (!on.from || d.from === on.from) && (!on.tool || d.tools.split("|").includes(on.tool)) && (!on.machine || d.machine === "1") && words.every((w) => d.words.includes(w));
        c.hidden = !ok;
        shown += ok;
      }
      [...cards].sort((a, b) => b.dataset[on.sort] - a.dataset[on.sort] || b.dataset.new - a.dataset.new).forEach((c) => grid.append(c));
      $(".tq-none").hidden = shown > 0;
      $$(".tq-tab").forEach((t) => t.setAttribute("aria-pressed", String(t.dataset.result === on.result)));
      const set = ["from", "tool", "machine"].filter((k) => on[k]);
      $$(".tq-chip").forEach((c) => c.setAttribute("aria-pressed", String(on[c.dataset.filter] === c.dataset.value)));
      $(".tq-filter").classList.toggle("is-set", set.length > 0);
      active.replaceChildren(
        ...set.map((k) => {
          const b = document.createElement("button");
          b.type = "button";
          b.setAttribute("aria-label", active.dataset.label);
          b.append($$(".tq-chip").find((c) => c.dataset.filter === k && c.dataset.value === on[k]).textContent);
          b.insertAdjacentHTML("beforeend", active.dataset.closeIcon);
          b.onclick = () => ((on[k] = ""), draw());
          return b;
        }),
      );
    };
    const open = (yes) => {
      pop.hidden = !yes;
      opener.setAttribute("aria-expanded", String(yes));
    };
    opener.onclick = () => open(pop.hidden);
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".tq-filter")) open(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !pop.hidden) (open(false), opener.focus());
    });
    pop.onclick = (e) => {
      const c = e.target.closest(".tq-chip");
      if (!c) return;
      const { filter, value } = c.dataset;
      on[filter] = on[filter] === value && filter !== "sort" ? "" : value;
      draw();
    };
    $(".tq-tabs").onclick = (e) => {
      const t = e.target.closest(".tq-tab");
      if (t) ((on.result = t.dataset.result), draw());
    };
    $(".tq-find input").oninput = (e) => ((on.q = e.target.value), draw());
  }

  // ---------- one technique ----------
  const sheet = $(".tq-sheet");
  if (sheet) {
    const id = sheet.dataset.id;
    const text = $(".tq-text");
    sheet.addEventListener("click", (e) => {
      const pick = e.target.closest(".tq-pick");
      if (pick) {
        const was = pick.getAttribute("aria-pressed") === "true";
        $$(".tq-pick", pick.parentElement).forEach((b) => b.setAttribute("aria-pressed", "false"));
        pick.setAttribute("aria-pressed", String(!was));
      }
      if (e.target.closest("[data-use]")) {
        const examples = JSON.parse(text.dataset.examples);
        const chosen = examples.map((said, i) => $(`[data-choice="${i}"] [aria-pressed=true]`)?.textContent ?? said);
        // Only on the lines of the choices: a prompt may hold {{0}} of its own.
        copy(text.value.replace(/^(- .+ : )\{\{(\d+)\}\}$/gm, (all, name, i) => (i in chosen ? name + chosen[i] : all))).then(() => toast(e.target.closest("[data-use]").dataset.done));
        send(`${id}/use`).catch(() => {});
      }
      const star = e.target.closest("[data-stars]");
      if (star) {
        const n = Number(star.dataset.stars);
        send(`${id}/rate`, "POST", { stars: n }).then(() => $$("[data-stars]").forEach((b) => b.classList.toggle("on", b.dataset.stars <= n)), (error) => toast(error.message));
      }
      if (e.target.closest("[data-remove]")) ask(true);
      if (e.target.closest("[data-remove-no]")) ask(false);
      if (e.target.closest("[data-remove-yes]")) send(id, "DELETE").then(() => go(`/id/techniques?removed=${encodeURIComponent(id)}`), (error) => toast(error.message));
    });
    const ask = (yes) => {
      $("[data-remove]").hidden = yes;
      $(".tq-remove span").hidden = !yes;
    };
  }

  // ---------- the player ----------
  const film = $(".tq-film");
  if (film) {
    const v = $("video", film);
    const bar = $("input", film);
    const clock = $(".tq-film-t", film);
    const [play, sound] = [$('.tq-film-b [data-do="play"]', film), $('[data-do="sound"]', film)];
    const say = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
    const draw = (e) => {
      if (e.type === "error") {
        film.classList.add("is-broken");
        clock.textContent = film.dataset.error;
        return;
      }
      const length = v.duration || 0;
      const running = !v.paused && !v.ended;
      if (e.type === "loadedmetadata" && v.videoWidth) v.style.aspectRatio = v.videoWidth / v.videoHeight;
      film.classList.toggle("is-on", running);
      film.classList.toggle("is-seen", running || (!v.ended && v.currentTime > 0));
      film.classList.toggle("is-muted", v.muted);
      play.setAttribute("aria-label", running ? film.dataset.pause : film.dataset.play);
      // Only a film that has sound gets the button.
      if (v.webkitAudioDecodedByteCount || v.mozHasAudio || v.audioTracks?.length) sound.hidden = false;
      sound.setAttribute("aria-label", v.muted ? film.dataset.unmute : film.dataset.mute);
      bar.max = length || 1;
      bar.value = v.currentTime;
      bar.style.setProperty("--p", `${length ? (v.currentTime / length) * 100 : 0}%`);
      bar.setAttribute("aria-valuetext", say(v.currentTime));
      clock.textContent = v.currentTime ? `${say(v.currentTime)} / ${say(length)}` : say(length);
    };
    for (const t of ["loadedmetadata", "play", "pause", "ended", "timeupdate", "seeking", "volumechange", "error"]) v.addEventListener(t, draw);
    if (v.readyState > 0) draw({ type: "loadedmetadata" });
    if (v.error) draw({ type: "error" });
    bar.oninput = () => (v.currentTime = Number(bar.value));
    film.addEventListener("click", (e) => {
      const what = e.target === v ? "play" : e.target.closest("[data-do]")?.dataset.do;
      if (what === "play") v.paused || v.ended ? v.play().catch(() => {}) : v.pause();
      if (what === "sound") v.muted = !v.muted;
      if (what === "enlarge") {
        // Where the browser refuses the full screen, the film fills the page.
        if (document.fullscreenElement) document.exitFullscreen();
        else if (document.fullscreenEnabled) film.requestFullscreen().catch(() => film.classList.toggle("is-large"));
        else film.classList.toggle("is-large");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") film.classList.remove("is-large");
    });
  }
})();
