import { account, buildAccounts, monthSummary, billAmountWithCharges, used, lastReading, statement, toP, money, intlPhone, csv } from './calc.js';
import { createStore, isDemo, isConfigured } from './db.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const dialog = $('#dialog');
const toastBox = $('#toast');
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const thisMonth = () => today().slice(0, 7);
const monthName = (m) => new Date(m.slice(0, 7) + '-15').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const dayName = (d) => new Date(d + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const DEFAULTS = { business_name: 'Brigotta Water', phone: '', momo: '', unit_name: 'unit', unit_price: 0, charges: [] };
let store, db, accounts, settings, currentUser, teamMembers = [];
let installPromptEvent = null;
const isInviteSetup = () => new URLSearchParams(location.search).get('invite') === '1';
const ui = { search: '', filter: 'all', month: thisMonth() };
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function updateInstallButtons() {
  $$('[data-install]').forEach((button) => { button.hidden = isInstalled(); });
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPromptEvent = e;
  updateInstallButtons();
});
window.addEventListener('appinstalled', () => {
  installPromptEvent = null;
  updateInstallButtons();
  toast('App installed');
});

async function refresh() {
  db = await store.load();
  settings = { ...DEFAULTS, ...(db.settings || {}) };
  accounts = buildAccounts(db.customers, db.bills, db.payments)
    .sort((a, b) => a.customer.name.localeCompare(b.customer.name));
}
const find = (id) => accounts.find((a) => a.customer.id === id);
const num = (v) => Number(v).toLocaleString('en-GH', { maximumFractionDigits: 3 });
const meterLine = (r) => r.reading == null ? 'Bill' : `Meter ${num(r.prev_reading)} to ${num(r.reading)}, used ${num(r.units)}`;

const billLink = (a, r) => `<button class="link" data-bill="${esc(r.id)}">View bill</button>`;

// Paper-style bill: meter, current bill, arrears and total. Can be sent or printed.
function billView(bid) {
  const a = accounts.find((x) => x.rows.some((r) => r.id === bid)), r = a.rows.find((x) => x.id === bid), c = a.customer;
  const s = statement(a, r);
  const meter = r.reading == null ? [] : [['Last reading', num(r.prev_reading)], ['New reading', num(r.reading)],
    ['Used', `${num(r.units)} ${settings.unit_name}(s)`], [`Price per ${settings.unit_name}`, money(toP(r.price))]];
  const chargeRows = (Array.isArray(r.charges) ? r.charges : []).map((charge) => [charge.name, money(toP(charge.amount))]);
  const sums = [['Current bill', money(s.current)], ['Arrears', money(s.arrears)],
    ...(s.paid ? [['Paid on this bill', '-' + money(s.paid)]] : []), ['Total to pay', money(s.total)],
    ...(s.ahead ? [['Paid ahead', money(s.ahead)]] : [])];
  const text = [settings.business_name, `Water bill for ${monthName(r.month)}`, c.name,
    ...[...meter, ...chargeRows, ...sums].map(([k, v]) => `${k}: ${v}`), ...(settings.momo ? [`Mobile Money: ${settings.momo}`] : [])].join('\n');
  const table = (rows) => `<dl>${rows.map(([k, v]) => `<div class="${k === 'Total to pay' ? 'total' : ''}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
  openDialog(`<div class="receipt">
      <h2>${esc(settings.business_name)}</h2><p class="muted">${esc(settings.phone)}</p>
      <p>Water bill for ${monthName(r.month)}</p><p><b>${esc(c.name)}</b>${c.location ? '<br>' + esc(c.location) : ''}${c.meter_no ? '<br>Meter ' + esc(c.meter_no) : ''}</p>
      ${meter.length ? table(meter) : ''}${chargeRows.length ? table(chargeRows) : ''}${table(sums)}
      ${settings.momo ? `<p>Mobile Money: <b>${esc(settings.momo)}</b></p>` : ''}</div>
    <div class="actions noprint">
      <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${intlPhone(c.phone)}?text=${encodeURIComponent(text)}">Send on WhatsApp</a>
      <button class="btn ghost" id="print">Print</button><button class="btn ghost" data-close>Close</button></div>`);
  $('#print').onclick = () => window.print();
}

function toast(msg, bad) {
  const t = toastBox;
  (dialog.open ? dialog : document.body).append(t); // stay visible above an open form
  t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), bad ? 6000 : 2500);
}
function explain(e) {
  console.error(e);
  if (e?.code === '23505') return 'That bill already exists for this month. Refresh the page.';
  if (e?.code === '23503') return 'This person has bills or payments, so they cannot be deleted. Mark them as stopped.';
  if (/fetch|network/i.test(e?.message)) return 'No internet connection. Check your data and try again.';
  return e?.message || 'Something went wrong. Try again.';
}
// Save, reload, redraw. The button is locked so a double tap cannot record money twice.
async function act(button, fn, done) {
  if (button) button.disabled = true;
  try {
    const out = await fn(); await refresh(); render();
    if (done) toast(navigator.onLine ? done : `${done} on this phone`);
    syncNow(); return out ?? true;
  }
  catch (e) { toast(explain(e), true); if (button) button.disabled = false; return false; }
}

function tag(balance) {
  if (balance > 0) return `<span class="tag owe">Owes ${money(balance)}</span>`;
  if (balance < 0) return `<span class="tag ahead">Ahead ${money(-balance)}</span>`;
  return '<span class="tag ok">Paid up</span>';
}
const personRow = (a) => `
  <li class="row">
    <a href="#/person/${esc(a.customer.id)}">
      <strong>${esc(a.customer.name)}</strong>
      <small>${esc(a.customer.location || a.customer.phone)}${a.customer.active ? '' : ' (stopped)'}</small>
      ${tag(a.balance)}
    </a>
    <button class="btn small" data-pay="${esc(a.customer.id)}">Take money</button>
  </li>`;
const empty = (text, action = '') => `<div class="empty"><img src="icon.svg" alt="" width="72"><p>${text}</p>${action}</div>`;

/* ---------- Sending changes ---------- */
let syncError = '';
// Do not redraw under someone who is typing.
const busy = () => dialog.open || ['INPUT', 'SELECT'].includes(document.activeElement?.tagName) || $$('.units').some((i) => i.value);
function showStatus() {
  const bar = $('#status');
  if (!store?.sync) { bar.hidden = navigator.onLine; bar.textContent = 'Offline'; return; }
  const n = store.pending(), bad = store.failed();
  const waiting = n ? `${n} change${n > 1 ? 's' : ''} waiting to send. ` : '';
  let html = !navigator.onLine ? `Offline. ${waiting || 'Showing the records saved on this phone.'}`
    : waiting ? `${waiting}${esc(syncError)} <button class="link" data-sync>Send now</button>`
    : syncError ? `Could not update. <button class="link" data-sync>Try again</button>` : '';
  if (bad.length) html += ` <button class="link danger" data-failed>${bad.length} change${bad.length > 1 ? 's were' : ' was'} not accepted</button>`;
  bar.innerHTML = html; bar.hidden = !html;
}
async function syncNow() {
  if (!store?.sync) return showStatus();
  showStatus();
  if (!navigator.onLine) return;
  try {
    await store.sync(); syncError = '';
    await refresh();
    if (!busy()) render();
  } catch (e) {
    if (e.signedOut) return location.reload();
    syncError = explain(e);
  }
  showStatus();
}
function showFailed() {
  const what = (op) => op.type === 'addPayment' ? `Payment of ${money(toP(op.row.amount))} from ${find(op.row.customer_id)?.customer.name || 'a customer'}`
    : op.type === 'addBill' ? `${monthName(op.row.month)} bill for ${find(op.row.customer_id)?.customer.name || 'a customer'}`
    : op.type === 'saveCustomer' ? `Details for ${op.row.name}` : 'A change';
  openDialog(`<h2>Not accepted by the database</h2><p>Check these and enter them again if needed.</p>
    <ul>${store.failed().map((op) => `<li><b>${esc(what(op))}</b><br><small>${esc(op.reason)}</small></li>`).join('')}</ul>
    <div class="actions"><button class="btn" id="clearfailed">I have checked these</button><button class="btn ghost" data-close>Close</button></div>`);
  $('#clearfailed').onclick = () => { store.clearFailed(); dialog.close(); showStatus(); };
}
window.addEventListener('online', syncNow);
window.addEventListener('offline', showStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
setInterval(() => { if (store?.sync && store.pending()) syncNow(); }, 30000);

/* ---------- Screens ---------- */
function home() {
  const m = thisMonth(), s = monthSummary(accounts, m);
  const debtors = accounts.filter((a) => a.balance > 0).sort((a, b) => b.balance - a.balance);
  const unbilled = accounts.filter((a) => a.customer.active && !a.rows.some((r) => r.month.startsWith(m))).length;
  const level = 196 - (s.percent / 100) * 172;
  return `
  <section class="hero">
    <svg class="tank" viewBox="0 0 160 210" role="img" aria-label="${s.percent}% of this month's bills paid">
      <defs><clipPath id="body"><path d="M14 44Q14 24 80 24T146 44V184Q146 198 130 198H30Q14 198 14 184Z"/></clipPath></defs>
      <rect x="58" y="8" width="44" height="18" rx="5" class="lid"/>
      <path d="M14 44Q14 24 80 24T146 44V184Q146 198 130 198H30Q14 198 14 184Z" class="shell"/>
      <g clip-path="url(#body)"><path class="water" d="M0 ${level}q20 -8 40 0t40 0t40 0t40 0V210H0Z"/></g>
      <path d="M18 76H142M18 118H142M18 160H142" class="ribs"/>
      <text x="80" y="120">${s.percent}%</text>
    </svg>
    <div>
      <h1>${monthName(m)}</h1>
      <p>${s.billed ? `<b>${money(s.covered)}</b> paid out of <b>${money(s.billed)}</b> billed` : 'No bills yet this month.'}</p>
      <a class="btn light" href="#/bills">${unbilled ? `Read meters (${unbilled} waiting)` : 'See this month’s bills'}</a>
    </div>
  </section>
  <dl class="figures">
    <div><dt>Money received this month</dt><dd>${money(s.received)}</dd></div>
    <div class="owe"><dt>Everyone owes you</dt><dd>${money(s.owed)}</dd></div>
    <div><dt>Paid in advance</dt><dd>${money(s.ahead)}</dd></div>
    <div><dt>Customers</dt><dd>${accounts.filter((a) => a.customer.active).length}</dd></div>
  </dl>
  <h2>Who owes the most</h2>
  ${debtors.length ? `<ul class="list">${debtors.slice(0, 8).map(personRow).join('')}</ul>`
    : accounts.length ? empty('Nobody owes you. Well done.')
    : empty('Start by adding the people you supply water to.', '<button class="btn" data-new>Add first customer</button>')}`;
}

function peopleList() {
  const q = ui.search.toLowerCase();
  const list = accounts.filter((a) => {
    const c = a.customer;
    if (ui.filter === 'owing' && a.balance <= 0) return false;
    if (ui.filter === 'stopped' ? c.active : !c.active && ui.filter === 'all') return false;
    return `${c.name} ${c.phone} ${c.location}`.toLowerCase().includes(q);
  });
  return list.length ? `<ul class="list">${list.map(personRow).join('')}</ul>` : empty('No customer found here.');
}
function people() {
  return `
  <header class="bar"><h1>Customers</h1><button class="btn" data-new>Add customer</button></header>
  <input id="search" type="search" placeholder="Search name, phone or house" aria-label="Search customers" value="${esc(ui.search)}">
  <div class="chips">${[['all', 'All'], ['owing', 'Owing'], ['stopped', 'Stopped']].map(([k, l]) =>
    `<button data-filter="${k}" aria-pressed="${ui.filter === k}">${l}</button>`).join('')}</div>
  <div id="people">${peopleList()}</div>`;
}

function person(id) {
  const a = find(id);
  if (!a) return empty('That customer was not found.', '<a class="btn" href="#/people">Back to customers</a>');
  const c = a.customer, wa = intlPhone(c.phone);
  const reminder = `Hello ${c.name}, this is ${settings.business_name}. Your water balance is ${money(a.balance)}.` +
    (settings.momo ? ` You can pay by Mobile Money to ${settings.momo}.` : '') + ' Thank you.';
  return `
  <p><a href="#/people">Back to customers</a></p>
  <header class="bar"><div><h1>${esc(c.name)}</h1><p class="muted">${esc([c.location, c.phone].filter(Boolean).join(', '))}</p></div>${tag(a.balance)}</header>
  <p class="muted">${money(toP(c.rate))} per ${esc(settings.unit_name)}${c.meter_no ? ', meter ' + esc(c.meter_no) : ''}${c.notes ? '. ' + esc(c.notes) : ''}</p>
  <div class="actions">
    <button class="btn" data-pay="${esc(c.id)}">Take money</button>
    ${wa && a.balance > 0 ? `<a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/${wa}?text=${encodeURIComponent(reminder)}">Send WhatsApp reminder</a>` : ''}
    ${c.phone ? `<a class="btn ghost" href="tel:${esc(c.phone)}">Call</a>` : ''}
    <button class="btn ghost" data-edit="${esc(c.id)}">Edit details</button>
  </div>
  <div class="actions"><button class="btn ghost" data-customer-histories>Print customer histories / Save as PDF</button></div>
  <h2>Bills</h2>
  <ul class="list">
    ${a.opening ? `<li class="row"><div><strong>Old debt</strong><small>From before this app</small></div><div class="end">${money(a.opening)}<small>${a.openingDue ? money(a.openingDue) + ' left' : 'Paid'}</small></div></li>` : ''}
    ${[...a.rows].reverse().map((r, i) => `<li class="row">
      <div><strong>${monthName(r.month)}</strong><small>${esc(meterLine(r))}</small></div>
      <div class="end">${money(r.amountP)}<small class="${r.status}">${r.status === 'paid' ? 'Paid' : money(r.dueP) + ' left'}</small></div>
      <div class="rowlinks">${billLink(a, r)}${i === 0 ? `<button class="link" data-delbill="${esc(r.id)}" aria-label="Remove ${monthName(r.month)} bill">Remove</button>` : ''}</div></li>`).join('')}
  </ul>
  <h2>Payments</h2>
  ${a.payments.length ? `<ul class="list">${payRows(a.payments, false)}</ul>` : empty('No money received from this person yet.')}`;
}

function payRows(list, withName) {
  return [...list].sort((a, b) => b.paid_on.localeCompare(a.paid_on) || String(b.created_at || '').localeCompare(String(a.created_at || ''))).map((p) => `
    <li class="row ${p.voided ? 'void' : ''}">
      <div><strong>${withName ? esc(find(p.customer_id)?.customer.name) : dayName(p.paid_on)}</strong>
        <small>${withName ? dayName(p.paid_on) + ', ' : ''}${esc(p.method)}${p.note ? ', ' + esc(p.note) : ''}${p.voided ? ' (cancelled)' : ''}</small></div>
      <div class="end">${money(toP(p.amount))}</div>
      ${p.voided ? '' : `<button class="link" data-receipt="${esc(p.id)}">Receipt</button>`}
    </li>`).join('');
}

function bills() {
  const m = ui.month;
  const billed = accounts.flatMap((a) => a.rows.filter((r) => r.month.startsWith(m)).map((r) => ({ a, r })));
  // Months are billed in order, so anyone already billed for this or a later month is left out.
  const waiting = accounts.filter((a) => a.customer.active && !a.rows.some((r) => r.month.slice(0, 7) >= m));
  return `
  <header class="bar"><h1>Meter readings</h1><input id="month" type="month" value="${m}" aria-label="Month"></header>
  ${waiting.length ? `<form id="billform" class="panel" novalidate>
    <h2>${waiting.length} meter${waiting.length > 1 ? 's' : ''} to read</h2>
    <p class="muted">Type what each meter shows now. Leave it empty to skip. Change “Last reading” only if the meter was replaced or was entered wrongly.</p>
    <ul class="list">${waiting.map((a) => { const c = a.customer; return `
      <li class="row" data-id="${esc(c.id)}">
        <div class="who"><strong>${esc(c.name)}</strong><small>${esc([c.meter_no && 'Meter ' + c.meter_no, c.location].filter(Boolean).join(', '))}</small></div>
        <label>Last reading<input class="prev" type="number" min="0" step="0.001" inputmode="decimal" value="${lastReading(c, a.rows, m)}"></label>
        <label>New reading<input class="units" type="number" min="0" step="0.001" inputmode="decimal"></label>
        <output></output>
      </li>`; }).join('')}</ul>
    <button class="btn wide" id="makebills">Save bills</button>
  </form>` : accounts.length ? '' : empty('Add customers first, then read their meters.', '<button type="button" class="btn" data-new>Add customer</button>')}
  <header class="bar"><h2>${monthName(m)} sheet</h2>${billed.length ? '<button class="btn ghost small" data-csv>Download sheet</button>' : ''}</header>
  ${billed.length ? `<ul class="list">${billed.map(({ a, r }) => `<li class="row">
    <a href="#/person/${esc(a.customer.id)}"><strong>${esc(a.customer.name)}</strong><small>${esc(meterLine(r))}</small></a>
    <div class="rowlinks">${billLink(a, r)}</div>
    <dl class="split"><div><dt>Current</dt><dd>${money(r.amountP)}</dd></div><div><dt>Arrears</dt><dd>${money(statement(a, r).arrears)}</dd></div><div class="total"><dt>Total to pay</dt><dd>${money(statement(a, r).total)}</dd></div></dl></li>`).join('')}</ul>`
    : empty('No bills saved for this month.')}`;
}

function payments() {
  return `<header class="bar"><h1>Money received</h1></header>
  ${db.payments.length ? `<ul class="list">${payRows(db.payments, true)}</ul>` : empty('Payments you record will show here.')}`;
}

function passwordField(name, label, autocomplete, extra = '') {
  return `<label>${label}<span class="password-field">
    <input name="${name}" type="password" autocomplete="${autocomplete}" ${extra}>
    <button type="button" class="password-toggle" data-password-toggle aria-label="Show password" title="Show password" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="m3 3 18 18"/></svg>
    </button>
  </span></label>`;
}

function setup() {
  const f = (name, label, type = 'text', extra = '') =>
    `<label>${label}<input name="${name}" type="${type}" ${extra} value="${esc(settings[name])}"></label>`;
  const account = `<section class="panel account-panel">
    <h2>Account</h2><p>${esc(currentUser.email || '')} <span class="tag">${esc(currentUser.role)}</span></p>
    ${isDemo ? '' : `<form id="passwordform">
      ${passwordField('password', 'Set or change password', 'new-password', 'minlength="8" required')}
      ${passwordField('confirm', 'Confirm password', 'new-password', 'minlength="8" required')}
      <button class="btn ghost">Update password</button>
    </form>`}
    <button class="btn ghost" data-install>Install app</button>
    <button class="btn ghost" data-signout>${isDemo ? 'Leave demo' : 'Sign out'}</button>
  </section>`;
  if (currentUser.role === 'staff') {
    return `<header class="bar"><h1>Account</h1></header>${account}`;
  }
  const team = isDemo ? '' : `<section class="panel team-panel">
    <h2>Team</h2><p>Invite staff to share this business. Managers have the same access as you.</p>
    <form id="inviteform" class="team-invite">
      <label>Email address<input name="email" type="email" autocomplete="email" required></label>
      <label>Role<select name="role"><option value="staff">Staff</option><option value="manager">Manager</option></select></label>
      <button class="btn">Send invitation</button>
    </form>
    <ul class="list team-list">${teamMembers.map((m) => `<li class="row team-member">
      <div><strong>${esc(m.full_name || m.email || 'No email')}</strong><small>${esc(m.email)} · ${m.active ? 'Active' : 'Access removed'} · ${esc(m.role)}</small></div>
      ${m.role === 'owner' ? '<span class="tag">Owner</span>' : m.user_id === currentUser.id ? '<span class="tag">You · Manager</span>' : `<label class="team-role">Role
        <select name="role" aria-label="Role for ${esc(m.email)}">
          <option value="staff" ${m.role === 'staff' ? 'selected' : ''}>Staff</option>
          <option value="manager" ${m.role === 'manager' ? 'selected' : ''}>Manager</option>
        </select></label>
        ${m.active
          ? `<button class="btn small ghost" data-team-role="${esc(m.user_id)}">Save role</button>
             <button class="link danger" data-team-remove="${esc(m.user_id)}">Remove</button>`
          : `<button class="btn small ghost" data-team-invite="${esc(m.user_id)}">Send new setup email</button>`}`}
    </li>`).join('')}</ul>
  </section>`;
  const price = 'min="0" step="0.01" inputmode="decimal"';
  const chargeFields = (Array.isArray(settings.charges) ? settings.charges : []).map((charge) => `
    <div class="charge-row">
      <label>Charge name<input name="charge_name" value="${esc(charge.name)}" required></label>
      <label>Amount (GH₵)<input name="charge_amount" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(charge.amount)}" required></label>
      <button type="button" class="link danger" data-charge-remove>Remove</button>
    </div>`).join('');
  return `<header class="bar"><h1>Settings</h1></header>
  <form id="settingsform" class="panel">
    ${f('business_name', 'Business name', 'text', 'required')}
    ${f('phone', 'Your phone number', 'tel')}
    ${f('momo', 'Mobile Money number for payments', 'tel')}
    ${f('unit_name', 'Name of one meter unit (unit, m³, gallon)', 'text', 'required')}
    ${f('unit_price', 'Price for one unit (GH₵)', 'number', price)}
    <section class="charge-settings">
      <h2>Optional taxes / monthly charges</h2>
      <p class="muted">Every charge is added to each customer's new monthly bill.</p>
      <div id="charge-fields">${chargeFields}</div>
      <button type="button" class="btn ghost small" data-charge-add>Add charge</button>
    </section>
    <button class="btn">Save settings</button>
  </form>
  ${team}
  <div class="actions"><button class="btn ghost" data-backup>Download all customers and balances</button>
  <button class="btn ghost" data-customer-histories>Print customer histories / Save as PDF</button>
  <a class="btn ghost" href="guide/index.html">How to use this app</a></div>
  ${account}`;
}

const routes = { home, people, person, bills, payments, settings: setup };
function render() {
  const [name = 'home', id] = location.hash.slice(2).split('/');
  const page = routes[name] || home;
  view.innerHTML = page(id);
  $$('nav a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.page === (name === 'person' ? 'people' : name || 'home')));
  const settingsLink = $('nav a[data-page="settings"]');
  if (settingsLink) settingsLink.textContent = currentUser?.role === 'staff' ? 'Account' : 'Settings';
  $('#brand').textContent = settings.business_name;
  updateInstallButtons();
  previewBills();
}

/* ---------- Dialogs ---------- */
function openDialog(html) {
  document.body.append(toastBox);
  dialog.innerHTML = html;
  dialog.showModal();
  $$('[data-close]', dialog).forEach((b) => (b.onclick = () => dialog.close()));
}

async function installApp() {
  if (!installPromptEvent) {
    openDialog(`<h2>Install Brigotta Water</h2>
      <p>Open your browser menu (or the Share menu on iPhone or iPad), then choose <b>Add to Home Screen</b> or <b>Install app</b>.</p>
      <div class="actions"><button class="btn ghost" data-close>Got it</button></div>`);
    return;
  }
  const prompt = installPromptEvent;
  installPromptEvent = null;
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === 'accepted') toast('App installed');
    updateInstallButtons();
  } catch (e) {
    toast(explain(e), true);
  }
}

function customerForm(id) {
  const c = id ? find(id).customer : { name: '', phone: '', location: '', meter_no: '', start_reading: '', rate: settings.unit_price || '', opening_balance: '', active: true, notes: '' };
  openDialog(`<form id="cform">
    <h2>${id ? 'Edit customer' : 'Add customer'}</h2>
    <label>Full name<input name="name" required value="${esc(c.name)}"></label>
    <label>Phone number<input name="phone" type="tel" value="${esc(c.phone)}"></label>
    <label>House or area<input name="location" value="${esc(c.location)}"></label>
    <label>Meter number (if it has one)<input name="meter_no" value="${esc(c.meter_no)}"></label>
    <label>Meter reading when they started<input name="start_reading" type="number" min="0" step="0.001" inputmode="decimal" required value="${esc(c.start_reading)}"></label>
    <label>Price per ${esc(settings.unit_name)} (GH₵)<input name="rate" type="number" min="0.01" step="0.01" inputmode="decimal" required value="${esc(c.rate)}"></label>
    <label>Old debt they already owe (GH₵)<input name="opening_balance" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(Number(c.opening_balance) || '')}"></label>
    <label>Note<input name="notes" value="${esc(c.notes)}"></label>
    ${id ? `<label class="pick"><input name="active" type="checkbox" ${c.active ? 'checked' : ''}> Still taking water</label>` : ''}
    <div class="actions"><button class="btn">Save customer</button><button type="button" class="btn ghost" data-close>Cancel</button>
    ${id ? '<button type="button" class="link danger" id="delperson">Delete</button>' : ''}</div></form>`);
  const form = $('#cform');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const row = { name: d.name.trim(), phone: d.phone.trim(), location: d.location.trim(), meter_no: d.meter_no.trim(), start_reading: Number(d.start_reading),
      rate: Number(d.rate), opening_balance: Number(d.opening_balance || 0), notes: d.notes.trim(),
      active: id ? form.active.checked : true };
    if (!row.name) return toast('Type the customer’s name.', true);
    if (id) row.id = id;
    if (await act(e.submitter, () => store.saveCustomer(row), 'Customer saved')) dialog.close();
  };
  if (id) $('#delperson').onclick = async (e) => {
    if (!confirm(`Delete ${c.name}? This only works if they have no bills or payments.`)) return;
    const a = find(id);
    if (a.rows.length || a.payments.length) return toast('This person has bills or payments. Untick "Still taking water" instead.', true);
    if (await act(e.target, () => store.deleteCustomer(id), 'Customer deleted')) { dialog.close(); location.hash = '#/people'; }
  };
}

function payForm(id) {
  const a = find(id);
  openDialog(`<form id="pform">
    <h2>Money from ${esc(a.customer.name)}</h2>
    <p>${tag(a.balance)}</p>
    <label>Amount received (GH₵)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    ${a.balance > 0 ? `<button type="button" class="link" id="full">Paid everything: ${money(a.balance)}</button>` : ''}
    <p id="after" class="after" aria-live="polite"></p>
    <label>Paid with<select name="method"><option>Cash</option><option>Mobile Money</option><option>Bank</option></select></label>
    <label>Date<input name="paid_on" type="date" required max="${today()}" value="${today()}"></label>
    <label>Note<input name="note"></label>
    <div class="actions"><button class="btn">Save payment</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const form = $('#pform');
  const preview = () => {
    const left = a.balance - toP(form.amount.value);
    $('#after').textContent = !form.amount.value ? '' : left > 0 ? `They will still owe ${money(left)}` : left < 0 ? `They will be ${money(-left)} ahead` : 'This clears everything';
  };
  form.amount.oninput = preview;
  if ($('#full')) $('#full').onclick = () => { form.amount.value = (a.balance / 100).toFixed(2); preview(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const row = { customer_id: id, amount: toP(d.amount) / 100, paid_on: d.paid_on, method: d.method, note: d.note.trim() };
    if (row.amount <= 0) return toast('Type an amount above zero.', true);
    const saved = await act(e.submitter, () => store.addPayment(row), 'Payment saved');
    if (saved) { dialog.close(); receipt(saved.id); }
  };
}

function receipt(pid) {
  const p = db.payments.find((x) => x.id === pid), a = find(p.customer_id), c = a.customer, wa = intlPhone(c.phone);
  const bal = a.balance > 0 ? `Still owing: ${money(a.balance)}` : a.balance < 0 ? `Paid ahead: ${money(-a.balance)}` : 'Fully paid';
  const no = String(p.id).replace(/-/g, '').slice(0, 8).toUpperCase();
  const text = `${settings.business_name}\nReceipt ${no}, ${dayName(p.paid_on)}\nReceived from ${c.name}: ${money(toP(p.amount))} (${p.method})\nToday's account: ${bal}\nThank you.`;
  openDialog(`<div class="receipt">
      <h2>${esc(settings.business_name)}</h2><p class="muted">${esc(settings.phone)}</p>
      <p>Receipt ${no}, ${dayName(p.paid_on)}</p>
      <p>Received from <b>${esc(c.name)}</b></p><p class="big">${money(toP(p.amount))}</p>
      <p>${esc(p.method)}</p><p><b>${bal}</b> <small class="muted">as of ${dayName(today())}</small></p></div>
    <div class="actions noprint">
      <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${wa}?text=${encodeURIComponent(text)}">Send on WhatsApp</a>
      <button class="btn ghost" id="print">Print</button><button class="btn ghost" data-close>Close</button>
      <button class="link danger" id="void">Cancel this payment</button></div>`);
  $('#print').onclick = () => window.print();
  $('#void').onclick = async (e) => {
    if (!confirm('Cancel this payment? It stays in the list, marked as cancelled, and no longer counts.')) return;
    if (await act(e.target, () => store.voidPayment(pid), 'Payment cancelled')) dialog.close();
  };
}

function printCustomerHistories() {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return toast('Allow pop-ups to print or save customer histories as PDF.', true);
  const pages = accounts.map((a) => {
    const c = a.customer;
    const bills = [
      ...(a.opening ? [`<tr><td>Before app</td><td>Opening balance</td><td>${money(a.opening)}</td></tr>`] : []),
      ...a.rows.map((r) => `<tr><td>${esc(monthName(r.month))}</td><td>${esc(r.reading == null ? 'Bill' : `${num(r.units)} ${settings.unit_name}`)}${(r.charges || []).map((charge) => `<br>${esc(charge.name)}: ${money(toP(charge.amount))}`).join('')}</td><td>${money(r.amountP)}</td></tr>`),
    ].join('');
    const payments = [...a.payments]
      .sort((left, right) => left.paid_on.localeCompare(right.paid_on))
      .map((p) => `<tr><td>${esc(dayName(p.paid_on))}</td><td>${esc(p.method)}${p.note ? ` · ${esc(p.note)}` : ''}${p.voided ? ' · Cancelled' : ''}</td><td>${money(toP(p.amount))}</td></tr>`)
      .join('');
    return `<section class="customer-sheet">
      <header><h1>${esc(settings.business_name)}</h1><p>${esc(settings.phone)}</p></header>
      <h2>${esc(c.name)}</h2>
      <p>${esc([c.location, c.phone && `Phone ${c.phone}`, c.meter_no && `Meter ${c.meter_no}`, `Started at ${num(c.start_reading || 0)} ${settings.unit_name}`, c.notes].filter(Boolean).join(' · '))}</p>
      <p>Rate: ${money(toP(c.rate))} per ${esc(settings.unit_name)} · Opening debt: ${money(toP(c.opening_balance))} · Balance: <strong>${money(a.balance)}</strong> · ${c.active ? 'Active' : 'Stopped'}</p>
      <h3>Bills</h3>
      ${bills ? `<table><thead><tr><th>Month</th><th>Details</th><th>Amount</th></tr></thead><tbody>${bills}</tbody></table>` : '<p>No bills recorded.</p>'}
      <h3>Payments</h3>
      ${payments ? `<table><thead><tr><th>Date</th><th>Method / note</th><th>Amount</th></tr></thead><tbody>${payments}</tbody></table>` : '<p>No payments recorded.</p>'}
    </section>`;
  }).join('');
  const styles = `@page{margin:12mm}body{font:12px Arial,sans-serif;color:#102a38}h1{font-size:20px;margin:0}h2{font-size:18px;margin:14px 0 4px}h3{font-size:14px;margin:12px 0 4px}p{margin:4px 0}.customer-sheet{break-after:page;page-break-after:always}.customer-sheet:last-child{break-after:auto;page-break-after:auto}table{width:100%;border-collapse:collapse;font-size:11px}th,td{text-align:left;padding:4px;border-bottom:1px solid #bbb}th:last-child,td:last-child{text-align:right;white-space:nowrap}thead{display:table-header-group}@media print{.customer-sheet{break-after:page;page-break-after:always}.customer-sheet:last-child{break-after:auto;page-break-after:auto}}`;
  let printStarted = false;
  const startPrint = () => {
    if (printStarted) return;
    printStarted = true;
    printWindow.focus();
    printWindow.print();
  };
  printWindow.onload = startPrint;
  printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(settings.business_name)} customer histories</title><style>${styles}</style></head><body>${pages || '<p>No customers to print.</p>'}</body></html>`);
  printWindow.document.close();
  setTimeout(startPrint, 1000);
}

/* ---------- Bills and downloads ---------- */
function billRows() {
  return $$('#billform li').map((li) => {
    const c = find(li.dataset.id).customer;
    const before = $('.prev', li).value, now = $('.units', li).value;
    const filled = before !== '' && now !== '';
    const units = filled ? used(before, now) : 0;
    const good = filled && Number(before) >= 0 && units >= 0;
    const charges = Array.isArray(settings.charges) ? settings.charges : [];
    return { li, good, low: filled && units < 0, units, row: { customer_id: c.id, month: ui.month + '-01',
      prev_reading: Number(before), reading: Number(now), units, price: Number(c.rate),
      amount: billAmountWithCharges(units, c.rate, charges) / 100, charges: charges.map(({ name, amount }) => ({ name, amount: Number(amount) })) } };
  });
}
// Money carried in from before: arrears, or payment made ahead.
const before_ = (li) => { const b = find(li.dataset.id).balance; return b < 0 ? `paid ahead ${money(-b)}` : `arrears ${money(b)}`; };
function previewBills() {
  if (!$('#billform')) return;
  let total = 0, n = 0, wrong = 0;
  for (const { li, good, low, units, row } of billRows()) {
    const extras = row.charges.length ? ` + ${row.charges.map((charge) => `${charge.name} ${money(toP(charge.amount))}`).join(', ')}` : '';
    $('output', li).textContent = low ? 'New reading is lower than the last one. Check the meter.'
      : good ? `Used ${num(units)} × ${money(toP(row.price))}${extras}. Current ${money(toP(row.amount))}, ${before_(li)}, total ${money(Math.max(0, find(li.dataset.id).balance + toP(row.amount)))}` : '';
    $('output', li).classList.toggle('wrong', low);
    if (good) { total += toP(row.amount); n++; }
    if (low) wrong++;
  }
  $('#makebills').textContent = wrong ? 'Fix the readings marked in red' : n ? `Save ${n} bill${n > 1 ? 's' : ''}, ${money(total)}` : 'Save bills';
  $('#makebills').disabled = !n || wrong > 0;
}
function download(name, rows) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv(rows)], { type: 'text/csv' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const dec = (p) => (p / 100).toFixed(2);
async function teamRequest(button, input, success) {
  button.disabled = true;
  try {
    await store.manageTeam(input);
    teamMembers = await store.members();
    render();
    toast(success);
  } catch (e) {
    toast(explain(e), true);
    button.disabled = false;
  }
}

/* ---------- Events ---------- */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-password-toggle],[data-charge-add],[data-charge-remove],[data-customer-histories],[data-team-invite],[data-new],[data-edit],[data-pay],[data-receipt],[data-bill],[data-delbill],[data-filter],[data-csv],[data-backup],[data-signout],[data-sync],[data-failed],[data-team-role],[data-team-remove],[data-install]');
  if (!t) return;
  const d = t.dataset;
  if ('passwordToggle' in d) {
    const input = t.parentElement.querySelector('input');
    input.type = input.type === 'password' ? 'text' : 'password';
    const visible = input.type === 'text';
    t.setAttribute('aria-pressed', String(visible));
    t.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    t.title = visible ? 'Hide password' : 'Show password';
  }
  else if ('chargeAdd' in d) {
    $('#charge-fields').insertAdjacentHTML('beforeend', `<div class="charge-row">
      <label>Charge name<input name="charge_name" required></label>
      <label>Amount (GH₵)<input name="charge_amount" type="number" min="0" step="0.01" inputmode="decimal" required></label>
      <button type="button" class="link danger" data-charge-remove>Remove</button>
    </div>`);
  }
  else if ('chargeRemove' in d) t.closest('.charge-row').remove();
  else if ('customerHistories' in d) printCustomerHistories();
  else if ('install' in d) installApp();
  else if ('new' in d) customerForm();
  else if (d.edit) customerForm(d.edit);
  else if (d.pay) payForm(d.pay);
  else if (d.receipt) receipt(d.receipt);
  else if (d.bill) billView(d.bill);
  else if (d.delbill) { if (confirm('Remove this bill? Money already paid stays on the account.')) act(t, () => store.deleteBill(d.delbill), 'Bill removed'); }
  else if (d.filter) { ui.filter = d.filter; render(); }
  else if ('csv' in d) download(`bills-${ui.month}.csv`, [['Name', 'Phone', 'House', 'Last reading', 'New reading', 'Used', 'Current bill', 'Arrears', 'Paid on current', 'Total to pay'],
    ...accounts.flatMap((a) => a.rows.filter((r) => r.month.startsWith(ui.month)).map((r) =>
      [a.customer.name, a.customer.phone, a.customer.location, r.prev_reading, r.reading, r.units, dec(r.amountP), dec(statement(a, r).arrears), dec(r.paidP), dec(statement(a, r).total)]))]);
  else if ('backup' in d) download(`customers-${today()}.csv`, [['Name', 'Phone', 'House', 'Total billed', 'Total paid', 'Balance'],
    ...accounts.map((a) => [a.customer.name, a.customer.phone, a.customer.location, dec(a.billed), dec(a.paid), dec(a.balance)])]);
  else if (d.teamRole) {
    const role = $('select[name="role"]', t.closest('.team-member')).value;
    teamRequest(t, { action: 'set-role', user_id: d.teamRole, role }, 'Team access updated');
  }
  else if (d.teamRemove) {
    if (confirm('Remove this person’s access? They will be blocked from signing in and will need a new setup email to return.')) {
      teamRequest(t, { action: 'remove', user_id: d.teamRemove }, 'Team access removed');
    }
  }
  else if (d.teamInvite) {
    const member = teamMembers.find((item) => item.user_id === d.teamInvite);
    const role = $('select[name="role"]', t.closest('.team-member')).value;
    teamRequest(t, { action: 'invite', email: member.email, role }, 'New setup email sent');
  }
  else if ('sync' in d) syncNow();
  else if ('failed' in d) showFailed();
  else if ('signout' in d) {
    if (store.pending?.() && !confirm('Some changes are not sent yet. They stay on this phone until you sign in again. Sign out?')) return;
    try { await store.signOut(); location.reload(); } catch (err) { toast(explain(err), true); }
  }
});
view.addEventListener('input', (e) => {
  if (e.target.id === 'search') { ui.search = e.target.value; $('#people').innerHTML = peopleList(); }
  else if (e.target.id === 'month') { if (e.target.value) { ui.month = e.target.value; render(); } }
  else previewBills();
});
view.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id === 'billform') {
    const all = billRows();
    if (all.some((x) => x.low)) return;
    const rows = all.filter((x) => x.good).map((x) => x.row);
    act(e.submitter, () => store.addBills(rows), `${rows.length} bill(s) saved`);
  }
  if (e.target.id === 'settingsform') {
    const d = Object.fromEntries(new FormData(e.target));
    d.unit_price = Number(d.unit_price || 0);
    const chargeRows = $$('.charge-row', e.target).map((row) => ({
      name: $('input[name="charge_name"]', row).value.trim(),
      amount: Number($('input[name="charge_amount"]', row).value),
    }));
    if (chargeRows.some((charge) => !charge.name || !Number.isFinite(charge.amount) || charge.amount < 0)) {
      return toast('Enter a name and a valid non-negative amount for each charge.', true);
    }
    d.charges = chargeRows;
    act(e.submitter, () => store.saveSettings(d), 'Settings saved');
  }
  if (e.target.id === 'inviteform') {
    const form = e.target;
    if (form.email.value.trim().toLowerCase() === currentUser.email?.toLowerCase()) {
      return toast('You are already a member of this business.', true);
    }
    try {
      e.submitter.disabled = true;
      await store.manageTeam({ action: 'invite', email: form.email.value, role: form.role.value });
      teamMembers = await store.members();
      render();
      toast('Invitation sent');
    } catch (err) {
      toast(explain(err), true);
      e.submitter.disabled = false;
    }
  }
  if (e.target.id === 'passwordform') {
    const form = e.target;
    if (form.password.value !== form.confirm.value) return toast('The passwords do not match.', true);
    try {
      e.submitter.disabled = true;
      await store.updatePassword(form.password.value);
      form.reset();
      toast('Password updated');
    } catch (err) {
      toast(explain(err), true);
    } finally {
      e.submitter.disabled = false;
    }
  }
  if (e.target.id === 'invite-setup-form') {
    const form = e.target;
    const fullName = form.full_name.value.trim();
    if (fullName.length < 2) return toast('Enter your name.', true);
    if (form.password.value !== form.confirm.value) return toast('The passwords do not match.', true);
    try {
      e.submitter.disabled = true;
      await store.completeInvite(fullName, form.password.value);
      history.replaceState(null, '', location.pathname + location.hash);
      document.body.classList.remove('signed-out');
      await start();
      toast('Your account is ready');
    } catch (err) {
      toast(explain(err), true);
      e.submitter.disabled = false;
    }
  }
});
window.addEventListener('hashchange', () => { dialog.close(); render(); window.scrollTo(0, 0); });

/* ---------- Start ---------- */
function gate(html) {
  document.body.classList.add('signed-out');
  view.innerHTML = `<section class="gate"><div class="gate-card"><img src="icon.svg" alt="" width="88">${html}
    <div class="powered-by"><span>Powered by</span><img src="nexus4lab-logo.svg" alt="Nexus4 Lab"></div>
  </div></section>`;
  updateInstallButtons();
}
async function start() {
  if (!isDemo && !isConfigured) return gate(`<h1>Almost ready</h1><p>Add your Supabase URL and key in <code>config.js</code>. The steps are in the README.</p><a class="btn" href="?demo">Try it with sample data</a>`);
  try {
    store = await createStore();
    currentUser = await store.user();
    if (isInviteSetup()) {
      if (!currentUser) {
        gate(`<p class="eyebrow">BRIGOTTA WATER</p><h1>Invitation link unavailable</h1>
          <p>This invite link may have expired or already been used. Ask the person who invited you to send another.</p>
          <a class="btn ghost wide" href="${esc(location.pathname)}">Back to sign in</a>`);
        return;
      }
      gate(`<p class="eyebrow">BRIGOTTA WATER</p><h1>Finish setting up</h1>
        <p class="auth-copy">You’ve been invited to join this business as ${esc(currentUser.role)}. Add your name and choose a password to continue.</p>
        <form id="invite-setup-form" class="login-form">
          <label>Your name<input name="full_name" type="text" autocomplete="name" minlength="2" maxlength="100" required></label>
          ${passwordField('password', 'Choose a password', 'new-password', 'minlength="8" required')}
          ${passwordField('confirm', 'Confirm password', 'new-password', 'minlength="8" required')}
          <button class="btn wide">Save and continue</button>
        </form><p class="auth-note">${esc(currentUser.email || '')}</p>`);
      return;
    }
    if (!currentUser) {
      gate(`<p class="eyebrow">BRIGOTTA WATER</p><h1>Welcome back</h1>
        <p class="auth-copy">Sign in to manage your water accounts.</p>
        <form id="login" class="login-form">
          <label>Email address<input name="email" type="email" autocomplete="username" required></label>
          ${passwordField('password', 'Password', 'current-password', 'required')}
          <button class="btn wide">Sign in</button>
        </form><button class="btn ghost wide" data-install>Install app</button>
        <p class="auth-note">Your account is provided by your business owner or manager.</p>`);
      $('#login').onsubmit = async (e) => {
        e.preventDefault(); e.submitter.disabled = true;
        const f = e.target;
        try { await store.signIn(f.email.value, f.password.value); document.body.classList.remove('signed-out'); start(); }
        catch (err) { toast(explain(err), true); e.submitter.disabled = false; }
      };
      return;
    }
    if (isDemo) $('#demo').hidden = false;
    // First time on this phone: fetch everything before showing totals.
    if (store.sync && !store.hasCopy()) { gate('<p>Getting your records…</p>'); await store.sync(); document.body.classList.remove('signed-out'); }
    teamMembers = await store.members();
    await refresh();
    render();
    syncNow();
  } catch (e) {
    if (e.signedOut) return gate(`<h1>Access removed</h1><p>Your account no longer has access to this business. Ask the owner or a manager for help.</p>`);
    gate(`<h1>Could not load</h1><p>${esc(explain(e))}</p><button class="btn" onclick="location.reload()">Try again</button>`);
  }
}
Promise.all([
  start(),
  new Promise((resolve) => setTimeout(resolve, 2000)),
]).then(() => {
  $('#startup-splash')?.remove();
  view.setAttribute('aria-busy', 'false');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
