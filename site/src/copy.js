// Boutons « Copier » : le texte à copier est dans data-copy.
document.addEventListener("click", function (e) {
  var b = e.target.closest("button.copy"); if (!b) return;
  var t = b.getAttribute("data-copy"), label = b.textContent;
  function done() { b.classList.add("ok"); b.textContent = (document.documentElement.lang==="en"?"Copied ✓":"Copié ✓"); setTimeout(function () { b.classList.remove("ok"); b.textContent = label; }, 1600); }
  if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(t).then(done, fallback); } else fallback();
  function fallback() { var a = document.createElement("textarea"); a.value = t; a.style.position = "fixed"; a.style.opacity = "0"; document.body.appendChild(a); a.select(); try { document.execCommand("copy"); } catch (x) {} a.remove(); done(); }
});
