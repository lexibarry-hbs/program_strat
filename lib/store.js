// Document store with two backends:
//   - Postgres when DATABASE_URL is set (production on Render)
//   - a JSON file in ./data when it isn't (local development)
// Documents live in collections, like the claude.ai artifact database the page was built on.
// A document is { collection, id, data, version, updatedAt }.

const fs = require("fs");
const path = require("path");

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Nested objects merge; everything else (arrays included) replaces. Same rule the page expects from update().
function deepMerge(base, patch) {
  const out = { ...(isPlainObject(base) ? base : {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}

class FileStore {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { docs: {}, users: {} };
    this.db.docs = this.db.docs || {};
    this.db.users = this.db.users || {};
  }
  async init() {}
  _save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.db));
    fs.renameSync(tmp, this.file);
  }
  async list(collection) {
    const col = this.db.docs[collection] || {};
    return Object.entries(col).map(([id, d]) => ({ collection, id, ...d }));
  }
  async get(collection, id) {
    const d = (this.db.docs[collection] || {})[id];
    return d ? { collection, id, ...d } : null;
  }
  async set(collection, id, data) {
    const col = (this.db.docs[collection] = this.db.docs[collection] || {});
    const prev = col[id];
    col[id] = { data, version: (prev ? prev.version : 0) + 1, updatedAt: new Date().toISOString() };
    this._save();
    return { collection, id, ...col[id] };
  }
  async update(collection, id, patch) {
    const prev = await this.get(collection, id);
    if (!prev) return null;
    return this.set(collection, id, deepMerge(prev.data, patch));
  }
  async remove(collection, id) {
    const col = this.db.docs[collection] || {};
    const existed = !!col[id];
    delete col[id];
    this._save();
    return existed;
  }
  async upsertUser(u) {
    this.db.users[u.id] = { ...(this.db.users[u.id] || {}), ...u };
    this._save();
  }
  async users(ids) {
    const out = {};
    for (const id of ids) if (this.db.users[id]) out[id] = this.db.users[id];
    return out;
  }
}

class PgStore {
  constructor(url) {
    const { Pool } = require("pg");
    const local = /localhost|127\.0\.0\.1/.test(url);
    this.pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
  }
  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS docs (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        data JSONB NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (collection, id)
      );
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`);
  }
  _row(r) {
    return r ? { collection: r.collection, id: r.id, data: r.data, version: r.version, updatedAt: r.updated_at } : null;
  }
  async list(collection) {
    const { rows } = await this.pool.query("SELECT * FROM docs WHERE collection=$1 ORDER BY id", [collection]);
    return rows.map((r) => this._row(r));
  }
  async get(collection, id) {
    const { rows } = await this.pool.query("SELECT * FROM docs WHERE collection=$1 AND id=$2", [collection, id]);
    return this._row(rows[0]);
  }
  async set(collection, id, data) {
    const { rows } = await this.pool.query(
      `INSERT INTO docs (collection, id, data, version, updated_at) VALUES ($1,$2,$3,1,now())
       ON CONFLICT (collection, id) DO UPDATE SET data=EXCLUDED.data, version=docs.version+1, updated_at=now()
       RETURNING *`,
      [collection, id, JSON.stringify(data)]
    );
    return this._row(rows[0]);
  }
  async update(collection, id, patch) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT * FROM docs WHERE collection=$1 AND id=$2 FOR UPDATE", [collection, id]);
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return null;
      }
      const merged = deepMerge(rows[0].data, patch);
      const res = await client.query(
        "UPDATE docs SET data=$3, version=version+1, updated_at=now() WHERE collection=$1 AND id=$2 RETURNING *",
        [collection, id, JSON.stringify(merged)]
      );
      await client.query("COMMIT");
      return this._row(res.rows[0]);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async remove(collection, id) {
    const { rowCount } = await this.pool.query("DELETE FROM docs WHERE collection=$1 AND id=$2", [collection, id]);
    return rowCount > 0;
  }
  async upsertUser(u) {
    await this.pool.query(
      `INSERT INTO users (id, name, email) VALUES ($1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET name=COALESCE(EXCLUDED.name, users.name), email=COALESCE(EXCLUDED.email, users.email), updated_at=now()`,
      [u.id, u.name || null, u.email || null]
    );
  }
  async users(ids) {
    if (!ids.length) return {};
    const { rows } = await this.pool.query("SELECT id, name FROM users WHERE id = ANY($1)", [ids]);
    return Object.fromEntries(rows.map((r) => [r.id, { name: r.name }]));
  }
}

function createStore() {
  if (process.env.DATABASE_URL) return new PgStore(process.env.DATABASE_URL);
  return new FileStore(path.join(__dirname, "..", "data", "db.json"));
}

module.exports = { createStore, deepMerge };
