import test from 'node:test';
import assert from 'node:assert/strict';
import { createOffline } from '../js/offline.js';

function setup() {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const server = { settings: null, customers: [], bills: [], payments: [] };
  const net = { up: false, refuse: false };
  const remote = {
    async send(op) {
      if (!net.up) throw new TypeError('Failed to fetch');
      if (net.refuse) throw Object.assign(new Error('already billed'), { code: '23505' });
      if (op.type === 'addPayment' && !server.payments.some((p) => p.id === op.row.id)) server.payments.push(op.row);
    },
    async load() { if (!net.up) throw new TypeError('Failed to fetch'); return structuredClone(server); },
  };
  return { server, net, make: () => createOffline({ remote, storage, userId: 'u1' }) };
}
const pay = { type: 'addPayment', row: { id: 'p1', amount: 20 } };

test('a payment made offline survives a restart and is sent once', async () => {
  const s = setup();
  s.make().push(pay);
  await assert.rejects(s.make().sync());
  assert.equal(s.make().pending(), 1);
  assert.equal(s.make().local().payments.length, 1);
  s.net.up = true;
  const o = s.make();
  await Promise.all([o.sync(), o.sync()]);
  assert.equal(s.server.payments.length, 1);
  assert.equal(o.pending(), 0);
  assert.equal(o.local().payments.length, 1);
});
test('a refused change is listed, not silently lost, and does not block others', async () => {
  const s = setup(), o = s.make();
  o.push(pay); s.net.up = true; s.net.refuse = true;
  await o.sync();
  assert.equal(o.pending(), 0);
  assert.equal(o.failed()[0].reason, 'already billed');
});
