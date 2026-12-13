// نسخة احتياطية كاملة من قاعدة البيانات إلى ملف JSON.
// الاستخدام: DATABASE_URL=... node backup.mjs [مجلد الحفظ]
import { initDb, many } from './db.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

await initDb({ databaseUrl: process.env.DATABASE_URL, sqlitePath: process.env.DB_PATH || './data/paris.db' });
const dump = {
    at: new Date().toISOString(),
    settings: await many('SELECT * FROM settings'),
    accounts: await many('SELECT * FROM accounts'),
    sessions: await many('SELECT * FROM sessions'),
    session_orders: await many('SELECT * FROM session_orders'),
    sales: await many('SELECT * FROM sales'),
};
const dir = process.argv[2] || './backups';
mkdirSync(dir, { recursive: true });
const file = `${dir}/paris-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(file, JSON.stringify(dump, null, 2));
console.log(file, JSON.stringify({ sessions: dump.sessions.length, sales: dump.sales.length, accounts: dump.accounts.length }));
