// Daily reminders, from Vercel Cron (around noon in Israel):
//  - the driver and the requester of every ride happening tomorrow get a reminder
//  - the requester and the staff hear about rides tomorrow that still have no driver
// On Friday it also covers Sunday, and on Saturday it does nothing, so nothing is sent on Shabbat.
const { admin, init, caller, push } = require('./_lib');

const ilNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }));
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayLabel = (d, today) => Math.round((d - today) / 864e5) === 1 ? 'מחר' : 'ביום ' + ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][d.getDay()];
const win = r => r.timeTo ? `${r.time}–${r.timeTo}` : r.time;

module.exports = async (req, res) => {
  if (!init()) return res.status(503).json({ ok: false });
  const cron = process.env.CRON_SECRET && req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET;
  if (!cron) {
    try { const me = await caller(req); if (!me.isAdmin) return res.status(403).json({ ok: false }); }
    catch (e) { return res.status(401).json({ ok: false }); }
  }
  const now = ilNow(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate()), dow = today.getDay();
  if (dow === 6) return res.json({ ok: true, skipped: 'shabbat' });
  const targets = dow === 5 ? [plus(today, 1), plus(today, 2)] : [plus(today, 1)];
  const db = admin.firestore();
  const snap = await db.collection('requests').where('status', 'in', ['open', 'taken']).get();
  const out = [];           // { to, text, link }
  const marks = [];         // doc updates
  let unassigned = 0, reminded = 0;
  snap.forEach(doc => {
    const r = doc.data();
    if (r.privPending) return;
    for (const d of targets) {
      const date = iso(d);
      const happens = r.schedule === 'weekly'
        ? (r.days || []).map(Number).includes(d.getDay()) && (!r.until || r.until >= date) && (!r.date || r.date <= date)
        : r.date === date;
      if (!happens) continue;
      if ((r.reminded || {})[date]) continue;
      const cover = (r.covers || {})[date];
      if (cover && cover.cancelled) continue;
      const drvId = (cover && cover.driverId) || (r.status === 'taken' ? r.driverId : '');
      const drvName = (cover && cover.driverName) || (r.status === 'taken' ? r.driverName : '');
      const what = r.rtype === 'delivery' ? 'שליחות' : 'נסיעה', when = `${dayLabel(d, today)} ב-${win(r)}`, path = `מ${r.fromCity} ל${r.toCity}`;
      if (drvId) {
        out.push({ to: 'drv:' + drvId, text: `תזכורת: ${when} ${what} ${path}. אם משהו השתנה, כדאי לעדכן כבר עכשיו.`, link: '#drive' });
        if (r.createdBy && r.createdBy !== 'deleted') out.push({ to: 'req:' + r.createdBy, text: `תזכורת: ${when} ${what} ${path}${drvName ? ', עם ' + drvName : ''}.`, link: '#need' });
        reminded++;
      } else {
        unassigned++;
        if (r.createdBy && r.createdBy !== 'deleted') out.push({ to: 'req:' + r.createdBy, text: `ה${what} ${path} ${when} עדיין בלי נהג/ת. אנחנו ממשיכים לחפש, וכדאי להכין חלופה.`, link: '#need' });
      }
      marks.push(doc.ref.set({ reminded: { [date]: true } }, { merge: true }));
    }
  });
  if (unassigned) out.push({ to: 'admin', text: `${unassigned} נסיעות קרובות עדיין בלי נהג/ת. אפשר לשבץ ידנית או לשתף בוואטסאפ.`, link: '#admin' });
  const at = Date.now();
  await Promise.all(out.map(async n => {
    await db.collection('notifs').add({ ...n, at, read: false, by: 'system' });
    try { await push(n.to, n.text, n.link); } catch (e) {}
  }));
  await Promise.all(marks);
  res.json({ ok: true, reminded, unassigned, sent: out.length });
};
