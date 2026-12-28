import { createOffline } from './offline.js';

// Two back ends with the same methods: Supabase (real) and demo (sample data in this browser).
const cfg = window.APP_CONFIG || {};
export const isDemo = new URLSearchParams(location.search).has('demo');
export const isConfigured = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);

// The Supabase library is one self-contained file, so the service worker can keep it for offline use.
const loadLibrary = () => new Promise((done, fail) => {
  if (window.supabase) return done();
  const el = document.createElement('script');
  el.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
  el.onload = done; el.onerror = () => fail(new Error('Failed to fetch'));
  document.head.append(el);
});

async function supabaseStore() {
  await loadLibrary();
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  const invokeTeam = async (input) => {
    const { data, error } = await sb.functions.invoke('manage-team', { body: input });
    if (!error) return data;
    if (error.context instanceof Response) {
      let payload;
      try { payload = await error.context.clone().json(); } catch { /* use the SDK error below */ }
      if (typeof payload?.error === 'string') throw new Error(payload.error);
    }
    throw error;
  };
  // Supabase returns at most 1000 rows per request, so read in pages.
  const all = async (table, key) => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const page = ok(await sb.from(table).select('*').eq('owner_id', me.owner_id).order(key).range(from, from + 999));
      out.push(...page);
      if (page.length < 1000) return out;
    }
  };
  const insertOnce = async (table, row, onConflict = 'id') =>
    ok(await sb.from(table).upsert(row, { onConflict, ignoreDuplicates: true }));

  // Who last signed in on this phone, so the app can open without internet.
  const USER = 'bw-user';
  let me = null, offline = null;
  try { me = JSON.parse(localStorage.getItem(USER)); } catch { /* not signed in */ }

  const remote = {
    async load() {
      const [settings, customers, bills, payments] = await Promise.all([
        all('settings', 'owner_id'), all('customers', 'id'), all('bills', 'id'), all('payments', 'id')]);
      return { settings: settings[0] || null, customers, bills, payments };
    },
    async send(op) {
      const { type, row, id } = op;
      if (type === 'saveSettings') ok(await sb.from('settings').upsert({ ...row, owner_id: me.owner_id }, { onConflict: 'owner_id' }));
      else if (type === 'saveCustomer') {
        if (op.isNew) await insertOnce('customers', { ...row, owner_id: me.owner_id });
        else { const { id: cid, ...rest } = row; ok(await sb.from('customers').update(rest).eq('id', cid)); }
      } else if (type === 'deleteCustomer') ok(await sb.from('customers').delete().eq('id', id));
      else if (type === 'addBill') await insertOnce('bills', { ...row, owner_id: me.owner_id });
      else if (type === 'deleteBill') ok(await sb.from('bills').delete().eq('id', id));
      else if (type === 'addPayment') await insertOnce('payments', { ...row, owner_id: me.owner_id });
      else if (type === 'voidPayment') ok(await sb.from('payments').update({ voided: true }).eq('id', id));
    },
  };
  const remember = (user, membership) => {
    me = {
      id: user.id,
      email: user.email,
      owner_id: membership?.team_owner_id || user.owner_id || user.id,
      role: membership?.team_role || user.role || 'owner',
    };
    localStorage.setItem(USER, JSON.stringify(me));
    offline = createOffline({ remote, storage: localStorage, userId: me.id });
  };
  const forget = () => { me = null; offline = null; localStorage.removeItem(USER); };
  const membershipFor = async (user) => {
    const { data, error } = await sb.rpc('ensure_team_membership');
    if (error) throw error;
    const member = data?.[0];
    if (!member) throw new Error('Your business membership could not be loaded.');
    if (!member.is_active) {
      offline?.forgetCopy();
      forget();
      await sb.auth.signOut({ scope: 'local' });
      throw Object.assign(new Error('Your access to this business has been removed.'), { signedOut: true });
    }
    remember(user, member);
    return me;
  };
  if (me) remember(me);

  return {
    async user() {
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      const user = data.session?.user;
      if (!user) {
        if (!navigator.onLine && me) return me;
        return null;
      }
      if (me?.id === user.id && me.owner_id && me.role && navigator.onLine) return membershipFor(user);
      if (me?.id === user.id && !navigator.onLine) return me;
      return membershipFor(user);
    },
    async signIn(email, password) { await membershipFor(ok(await sb.auth.signInWithPassword({ email, password })).user); },
    async signOut() {
      if (!navigator.onLine) throw new Error('Connect to the internet to sign out.');
      ok(await sb.auth.signOut({ scope: 'local' }));
      offline.forgetCopy(); forget();
    },
    async load() { return offline.local(); },
    hasCopy: () => offline.hasCopy(),
    async sync() {
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      if (!data.session || data.session.user.id !== me.id) { forget(); throw Object.assign(new Error('Sign in again.'), { signedOut: true }); }
      await membershipFor(data.session.user);
      await offline.sync();
    },
    async members() {
      if (!['owner', 'manager'].includes(me.role)) return [];
      const { data, error } = await sb.from('team_members')
        .select('user_id,email,full_name,role,active,created_at')
        .eq('owner_id', me.owner_id)
        .order('created_at');
      return ok({ data, error });
    },
    async manageTeam(input) {
      return invokeTeam(input);
    },
    async updatePassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
    },
    async completeInvite(fullName, password) {
      const { error: passwordError } = await sb.auth.updateUser({
        password,
        data: { full_name: fullName },
      });
      if (passwordError) throw passwordError;
      return invokeTeam({ action: 'complete-invite', full_name: fullName });
    },
    pending: () => offline.pending(),
    failed: () => offline.failed(),
    clearFailed: () => offline.clearFailed(),
    async saveSettings(row) { offline.push({ type: 'saveSettings', row: { ...row, owner_id: me.owner_id } }); },
    async saveCustomer(c) {
      offline.push({ type: 'saveCustomer', isNew: !c.id, row: { ...c, id: c.id || crypto.randomUUID(), owner_id: me.owner_id } });
    },
    async deleteCustomer(id) { offline.push({ type: 'deleteCustomer', id }); },
    async addBills(rows) { offline.push(...rows.map((r) => ({ type: 'addBill', row: { ...r, id: crypto.randomUUID(), owner_id: me.owner_id } }))); },
    async deleteBill(id) { offline.push({ type: 'deleteBill', id }); },
    async addPayment(p) {
      const row = { ...p, id: crypto.randomUUID(), owner_id: me.owner_id, voided: false, created_at: new Date().toISOString() };
      offline.push({ type: 'addPayment', row });
      return row;
    },
    async voidPayment(id) { offline.push({ type: 'voidPayment', id }); },
  };
}

function demoStore() {
  const KEY = 'brigotta-demo-v2';
  let data;
  try { data = JSON.parse(localStorage.getItem(KEY)); } catch { /* storage blocked */ }
  data ||= sample();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* keep in memory */ } };
  const id = () => Math.random().toString(36).slice(2, 10);
  return {
    async user() { return { email: 'demo', role: 'owner', owner_id: 'demo' }; },
    async signIn() {},
    async signOut() { location.href = location.pathname; },
    async load() { return structuredClone(data); },
    async members() { return []; },
    async manageTeam() { throw new Error('Team management is only available in a signed-in business account.'); },
    async updatePassword() { throw new Error('Password changes are only available in a signed-in business account.'); },
    async completeInvite() { throw new Error('Invitations are only available in a signed-in business account.'); },
    async saveSettings(s) { data.settings = { ...data.settings, ...s }; save(); },
    async saveCustomer(c) {
      if (c.id) Object.assign(data.customers.find((x) => x.id === c.id), c);
      else data.customers.push({ ...c, id: id() });
      save();
    },
    async deleteCustomer(cid) { data.customers = data.customers.filter((x) => x.id !== cid); save(); },
    async addBills(rows) { data.bills.push(...rows.map((r) => ({ ...r, id: id() }))); save(); },
    async deleteBill(bid) { data.bills = data.bills.filter((x) => x.id !== bid); save(); },
    async addPayment(p) {
      const row = { ...p, id: id(), receipt_no: data.payments.length + 1, voided: false };
      data.payments.push(row); save(); return row;
    },
    async voidPayment(pid) { data.payments.find((x) => x.id === pid).voided = true; save(); },
  };
}

function sample() {
  const now = new Date();
  const ym = (back) => {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const people = [
    ['Ama Serwaa', '0240000001', 'Blue gate, near the school', 'M-101', 120, 0],
    ['Kofi Mensah', '0550000002', 'House 14, Zongo road', 'M-102', 340, 40],
    ['Akosua Boateng', '0200000003', 'Behind the chapel', 'M-103', 75, 0],
    ['Yaw Owusu', '0270000004', 'Chop bar junction', 'M-104', 210, 0],
    ['Efua Quansah', '0260000005', 'New site, 3rd house', 'M-105', 58, 0],
  ];
  const customers = people.map(([name, phone, location, meter_no, start_reading, opening_balance], i) =>
    ({ id: 'c' + i, name, phone, location, meter_no, start_reading, rate: 8, opening_balance, active: true, notes: '' }));
  const bills = [], payments = [];
  const usage = [[10, 10], [12, 12], [8, 7], [9, 9], [13, 12]];
  customers.forEach((c, i) => {
    let prev = c.start_reading;
    [1, 0].forEach((back, n) => {
      if (back === 0 && i === 3) return; // one meter still to be read this month
      const units = usage[i][n];
      bills.push({ id: `b${back}${i}`, customer_id: c.id, month: ym(back) + '-01',
        prev_reading: prev, reading: prev + units, units, price: c.rate, amount: units * c.rate });
      prev += units;
    });
  });
  const pay = (i, amount, back, method) => payments.push({ id: 'p' + payments.length, receipt_no: payments.length + 1,
    customer_id: 'c' + i, amount, paid_on: ym(back) + (back ? '-27' : '-02'), method, note: '', voided: false });
  pay(0, 80, 1, 'Cash'); pay(0, 80, 0, 'Mobile Money'); pay(1, 60, 0, 'Cash');
  pay(2, 60, 1, 'Cash'); pay(2, 30, 0, 'Cash'); pay(4, 250, 0, 'Mobile Money');
  return { settings: { business_name: 'Brigotta Water', phone: '0240000000', momo: '0240000000', unit_name: 'unit', unit_price: 8 },
    customers, bills, payments };
}

export const createStore = async () => (isDemo ? demoStore() : await supabaseStore());
