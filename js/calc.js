// All money maths lives here. Amounts are handled in pesewas (whole numbers)
// so that 0.1 + 0.2 never goes wrong.
export const toP = (v) => Math.round(Number(v || 0) * 100);
export const money = (p) =>
  (p < 0 ? '-' : '') + 'GH₵' + (Math.abs(p) / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const billAmount = (units, price) => Math.round(Number(units || 0) * toP(price));
export const billAmountWithCharges = (units, price, charges = []) =>
  billAmount(units, price) + charges.reduce((sum, charge) => sum + toP(charge.amount), 0);

export const used = (prev, now) => Math.round((Number(now) - Number(prev)) * 1000) / 1000;

// Where the meter stood before this month: the latest earlier bill, else the starting reading.
export function lastReading(customer, rows, month) {
  const earlier = rows.filter((r) => r.month.slice(0, 7) < month && r.reading != null)
    .sort((a, b) => a.month.localeCompare(b.month)).pop();
  return Number(earlier ? earlier.reading : customer.start_reading || 0);
}

/**
 * A customer's account. Payments clear the oldest debt first:
 * old (opening) debt, then each month's bill in order.
 * balance > 0 means they owe; balance < 0 means they paid ahead.
 */
export function account(customer, bills, payments) {
  const paid = payments.filter((x) => !x.voided).reduce((s, x) => s + toP(x.amount), 0);
  let left = paid;
  const opening = toP(customer.opening_balance);
  const openingPaid = Math.min(left, opening);
  left -= openingPaid;
  const rows = [...bills].sort((a, b) => a.month.localeCompare(b.month)).map((b) => {
    const amount = toP(b.amount);
    const got = Math.min(left, amount);
    left -= got;
    return { ...b, amountP: amount, paidP: got, dueP: amount - got,
      status: got >= amount ? 'paid' : got > 0 ? 'part' : 'owing' };
  });
  const billed = opening + rows.reduce((s, r) => s + r.amountP, 0);
  return { opening, openingDue: opening - openingPaid, rows, billed, paid, balance: billed - paid };
}

// What one month's bill says: unpaid money from before, this month, and the total to pay.
export function statement(acc, row) {
  const earlier = acc.rows.filter((r) => r.month < row.month).reduce((s, r) => s + r.dueP, 0);
  const arrears = acc.openingDue + earlier;
  return { arrears, current: row.amountP, paid: row.paidP, total: arrears + row.dueP,
    ahead: acc.balance < 0 ? -acc.balance : 0 };
}

export function buildAccounts(customers, bills, payments) {
  const group = (list) => list.reduce((m, x) => ((m[x.customer_id] ||= []).push(x), m), {});
  const b = group(bills), p = group(payments);
  return customers.map((c) => ({ customer: c, payments: p[c.id] || [], ...account(c, b[c.id] || [], p[c.id] || []) }));
}

export function monthSummary(accounts, month) {
  let billed = 0, covered = 0, received = 0, owed = 0, ahead = 0;
  for (const a of accounts) {
    for (const r of a.rows) if (r.month.slice(0, 7) === month) { billed += r.amountP; covered += r.paidP; }
    for (const x of a.payments) if (!x.voided && x.paid_on.slice(0, 7) === month) received += toP(x.amount);
    if (a.balance > 0) owed += a.balance; else ahead -= a.balance;
  }
  return { billed, covered, received, owed, ahead, percent: billed ? Math.floor((covered * 100) / billed) : 0 };
}

// Ghana numbers: 024 123 4567 -> 233241234567 (for WhatsApp links)
export function intlPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('0')) return '233' + d.slice(1);
  if (d.length === 12 && d.startsWith('233')) return d;
  return '';
}

export function csv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; // stop Excel running formulas
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
