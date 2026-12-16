// Shared by scripts/seed.js and the server's first-start seeding.
const fs = require("fs");
const path = require("path");

async function seedFrom(store, dir) {
  let n = 0;
  for (const col of fs.readdirSync(dir)) {
    const cdir = path.join(dir, col);
    if (!fs.statSync(cdir).isDirectory()) continue;
    for (const f of fs.readdirSync(cdir)) {
      if (!f.endsWith(".json") || f.startsWith(".")) continue;
      const data = JSON.parse(fs.readFileSync(path.join(cdir, f), "utf8"));
      await store.set(col, f.slice(0, -5), data);
      n++;
    }
  }
  const usersFile = path.join(dir, "users.json");
  if (fs.existsSync(usersFile)) for (const u of JSON.parse(fs.readFileSync(usersFile, "utf8"))) await store.upsertUser(u);
  return n;
}
module.exports = { seedFrom };
