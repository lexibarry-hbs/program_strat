// Turns the claude.ai artifact's HTML into public/index.html for this site.
//   node scripts/import-artifact.js path/to/artifact.html
// It:
//   1. loads claude-shim.js before the page's own scripts, so window.claude talks to this server,
//   2. removes the embedded Graphik font files (the Graphik desktop license doesn't cover web embedding),
//   3. adds a small "Signed in as … · Sign out" line at the bottom of the page.
const fs = require("fs");
const path = require("path");

const src = process.argv[2];
if (!src) {
  console.error("Usage: node scripts/import-artifact.js path/to/artifact.html");
  process.exit(1);
}
let html = fs.readFileSync(src, "utf8");

// 1. shim first
if (!html.includes("/claude-shim.js")) {
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + '\n<script src="/claude-shim.js"></script>');
  else html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="/claude-shim.js"></script></head><body>\n' + html + "\n</body></html>";
}

// 2. drop embedded Graphik font files; the page falls back to Arial
const before = html.length;
html = html.replace(/@font-face\s*\{[^{}]*font-family\s*:\s*["']?Graphik["']?[^{}]*\}/gi, "");
const removedKb = Math.round((before - html.length) / 1024);

// 3. account line
const account = `
<div id="fc-account" style="max-width:1180px;margin:24px auto 32px;padding:0 16px;font:13px Arial,sans-serif;color:#68666F;display:flex;gap:8px;justify-content:flex-end;align-items:center">
  <span id="fc-who"></span>
  <form method="post" action="/logout" style="margin:0"><button type="submit" style="font:inherit;color:#006085;background:none;border:0;padding:0;cursor:pointer;text-decoration:underline">Sign out</button></form>
</div>
<script>fetch("/api/me").then(r=>r.ok?r.json():null).then(m=>{if(m)document.getElementById("fc-who").textContent="Signed in as "+m.name+" ·"}).catch(()=>{})</script>
`;
if (!html.includes('id="fc-account"')) html = html.replace(/<\/body>/i, account + "</body>");

const outFile = path.join(__dirname, "..", "public", "index.html");
fs.writeFileSync(outFile, html);
console.log(`Wrote ${outFile} (${Math.round(html.length / 1024)} KB; removed ${removedKb} KB of embedded fonts).`);
