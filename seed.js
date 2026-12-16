// Loads exported data into the database (replaces documents with the same id; leaves others alone).
//   node scripts/seed.js seed-data
// The server also does this by itself on first start, when the database is empty.
const fs = require("fs");
const path = require("path");
const { createStore } = require("../lib/store");
const { seedFrom } = require("../lib/seed");

(async () => {
  const dir = path.resolve(process.argv[2] || "seed-data");
  if (!fs.existsSync(dir)) {
    console.error(`No folder at ${dir}.`);
    process.exit(1);
  }
  const store = createStore();
  await store.init();
  console.log(`Loaded ${await seedFrom(store, dir)} documents from ${dir}.`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
