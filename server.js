// HBS Foundry Bootcamp calendar: a small Express server that
//   - serves the page (public/index.html) to signed-in teammates,
//   - stores the shared data in Postgres (or a local JSON file),
//   - pushes every change to open pages over Server-Sent Events so edits show up live.

const express = require("express");
const crypto = require("crypto");
const path = require("path");
const { createStore } = require("./lib/store");
const { seedFrom } = require("./lib/seed");
const fs = require("fs");

const PORT = process.env.PORT || 3000;
const TEAM_PASSWORD = process.env.TEAM_PASSWORD || "";
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const ALLOWED = (process.env.ALLOWED_EMAIL_DOMAINS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const COOKIE = "fc_session";
const SESSION_DAYS = 30;

if (!TEAM_PASSWORD || !SESSION_SECRET) {
  console.error("Set TEAM_PASSWORD and SESSION_SECRET before starting the server. See .env.example.");
  process.exit(1);
}

const store = createStore();
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));

// ---- sessions: a signed cookie, no extra dependencies ----
const sign = (v) => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("base64url");
function makeCookie(user) {
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_DAYS * 864e5 })).toString("base64url");
  return body + "." + sign(body);
}
function readCookie(req) {
  const raw = (req.headers.cookie || "").split(";").map((s) => s.trim()).find((s) => s.startsWith(COOKIE + "="));
  if (!raw) return null;
  const [body, mac] = raw.slice(COOKIE.length + 1).split(".");
  if (!body || !mac) return null;
  const good = sign(body);
  if (good.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(mac))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString());
    return s.exp > Date.now() ? s : null;
  } catch {
    return null;
  }
}
const userIdFor = (email) => "u_" + crypto.createHash("sha256").update(email.toLowerCase()).digest("base64url").slice(0, 22);

// ---- login ----
const attempts = new Map(); // ip -> {n, until}
app.get("/healthz", (_req, res) => res.send("ok"));
app.get("/login", (_req, res) => res.sendFile(path.join(__dirname, "public", "login.html")));
app.post("/login", async (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return res.redirect("/login?e=wait");
  const name = String(req.body.name || "").trim().slice(0, 80);
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 160);
  const pw = String(req.body.password || "");
  const domainOk = !ALLOWED.length || ALLOWED.some((d) => email.endsWith("@" + d) || email.endsWith("." + d));
  const pwOk = pw.length === TEAM_PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(TEAM_PASSWORD));
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.redirect("/login?e=fields");
  if (!domainOk) return res.redirect("/login?e=domain");
  if (!pwOk) {
    a.n += 1;
    if (a.n >= 5) { a.until = Date.now() + 10 * 60e3; a.n = 0; }
    attempts.set(ip, a);
    return res.redirect("/login?e=password");
  }
  attempts.delete(ip);
  const user = { id: userIdFor(email), name, email };
  await store.upsertUser(user);
  res.setHeader("Set-Cookie", `${COOKIE}=${makeCookie(user)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${req.secure ? "; Secure" : ""}`);
  res.redirect("/");
});
app.post("/logout", (_req, res) => {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.redirect("/login");
});

// Everything below needs a signed-in teammate.
app.use((req, res, next) => {
  const s = readCookie(req);
  if (s) { req.user = s; return next(); }
  if (req.path.startsWith("/api/")) return res.status(401).json({ code: "unauthenticated", message: "Sign in again." });
  return res.redirect("/login");
});

// ---- data API ----
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
function parseCollection(p) {
  const segs = String(p || "").split("/");
  if (!segs.length || segs.length % 2 !== 1 || !segs.every((s) => SEG.test(s))) return null;
  return segs.join("/");
}
function parseDocPath(p) {
  const segs = String(p || "").split("/");
  if (segs.length < 2 || segs.length % 2 !== 0 || !segs.every((s) => SEG.test(s))) return null;
  return { collection: segs.slice(0, -1).join("/"), id: segs[segs.length - 1] };
}
const out = (d) => ({ id: d.id, data: d.data, version: d.version, updatedAt: d.updatedAt });

app.get("/api/me", (req, res) => res.json({ id: req.user.id, name: req.user.name }));
app.get("/api/users", async (req, res) => {
  const ids = String(req.query.ids || "").split(",").filter(Boolean).slice(0, 200);
  res.json(await store.users(ids));
});
app.get("/api/collection", async (req, res) => {
  const col = parseCollection(req.query.path);
  if (!col) return res.status(400).json({ code: "invalid_argument", message: "Bad collection path." });
  res.json((await store.list(col)).map(out));
});
app.get("/api/doc", async (req, res) => {
  const p = parseDocPath(req.query.path);
  if (!p) return res.status(400).json({ code: "invalid_argument", message: "Bad document path." });
  const d = await store.get(p.collection, p.id);
  res.json(d ? out(d) : null);
});
app.put("/api/doc", async (req, res) => {
  const p = parseDocPath(req.body.path);
  if (!p || typeof req.body.data !== "object" || Array.isArray(req.body.data) || !req.body.data)
    return res.status(400).json({ code: "invalid_argument", message: "Bad write." });
  const d = await store.set(p.collection, p.id, req.body.data);
  broadcast({ collection: p.collection, ...out(d), by: req.user.id, client: req.body.client });
  res.json(out(d));
});
app.patch("/api/doc", async (req, res) => {
  const p = parseDocPath(req.body.path);
  if (!p || typeof req.body.data !== "object" || Array.isArray(req.body.data) || !req.body.data)
    return res.status(400).json({ code: "invalid_argument", message: "Bad write." });
  const d = await store.update(p.collection, p.id, req.body.data);
  if (!d) return res.status(404).json({ code: "invalid_argument", message: "That document doesn't exist." });
  broadcast({ collection: p.collection, ...out(d), by: req.user.id, client: req.body.client });
  res.json(out(d));
});
app.delete("/api/doc", async (req, res) => {
  const p = parseDocPath(req.query.path);
  if (!p) return res.status(400).json({ code: "invalid_argument", message: "Bad document path." });
  await store.remove(p.collection, p.id);
  broadcast({ collection: p.collection, id: p.id, data: null, deleted: true, by: req.user.id, client: req.query.client });
  res.json({ ok: true });
});

// ---- live updates (Server-Sent Events) ----
const clients = new Set();
function broadcast(msg) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const c of clients) c.write(line);
}
app.get("/api/events", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write("retry: 3000\n\n");
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => { clearInterval(ping); clients.delete(res); });
});

// ---- the page ----
app.use(express.static(path.join(__dirname, "public"), { index: "index.html", extensions: ["html"] }));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ code: "unavailable", message: "The server hit an error. Try again." });
});

// On first start with an empty database, load the data exported from claude.ai (seed-data/).
async function start() {
  await store.init();
  const seedDir = path.join(__dirname, "seed-data");
  if (fs.existsSync(seedDir) && !(await store.list("editions")).length) {
    console.log(`Empty database: loaded ${await seedFrom(store, seedDir)} documents from seed-data/.`);
  }
  app.listen(PORT, () => console.log(`Foundry calendar running on port ${PORT}`));
}
start().catch((e) => { console.error(e); process.exit(1); });
