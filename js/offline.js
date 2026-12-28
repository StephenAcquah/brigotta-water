// Offline support: a saved copy of the records, plus a queue of changes waiting to be sent.
// Every new record gets its id on the phone, so sending the same change twice cannot double it.
export function applyOps(data, ops) {
  const d = structuredClone(data);
  const add = (list, row) => { if (!list.some((x) => x.id === row.id)) list.push({ ...row }); };
  for (const op of ops) {
    if (op.type === 'saveSettings') d.settings = { ...d.settings, ...op.row };
    else if (op.type === 'saveCustomer') {
      const old = d.customers.find((x) => x.id === op.row.id);
      if (old) Object.assign(old, op.row); else if (op.isNew) add(d.customers, op.row);
    } else if (op.type === 'deleteCustomer') d.customers = d.customers.filter((x) => x.id !== op.id);
    else if (op.type === 'addBill') add(d.bills, op.row);
    else if (op.type === 'deleteBill') d.bills = d.bills.filter((x) => x.id !== op.id);
    else if (op.type === 'addPayment') add(d.payments, op.row);
    else if (op.type === 'voidPayment') { const p = d.payments.find((x) => x.id === op.id); if (p) p.voided = true; }
  }
  return d;
}

// The database itself refused it (bad value, already billed): trying again will not help.
const refused = (e) => /^2[23]/.test(e?.code || '');

export function createOffline({ remote, storage, userId }) {
  const key = (name) => `bw-${name}-${userId}`;
  const read = (name, fallback) => { try { return JSON.parse(storage.getItem(key(name))) ?? fallback; } catch { return fallback; } };
  const write = (name, value) => storage.setItem(key(name), JSON.stringify(value));
  const empty = { settings: null, customers: [], bills: [], payments: [] };
  const keepCopy = (data) => { try { write('copy', data); } catch { /* phone storage full: the copy is optional */ } };
  let running = null;

  async function send() {
    for (;;) {
      let op;
      while ((op = read('queue', [])[0])) {
        try {
          await remote.send(op);
          keepCopy(applyOps(read('copy', empty), [op]));
        } catch (e) {
          if (!refused(e)) throw e; // no network, signed out, server down: keep it for later
          write('failed', [...read('failed', []), { ...op, reason: e.message }]);
        }
        write('queue', read('queue', []).filter((x) => x.opId !== op.opId));
      }
      keepCopy(await remote.load());
      if (!read('queue', []).length) return; // something was added while loading: go round again
    }
  }

  return {
    hasCopy: () => read('copy', null) !== null,
    local: () => applyOps(read('copy', empty), read('queue', [])),
    // Throws if the phone cannot store it, so nothing is ever reported saved when it was not.
    push: (...ops) => write('queue', [...read('queue', []), ...ops.map((o) => ({ ...o, opId: crypto.randomUUID() }))]),
    sync: () => (running ||= send().finally(() => (running = null))),
    pending: () => read('queue', []).length,
    failed: () => read('failed', []),
    clearFailed: () => write('failed', []),
    forgetCopy: () => storage.removeItem(key('copy')),
  };
}
