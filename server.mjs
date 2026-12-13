// كافيه باريس — سيرفر الإدارة.
// محليًا: SQLite بدون أي مكتبات. في الاستضافة: Postgres عبر DATABASE_URL.
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { existsSync, statSync, createReadStream, readFileSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { initDb, one, many, run } from './db.mjs';

const PORT = Number(process.env.PORT || 8080);
const DB_PATH = process.env.DB_PATH || './data/paris.db';
const TOKEN_DAYS = Number(process.env.TOKEN_DAYS || 30);

const DRINK_CATEGORIES = ['شاي', 'قهوة', 'ساقع'];
const DRINK_CATALOGUE = [
    { id: 'drink-tea', name: 'شاي', price: 10, category: 'شاي' },
    { id: 'drink-anise', name: 'ينسون', price: 10, category: 'شاي' },
    { id: 'drink-coffee', name: 'قهوة', price: 20, category: 'قهوة' },
    { id: 'drink-nescafe', name: 'نسكافيه', price: 20, category: 'قهوة' },
    { id: 'drink-cold', name: 'مشروب ساقع', price: 20, category: 'ساقع' },
];

const r2 = (n) => Math.round(Number(n) * 100) / 100;

const SHOP_NAME = String(process.env.SHOP_NAME || 'كافيه باريس').trim() || 'كافيه باريس';
const DEVICE_COUNT = Math.min(30, Math.max(1, Number.parseInt(process.env.DEVICE_COUNT || '8', 10) || 8));
const SEED_STAFF = String(process.env.SEED_STAFF ?? '1') !== '0';

function defaultSettings() {
    return {
        shopName: SHOP_NAME,
        ownerName: 'سعد',
        hourly: 30,
        rounding: 'exact',
        devices: Array.from({ length: DEVICE_COUNT }, (_, i) => `جهاز ${i + 1}`),
        categories: [...DRINK_CATEGORIES],
        products: DRINK_CATALOGUE.map((p) => ({ ...p })),
    };
}

async function getSettings() {
    const row = await one('SELECT value FROM settings WHERE key = ?', ['main']);
    if (!row) {
        const value = defaultSettings();
        await run('INSERT INTO settings (key, value) VALUES (?, ?)', ['main', JSON.stringify(value)]);
        return value;
    }
    return { ...defaultSettings(), ...JSON.parse(row.value) };
}

async function putSettings(patch) {
    const value = { ...(await getSettings()), ...patch };
    await run('UPDATE settings SET value = ? WHERE key = ?', [JSON.stringify(value), 'main']);
    return value;
}

const hashPin = (pin, salt = randomBytes(16).toString('hex')) => ({ salt, hash: scryptSync(pin, salt, 32).toString('hex') });

// الأرقام السرية للموظفين: متشفرة بمفتاح، وبالمالك بس يقدر يشوفها.
// المفتاح من PIN_KEY لو موجود، وإلا بيتولّد مرة واحدة ويتخزن في القاعدة.
let PIN_KEY = null;
async function loadPinKey() {
    let key = process.env.PIN_KEY;
    if (!key) {
        const row = await one('SELECT value FROM settings WHERE key = ?', ['pin_key']);
        if (row) key = row.value;
        else {
            key = randomBytes(32).toString('hex');
            await run('INSERT INTO settings (key, value) VALUES (?, ?)', ['pin_key', key]);
        }
    }
    PIN_KEY = createHash('sha256').update(key).digest();
}
function sealPin(pin) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', PIN_KEY, iv);
    const enc = Buffer.concat([cipher.update(String(pin), 'utf8'), cipher.final()]);
    return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function openPin(sealed) {
    if (!sealed) return null;
    try {
        const [iv, tag, enc] = String(sealed).split('.');
        const decipher = createDecipheriv('aes-256-gcm', PIN_KEY, Buffer.from(iv, 'base64'));
        decipher.setAuthTag(Buffer.from(tag, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(enc, 'base64')), decipher.final()]).toString('utf8');
    } catch { return null; }
}
const newPin = () => String(Math.floor(100000 + Math.random() * 900000));

function checkPin(pin, salt, hash) {
    const candidate = scryptSync(pin, salt, 32);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

const json = (res, status, body) => {
    const payload = Buffer.from(JSON.stringify(body));
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
    if (payload.length > 1024 && String(res.req?.headers['accept-encoding'] || '').includes('gzip')) {
        headers['content-encoding'] = 'gzip';
        headers['vary'] = 'accept-encoding';
        res.writeHead(status, headers);
        return res.end(gzipSync(payload));
    }
    res.writeHead(status, headers);
    return res.end(payload);
};

async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) throw new Error('too large');
        chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('bad json'); }
}

async function accountFromRequest(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return null;
    const row = await one('SELECT t.account_id, t.expires_at, a.name, a.role, a.active FROM tokens t JOIN accounts a ON a.id = t.account_id WHERE t.token = ?', [token]);
    if (!row || Number(row.expires_at) < Date.now() || !Number(row.active)) return null;
    return { id: row.account_id, name: row.name, role: row.role };
}

const SHOP_TZ = process.env.SHOP_TZ || 'Africa/Cairo';
const tzFormat = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const tzParts = (ts) => {
    const out = {};
    for (const part of tzFormat.formatToParts(new Date(ts))) out[part.type] = part.value;
    return out;
};
const dateKey = (ts) => {
    const p = tzParts(ts);
    return `${p.year}-${p.month}-${p.day}`;
};
const startOfDay = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    const p = tzParts(guess);
    const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return guess - (asUtc - guess);
};
const addDays = (key, n) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
};
const startOfWeek = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const back = (weekday + 1) % 7;
    return startOfDay(addDays(key, -back));
};
const startOfMonth = (key) => startOfDay(`${key.slice(0, 7)}-01`);
const nextMonthKey = (key) => {
    const [y, m] = key.split('-').map(Number);
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};

function playAmount(rate, seconds, rounding) {
    if (rounding === 'half') return r2(Math.ceil(seconds / 1800) * (rate / 2));
    if (rounding === 'hour') return r2(Math.ceil(seconds / 3600) * rate);
    return r2((rate * seconds) / 3600);
}

const sessionOrders = (sessionId) => many('SELECT id, product_id, name, price, qty FROM session_orders WHERE session_id = ? ORDER BY seq', [sessionId]);
const ordersTotal = (lines) => r2(lines.reduce((sum, l) => sum + Number(l.price) * Number(l.qty), 0));

function sessionClock(row, now) {
    const elapsed = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
    const planned = row.planned_seconds === null || row.planned_seconds === undefined ? null : Number(row.planned_seconds);
    const billed = planned === null ? elapsed : Math.min(elapsed, planned);
    return { elapsed, planned, billed, done: planned !== null && elapsed >= planned };
}

async function activeSessions(now = Date.now()) {
    const rows = await many('SELECT * FROM sessions WHERE closed_at IS NULL ORDER BY device');
    const out = [];
    for (const row of rows) {
        const orders = await sessionOrders(row.id);
        const clockInfo = sessionClock(row, now);
        out.push({
            id: row.id,
            device: Number(row.device),
            startedAt: Number(row.started_at),
            rate: Number(row.rate),
            customer: row.customer,
            plannedSeconds: clockInfo.planned,
            done: clockInfo.done,
            orders,
            ordersTotal: ordersTotal(orders),
        });
    }
    return out;
}

async function dayReport(key) {
    const from = startOfDay(key);
    const to = from + 24 * 3600 * 1000;
    const sessions = await many('SELECT * FROM sessions WHERE closed_at >= ? AND closed_at < ? ORDER BY closed_at', [from, to]);
    const sales = await many('SELECT * FROM sales WHERE at >= ? AND at < ? ORDER BY at', [from, to]);
    const products = (await getSettings()).products;
    const receipts = [];
    let play = 0;
    let orderSales = 0;
    const byDevice = {};
    const byCategory = {};
    const byProduct = {};
    const addLines = (lines) => {
        for (const line of lines) {
            const product = products.find((p) => p.id === line.product_id || p.name === line.name);
            const category = product ? product.category : 'غير محدد';
            byCategory[category] = r2((byCategory[category] || 0) + line.price * line.qty);
            const entry = byProduct[line.name] || { name: line.name, qty: 0, money: 0 };
            entry.qty += Number(line.qty);
            entry.money = r2(entry.money + line.price * line.qty);
            byProduct[line.name] = entry;
        }
    };
    let creditTotal = 0;
    for (const s of sessions) {
        const orders = await sessionOrders(s.id);
        const items = ordersTotal(orders);
        if (isCredit(s.payment)) creditTotal += (Number(s.taken) || 0) + items;
        play += Number(s.taken) || 0;
        orderSales += items;
        addLines(orders);
        receipts.push({ id: s.id, kind: 'session', at: Number(s.closed_at), device: Number(s.device), customer: s.customer, seconds: Number(s.seconds) || 0, computed: Number(s.computed) || 0, taken: Number(s.taken) || 0, orders, total: r2((Number(s.taken) || 0) + items), by: s.closed_by });
        const entry = byDevice[s.device] || { device: Number(s.device), sessions: 0, seconds: 0, play: 0 };
        entry.sessions += 1;
        entry.seconds += Number(s.seconds) || 0;
        entry.play = r2(entry.play + (Number(s.taken) || 0));
        byDevice[s.device] = entry;
    }
    for (const sale of sales) {
        const lines = JSON.parse(sale.lines);
        if (isCredit(sale.payment)) creditTotal += Number(sale.total) || 0;
        orderSales = r2(orderSales + Number(sale.total) || 0);
        addLines(lines);
        receipts.push({ id: sale.id, kind: 'sale', at: Number(sale.at), device: null, customer: '', seconds: 0, computed: Number(sale.total), taken: Number(sale.total), orders: lines, total: Number(sale.total), by: sale.sold_by });
    }
    receipts.sort((a, b) => a.at - b.at);
    const shiftRows = await many('SELECT * FROM shifts WHERE opened_at >= ? AND opened_at < ? ORDER BY opened_at', [from, to]);
    const shifts = [];
    for (const row of shiftRows) {
        const totals = await shiftTotals(row.id);
        shifts.push({
            id: row.id,
            openedAt: Number(row.opened_at),
            openedBy: row.opened_by,
            closedAt: row.closed_at === null ? null : Number(row.closed_at),
            closedBy: row.closed_by,
            play: totals.play,
            drinks: totals.drinks,
            expected: row.closed_at === null ? totals.expected : Number(row.expected) || 0,
            handed: row.handed === null ? null : Number(row.handed),
            difference: row.handed === null ? null : r2(Number(row.handed) - (Number(row.expected) || 0)),
        });
    }
    const debtCollected = await debtCashInRange(from, to);
    const debtRows = await many('SELECT * FROM debts WHERE created_at >= ? AND created_at < ? ORDER BY created_at', [from, to]);
    return {
        date: key,
        shifts,
        credit: r2(creditTotal),
        cash: r2(play + orderSales - creditTotal),
        debtCollected,
        cashInHand: r2(play + orderSales - creditTotal + debtCollected),
        newDebts: debtRows.map((row) => ({ id: row.id, name: row.name, amount: Number(row.amount) || 0, createdAt: Number(row.created_at), createdBy: row.created_by || '' })),
        total: r2(play + orderSales),
        play: r2(play),
        sales: r2(orderSales),
        sessions: sessions.length,
        seconds: sessions.reduce((sum, s) => sum + (Number(s.seconds) || 0), 0),
        discount: r2(sessions.reduce((sum, s) => sum + ((Number(s.taken) || 0) - (Number(s.computed) || 0)), 0)),
        byDevice: Object.values(byDevice).sort((a, b) => a.device - b.device),
        byCategory: Object.entries(byCategory).map(([name, money]) => ({ name, money })).sort((a, b) => b.money - a.money),
        byProduct: Object.values(byProduct).sort((a, b) => b.qty - a.qty),
        receipts,
    };
}

await initDb({ databaseUrl: process.env.DATABASE_URL, sqlitePath: DB_PATH });

await loadPinKey();
const accountCount = await one('SELECT COUNT(*) AS n FROM accounts');
if (Number(accountCount.n) === 0) {
    await run('INSERT INTO accounts (id, name, pin_salt, pin_hash, role, active, created_at) VALUES (?,?,?,?,?,?,?)', [randomUUID(), (await getSettings()).ownerName, '', '', 'owner', 1, Date.now()]);
    console.log('seeded owner account without pin');
    for (const name of SEED_STAFF ? ['أدم', 'يوسف', 'عبده'] : []) {
        const pin = newPin();
        const { salt, hash } = hashPin(pin);
        await run('INSERT INTO accounts (id, name, pin_salt, pin_hash, pin_enc, role, active, created_at) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), name, salt, hash, sealPin(pin), 'staff', 1, Date.now()]);
    }
    if (SEED_STAFF) console.log('seeded staff accounts');
}

async function openShift() {
    return one('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY opened_at DESC LIMIT 1');
}

async function shiftTotals(shiftId) {
    const sessions = await many('SELECT taken, computed, seconds, payment FROM sessions WHERE shift_id = ? AND closed_at IS NOT NULL', [shiftId]);
    const orders = await many('SELECT o.price, o.qty, s.payment FROM session_orders o JOIN sessions s ON s.id = o.session_id WHERE s.shift_id = ? AND s.closed_at IS NOT NULL', [shiftId]);
    const sales = await many('SELECT total, payment FROM sales WHERE shift_id = ?', [shiftId]);
    const cashSessions = sessions.filter((row) => !isCredit(row.payment));
    const cashOrders = orders.filter((row) => !isCredit(row.payment));
    const cashSales = sales.filter((row) => !isCredit(row.payment));
    const play = r2(cashSessions.reduce((sum, row) => sum + (Number(row.taken) || 0), 0));
    const drinks = r2(cashOrders.reduce((sum, row) => sum + Number(row.price) * Number(row.qty), 0) + cashSales.reduce((sum, row) => sum + (Number(row.total) || 0), 0));
    const credit = r2(
        sessions.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + (Number(row.taken) || 0), 0)
        + orders.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + Number(row.price) * Number(row.qty), 0)
        + sales.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + (Number(row.total) || 0), 0)
    );
    const collected = await debtCashInRange(0, 0, shiftId);
    return {
        play,
        drinks,
        credit,
        collected,
        expected: r2(play + drinks + collected),
        salesTotal: r2(play + drinks + credit),
        sessions: sessions.length,
        seconds: sessions.reduce((sum, row) => sum + (Number(row.seconds) || 0), 0),
    };
}

async function shiftsInRange(from, to) {
    const rows = await many('SELECT * FROM shifts WHERE opened_at >= ? AND opened_at < ? ORDER BY opened_at', [from, to]);
    const out = [];
    for (const row of rows) {
        const totals = row.closed_at === null ? await shiftTotals(row.id) : { play: 0, drinks: 0, expected: Number(row.expected) || 0 };
        out.push({
            id: row.id,
            openedAt: Number(row.opened_at),
            openedBy: row.opened_by,
            closedAt: row.closed_at === null ? null : Number(row.closed_at),
            closedBy: row.closed_by,
            openingCash: Number(row.opening_cash) || 0,
            expected: row.closed_at === null ? totals.expected : Number(row.expected) || 0,
            play: totals.play,
            drinks: totals.drinks,
            handed: row.handed === null ? null : Number(row.handed),
            difference: row.handed === null ? null : r2(Number(row.handed) - (Number(row.expected) || 0)),
            note: row.note || '',
        });
    }
    return out;
}

const isCredit = (payment) => String(payment || '').toLowerCase() === 'credit';

async function createDebt({ name, phone, note, amount, me, shiftId, source, sourceId }) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const id = randomUUID();
    await run('INSERT INTO debts (id, name, phone, note, amount, paid, created_at, created_by, shift_id, source, source_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [id, clean, String(phone || ''), String(note || ''), r2(amount), 0, Date.now(), me ? me.name : '', shiftId || null, source, sourceId]);
    await logAudit(me, 'debt.new', `${clean} · ${r2(amount)} ج.م · ${source === 'session' ? 'جلسة' : 'بيع سريع'}`);
    return id;
}

async function debtsSummary(onlyOpen = true) {
    const rows = await many('SELECT * FROM debts ORDER BY created_at DESC LIMIT 500', []);
    const list = rows.map((row) => ({
        id: row.id,
        name: row.name,
        phone: row.phone || '',
        note: row.note || '',
        amount: Number(row.amount) || 0,
        paid: Number(row.paid) || 0,
        remaining: r2((Number(row.amount) || 0) - (Number(row.paid) || 0)),
        createdAt: Number(row.created_at),
        createdBy: row.created_by || '',
        settledAt: row.settled_at === null ? null : Number(row.settled_at),
        source: row.source || '',
    })).filter((row) => (onlyOpen ? row.remaining > 0.009 : true));
    const totalOpen = r2(list.reduce((sum, row) => sum + row.remaining, 0));
    return { debts: list, totalOpen };
}

async function debtCashInRange(from, to, shiftId = null) {
    const rows = shiftId
        ? await many('SELECT amount FROM debt_payments WHERE shift_id = ?', [shiftId])
        : await many('SELECT amount FROM debt_payments WHERE at >= ? AND at < ?', [from, to]);
    return r2(rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
}

async function daySummary(key) {
    const from = startOfDay(key);
    const to = from + 24 * 3600 * 1000;
    const sessions = await many('SELECT taken, computed, seconds, payment FROM sessions WHERE closed_at >= ? AND closed_at < ?', [from, to]);
    const sales = await many('SELECT total, payment FROM sales WHERE at >= ? AND at < ?', [from, to]);
    const orders = await many('SELECT o.price, o.qty, s.payment FROM session_orders o JOIN sessions s ON s.id = o.session_id WHERE s.closed_at >= ? AND s.closed_at < ?', [from, to]);
    const play = r2(sessions.reduce((sum, row) => sum + (Number(row.taken) || 0), 0));
    const saleTotal = r2(sales.reduce((sum, row) => sum + (Number(row.total) || 0), 0));
    const orderTotal = r2(orders.reduce((sum, row) => sum + Number(row.price) * Number(row.qty), 0));
    const credit = r2(
        sessions.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + (Number(row.taken) || 0), 0)
        + sales.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + (Number(row.total) || 0), 0)
        + orders.filter((row) => isCredit(row.payment)).reduce((sum, row) => sum + Number(row.price) * Number(row.qty), 0)
    );
    const debtCollected = await debtCashInRange(from, to);
    const total = r2(play + saleTotal + orderTotal);
    return {
        date: key,
        total,
        play,
        sales: r2(saleTotal + orderTotal),
        credit,
        cash: r2(total - credit),
        debtCollected,
        cashInHand: r2(total - credit + debtCollected),
        sessions: sessions.length,
        receipts: sessions.length + sales.length,
    };
}

async function logAudit(me, action, detail) {
    try {
        await run('INSERT INTO audit (id, at, actor, role, action, detail) VALUES (?,?,?,?,?,?)', [randomUUID(), Date.now(), me ? me.name : 'النظام', me ? me.role : 'system', action, String(detail || '')]);
    } catch (error) {
        console.error('audit failed', error.message);
    }
}

async function makeBackup(reason = 'تلقائي') {
    const [accounts, settings, sessions, sessionOrders, sales] = await Promise.all([
        many('SELECT * FROM accounts'),
        many('SELECT * FROM settings'),
        many('SELECT * FROM sessions'),
        many('SELECT * FROM session_orders'),
        many('SELECT * FROM sales'),
    ]);
    const payload = JSON.stringify({ at: Date.now(), reason, accounts, settings, sessions, session_orders: sessionOrders, sales });
    const day = dateKey(Date.now());
    const existing = await one('SELECT id FROM backups WHERE day = ?', [day]);
    if (existing) await run('UPDATE backups SET at = ?, payload = ? WHERE id = ?', [Date.now(), payload, existing.id]);
    else await run('INSERT INTO backups (id, at, day, payload) VALUES (?,?,?,?)', [randomUUID(), Date.now(), day, payload]);
    await run('DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY at DESC LIMIT 40)');
    return { bytes: payload.length, day };
}

const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname;

    if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS' });
        return res.end();
    }

    try {
        if (path === '/api/health') return json(res, 200, { ok: true, at: Date.now() });

        if (path === '/api/setup' && req.method === 'GET') {
            const owner = await one("SELECT pin_hash FROM accounts WHERE role = 'owner' ORDER BY created_at LIMIT 1");
            const settings = await getSettings();
            return json(res, 200, { needsSetup: !owner || !owner.pin_hash, ownerName: settings.ownerName, shopName: settings.shopName });
        }

        if (path === '/api/setup' && req.method === 'POST') {
            const owner = await one("SELECT * FROM accounts WHERE role = 'owner' ORDER BY created_at LIMIT 1");
            if (!owner) return json(res, 400, { error: 'مفيش حساب مالك' });
            if (owner.pin_hash) return json(res, 409, { error: 'الرقم متحدد بالفعل' });
            const { pin, name } = await readBody(req);
            if (!/^\d{4,8}$/.test(String(pin || ''))) return json(res, 400, { error: 'الرقم السري 4 لـ8 أرقام' });
            const cleanName = String(name || '').trim() || owner.name;
            const { salt, hash } = hashPin(String(pin));
            await run('UPDATE accounts SET name = ?, pin_salt = ?, pin_hash = ? WHERE id = ?', [cleanName, salt, hash, owner.id]);
            await putSettings({ ownerName: cleanName });
            await logAudit({ name: cleanName, role: 'owner' }, 'setup', 'أول تشغيل: المالك حدد رقمه السري');
            const token = randomBytes(24).toString('hex');
            await run('INSERT INTO tokens (token, account_id, expires_at) VALUES (?,?,?)', [token, owner.id, Date.now() + TOKEN_DAYS * 86400000]);
            return json(res, 200, { token, name: cleanName, role: 'owner' });
        }

        if (path === '/api/login' && req.method === 'POST') {
            const { name, pin } = await readBody(req);
            const account = await one('SELECT * FROM accounts WHERE active = 1 AND name = ?', [String(name || '').trim()]);
            if (account && !account.pin_hash) return json(res, 409, { error: 'الحساب ده لسه من غير رقم سري', needsSetup: account.role === 'owner' });
            if (!account || !checkPin(String(pin || ''), account.pin_salt, account.pin_hash)) return json(res, 401, { error: 'الاسم أو الرقم غلط' });
            const token = randomBytes(24).toString('hex');
            await run('INSERT INTO tokens (token, account_id, expires_at) VALUES (?,?,?)', [token, account.id, Date.now() + TOKEN_DAYS * 86400000]);
            return json(res, 200, { token, name: account.name, role: account.role });
        }

        const isApi = path.startsWith('/api/');
        const me = isApi ? await accountFromRequest(req) : null;
        if (isApi && !me) return json(res, 401, { error: 'محتاج تسجيل دخول' });

        if (path === '/api/logout' && req.method === 'POST') {
            await run('DELETE FROM tokens WHERE token = ?', [(req.headers.authorization || '').slice(7)]);
            return json(res, 200, { ok: true });
        }

        if (path === '/api/state' && req.method === 'GET') {
            const settings = await getSettings();
            const active = await activeSessions();
            const now = Date.now();
            const body = {
                now,
                me: { name: me.name, role: me.role },
                settings,
                active: active.map((s) => {
                    const elapsed = Math.max(0, Math.floor((now - s.startedAt) / 1000));
                    const billed = s.plannedSeconds === null ? elapsed : Math.min(elapsed, s.plannedSeconds);
                    return { ...s, elapsed, seconds: billed, computed: playAmount(s.rate, billed, settings.rounding) };
                }),
                day: me.role === 'owner' ? await daySummary(dateKey(now)) : null,
            };
            const shift = await openShift();
            body.shift = shift ? { id: shift.id, openedAt: Number(shift.opened_at), openedBy: shift.opened_by, openingCash: Number(shift.opening_cash) || 0, totals: await shiftTotals(shift.id) } : null;
            if (me.role === 'owner') {
                const rows = await many('SELECT id, name, role, active, pin_enc FROM accounts ORDER BY created_at');
                body.accounts = rows.map((a) => ({ id: a.id, name: a.name, role: a.role, active: Number(a.active), pin: a.role === 'owner' ? null : openPin(a.pin_enc) }));
            }
            return json(res, 200, body);
        }

async function rangeReport(from, to) {
    const byProduct = {};
    const byCategory = {};
    const byDevice = {};
    const days = [];
    let total = 0;
    let play = 0;
    let sales = 0;
    let sessions = 0;
    let seconds = 0;
    let credit = 0;
    let debtCollected = 0;
    for (let key = dateKey(from); startOfDay(key) < to; key = addDays(key, 1)) {
        const day = await dayReport(key);
        days.push({ date: day.date, total: day.total, play: day.play, sales: day.sales, sessions: day.sessions, seconds: day.seconds });
        total = r2(total + day.total);
        play = r2(play + day.play);
        sales = r2(sales + day.sales);
        credit = r2(credit + (day.credit || 0));
        debtCollected = r2(debtCollected + (day.debtCollected || 0));
        sessions += day.sessions;
        seconds += day.seconds;
        for (const row of day.byProduct) {
            const entry = byProduct[row.name] || { name: row.name, qty: 0, money: 0 };
            entry.qty += Number(row.qty);
            entry.money = r2(entry.money + row.money);
            byProduct[row.name] = entry;
        }
        for (const row of day.byCategory) byCategory[row.name] = r2((byCategory[row.name] || 0) + row.money);
        for (const row of day.byDevice) {
            const entry = byDevice[row.device] || { device: row.device, sessions: 0, seconds: 0, play: 0 };
            entry.sessions += row.sessions;
            entry.seconds += row.seconds;
            entry.play = r2(entry.play + row.play);
            byDevice[row.device] = entry;
        }
    }
    const shiftRows = await shiftsInRange(from, to);
    const catalogue = (await getSettings()).products;
    const rows = catalogue.map((item) => {
        const entry = byProduct[item.name] || { qty: 0, money: 0 };
        return { id: item.id, name: item.name, category: item.category, price: item.price, qty: entry.qty, money: entry.money };
    });
    const extra = Object.values(byProduct).filter((row) => !catalogue.some((item) => item.name === row.name));
    return {
        start: dateKey(from),
        end: dateKey(to - 86400000),
        total,
        play,
        sales,
        sessions,
        seconds,
        products: [...rows, ...extra],
        byCategory: Object.entries(byCategory).map(([name, money]) => ({ name, money })).sort((a, b) => b.money - a.money),
        credit,
        cash: r2(total - credit),
        debtCollected,
        cashInHand: r2(total - credit + debtCollected),
        byDevice: Object.values(byDevice).sort((a, b) => a.device - b.device),
        shifts: shiftRows,
        shiftsSummary: {
            count: shiftRows.length,
            expected: r2(shiftRows.reduce((sum, row) => sum + row.expected, 0)),
            handed: r2(shiftRows.reduce((sum, row) => sum + (row.handed === null ? 0 : row.handed), 0)),
            difference: r2(shiftRows.reduce((sum, row) => sum + (row.difference === null ? 0 : row.difference), 0)),
        },
        days,
    };
}

const weekReport = (key) => {
    const from = startOfWeek(key);
    return rangeReport(from, from + 7 * 86400000);
};

const monthReport = (key) => rangeReport(startOfMonth(key), startOfDay(nextMonthKey(key)));

        if (path === '/api/shifts' && req.method === 'POST') {
            const body = await readBody(req);
            if (await openShift()) return json(res, 409, { error: 'في شفت مفتوح بالفعل' });
            const cash = body.openingCash === undefined || String(body.openingCash).trim() === '' ? 0 : Number(body.openingCash);
            if (!Number.isFinite(cash) || cash < 0) return json(res, 400, { error: 'النقدية غلط' });
            const id = randomUUID();
            await run('INSERT INTO shifts (id, opened_at, opened_by, opening_cash) VALUES (?,?,?,?)', [id, Date.now(), me.name, r2(cash)]);
            await logAudit(me, 'shift.open', `فتح شفت · نقدية ${r2(cash)}`);
            return json(res, 200, { id });
        }

        const shiftClose = path.match(/^\/api\/shifts\/([\w-]+)\/close$/);
        if (shiftClose && req.method === 'POST') {
            const body = await readBody(req);
            const row = await one('SELECT * FROM shifts WHERE id = ? AND closed_at IS NULL', [shiftClose[1]]);
            if (!row) return json(res, 404, { error: 'الشفت مش موجود' });
            const totals = await shiftTotals(row.id);
            const handed = body.handed === undefined || String(body.handed).trim() === '' ? totals.expected : Number(body.handed);
            if (!Number.isFinite(handed) || handed < 0) return json(res, 400, { error: 'المبلغ غلط' });
            await run('UPDATE shifts SET closed_at = ?, closed_by = ?, handed = ?, expected = ?, note = ? WHERE id = ?', [Date.now(), me.name, r2(handed), totals.expected, String(body.note || ''), row.id]);
            await logAudit(me, 'shift.close', `قفل شفت ${row.opened_by} · متوقع ${totals.expected} · اتسلم ${r2(handed)} · فرق ${r2(handed - totals.expected)}`);
            return json(res, 200, { expected: totals.expected, handed: r2(handed), difference: r2(handed - totals.expected), play: totals.play, drinks: totals.drinks });
        }

        if (path === '/api/debts' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            return json(res, 200, await debtsSummary(true));
        }

        const debtPay = path.match(/^\/api\/debts\/([\w-]+)\/pay$/);
        if (debtPay && req.method === 'POST') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const body = await readBody(req);
            const debt = await one('SELECT * FROM debts WHERE id = ?', [debtPay[1]]);
            if (!debt) return json(res, 404, { error: 'الدين مش موجود' });
            const remaining = r2((Number(debt.amount) || 0) - (Number(debt.paid) || 0));
            const amount = body.amount === undefined || String(body.amount).trim() === '' ? remaining : Number(body.amount);
            if (!Number.isFinite(amount) || amount <= 0) return json(res, 400, { error: 'المبلغ غلط' });
            if (amount > remaining + 0.009) return json(res, 400, { error: 'المبلغ أكبر من الباقي (' + remaining + ')' });
            const shift = await openShift();
            await run('INSERT INTO debt_payments (id, debt_id, at, amount, by, shift_id) VALUES (?,?,?,?,?,?)', [randomUUID(), debt.id, Date.now(), r2(amount), me.name, shift ? shift.id : null]);
            const paid = r2((Number(debt.paid) || 0) + amount);
            const settled = paid >= (Number(debt.amount) || 0) - 0.009;
            await run('UPDATE debts SET paid = ?, settled_at = ? WHERE id = ?', [paid, settled ? Date.now() : null, debt.id]);
            await logAudit(me, 'debt.pay', `${debt.name} · دفع ${r2(amount)} · الباقي ${r2((Number(debt.amount) || 0) - paid)}`);
            return json(res, 200, { paid, remaining: r2((Number(debt.amount) || 0) - paid), settled });
        }

        if (path === '/api/audit' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const limit = Math.min(500, Math.max(20, Number(url.searchParams.get('limit')) || 200));
            const rows = await many('SELECT at, actor, role, action, detail FROM audit ORDER BY at DESC LIMIT ?', [limit]);
            return json(res, 200, { entries: rows.map((row) => ({ at: Number(row.at), actor: row.actor, role: row.role, action: row.action, detail: row.detail })) });
        }

        if (path === '/api/backup' && req.method === 'POST') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const info = await makeBackup('يدوي');
            await logAudit(me, 'backup', 'نسخة احتياطية يدوية');
            return json(res, 200, { ok: true, ...info });
        }

        if (path === '/api/backups' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const rows = await many('SELECT id, at, day, LENGTH(payload) AS size FROM backups ORDER BY at DESC LIMIT 40', []);
            return json(res, 200, { backups: rows.map((row) => ({ id: row.id, at: Number(row.at), day: row.day, bytes: Number(row.size) || 0 })) });
        }

        if (path === '/api/backup' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const row = await one('SELECT day, payload FROM backups WHERE id = ?', [url.searchParams.get('id') || '']);
            if (!row) return json(res, 404, { error: 'النسخة مش موجودة' });
            const payload = Buffer.from(row.payload);
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="paris-backup-${row.day}.json"`, 'cache-control': 'no-store' });
            return res.end(payload);
        }

        if (path === '/api/week' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            return json(res, 200, await weekReport(url.searchParams.get('date') || dateKey(Date.now())));
        }

        if (path === '/api/month' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            return json(res, 200, await monthReport(url.searchParams.get('date') || dateKey(Date.now())));
        }

        if (path === '/api/day' && req.method === 'GET') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            return json(res, 200, await dayReport(url.searchParams.get('date') || dateKey(Date.now())));
        }

        if (path === '/api/sessions' && req.method === 'POST') {
            const { device, customer, minutes } = await readBody(req);
            const n = Number(device);
            const settings = await getSettings();
            if (!Number.isInteger(n) || n < 1 || n > settings.devices.length) return json(res, 400, { error: 'رقم الجهاز غلط' });
            const open = await one('SELECT id FROM sessions WHERE device = ? AND closed_at IS NULL', [n]);
            if (open) return json(res, 409, { error: 'الجهاز ده شغال بالفعل' });
            let planned = null;
            if (minutes !== undefined && minutes !== null && String(minutes).trim() !== '') {
                const mins = Number(minutes);
                if (!Number.isFinite(mins) || mins < 1 || mins > 1440) return json(res, 400, { error: 'المدة لازم تكون بين دقيقة و1440 دقيقة' });
                planned = Math.round(mins * 60);
            }
            const id = randomUUID();
            const active = await openShift();
            await run('INSERT INTO sessions (id, device, started_at, rate, customer, opened_by, planned_seconds, shift_id) VALUES (?,?,?,?,?,?,?,?)', [id, n, Date.now(), settings.hourly, String(customer || ''), me.name, planned, active ? active.id : null]);
            await logAudit(me, 'session.open', `جهاز ${n} · ${planned ? 'مدة ' + planned / 60 + ' دقيقة' : 'مفتوح'}`);
            return json(res, 200, { id, plannedSeconds: planned });
        }

        const sessionMatch = path.match(/^\/api\/sessions\/([\w-]+)$/);
        if (sessionMatch && req.method === 'PATCH') {
            const body = await readBody(req);
            const row = await one('SELECT * FROM sessions WHERE id = ? AND closed_at IS NULL', [sessionMatch[1]]);
            if (!row) return json(res, 404, { error: 'الجلسة مش موجودة' });
            if (body.customer !== undefined) await run('UPDATE sessions SET customer = ? WHERE id = ?', [String(body.customer || ''), row.id]);
            if (body.extendMinutes !== undefined) {
                const mins = Number(body.extendMinutes);
                if (!Number.isFinite(mins) || mins <= 0 || mins > 1440) return json(res, 400, { error: 'المدة غلط' });
                const current = row.planned_seconds === null || row.planned_seconds === undefined ? null : Number(row.planned_seconds);
                const base = current === null ? Math.max(1, Math.floor((Date.now() - Number(row.started_at)) / 60000)) : current / 60;
                await run('UPDATE sessions SET planned_seconds = ? WHERE id = ?', [Math.round((base + mins) * 60), row.id]);
            }
            if (body.planned !== undefined) {
                if (body.planned === null || String(body.planned).trim() === '') await run('UPDATE sessions SET planned_seconds = NULL WHERE id = ?', [row.id]);
                else {
                    const mins = Number(body.planned);
                    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) return json(res, 400, { error: 'المدة غلط' });
                    await run('UPDATE sessions SET planned_seconds = ? WHERE id = ?', [Math.round(mins * 60), row.id]);
                }
            }
            if (body.extendMinutes !== undefined) await logAudit(me, 'session.extend', `جهاز ${row.device} · +${Number(body.extendMinutes)} دقيقة`);
            if (body.planned !== undefined) await logAudit(me, 'session.planned', `جهاز ${row.device} · ${body.planned === null ? 'مفتوح' : Number(body.planned) + ' دقيقة'}`);
            if (body.customer !== undefined && body.extendMinutes === undefined && body.planned === undefined) await logAudit(me, 'session.customer', `جهاز ${row.device} · ${String(body.customer || '')}`);
            return json(res, 200, { ok: true });
        }

        const orderMatch = path.match(/^\/api\/sessions\/([\w-]+)\/orders$/);
        if (orderMatch && req.method === 'POST') {
            const { productId, delta = 1 } = await readBody(req);
            const session = await one('SELECT id, device FROM sessions WHERE id = ? AND closed_at IS NULL', [orderMatch[1]]);
            if (!session) return json(res, 404, { error: 'الجلسة مش موجودة' });
            const product = (await getSettings()).products.find((p) => p.id === productId);
            if (!product || product.price === null) return json(res, 400, { error: 'المنتج مش موجود' });
            const step = Number(delta) >= 0 ? 1 : -1;
            const line = await one('SELECT * FROM session_orders WHERE session_id = ? AND product_id = ?', [session.id, product.id]);
            if (line) {
                const qty = Number(line.qty) + step;
                if (qty <= 0) await run('DELETE FROM session_orders WHERE id = ?', [line.id]);
                else await run('UPDATE session_orders SET qty = ? WHERE id = ?', [qty, line.id]);
            } else if (step > 0) {
                await run('INSERT INTO session_orders (id, session_id, product_id, name, price, qty) VALUES (?,?,?,?,?,1)', [randomUUID(), session.id, product.id, product.name, product.price]);
            }
            await logAudit(me, 'session.order', `جهاز ${session.device} · ${step > 0 ? '+' : '-'}${product.name}`);
            return json(res, 200, { ok: true });
        }

        const closeMatch = path.match(/^\/api\/sessions\/([\w-]+)\/close$/);
        if (closeMatch && req.method === 'POST') {
            const { taken, payment, debtName, debtPhone, debtNote } = await readBody(req);
            const session = await one('SELECT * FROM sessions WHERE id = ? AND closed_at IS NULL', [closeMatch[1]]);
            if (!session) return json(res, 404, { error: 'الجلسة مش موجودة' });
            const settings = await getSettings();
            const now = Date.now();
            const clockInfo = sessionClock(session, now);
            const seconds = clockInfo.billed;
            const computed = playAmount(Number(session.rate), seconds, settings.rounding);
            const value = taken === undefined || taken === null || taken === '' ? computed : Number(taken);
            if (!Number.isFinite(value) || value < 0) return json(res, 400, { error: 'المبلغ غلط' });
            const ordersValue = ordersTotal(await sessionOrders(session.id));
            const credit = isCredit(payment);
            if (credit && !String(debtName || '').trim()) return json(res, 400, { error: 'اكتب اسم اللي خد بالدين' });
            await run('UPDATE sessions SET closed_at = ?, closed_by = ?, seconds = ?, computed = ?, taken = ?, payment = ? WHERE id = ?', [now, me.name, seconds, computed, r2(value), credit ? 'credit' : 'cash', session.id]);
            let debtId = null;
            if (credit) {
                debtId = await createDebt({ name: debtName, phone: debtPhone, note: debtNote, amount: r2(value + ordersValue), me, shiftId: session.shift_id, source: 'session', sourceId: session.id });
            }
            await logAudit(me, 'session.close', `جهاز ${session.device} · محسوب ${computed} · ${credit ? 'دين على ' + String(debtName).trim() : 'اتاخد ' + r2(value)} · ${Math.round(seconds / 60)} دقيقة`);
            return json(res, 200, { computed, taken: r2(value), orders: ordersValue, seconds, credit, debtId });
        }

        if (path === '/api/sales' && req.method === 'POST') {
            const { lines, payment, debtName, debtPhone, debtNote } = await readBody(req);
            if (!Array.isArray(lines) || !lines.length) return json(res, 400, { error: 'السلة فاضية' });
            const products = (await getSettings()).products;
            const clean = [];
            for (const line of lines) {
                const product = products.find((p) => p.id === line.productId);
                if (!product || product.price === null) return json(res, 400, { error: 'منتج مش موجود' });
                clean.push({ product_id: product.id, name: product.name, price: product.price, qty: Math.max(1, Math.floor(Number(line.qty) || 1)) });
            }
            const total = ordersTotal(clean);
            const id = randomUUID();
            const saleShift = await openShift();
            const credit = isCredit(payment);
            if (credit && !String(debtName || '').trim()) return json(res, 400, { error: 'اكتب اسم اللي خد بالدين' });
            await run('INSERT INTO sales (id, at, lines, total, sold_by, shift_id, payment) VALUES (?,?,?,?,?,?,?)', [id, Date.now(), JSON.stringify(clean), total, me.name, saleShift ? saleShift.id : null, credit ? 'credit' : 'cash']);
            let debtId = null;
            if (credit) debtId = await createDebt({ name: debtName, phone: debtPhone, note: debtNote, amount: total, me, shiftId: saleShift ? saleShift.id : null, source: 'sale', sourceId: id });
            await logAudit(me, 'sale', `بيع سريع ${total} ج.م · ${clean.reduce((sum, line) => sum + line.qty, 0)} صنف${credit ? ' · دين على ' + String(debtName).trim() : ''}`);
            return json(res, 200, { id, total, credit, debtId });
        }

        if (path === '/api/settings' && req.method === 'PUT') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const patch = await readBody(req);
            const allowed = {};
            for (const key of ['shopName', 'ownerName', 'hourly', 'rounding', 'devices', 'categories', 'products']) if (patch[key] !== undefined) allowed[key] = patch[key];
            if (allowed.hourly !== undefined) {
                const value = Number(allowed.hourly);
                if (!Number.isFinite(value) || value <= 0) return json(res, 400, { error: 'السعر غلط' });
                allowed.hourly = r2(value);
            }
            if (allowed.rounding !== undefined && !['exact', 'half', 'hour'].includes(allowed.rounding)) return json(res, 400, { error: 'طريقة الحساب غلط' });
            if (allowed.devices !== undefined && (!Array.isArray(allowed.devices) || allowed.devices.length < 1 || allowed.devices.length > 30)) return json(res, 400, { error: 'عدد الأجهزة لازم يكون بين 1 و30' });
            if (allowed.products !== undefined) allowed.products = allowed.products.map((p) => ({ id: String(p.id), name: String(p.name || ''), price: p.price === null || p.price === '' || p.price === undefined ? null : r2(Number(p.price)), category: String(p.category || '') }));
            const updated = await putSettings(allowed);
            await logAudit(me, 'settings', Object.keys(allowed).join(' · '));
            return json(res, 200, { settings: updated });
        }

        if (path === '/api/accounts' && req.method === 'POST') {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const { name, pin, role = 'staff' } = await readBody(req);
            const cleanName = String(name || '').trim();
            if (!cleanName) return json(res, 400, { error: 'الاسم مطلوب' });
            const given = pin === undefined || pin === null || String(pin).trim() === '' ? newPin() : String(pin).trim();
            if (!/^\d{4,8}$/.test(given)) return json(res, 400, { error: 'الرقم السري 4 لـ8 أرقام' });
            if (await one('SELECT id FROM accounts WHERE name = ?', [cleanName])) return json(res, 409, { error: 'الاسم مستخدم' });
            const { salt, hash } = hashPin(given);
            await run('INSERT INTO accounts (id, name, pin_salt, pin_hash, pin_enc, role, active, created_at) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), cleanName, salt, hash, sealPin(given), role === 'owner' ? 'owner' : 'staff', 1, Date.now()]);
            await logAudit(me, 'account.add', `موظف جديد: ${cleanName}`);
            return json(res, 200, { ok: true, pin: given });
        }

        const accountMatch = path.match(/^\/api\/accounts\/([\w-]+)$/);
        if (accountMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
            if (me.role !== 'owner') return json(res, 403, { error: 'للمالك بس' });
            const target = await one('SELECT * FROM accounts WHERE id = ?', [accountMatch[1]]);
            if (!target) return json(res, 404, { error: 'الحساب مش موجود' });
            if (target.role === 'owner') return json(res, 400, { error: 'حساب المالك مش بيتعدل من هنا' });
            if (req.method === 'DELETE') {
                await run('UPDATE accounts SET active = 0 WHERE id = ?', [target.id]);
                await run('DELETE FROM tokens WHERE account_id = ?', [target.id]);
                await logAudit(me, 'account.disable', `إيقاف: ${target.name}`);
                return json(res, 200, { ok: true });
            }
            const body = await readBody(req);
            let freshPin = null;
            if (body.pin !== undefined) {
                freshPin = String(body.pin).trim() === '' ? newPin() : String(body.pin).trim();
                if (!/^\d{4,8}$/.test(freshPin)) return json(res, 400, { error: 'الرقم السري 4 لـ8 أرقام' });
                const { salt, hash } = hashPin(freshPin);
                await run('UPDATE accounts SET pin_salt = ?, pin_hash = ?, pin_enc = ? WHERE id = ?', [salt, hash, sealPin(freshPin), target.id]);
                await run('DELETE FROM tokens WHERE account_id = ?', [target.id]);
            }
            if (body.active !== undefined) await run('UPDATE accounts SET active = ? WHERE id = ?', [body.active ? 1 : 0, target.id]);
            if (freshPin) await logAudit(me, 'account.pin', `رقم سري جديد: ${target.name}`);
            if (body.active !== undefined) await logAudit(me, body.active ? 'account.enable' : 'account.disable', target.name);
            return json(res, 200, { ok: true, pin: freshPin });
        }

        if (req.method === 'GET') {
            const root = join(process.cwd(), 'public');
            let file = join(root, normalize(path).replace(/^(\.\.[/\\])+/, ''));
            if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
            if (!existsSync(file)) return json(res, 404, { error: 'not found' });
            const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
            const info = statSync(file);
            const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
            const type = types[extname(file)] || 'application/octet-stream';
            const compressible = /^(text\/|application\/json|image\/svg)/.test(type);
            if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'no-cache' }); return res.end(); }
            const headers = { 'content-type': type, etag, 'cache-control': 'no-cache', vary: 'accept-encoding' };
            if (compressible && info.size > 1024 && String(req.headers['accept-encoding'] || '').includes('gzip')) {
                headers['content-encoding'] = 'gzip';
                res.writeHead(200, headers);
                return res.end(gzipSync(readFileSync(file)));
            }
            res.writeHead(200, headers);
            return createReadStream(file).pipe(res);
        }

        return json(res, 404, { error: 'not found' });
    } catch (error) {
        console.error(error);
        return json(res, 400, { error: error.message === 'bad json' ? 'بيانات غلط' : 'حصل خطأ' });
    }
});

makeBackup('بداية التشغيل').then((info) => console.log('backup ready', info.bytes)).catch((error) => console.error('backup failed', error.message));
setInterval(() => { makeBackup('تلقائي').catch((error) => console.error('backup failed', error.message)); }, 6 * 3600 * 1000);

server.listen(PORT, () => console.log(`paris server on :${PORT}`));
