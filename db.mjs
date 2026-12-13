// طبقة قاعدة البيانات: SQLite محليًا (بدون أي مكتبات)، وPostgres في الاستضافة.
// كل الاستعلامات بتتكتب بـ ? والترجمة لـ $1..$n بتحصل هنا.
let mode = 'sqlite';
let sqlite = null;
let pool = null;

const SCHEMA = (pg) => `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_enc TEXT,
  role TEXT NOT NULL DEFAULT 'staff',
  active INTEGER NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  device INTEGER NOT NULL,
  started_at BIGINT NOT NULL,
  rate DOUBLE PRECISION NOT NULL,
  planned_seconds INTEGER,
  customer TEXT NOT NULL DEFAULT '',
  opened_by TEXT,
  closed_at BIGINT,
  closed_by TEXT,
  seconds INTEGER,
  computed DOUBLE PRECISION,
  taken DOUBLE PRECISION
);
CREATE TABLE IF NOT EXISTS session_orders (
  id TEXT PRIMARY KEY,
  seq ${pg ? 'BIGSERIAL' : 'INTEGER'},
  session_id TEXT NOT NULL,
  product_id TEXT,
  name TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL,
  qty INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  lines TEXT NOT NULL,
  total DOUBLE PRECISION NOT NULL,
  sold_by TEXT
);
CREATE TABLE IF NOT EXISTS debts (
  id TEXT PRIMARY KEY,
  seq ${pg ? 'BIGSERIAL' : 'INTEGER'},
  name TEXT NOT NULL,
  phone TEXT,
  note TEXT,
  amount DOUBLE PRECISION NOT NULL,
  paid DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  created_by TEXT,
  shift_id TEXT,
  source TEXT,
  source_id TEXT,
  settled_at BIGINT
);
CREATE TABLE IF NOT EXISTS debt_payments (
  id TEXT PRIMARY KEY,
  seq ${pg ? 'BIGSERIAL' : 'INTEGER'},
  debt_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  amount DOUBLE PRECISION NOT NULL,
  by TEXT,
  shift_id TEXT
);
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  seq ${pg ? 'BIGSERIAL' : 'INTEGER'},
  opened_at BIGINT NOT NULL,
  opened_by TEXT,
  opening_cash DOUBLE PRECISION,
  closed_at BIGINT,
  closed_by TEXT,
  handed DOUBLE PRECISION,
  expected DOUBLE PRECISION,
  note TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  seq ${pg ? 'BIGSERIAL' : 'INTEGER'},
  at BIGINT NOT NULL,
  actor TEXT,
  role TEXT,
  action TEXT NOT NULL,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  day TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_closed ON sessions(closed_at);
CREATE INDEX IF NOT EXISTS idx_orders_session ON session_orders(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
CREATE INDEX IF NOT EXISTS idx_backups_day ON backups(day);
`;

export async function initDb({ databaseUrl, sqlitePath }) {
    if (databaseUrl) {
        mode = 'postgres';
        const { default: pg } = await import('pg');
        pool = new pg.Pool({ connectionString: databaseUrl, max: 4, ssl: databaseUrl.includes('sslmode=require') || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined });
        await pool.query(SCHEMA(true));
        await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS planned_seconds INTEGER');
        await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS shift_id TEXT');
        await pool.query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS shift_id TEXT');
        await pool.query("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS payment TEXT");
        await pool.query("ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment TEXT");
        return { mode };
    }
    mode = 'sqlite';
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(String(sqlitePath).replace(/\/[^/]+$/, ''), { recursive: true });
    sqlite = new DatabaseSync(sqlitePath);
    sqlite.exec('PRAGMA journal_mode = WAL');
    sqlite.exec(SCHEMA(false));
    try { sqlite.exec('ALTER TABLE sessions ADD COLUMN planned_seconds INTEGER'); } catch { /* already there */ }
    try { sqlite.exec('ALTER TABLE sessions ADD COLUMN shift_id TEXT'); } catch { /* already there */ }
    try { sqlite.exec('ALTER TABLE sales ADD COLUMN shift_id TEXT'); } catch { /* already there */ }
    try { sqlite.exec('ALTER TABLE sessions ADD COLUMN payment TEXT'); } catch { /* already there */ }
    try { sqlite.exec('ALTER TABLE sales ADD COLUMN payment TEXT'); } catch { /* already there */ }
    return { mode };
}

const isSelect = (sql) => /^\s*(select|with)/i.test(sql);

export async function q(sql, params = []) {
    if (mode === 'postgres') {
        let i = 0;
        const text = sql.replace(/\?/g, () => `$${++i}`);
        const result = await pool.query(text, params);
        return { rows: result.rows, rowCount: result.rowCount };
    }
    const statement = sqlite.prepare(sql);
    if (isSelect(sql)) return { rows: statement.all(...params), rowCount: 0 };
    const info = statement.run(...params);
    return { rows: [], rowCount: info.changes };
}

export const one = async (sql, params = []) => (await q(sql, params)).rows[0] || null;
export const many = async (sql, params = []) => (await q(sql, params)).rows;
export const run = (sql, params = []) => q(sql, params);
