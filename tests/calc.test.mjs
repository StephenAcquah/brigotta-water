// Run with:  node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { account, buildAccounts, monthSummary, billAmount, billAmountWithCharges, toP, intlPhone, csv, used, lastReading, statement } from '../js/calc.js';

const bills = [{ month: '2026-11-01', amount: 60 }, { month: '2026-10-01', amount: 50 }];

test('part payment clears old debt first', () => {
  const a = account({ opening_balance: 20 }, bills, [{ amount: 45 }]);
  assert.equal(a.openingDue, 0);
  assert.deepEqual(a.rows.map((r) => [r.status, r.dueP]), [['part', 2500], ['owing', 6000]]);
  assert.equal(a.balance, 8500);
});
test('paying extra becomes money in advance', () => {
  const a = account({ opening_balance: 0 }, bills, [{ amount: 150 }]);
  assert.equal(a.balance, -4000);
  assert.ok(a.rows.every((r) => r.status === 'paid'));
});
test('cancelled payments do not count', () => {
  assert.equal(account({}, bills, [{ amount: 50, voided: true }]).balance, 11000);
});
test('no rounding drift', () => {
  assert.equal(toP(0.1) + toP(0.2), 30);
  assert.equal(billAmount(3, 1.1), 330);
  assert.equal(billAmount(2.5, 4), 1000);
  assert.equal(billAmountWithCharges(2, 8, [{ amount: 10 }, { amount: 0.25 }]), 2625);
  assert.equal(billAmountWithCharges(2, 8), 1600);
});
test('month summary', () => {
  const acc = buildAccounts([{ id: 1 }, { id: 2 }],
    [{ customer_id: 1, month: '2026-12-01', amount: 100 }, { customer_id: 2, month: '2026-12-01', amount: 100 }],
    [{ customer_id: 1, amount: 130, paid_on: '2026-12-05' }]);
  assert.deepEqual(monthSummary(acc, '2026-12'),
    { billed: 20000, covered: 10000, received: 13000, owed: 10000, ahead: 3000, percent: 50 });
});
test('meter readings', () => {
  assert.equal(used(100.1, 100.4), 0.3);
  const c = { start_reading: 50 };
  const rows = [{ month: '2026-11-01', reading: 70 }, { month: '2026-10-01', reading: 60 }];
  assert.equal(lastReading(c, [], '2026-12'), 50);
  assert.equal(lastReading(c, rows, '2026-12'), 70);
  assert.equal(lastReading(c, rows, '2026-11'), 60);
});
test('bill shows arrears, current and total', () => {
  const a = account({ opening_balance: 20 }, bills, [{ amount: 45 }]);
  assert.deepEqual(statement(a, a.rows[1]), { arrears: 2500, current: 6000, paid: 0, total: 8500, ahead: 0 });
  assert.deepEqual(statement(a, a.rows[0]), { arrears: 0, current: 5000, paid: 2500, total: 2500, ahead: 0 });
});
test('phones and CSV', () => {
  assert.equal(intlPhone('024 123 4567'), '233241234567');
  assert.equal(intlPhone('12'), '');
  assert.equal(csv([['=1+1', -5]]), '"\'=1+1","-5"');
});
