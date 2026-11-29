// Applied before first paint (external file so the app CSP needs no 'unsafe-inline' scripts).
try {
  var t = localStorage.getItem("inkspool-theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {
  /* storage blocked: fall back to the system theme */
}
