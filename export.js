// Backs up every document to a folder, in the same layout seed.js reads.
//   node scripts/export.js backup-2027-01-15
const fs = require("fs");
const path = require("path");
const { createStore } = require("../lib/store");
const COLLECTIONS = ["blocks", "editions", "notes", "sessions", "sent", "ops", "opsdone", "sendplan", "partners", "config"];

(async () => {
  const dir = path.resolve(process.argv[2] || "backup-" + new Date().toISOString().slice(0, 10));
  const store = createStore();
  await store.init();
  let n = 0;
  for (const col of COLLECTIONS) {
    const docs = await store.list(col);
    if (!docs.length) continue;
    fs.mkdirSync(path.join(dir, col), { recursive: true });
    for (const d of docs) fs.writeFileSync(path.join(dir, col, d.id + ".json"), JSON.stringify(d.data, null, 2));
    n += docs.length;
  }
  console.log(`Exported ${n} documents to ${dir}`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
