// كافيه باريس — واجهة الإدارة (بدون أي مكتبات).
const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const toastEl = $('#toast');

const S = {
    token: localStorage.getItem('paris.token') || '',
    me: null,
    data: null,
    view: { name: 'board' },
    cart: {},
    flash: '',
    error: '',
    form: { loginName: '', loginPin: '', newName: '', newPin: '', closeValue: '', customer: '', restore: '', setupName: '', setupPin: '', setupPin2: '', startMinutes: '', openingCash: '', handed: '', shiftNote: '', payMode: 'cash', debtName: '', debtPhone: '', debtNote: '', debtPay: '' },
    debts: null,
    setup: null,
    products: null,
    report: { week: null, month: null },
    dayFull: null,
    audit: null,
    backups: null,
    netWarn: false,
    alerted: {},
    anchor: { week: '', month: '' },
};

const AUTO_KEY = 'paris.auto';
const autoRefresh = () => localStorage.getItem(AUTO_KEY) !== '0';

const r2 = (n) => Math.round(n * 100) / 100;
const money = (n) => {
    const v = r2(Number(n) || 0);
    return (Number.isInteger(v) ? String(v) : v.toFixed(2)) + ' ج.م';
};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function duration(total) {
    const s = Math.max(0, Math.floor(total));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function spoken(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const parts = [];
    if (h === 1) parts.push('ساعة');
    else if (h === 2) parts.push('ساعتين');
    else if (h > 2) parts.push(`${h} ساعات`);
    if (m === 1) parts.push('دقيقة');
    else if (m === 2) parts.push('دقيقتين');
    else if (m > 2) parts.push(`${m} دقايق`);
    if (!parts.length) {
        const sec = s % 60;
        return sec <= 1 ? 'أقل من دقيقة' : `${sec} ثانية`;
    }
    return parts.join(' و');
}

const clock = (ts) => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json', ...(S.token ? { authorization: `Bearer ${S.token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    let payload = null;
    try { payload = await res.json(); } catch { payload = null; }
    if (!res.ok) {
        if (res.status === 401 && path !== '/api/login') {
            S.token = '';
            localStorage.removeItem('paris.token');
            S.me = null;
            S.view = { name: 'board' };
            render();
        }
        const error = new Error((payload && payload.error) || 'حصل خطأ');
        if (payload) { error.needsSetup = payload.needsSetup; error.ownerName = payload.ownerName; }
        throw error;
    }
    return payload;
}

async function loadReport(kind, dateText) {
    try {
        S.report[kind] = await api('/api/' + kind + (dateText ? '?date=' + encodeURIComponent(dateText) : ''));
        S.anchor[kind] = dateText || S.report[kind].start;
    } catch (error) {
        S.error = error.message;
    }
    render();
}

let audioCtx = null;
function armAudio() {
    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch { /* الصوت مش متاح */ }
}

function beep(times = 3) {
    armAudio();
    if (!audioCtx) return;
    for (let i = 0; i < times; i += 1) {
        const start = audioCtx.currentTime + i * 0.42;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.35, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.34);
    }
}

function checkAlerts(active) {
    if (!Array.isArray(active)) return;
    const finished = active.filter((s) => s.done);
    const fresh = finished.filter((s) => !S.alerted[s.id]);
    if (!fresh.length) return;
    fresh.forEach((s) => { S.alerted[s.id] = true; });
    beep(4);
    try {
        if ('Notification' in window && Notification.permission === 'granted') {
            const names = fresh.map((s) => (S.data && S.data.settings.devices[s.device - 1]) || 'جهاز ' + s.device).join('، ');
            new Notification('خلص الوقت', { body: names });
        }
    } catch { /* التنبيه مش متاح */ }
    if (S.view.name === 'board') render();
}

async function loadDay() {
    try { S.dayFull = await api('/api/day'); } catch (error) { S.error = error.message; }
    render();
}

async function loadDebts() {
    try { S.debts = await api('/api/debts'); } catch (error) { S.error = error.message; }
    render();
}

async function loadAudit() {
    try { S.audit = (await api('/api/audit?limit=300')).entries; } catch (error) { S.error = error.message; }
    render();
}

async function loadBackups() {
    try { S.backups = (await api('/api/backups')).backups; } catch (error) { S.error = error.message; }
    render();
}

function toast(text) {
    S.flash = text;
    render();
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { S.flash = ''; render(); }, 5000);
}

// ---------------- data ----------------
async function refresh() {
    if (!S.token) return;
    try {
        const data = await api('/api/state');
        S.data = data;
        S.me = data.me;
        S.netWarn = false;
        checkAlerts(data.active);
        if (!S.products) S.products = data.settings.products.map((p) => ({ ...p }));
        const active = document.activeElement;
        const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
        if (!typing) render();
    } catch (error) {
        S.error = error.message;
        if (error.message === 'حصل خطأ' || /fetch|network|Failed/i.test(String(error.message))) S.netWarn = true;
        render();
    }
}

// ---------------- views ----------------
function shopTitle() {
    const s = (S.data && S.data.settings) || {};
    return s.shopName || S.shopName || 'كافيه باريس';
}
function setupView() {
    return `<div class="login">
        <h1>${esc(shopTitle())}</h1>
        <p class="muted" style="text-align:center">أول تشغيل: حدد اسمك والرقم السري بتاعك</p>
        <div class="field"><label for="sn">اسمك</label><input id="sn" data-f="setupName" value="${esc(S.form.setupName)}" autocomplete="name"></div>
        <div class="field"><label for="sp">الرقم السري (4 لـ8 أرقام)</label><input id="sp" data-f="setupPin" type="password" inputmode="numeric" value="${esc(S.form.setupPin)}"></div>
        <div class="field"><label for="sp2">تأكيد الرقم</label><input id="sp2" data-f="setupPin2" type="password" inputmode="numeric" value="${esc(S.form.setupPin2)}"></div>
        ${S.error ? `<p class="error">${esc(S.error)}</p>` : ''}
        <button class="btn primary" data-a="setup">حفظ وابدأ</button>
    </div>`;
}

function loginView() {
    return `<div class="login">
        <h1>${esc(shopTitle())}</h1>
        <p class="muted" style="text-align:center">ادخل باسمك والرقم السري</p>
        <div class="field"><label for="ln">الاسم</label><input id="ln" data-f="loginName" value="${esc(S.form.loginName)}" autocomplete="username"></div>
        <div class="field"><label for="lp">الرقم السري</label><input id="lp" data-f="loginPin" type="password" inputmode="numeric" value="${esc(S.form.loginPin)}" autocomplete="current-password"></div>
        ${S.error ? `<p class="error">${esc(S.error)}</p>` : ''}
        <button class="btn primary" data-a="login">دخول</button>
    </div>`;
}

function header() {
    const owner = S.me && S.me.role === 'owner';
    const today = new Date().toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
    const tabs = [['board', 'الأجهزة'], ['sale', 'بيع سريع']];
    if (owner) tabs.push(['day', 'حساب اليوم'], ['week', 'الأسبوع'], ['month', 'الشهر'], ['debts', 'الديون'], ['audit', 'السجل'], ['settings', 'الإعدادات']);
    const current = S.view.name === 'device' || S.view.name === 'close' ? 'board' : S.view.name;
    return `<h1>${esc(shopTitle())}</h1>
    <p class="head-fact">${esc(today)} · ${esc(owner ? S.data.settings.ownerName : 'موظف')}</p>
    <p class="intro">اضغط على جهاز فاضي تبدأ جلسة، والوقت والمبلغ بيزيدوا مع الساعة. كل حاجة بتتسجل في يومية النهارده.</p>
    <div class="bar">
        <nav class="tabs">${tabs.map(([id, label]) => `<button class="tab" data-a="tab:${id}" aria-current="${current === id ? 'page' : 'false'}">${label}</button>`).join('')}</nav>
        <div class="role"><button class="btn ghost small" data-a="refresh-now">تحديث</button><span class="muted">${esc(S.me.name)}</span><button class="btn ghost small" data-a="logout">خروج</button></div>
    </div>`;
}

function boardView() {
    const { settings, active } = S.data;
    const byDevice = {};
    active.forEach((s) => { byDevice[s.device] = s; });
    const busy = active.length;
    const openValue = r2(active.reduce((sum, s) => sum + s.computed + s.ordersTotal, 0));
    const owner = S.me.role === 'owner';
    const strip = `<div class="strip">
        <div><span class="k">شغال دلوقتي</span><span class="v">${busy} من ${settings.devices.length}</span></div>
        <div><span class="k">فاضي</span><span class="v">${settings.devices.length - busy}</span></div>
        <div><span class="k">قيمة الجلسات المفتوحة</span><span class="v">${money(openValue)}</span></div>
        ${owner ? `<div><span class="k">تحصيل النهارده</span><span class="v teal">${money(S.data.day.total)}</span></div>` : ''}
    </div>`;
    const shiftBar = S.data.shift
        ? `<div class="block"><div class="line"><div class="line-main"><span class="line-name">شفت مفتوح · ${esc(S.data.shift.openedBy)}</span><span class="line-note">من ${clock(S.data.shift.openedAt)} · تحصيل الشفت ${money(S.data.shift.totals.expected)} (لعب ${money(S.data.shift.totals.play)} + مشروبات ${money(S.data.shift.totals.drinks)})</span></div><button class="btn small" data-a="shift-close">اقفل الشفت</button></div></div>`
        : `<div class="block"><div class="line"><div class="line-main"><span class="line-name">مفيش شفت مفتوح</span><span class="line-note">افتح شفت عشان الحساب يتفصل باسمك</span></div><button class="btn small" data-a="shift-open">افتح شفت</button></div></div>`;
    const cards = settings.devices.map((name, index) => {
        const n = index + 1;
        const s = byDevice[n];
        if (!s) {
            return `<div class="card">
                <div class="card-top"><span class="name">${esc(name)}</span><span class="pill">فاضي</span></div>
                <p class="muted">جاهز لعميل جديد</p>
                <button class="btn primary" data-a="startopts:${n}">ابدأ جلسة</button>
            </div>`;
        }
        const left = s.plannedSeconds ? Math.max(0, s.plannedSeconds - s.seconds) : null;
        return `<div class="card busy${s.done ? ' done' : ''}">
            <div class="card-top"><span class="name">${esc(name)}</span><span class="pill ${s.done ? 'alert' : 'busy'}">${s.done ? 'خلص الوقت' : 'شغال'}</span></div>
            <div class="timer">${duration(s.seconds)}</div>
            <p class="muted">${s.done ? 'الوقت المحدد خلص · ' + duration(s.plannedSeconds) : esc(s.customer || 'بدأ ' + clock(s.startedAt))}${s.orders.length ? ` · ${s.orders.reduce((a, o) => a + o.qty, 0)} طلب` : ''}${!s.done && left !== null ? ` · فاضل ${spoken(left)}` : ''}</p>
            <div class="money-line"><span>اللعب <b>${money(s.computed)}</b></span>${s.ordersTotal ? `<span>الطلبات <b>${money(s.ordersTotal)}</b></span>` : ''}</div>
            ${s.done ? `<button class="btn primary" data-a="close-at:${n}">اقفل وعدّل المبلغ</button><button class="btn ghost small" data-a="open:${n}">الطلبات</button>` : `<button class="btn primary" data-a="open:${n}">الحساب والطلبات</button>`}
        </div>`;
    }).join('');
    return `${strip}${shiftBar}<div class="grid">${cards}</div>`;
}

function shiftOpenView() {
    return `<div class="panel">
        <div class="panel-top"><div><p class="kicker">شفت جديد</p><h3>افتح شفت</h3></div><button class="btn ghost small" data-a="back">رجوع</button></div>
        <div class="block">
            <div class="field"><label for="oc">نقدية بداية الشفت (اختياري)</label><input id="oc" data-f="openingCash" inputmode="decimal" value="${esc(S.form.openingCash || '')}" placeholder="0"></div>
            <button class="btn primary" data-a="shift-open-confirm">افتح الشفت</button>
            <p class="muted">كل جلسة وكل بيع من دلوقتي هيتحسبوا على الشفت ده.</p>
        </div>
    </div>`;
}

function shiftCloseView() {
    const shift = S.data.shift;
    if (!shift) { S.view = { name: 'board' }; return boardView(); }
    const expected = shift.totals.expected;
    const value = S.form.handed === '' ? expected : Number(String(S.form.handed).replace(',', '.'));
    const diff = Number.isFinite(value) ? r2(value - expected) : null;
    return `<div class="panel">
        <div class="panel-top"><div><p class="kicker">قفل شفت</p><h3>${esc(shift.openedBy)}</h3></div><button class="btn ghost small" data-a="back">رجوع</button></div>
        <div class="figures">
            <div class="figure"><span class="k">المتوقع في الدرج</span><span class="v big">${money(expected)}</span><span class="n">لعب ${money(shift.totals.play)} · مشروبات ${money(shift.totals.drinks)}</span></div>
            <div class="figure"><span class="k">وقت الشفت</span><span class="v">${clock(shift.openedAt)}</span><span class="n">${shift.totals.sessions} جلسة مقفولة</span></div>
        </div>
        <div class="block">
            <div class="field"><label for="hd">اللي بيتسلم (ج.م)</label><input id="hd" data-f="handed" inputmode="decimal" value="${esc(S.form.handed === '' ? String(expected) : S.form.handed)}"></div>
            ${diff !== null ? `<p class="muted">${diff === 0 ? 'مطابق للمتوقع' : diff < 0 ? 'ناقص ' + money(Math.abs(diff)) : 'زيادة ' + money(diff)}</p>` : ''}
            <div class="field"><label for="nt">ملاحظة (اختياري)</label><input id="nt" data-f="shiftNote" value="${esc(S.form.shiftNote || '')}"></div>
            <button class="btn primary" data-a="shift-close-confirm" ${diff === null ? 'disabled' : ''}>اقفل الشفت وسلّم</button>
        </div>
    </div>`;
}

function startView() {
    const n = S.view.device;
    const rate = S.data.settings.hourly;
    const name = S.data.settings.devices[n - 1] || 'جهاز ' + n;
    return `<div class="panel">
        <div class="panel-top">
            <div><p class="kicker">جلسة جديدة</p><h3>${esc(name)}</h3></div>
            <button class="btn ghost small" data-a="back">رجوع للأجهزة</button>
        </div>
        <div class="block">
            <p class="block-label">مدة اللعب</p>
            <div class="chips">
                <button class="chip" data-a="start:${n}:0"><span>مفتوح</span><span class="price">لحد ما تقفل</span></button>
                <button class="chip" data-a="start:${n}:30"><span>نص ساعة</span><span class="price">${money(rate / 2)}</span></button>
                <button class="chip" data-a="start:${n}:60"><span>ساعة</span><span class="price">${money(rate)}</span></button>
                <button class="chip" data-a="start:${n}:120"><span>ساعتين</span><span class="price">${money(rate * 2)}</span></button>
            </div>
            <div class="field"><label for="mn">مدة تانية بالدقايق</label><input id="mn" data-f="startMinutes" inputmode="numeric" value="${esc(S.form.startMinutes)}" placeholder="مثال: 45"></div>
            <button class="btn primary" data-a="start-custom:${n}">ابدأ بالمدة دي</button>
            <p class="muted">لو حددت مدة، الحساب بيقف عند آخر المدة والجهاز بيقول «خلص الوقت». تقدر تزوّد وقت في أي لحظة.</p>
        </div>
    </div>`;
}

function deviceView() {
    const n = S.view.device;
    const s = S.data.active.find((x) => x.device === n);
    if (!s) { S.view = { name: 'board' }; return boardView(); }
    const settings = S.data.settings;
    const cats = settings.categories.map((cat) => {
        const items = settings.products.filter((p) => p.category === cat && p.price !== null);
        if (!items.length) return '';
        return `<div class="block"><p class="cat-label">${esc(cat)}</p><div class="chips">${items.map((p) => `<button class="chip" data-a="add:${esc(p.id)}"><span>${esc(p.name)}</span><span class="price">${money(p.price)}</span></button>`).join('')}</div></div>`;
    }).join('');
    const lines = s.orders.map((o) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(o.name)}</span><span class="line-note">${money(o.price)} للواحد</span></div>
        <div class="qty"><button data-a="qty:${esc(o.id)}:-1">−</button><span>${o.qty}</span><button data-a="qty:${esc(o.id)}:1">+</button></div>
        <span class="line-total">${money(o.price * o.qty)}</span>
        <button class="x" data-a="rm:${esc(o.id)}">×</button>
    </div>`).join('');
    return `<div class="panel">
        <div class="panel-top">
            <div><p class="kicker">جلسة شغالة</p><h3>${esc(settings.devices[n - 1])}</h3></div>
            <button class="btn ghost small" data-a="back">رجوع للأجهزة</button>
        </div>
        ${s.done ? `<div class="block"><button class="btn primary" data-a="close">اقفل وعدّل المبلغ</button><p class="muted">الوقت خلص — تقدر تعدّل المبلغ قبل الحفظ، والفرق بيتسجل.</p></div>` : ''}
        <div class="figures">
            <div class="figure"><span class="k">الوقت</span><span class="v big">${duration(s.seconds)}</span><span class="n">${spoken(s.seconds)}${s.plannedSeconds ? ' · المدة المحددة ' + spoken(s.plannedSeconds) : ''}</span></div>
            <div class="figure"><span class="k">وقت اللعب</span><span class="v">${money(s.computed)}</span><span class="n">بالساعة ${money(s.rate)} · بدأ ${clock(s.startedAt)}</span></div>
            <div class="figure"><span class="k">الطلبات</span><span class="v">${money(s.ordersTotal)}</span><span class="n">${s.orders.reduce((a, o) => a + o.qty, 0)} طلب</span></div>
        </div>
        <div class="block">
            <p class="block-label">مدة الجلسة</p>
            ${s.done ? '<p class="muted">الوقت المحدد خلص والحساب واقف. زوّد وقت لو العميل كمل.</p>' : (s.plannedSeconds ? `<p class="muted">فاضل ${spoken(Math.max(0, s.plannedSeconds - s.seconds))} من المدة المحددة.</p>` : '<p class="muted">الجلسة مفتوحة من غير مدة محددة.</p>')}
            <div class="row-buttons">
                <button class="btn small" data-a="extend:${s.id}:15">+١٥ دقيقة</button>
                <button class="btn small" data-a="extend:${s.id}:30">+نص ساعة</button>
                <button class="btn small" data-a="extend:${s.id}:60">+ساعة</button>
                ${s.plannedSeconds ? `<button class="btn ghost small" data-a="open-ended:${s.id}">شيل المدة المحددة</button>` : ''}
            </div>
        </div>
        <div class="block"><div class="field"><label for="cust">اسم العميل (اختياري)</label><input id="cust" data-f="customer" value="${esc(S.form.customer || '')}" placeholder="مثال: محمد"></div></div>
        <div class="block"><p class="block-label">طلبات الجلسة</p>${lines || '<p class="empty">مفيش طلبات على الجلسة دي.</p>'}</div>
        <div class="block"><p class="block-label">ضيف طلب</p>${cats || '<p class="empty">مفيش منتجات بأسعار. ضيف منتجاتك من الإعدادات.</p>'}</div>
        <div class="block"><button class="btn primary" data-a="close">الحساب والدفع</button><p class="muted">الإجمالي دلوقتي ${money(s.computed + s.ordersTotal)}</p></div>
    </div>`;
}

function payBlock(total) {
    const credit = S.form.payMode === 'credit';
    return `<div class="block">
        <p class="block-label">طريقة الدفع · الإجمالي ${money(total)}</p>
        <div class="row-buttons">
            <button class="btn small ${credit ? '' : 'primary'}" data-a="set-pay:cash">كاش</button>
            <button class="btn small ${credit ? 'primary' : ''}" data-a="set-pay:credit">دين</button>
        </div>
        ${credit ? `<div class="field"><label for="dn">اسم اللي خد بالدين</label><input id="dn" data-f="debtName" value="${esc(S.form.debtName)}" placeholder="مثال: محمد"></div>
        <div class="field"><label for="dp">تليفون (اختياري)</label><input id="dp" data-f="debtPhone" inputmode="tel" value="${esc(S.form.debtPhone)}"></div>
        <div class="field"><label for="dno">ملاحظة (اختياري)</label><input id="dno" data-f="debtNote" value="${esc(S.form.debtNote)}"></div>
        <p class="muted">الدين مش بيتحسب نقدية في الدرج، بيتحسب مبيعات وبيتسجل على الاسم لحد ما يدفع.</p>` : ''}
    </div>`;
}

function closeView() {
    const n = S.view.device;
    const s = S.data.active.find((x) => x.device === n);
    if (!s) { S.view = { name: 'board' }; return boardView(); }
    const rate = s.rate;
    const candidates = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8]
        .map((h) => ({ h, amount: r2(rate * h) }))
        .sort((a, b) => Math.abs(a.amount - s.computed) - Math.abs(b.amount - s.computed))
        .slice(0, 4)
        .sort((a, b) => a.amount - b.amount);
    const value = S.form.closeValue === '' ? s.computed : Number(String(S.form.closeValue).replace(',', '.'));
    const total = Number.isFinite(value) ? r2(value + s.ordersTotal) : null;
    const diff = Number.isFinite(value) ? r2(value - s.computed) : 0;
    const labels = { 0.5: 'نص ساعة', 1: 'ساعة', 1.5: 'ساعة ونص', 2: 'ساعتين', 2.5: 'ساعتين ونص' };
    return `<div class="panel">
        <div class="panel-top">
            <div><p class="kicker">قفل الحساب</p><h3>${esc(S.data.settings.devices[n - 1])}</h3></div>
            <button class="btn ghost small" data-a="back-device">رجوع</button>
        </div>
        <div class="figures">
            <div class="figure"><span class="k">مدة اللعب</span><span class="v">${duration(s.seconds)}</span><span class="n">${spoken(s.seconds)} · من ${clock(s.startedAt)}</span></div>
            <div class="figure"><span class="k">المحسوب بالظبط</span><span class="v big">${money(s.computed)}</span><span class="n">بالساعة ${money(rate)} على الوقت الفعلي</span></div>
            <div class="figure"><span class="k">الطلبات</span><span class="v">${money(s.ordersTotal)}</span><span class="n">${s.orders.reduce((a, o) => a + o.qty, 0)} طلب</span></div>
        </div>
        <div class="block">
            <p class="block-label">اللي هتاخده على اللعب</p>
            <div class="chips">
                <button class="chip" data-a="setclose:${s.computed}"><span>المحسوب</span><span class="price">${money(s.computed)}</span></button>
                ${candidates.map((c) => `<button class="chip${value === c.amount ? ' on' : ''}" data-a="setclose:${c.amount}"><span>${labels[c.h] || c.h + ' ساعات'}</span><span class="price">${money(c.amount)}</span></button>`).join('')}
            </div>
            <div class="field"><label for="cv">المبلغ النهائي للعب (ج.م)</label><input id="cv" data-f="closeValue" inputmode="decimal" value="${esc(S.form.closeValue === '' ? String(s.computed) : S.form.closeValue)}"></div>
            ${diff !== 0 && Number.isFinite(value) ? `<p class="muted">${diff < 0 ? 'خصم ' + money(Math.abs(diff)) : 'زيادة ' + money(diff)} عن المحسوب، والاتنين بيتسجلوا في اليومية.</p>` : ''}
        </div>
        ${total === null ? '' : payBlock(total)}
        <div class="total"><span>الإجمالي</span><b>${total === null ? '—' : money(total)}</b></div>
        <div class="block"><button class="btn primary" data-a="confirm-close" ${total === null ? 'disabled' : ''}>${S.form.payMode === 'credit' ? 'تسجيل الدين وانهاء الجلسة' : 'تحصيل وانهاء الجلسة'}</button></div>
    </div>`;
}

function saleView() {
    const settings = S.data.settings;
    const priced = settings.products.filter((p) => p.price !== null);
    const lines = priced.filter((p) => (S.cart[p.id] || 0) > 0).map((p) => ({ ...p, qty: S.cart[p.id] }));
    const total = r2(lines.reduce((a, l) => a + l.price * l.qty, 0));
    const groups = settings.categories.map((cat) => {
        const items = priced.filter((p) => p.category === cat);
        if (!items.length) return '';
        return `<div class="block"><p class="cat-label">${esc(cat)}</p><div class="chips">${items.map((p) => `<button class="chip${S.cart[p.id] ? ' on' : ''}" data-a="sale-add:${esc(p.id)}"><span>${esc(p.name)}${S.cart[p.id] ? ' · ' + S.cart[p.id] : ''}</span><span class="price">${money(p.price)}</span></button>`).join('')}</div></div>`;
    }).join('');
    const cart = lines.length ? `<div class="block"><p class="block-label">السلة</p>${lines.map((l) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(l.name)}</span><span class="line-note">${money(l.price)} للواحد</span></div>
        <div class="qty"><button data-a="sale-qty:${esc(l.id)}:-1">−</button><span>${l.qty}</span><button data-a="sale-qty:${esc(l.id)}:1">+</button></div>
        <span class="line-total">${money(l.price * l.qty)}</span>
    </div>`).join('')}</div>` : '';
    return `<div class="panel">
        <div class="panel-top"><div><p class="kicker">من غير جهاز</p><h3>بيع سريع</h3></div>${lines.length ? '<button class="btn ghost small" data-a="sale-clear">فضّي السلة</button>' : ''}</div>
        ${priced.length ? groups : '<p class="empty">مفيش منتجات بأسعار. ضيف مشروباتك من الإعدادات.</p>'}
        ${cart}
        ${payBlock(total)}
        <div class="total"><span>الإجمالي</span><b>${money(total)}</b></div>
        <div class="block"><button class="btn primary" data-a="sale-collect" ${lines.length ? '' : 'disabled'}>${S.form.payMode === 'credit' ? 'تسجيل الدين' : 'تحصيل'}</button></div>
    </div>`;
}

function dayView() {
    const day = S.dayFull;
    if (!day) return '<p class="muted">بنجهّب حساب اليوم…</p>';
    const devices = day.byDevice.map((d) => `<div class="line"><div class="line-main"><span class="line-name">${esc(S.data.settings.devices[d.device - 1])}</span><span class="line-note">${d.sessions} جلسة · ${spoken(d.seconds)}</span></div><span class="line-total">${money(d.play)}</span></div>`).join('');
    const cats = day.byCategory.map((c) => `<div class="line"><div class="line-main"><span class="line-name">${esc(c.name)}</span></div><span class="line-total">${money(c.money)}</span></div>`).join('');
    const prods = day.byProduct.slice(0, 6).map((p) => `<div class="line"><div class="line-main"><span class="line-name">${esc(p.name)}</span><span class="line-note">${p.qty} قطعة</span></div><span class="line-total">${money(p.money)}</span></div>`).join('');
    const receipts = day.receipts.slice().reverse().slice(0, 40).map((r) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(r.kind === 'sale' ? 'بيع سريع' : S.data.settings.devices[(r.device || 1) - 1] + (r.customer ? ' · ' + r.customer : ''))}</span>
        <span class="line-note">${clock(r.at)}${r.kind === 'session' ? ' · ' + duration(r.seconds) : ''}${r.orders && r.orders.length ? ' · ' + r.orders.reduce((a, o) => a + o.qty, 0) + ' طلب' : ''}${r.by ? ' · ' + r.by : ''}</span></div>
        <span class="line-total">${money(r.total)}</span>
    </div>`).join('');
    return `<div class="figures day">
        <div class="figure"><span class="k">تحصيل النهارده</span><span class="v big teal">${money(day.total)}</span><span class="n">${day.receipts.length} حركة</span></div>
        <div class="figure"><span class="k">وقت اللعب</span><span class="v">${money(day.play)}</span><span class="n">${day.sessions} جلسة · ${spoken(day.seconds)}</span></div>
        <div class="figure"><span class="k">المبيعات</span><span class="v">${money(day.sales)}</span><span class="n">طلبات ومشروبات</span></div>
        <div class="figure"><span class="k">جلسات مفتوحة دلوقتي</span><span class="v">${money(r2(S.data.active.reduce((a, s) => a + s.computed + s.ordersTotal, 0)))}</span><span class="n">${S.data.active.length} جهاز لسه بيحسب</span></div>
    </div>
    ${(day.credit || day.debtCollected) ? `<p class="muted">كاش ${money(day.cash)} · دين ${money(day.credit)}${day.debtCollected ? ' · تحصيل ديون ' + money(day.debtCollected) : ''} · النقدية اللي في الدرج ${money(day.cashInHand)}</p>` : ''}
    ${day.discount ? `<p class="muted">${day.discount < 0 ? 'خصم ' + money(Math.abs(day.discount)) : 'زيادة ' + money(day.discount)} على إجمالي الجلسات النهارده.</p>` : ''}
    <div class="block"><p class="block-label">الشفتات</p>${(day.shifts || []).map((sh) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(sh.openedBy)}</span><span class="line-note">${clock(sh.openedAt)}${sh.closedAt ? ' → ' + clock(sh.closedAt) : ' · لسه مفتوح'} · لعب ${money(sh.play)} · مشروبات ${money(sh.drinks)}${sh.handed !== null ? ' · اتسلم ' + money(sh.handed) + (sh.difference ? ' (فرق ' + money(sh.difference) + ')' : '') : ''}</span></div>
        <span class="line-total">${money(sh.expected)}</span>
    </div>`).join('') || '<p class="empty">مفيش شفتات مسجلة النهارده.</p>'}</div>
    <div class="block"><p class="block-label">كل جهاز</p>${devices || '<p class="empty">مفيش جلسات مقفولة النهارده لسه.</p>'}</div>
    <div class="block"><p class="block-label">المبيعات حسب النوع</p>${cats || '<p class="empty">مفيش مبيعات مسجلة النهارده.</p>'}</div>
    <div class="block"><p class="block-label">الأكثر بيعًا</p>${prods || '<p class="empty">مفيش طلبات مسجلة النهارده.</p>'}</div>
    <div class="block"><p class="block-label">سجل النهارده</p>${receipts || '<p class="empty">أول ما تقفل جلسة أو تبيع حاجة، هتلاقيها هنا.</p>'}</div>`;
}

function dayFromKey(dateKeyText) {
    const [y, m, d] = String(dateKeyText).split('-').map(Number);
    return new Date(y, m - 1, d);
}

function reportLabel(kind, report) {
    if (kind === 'month') {
        return dayFromKey(report.start).toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' });
    }
    const fmt = (key) => dayFromKey(key).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' });
    return `من السبت ${fmt(report.start)} لـ الجمعة ${fmt(report.end)}`;
}

function reportView(kind) {
    const report = S.report[kind];
    if (!report) return '<p class="muted">بنجهّب الحساب…</p>';
    const isMonth = kind === 'month';
    const rows = report.products.map((p) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(p.name)}</span><span class="line-note">${p.qty} كوباية${p.category ? ' · ' + esc(p.category) : ''}</span></div>
        <span class="line-total">${money(p.money)}</span>
    </div>`).join('');
    const devices = (report.byDevice || []).map((d) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(S.data.settings.devices[d.device - 1] || 'جهاز ' + d.device)}</span><span class="line-note">${d.sessions} جلسة · ${spoken(d.seconds)}</span></div>
        <span class="line-total">${money(d.play)}</span>
    </div>`).join('');
    const cats = report.byCategory.map((c) => `<div class="line"><div class="line-main"><span class="line-name">${esc(c.name)}</span></div><span class="line-total">${money(c.money)}</span></div>`).join('');
    const days = report.days.map((d) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(dayFromKey(d.date).toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' }))}</span>
        <span class="line-note">${d.sessions} جلسة · ${spoken(d.seconds)}</span></div>
        <span class="line-total">${money(d.total)}</span>
    </div>`).join('');
    return `<div class="figures day">
        <div class="figure"><span class="k">إجمالي ${isMonth ? 'الشهر' : 'الأسبوع'}</span><span class="v big teal">${money(report.total)}</span><span class="n">${reportLabel(kind, report)}</span></div>
        <div class="figure"><span class="k">وقت اللعب</span><span class="v">${money(report.play)}</span><span class="n">${report.sessions} جلسة · ${spoken(report.seconds)}</span></div>
        <div class="figure"><span class="k">المبيعات</span><span class="v">${money(report.sales)}</span><span class="n">كل المشروبات</span></div>
    </div>
    <div class="bar">
        <div class="role"><button class="btn ghost small" data-a="report-step:${kind}:-1">${isMonth ? 'الشهر اللي فات' : 'الأسبوع اللي فات'}</button><button class="btn ghost small" data-a="report-step:${kind}:1">${isMonth ? 'الشهر الجاي' : 'الأسبوع الجاي'}</button><button class="btn ghost small" data-a="report-step:${kind}:0">${isMonth ? 'الشهر ده' : 'الأسبوع ده'}</button></div>
    </div>
    <div class="block"><p class="block-label">الشفتات (${report.shiftsSummary ? report.shiftsSummary.count : 0})</p>${report.shiftsSummary ? `<div class="line"><div class="line-main"><span class="line-name">المتوقع من الشفتات</span><span class="line-note">اتسلم ${money(report.shiftsSummary.handed)}${report.shiftsSummary.difference ? ' · فرق ' + money(report.shiftsSummary.difference) : ''}</span></div><span class="line-total">${money(report.shiftsSummary.expected)}</span></div>` : '<p class="empty">مفيش شفتات.</p>'}</div>
    <div class="block"><p class="block-label">اللعب على كل جهاز</p>${devices || '<p class="empty">مفيش جلسات في الفترة دي.</p>'}</div>
    <div class="block"><p class="block-label">كل صنف</p>${rows || '<p class="empty">مفيش منتجات متسجلة.</p>'}</div>
    <div class="block"><p class="block-label">المبيعات حسب النوع</p>${cats || '<p class="empty">مفيش مبيعات في الفترة دي.</p>'}</div>
    <div class="block"><p class="block-label">يوم بيوم</p>${days}</div>`;
}

const ACTION_LABELS = {
    'setup': 'أول تشغيل',
    'session.open': 'بدأ جلسة',
    'session.extend': 'زوّد وقت',
    'session.planned': 'غيّر المدة',
    'session.customer': 'اسم العميل',
    'session.order': 'طلب',
    'session.order.remove': 'شيل طلب',
    'session.close': 'قفل جلسة',
    'sale': 'بيع سريع',
    'settings': 'تعديل الإعدادات',
    'account.add': 'ضاف موظف',
    'account.pin': 'رقم سري جديد',
    'account.enable': 'شغّل حساب',
    'account.disable': 'وقف حساب',
    'backup': 'نسخة احتياطية',
};

function auditView() {
    if (!S.audit) return '<p class="muted">بنجهّب السجل…</p>';
    const rows = S.audit.map((e) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(ACTION_LABELS[e.action] || e.action)}</span>
        <span class="line-note">${esc(e.detail || '')} · ${esc(e.actor || '')} · ${new Date(e.at).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</span></div>
    </div>`).join('');
    return `<div class="block"><p class="block-label">كل حركة على النظام</p>${rows || '<p class="empty">مفيش حركات مسجلة لسه.</p>'}</div>`;
}

function debtsView() {
    if (!S.debts) return '<p class="muted">بنجهّب الديون…</p>';
    const rows = S.debts.debts.map((d) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(d.name)}${d.phone ? ' · ' + esc(d.phone) : ''}</span>
        <span class="line-note">من ${new Date(d.createdAt).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' })} · إجمالي ${money(d.amount)}${d.paid ? ' · دفع ' + money(d.paid) : ''}${d.note ? ' · ' + esc(d.note) : ''}</span></div>
        <span class="line-total">${money(d.remaining)}</span>
        <div class="field" style="max-width:140px"><input data-f="debtPay:${esc(d.id)}" inputmode="decimal" placeholder="${d.remaining}"></div>
        <button class="btn small" data-a="debt-pay:${esc(d.id)}">سدّد</button>
    </div>`).join('');
    return `<div class="figures day">
        <div class="figure"><span class="k">إجمالي اللي على الناس</span><span class="v big teal">${money(S.debts.totalOpen)}</span><span class="n">${S.debts.debts.length} حساب مفتوح</span></div>
    </div>
    <div class="block"><p class="block-label">الديون</p>${rows || '<p class="empty">مفيش ديون مفتوحة.</p>'}</div>
    <p class="muted">اكتب المبلغ اللي دفعوه (أو سيبه فاضي لسداد الباقي كله) واضغط «سدّد». السداد بيتحسب نقدية في الشفت الحالي.</p>`;
}

function settingsView() {
    const s = S.data.settings;
    const accounts = (S.data.accounts || []).filter((a) => a.role !== 'owner').map((a) => `<div class="line">
        <div class="line-main"><span class="line-name">${esc(a.name)}</span><span class="line-note">${a.active ? 'شغال' : 'موقوف'}${a.pin ? ' · الرقم السري: ' + esc(a.pin) : ''}</span></div>
        ${a.pin ? `<button class="btn ghost small" data-a="copy-pin:${esc(a.pin)}">انسخ</button>` : ''}
        <button class="btn ghost small" data-a="reset-pin:${esc(a.id)}">رقم جديد</button>
        <button class="btn ghost small" data-a="toggle-account:${esc(a.id)}:${a.active ? 0 : 1}">${a.active ? 'وقف' : 'شغّل'}</button>
    </div>`).join('');
    const products = s.categories.map((cat) => {
        const items = s.products.filter((p) => p.category === cat);
        return `<div class="block">
            <p class="cat-label">${esc(cat)}</p>
            ${items.map((p) => `<div class="edit-row">
                <div class="field"><label>المنتج</label><input data-p="${esc(p.id)}" data-k="name" value="${esc(p.name)}"></div>
                <div class="field"><label>السعر (ج.م)</label><input data-p="${esc(p.id)}" data-k="price" inputmode="decimal" value="${p.price === null ? '' : p.price}"></div>
                <button class="x" data-a="del-product:${esc(p.id)}">×</button>
            </div>`).join('')}
            <button class="btn ghost small" data-a="add-product:${esc(cat)}">ضيف في ${esc(cat)}</button>
        </div>`;
    }).join('');
    return `<div class="block">
        <p class="block-label">السعر</p>
        <div class="field"><label>سعر ساعة اللعب (ج.م)</label><input data-s="hourly" inputmode="decimal" value="${s.hourly}"></div>
        <p class="muted">بيتطبق على الجلسات الجديدة. الجلسة الشغالة بتكمل بسعرها.</p>
        <p class="block-label">طريقة حساب الوقت</p>
        <div class="row-buttons">
            ${[['exact', 'بالوقت الفعلي'], ['half', 'لأقرب نص ساعة فوق'], ['hour', 'لأقرب ساعة فوق']].map(([v, l]) => `<button class="btn small ${s.rounding === v ? 'primary' : ''}" data-a="rounding:${v}">${l}</button>`).join('')}
        </div>
        <p class="muted">على الوقت الفعلي: ساعة وربع بالسعر الحالي = ${money((s.hourly * 75) / 60)}. والموظف يقدر يعدّل المبلغ وقت القفل.</p>
    </div>
    <div class="block"><p class="block-label">المنتجات</p>${products}</div>
    <div class="block">
        <p class="block-label">أنواع المنتجات</p>
        <div class="two">${s.categories.map((cat, i) => `<div class="field"><label>نوع ${i + 1}</label><input data-cat="${i}" value="${esc(cat)}"></div>`).join('')}</div>
        <button class="btn ghost small" data-a="add-category">ضيف نوع</button>
    </div>
    <div class="block">
        <p class="block-label">الأجهزة</p>
        <div class="two">${s.devices.map((d, i) => `<div class="field"><label>جهاز ${i + 1}</label><input data-dev="${i}" value="${esc(d)}"></div>`).join('')}</div>
    </div>
    <div class="block">
        <p class="block-label">الدخول</p>
        <div class="field"><label>اسم صاحب المحل</label><input data-s="ownerName" value="${esc(s.ownerName)}"></div>
        <p class="block-label">الموظفين</p>
        ${accounts || '<p class="empty">مفيش موظفين مسجلين.</p>'}
        <div class="two">
            <div class="field"><label>اسم الموظف</label><input data-f="newName" value="${esc(S.form.newName)}"></div>
            <div class="field"><label>الرقم السري (سيتم توليده لو سايبه فاضي)</label><input data-f="newPin" inputmode="numeric" value="${esc(S.form.newPin)}"></div>
        </div>
        <button class="btn small" data-a="add-account">ضيف موظف</button>
    </div>
    <div class="block">
        <p class="block-label">التحديث التلقائي</p>
        <p class="muted">${autoRefresh() ? 'شغال: الشاشة بتتحدّث لوحدها كل 3 ثواني.' : 'مقفول: الشاشة مش بتتحدّث غير لما تضغط «تحديث».'}</p>
        <button class="btn small ${autoRefresh() ? 'primary' : ''}" data-a="toggle-auto">${autoRefresh() ? 'قفّل التحديث التلقائي' : 'شغّل التحديث التلقائي'}</button>
    </div>
    <div class="block">
        <p class="block-label">النسخ الاحتياطي</p>
        <p class="muted">نسخة بتتعمل لوحدها كل 6 ساعات وكل مرة السيرفر يشتغل. آخر 40 نسخة محفوظة.</p>
        <div class="row-buttons">
            <button class="btn small" data-a="backup-now">اعمل نسخة دلوقتي</button>
            ${S.backups && S.backups.length ? `<a class="btn ghost small" href="/api/backup?id=${esc(S.backups[0].id)}">نزّل آخر نسخة</a>` : ''}
        </div>
        ${(S.backups || []).slice(0, 5).map((b) => `<div class="line"><div class="line-main"><span class="line-name">${esc(b.day)}</span><span class="line-note">${new Date(b.at).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })} · ${Math.round(b.bytes / 1024)} ك.ب</span></div><a class="btn ghost small" href="/api/backup?id=${esc(b.id)}">نزّل</a></div>`).join('')}
    </div>`;
}

function render() {
    document.title = shopTitle();
    if (!S.token) {
        app.innerHTML = S.setup ? setupView() : loginView();
        return;
    }
    if (!S.data) {
        app.innerHTML = '<p class="muted">بنجهّب البيانات…</p>';
        return;
    }
    const owner = S.me.role === 'owner';
    let body = '';
    if (S.view.name === 'shift-open') body = shiftOpenView();
    else if (S.view.name === 'shift-close') body = shiftCloseView();
    else if (S.view.name === 'start') body = startView();
    else if (S.view.name === 'device') body = deviceView();
    else if (S.view.name === 'close') body = closeView();
    else if (S.view.name === 'sale') body = saleView();
    else if (S.view.name === 'day' && owner) body = dayView();
    else if (S.view.name === 'week' && owner) body = reportView('week');
    else if (S.view.name === 'month' && owner) body = reportView('month');
    else if (S.view.name === 'debts' && owner) body = debtsView();
    else if (S.view.name === 'audit' && owner) body = auditView();
    else if (S.view.name === 'settings' && owner) body = settingsView();
    else body = boardView();
    app.innerHTML = `${header()}${S.netWarn ? '<p class="flash warn">النت واقف أو ضعيف… بنحاول نوصل تاني</p>' : ''}${S.flash ? `<p class="flash">${esc(S.flash)}</p>` : ''}${body}
        <p class="muted" style="margin-top:28px">${owner ? 'الأسعار والأسماء والمنتجات بتتعدل من الإعدادات. البيانات محفوظة على السيرفر، وكل الأجهزة بتشوف نفس الحاجة.' : 'وضع الموظف: الأجهزة والبيع بس. حساب اليوم والإعدادات لصاحب المحل.'}</p>`;
}

// ---------------- actions ----------------
const actions = {
    async setup() {
        S.error = '';
        const pin = S.form.setupPin.trim();
        if (!/^\d{4,8}$/.test(pin)) { S.error = 'الرقم السري 4 لـ8 أرقام'; render(); return; }
        if (pin !== S.form.setupPin2.trim()) { S.error = 'الرقمين مش زي بعض'; render(); return; }
        try {
            const res = await api('/api/setup', 'POST', { pin, name: S.form.setupName.trim() });
            S.token = res.token;
            localStorage.setItem('paris.token', res.token);
            S.setup = false;
            S.form.setupPin = '';
            S.form.setupPin2 = '';
            await refresh();
            render();
        } catch (error) {
            S.error = error.message;
            render();
        }
    },
    async login() {
        S.error = '';
        try {
            const res = await api('/api/login', 'POST', { name: S.form.loginName.trim(), pin: S.form.loginPin.trim() });
            S.token = res.token;
            localStorage.setItem('paris.token', res.token);
            S.form.loginPin = '';
            await refresh();
            render();
        } catch (error) {
            if (error.needsSetup) { S.setup = true; S.shopName = error.shopName || S.shopName; S.form.setupName = error.ownerName || S.form.loginName; }
            S.error = error.message;
            render();
        }
    },
    async logout() {
        try { await api('/api/logout', 'POST'); } catch {}
        S.token = '';
        localStorage.removeItem('paris.token');
        S.data = null;
        S.me = null;
        S.view = { name: 'board' };
        render();
    },
    tab(id) {
        S.view = { name: id };
        S.cart = {};
        render();
        if (id === 'week' || id === 'month') loadReport(id, S.anchor[id] || '');
        if (id === 'day') loadDay();
        if (id === 'audit') loadAudit();
        if (id === 'debts') loadDebts();
        if (id === 'settings') loadBackups();
    },
    async 'report-step'(kind, step) {
        const delta = Number(step) || 0;
        if (!delta) { S.anchor[kind] = ''; await loadReport(kind, ''); return; }
        const base = S.report[kind] ? dayFromKey(S.report[kind].start) : new Date();
        let next;
        if (kind === 'month') next = new Date(base.getFullYear(), base.getMonth() + delta, 1);
        else next = new Date(base.getTime() + delta * 7 * 86400000);
        const key = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
        await loadReport(kind, key);
    },
    back() { S.view = { name: 'board' }; render(); },
    async 'refresh-now'() {
        await refresh();
        if (S.view.name === 'day') await loadDay();
        else if (S.view.name === 'week' || S.view.name === 'month') await loadReport(S.view.name, S.anchor[S.view.name] || '');
        else if (S.view.name === 'audit') await loadAudit();
        toast('اتحدّث');
    },
    'toggle-auto'() {
        localStorage.setItem(AUTO_KEY, autoRefresh() ? '0' : '1');
        render();
    },
    async 'backup-now'() {
        try { await api('/api/backup', 'POST'); await loadBackups(); toast('اتعملت نسخة جديدة'); } catch (error) { toast(error.message); }
    },
    'back-device'() { S.view = { name: 'device', device: S.view.device }; S.form.closeValue = ''; render(); },
    'shift-open'() { S.form.openingCash = ''; S.view = { name: 'shift-open' }; render(); },
    async 'shift-open-confirm'() {
        try {
            await api('/api/shifts', 'POST', { openingCash: String(S.form.openingCash || '').replace(',', '.') });
            S.view = { name: 'board' };
            await refresh();
            toast('اتفتح الشفت');
        } catch (error) { toast(error.message); }
    },
    'shift-close'() { S.form.handed = ''; S.form.shiftNote = ''; S.view = { name: 'shift-close' }; render(); },
    async 'shift-close-confirm'() {
        try {
            const res = await api(`/api/shifts/${S.data.shift.id}/close`, 'POST', { handed: String(S.form.handed === '' ? S.data.shift.totals.expected : S.form.handed).replace(',', '.'), note: S.form.shiftNote });
            S.view = { name: 'board' };
            await refresh();
            toast(`اتقفل الشفت · متوقع ${money(res.expected)} · اتسلم ${money(res.handed)} · فرق ${money(res.difference)}`);
        } catch (error) { toast(error.message); }
    },
    startopts(n) { S.view = { name: 'start', device: Number(n) }; S.form.startMinutes = ''; render(); },
    async 'start-custom'(n) {
        const raw = String(S.form.startMinutes || '').trim();
        const mins = Number(raw);
        if (!raw || !Number.isFinite(mins) || mins < 1 || mins > 1440) { toast('اكتب مدة بالدقايق من 1 لـ1440'); return; }
        await actions.start(n, mins);
    },
    async extend(sid, mins) {
        try {
            await api(`/api/sessions/${sid}`, 'PATCH', { extendMinutes: Number(mins) });
            await refresh();
            toast(`اتزود ${mins} دقيقة`);
        } catch (error) { toast(error.message); }
    },
    async 'open-ended'(sid) {
        try {
            await api(`/api/sessions/${sid}`, 'PATCH', { planned: null });
            await refresh();
            toast('الجلسة بقت مفتوحة');
        } catch (error) { toast(error.message); }
    },
    async start(n, minutes) {
        try {
            const payload = { device: Number(n) };
            const mins = Number(minutes);
            if (Number.isFinite(mins) && mins > 0) payload.minutes = mins;
            const res = await api('/api/sessions', 'POST', payload);
            S.view = { name: 'device', device: Number(n), sid: res.id };
            S.form.customer = '';
            await refresh();
        } catch (error) { toast(error.message); }
    },
    async open(n) { S.view = { name: 'device', device: Number(n) }; S.form.customer = ''; render(); },
    close() { S.form.closeValue = ''; S.view = { name: 'close', device: S.view.device }; render(); },
    'close-at'(n) { S.form.closeValue = ''; S.view = { name: 'close', device: Number(n) }; render(); },
    setclose(v) { S.form.closeValue = String(v); render(); },
    async 'debt-pay'(id) {
        const raw = String(S.form['debtPay:' + id] || '').trim();
        try {
            const res = await api(`/api/debts/${id}/pay`, 'POST', { amount: raw === '' ? undefined : raw.replace(',', '.') });
            S.form['debtPay:' + id] = '';
            await loadDebts();
            await refresh();
            toast(res.settled ? 'اتسدد الدين بالكامل' : `اتسدد · فاضل ${money(res.remaining)}`);
        } catch (error) { toast(error.message); }
    },
    'set-pay'(mode) { S.form.payMode = mode === 'credit' ? 'credit' : 'cash'; render(); },
    async add(pid) {
        const s = S.data.active.find((x) => x.device === S.view.device);
        if (!s) return;
        await api(`/api/sessions/${s.id}/orders`, 'POST', { productId: pid });
        await refresh();
    },
    async qty(lineId, delta) {
        const s = S.data.active.find((x) => x.device === S.view.device);
        if (!s) return;
        const line = s.orders.find((o) => o.id === lineId);
        await api(`/api/sessions/${s.id}/orders`, 'POST', { productId: line.product_id, delta: Number(delta) });
        await refresh();
    },
    async rm(lineId) {
        const s = S.data.active.find((x) => x.device === S.view.device);
        if (!s) return;
        const line = s.orders.find((o) => o.id === lineId);
        await api(`/api/sessions/${s.id}/orders`, 'POST', { productId: line.product_id, delta: -(line.qty + 1) });
        await refresh();
    },
    async 'confirm-close'() {
        const s = S.data.active.find((x) => x.device === S.view.device);
        if (!s) return;
        const raw = S.form.closeValue;
        const value = raw === '' ? s.computed : Number(String(raw).replace(',', '.'));
        try {
            const res = await api(`/api/sessions/${s.id}/close`, 'POST', {
                taken: value,
                payment: S.form.payMode,
                debtName: S.form.debtName,
                debtPhone: S.form.debtPhone,
                debtNote: S.form.debtNote,
            });
            S.view = { name: 'board' };
            S.form.closeValue = '';
            S.form.payMode = 'cash';
            S.form.debtName = '';
            S.form.debtPhone = '';
            S.form.debtNote = '';
            await refresh();
            toast(res.credit ? `اتسجل دين على ${S.form.debtName || 'العميل'} بـ ${money(res.taken + res.orders)}` : `اتقفل الحساب على ${money(res.taken + res.orders)}`);
        } catch (error) { toast(error.message); }
    },
    'sale-add'(pid) { S.cart[pid] = (S.cart[pid] || 0) + 1; render(); },
    'sale-qty'(pid, delta) {
        S.cart[pid] = (S.cart[pid] || 0) + Number(delta);
        if (S.cart[pid] <= 0) delete S.cart[pid];
        render();
    },
    'sale-clear'() { S.cart = {}; render(); },
    async 'sale-collect'() {
        const lines = Object.entries(S.cart).map(([productId, qty]) => ({ productId, qty }));
        if (!lines.length) return;
        try {
            const res = await api('/api/sales', 'POST', {
                lines,
                payment: S.form.payMode,
                debtName: S.form.debtName,
                debtPhone: S.form.debtPhone,
                debtNote: S.form.debtNote,
            });
            S.cart = {};
            S.form.payMode = 'cash';
            S.form.debtName = '';
            S.form.debtPhone = '';
            S.form.debtNote = '';
            await refresh();
            toast(`اتسجل بيع بـ ${money(res.total)}`);
        } catch (error) { toast(error.message); }
    },
    async rounding(v) { await api('/api/settings', 'PUT', { rounding: v }); await refresh(); },
    async 'add-category'() {
        const s = S.data.settings;
        await api('/api/settings', 'PUT', { categories: [...s.categories, `نوع ${s.categories.length + 1}`] });
        await refresh();
    },
    async 'add-product'(cat) {
        const s = S.data.settings;
        const id = 'p-' + Math.random().toString(36).slice(2, 8);
        await api('/api/settings', 'PUT', { products: [...s.products, { id, name: '', price: null, category: cat }] });
        await refresh();
    },
    async 'del-product'(id) {
        const s = S.data.settings;
        await api('/api/settings', 'PUT', { products: s.products.filter((p) => p.id !== id) });
        await refresh();
    },
    async 'add-account'() {
        try {
            const res = await api('/api/accounts', 'POST', { name: S.form.newName.trim(), pin: S.form.newPin.trim() });
            S.form.newName = '';
            S.form.newPin = '';
            await refresh();
            toast(`اتضاف الموظف · رقمه السري: ${res.pin}`);
        } catch (error) { toast(error.message); }
    },
    async 'copy-pin'(pin) {
        try { await navigator.clipboard.writeText(pin); toast('اتنسخ الرقم'); } catch { toast('انسخه من الشاشة: ' + pin); }
    },
    async 'reset-pin'(id) {
        try {
            const res = await api(`/api/accounts/${id}`, 'PATCH', { pin: '' });
            await refresh();
            toast(`الرقم الجديد: ${res.pin}`);
        } catch (error) { toast(error.message); }
    },
    async 'toggle-account'(id, active) {
        await api(`/api/accounts/${id}`, 'PATCH', { active: Number(active) === 1 });
        await refresh();
    },
};

document.addEventListener('pointerdown', armAudio, { once: false });
document.addEventListener('click', async (event) => {
    const el = event.target.closest('[data-a]');
    if (!el) return;
    const [name, ...args] = el.dataset.a.split(':');
    const fn = actions[name];
    if (!fn) return;
    event.preventDefault();
    try { await fn(...args); } catch (error) { toast(error.message); }
});

document.addEventListener('input', (event) => {
    const el = event.target;
    if (el.dataset.f) S.form[el.dataset.f] = el.value;
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !S.token) { event.preventDefault(); actions.login(); }
});

document.addEventListener('focusout', async (event) => {
    const el = event.target;
    if (el.dataset.s) {
        const value = el.dataset.s === 'hourly' ? Number(String(el.value).replace(',', '.')) : el.value;
        try {
            await api('/api/settings', 'PUT', { [el.dataset.s]: value });
            await refresh();
        } catch (error) { toast(error.message); }
    }
    if (el.dataset.p) {
        const id = el.dataset.p;
        const key = el.dataset.k;
        const s = S.data.settings;
        const products = s.products.map((p) => {
            if (p.id !== id) return p;
            if (key === 'price') {
                const n = Number(String(el.value).replace(',', '.'));
                return { ...p, price: el.value.trim() === '' || !Number.isFinite(n) ? null : r2(n) };
            }
            return { ...p, name: el.value };
        });
        await api('/api/settings', 'PUT', { products });
        await refresh();
    }
    if (el.dataset.cat !== undefined) {
        const index = Number(el.dataset.cat);
        const s = S.data.settings;
        const old = s.categories[index];
        const next = el.value;
        const categories = s.categories.map((c, i) => (i === index ? next : c));
        const products = s.products.map((p) => (p.category === old ? { ...p, category: next } : p));
        await api('/api/settings', 'PUT', { categories, products });
        await refresh();
    }
    if (el.dataset.dev !== undefined) {
        const index = Number(el.dataset.dev);
        const s = S.data.settings;
        await api('/api/settings', 'PUT', { devices: s.devices.map((d, i) => (i === index ? el.value : d)) });
        await refresh();
    }
    if (el.id === 'cust') {
        const s = S.data.active.find((x) => x.device === S.view.device);
        if (s) { await api(`/api/sessions/${s.id}`, 'PATCH', { customer: el.value }); await refresh(); }
    }
    render();
});

// ticking clock for open sessions
setInterval(() => {
    if (S.data && (S.view.name === 'board' || S.view.name === 'device' || S.view.name === 'close')) {
        const now = Date.now();
        S.data.active.forEach((s) => {
            const elapsed = Math.max(0, Math.floor((now - s.startedAt) / 1000));
            s.elapsed = elapsed;
            s.seconds = s.plannedSeconds ? Math.min(elapsed, s.plannedSeconds) : elapsed;
            s.done = !!s.plannedSeconds && elapsed >= s.plannedSeconds;
        });
        S.data.active.forEach((s) => { s.computed = S.data.settings.rounding === 'half' ? r2(Math.ceil(s.seconds / 1800) * (s.rate / 2)) : S.data.settings.rounding === 'hour' ? r2(Math.ceil(s.seconds / 3600) * s.rate) : r2((s.rate * s.seconds) / 3600); });
        const active = document.activeElement;
        if (!active || (active.tagName !== 'INPUT' && active.tagName !== 'TEXTAREA')) render();
    }
}, 1000);

setInterval(() => { if (autoRefresh() && document.visibilityState !== 'hidden') refresh(); }, 3000);
if (S.token) {
    refresh();
} else {
    fetch('/api/setup').then((r) => r.json()).then((info) => {
        S.setup = !!info.needsSetup;
        S.shopName = info.shopName || '';
        S.form.setupName = info.ownerName || 'سعد';
        render();
    }).catch(() => render());
}
