// Applies the saved theme before first paint (no flash). External file so it runs under the production CSP (script-src 'self').
// omniforge.themeVars is written by src/lib/themes.ts; only known variable names with plain colour values are applied. Custom accents
// and background tints are already resolved into these colours there, so they apply before first paint too. Palettes that name a
// font add a font-family stack (system fonts only; quotes, letters, digits, spaces, commas and hyphens).
try {
  var d = document.documentElement, t = localStorage.getItem("omniforge.theme");
  if (t === "light" || t === "dark") d.setAttribute("data-theme", t);
  var v = JSON.parse(localStorage.getItem("omniforge.themeVars") || "null");
  var ok = /^(bg|surface|elevated|overlay|line|line-strong|fg|muted|faint|teal|ok|warn|bad|info|accent|accent-fg|accent-soft)$/;
  var font = /^font-(sans|heading)$/;
  if (v && typeof v === "object") for (var k in v) {
    var s = String(v[k]);
    if (ok.test(k) && /^[#\w\s(),.%-]{1,80}$/.test(s)) d.style.setProperty("--" + k, s);
    else if (font.test(k) && /^[\w\s",-]{1,200}$/.test(s)) d.style.setProperty("--" + k, s);
  }
} catch (e) {}
