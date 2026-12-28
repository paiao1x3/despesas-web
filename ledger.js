// Os valores armazenados são sempre positivos, em centavos. O tipo define os
// dois efeitos independentes de cada lançamento, na conta e no consumo.
const ledger = (() => {
  const types = {
    expense:       { label: 'Despesa', cash: -1, cost: 1, hint: 'Sai da conta e entra nos gastos.' },
    income:        { label: 'Entrada', cash: 1, cost: 0, hint: 'Aumenta o saldo sem reduzir seus gastos.' },
    reimbursement: { label: 'Reembolso recebido', cash: 1, cost: -1, hint: 'Entra na conta e reduz seus gastos na data do recebimento.' },
    neutralIn:     { label: 'Empréstimo ou transferência recebida', cash: 1, cost: 0, hint: 'Dinheiro recebido por empréstimo ou de outra conta sua.' },
    neutralOut:    { label: 'Devolução ou transferência enviada', cash: -1, cost: 0, hint: 'Devolução de empréstimo ou transferência entre suas contas. Só afeta o saldo.' },
    cardPurchase:  { label: 'Compra na fatura', cash: 0, cost: 1, hint: 'Conta como gasto. O dinheiro sai da conta ao pagar a fatura.' },
    cardPayment:   { label: 'Pagamento de fatura', cash: -1, cost: 0, hint: 'Sai da conta. As compras da fatura já contam como gastos.' },
    cardRefund:    { label: 'Estorno na fatura', cash: 0, cost: -1, hint: 'Reduz o gasto sem movimentar sua conta bancária.' }
  };
  const movementOf = (row) => row.movement === undefined ? 'expense' : row.movement;
  const movementLabel = (row) => types[movementOf(row)].label;
  const cashDirection = (row) => types[movementOf(row)].cash;
  const expenseCents = (row) => types[movementOf(row)].cost * row.cents;
  const isCredit = (row) => cashDirection(row) > 0 || movementOf(row) === 'cardRefund';

  function summarize(records) {
    let inflow = 0, outflow = 0, gross = 0, reimbursements = 0;
    const byType = Object.fromEntries(Object.keys(types).map(key => [key, 0]));
    for (const row of records) {
      const cash = cashDirection(row) * row.cents;
      const cost = expenseCents(row);
      inflow += Math.max(0, cash);
      outflow += Math.max(0, -cash);
      gross += Math.max(0, cost);
      reimbursements += Math.max(0, -cost);
      byType[movementOf(row)] += row.cents;
    }
    return { inflow, outflow, gross, reimbursements, balance: inflow - outflow, net: gross - reimbursements, byType };
  }

  // Um vínculo parte sempre do recebimento. Cada centavo pode ser atribuído
  // a uma compra apenas uma vez, mesmo com vários reembolsos parciais.
  function eligibleTargets(records, receipt, mode) {
    if (!['income', 'reimbursement', 'neutralIn'].includes(movementOf(receipt))) return [];
    const returned = new Map();
    for (const row of records) {
      if (row.relatedId && row.id !== receipt.id) {
        returned.set(row.relatedId, (returned.get(row.relatedId) || 0) + row.cents);
      }
    }
    return records.filter(row => {
      if (row.owner !== receipt.owner || row.id === receipt.id) return false;
      const applied = returned.get(row.id) || 0;
      if (mode === 'reimbursement') return expenseCents(row) > 0 && row.cents - applied >= receipt.cents;
      return mode === 'neutralIn' && ['expense', 'neutralOut'].includes(movementOf(row)) &&
        !applied && row.cents === receipt.cents && row.date >= receipt.date;
    });
  }

  function validLinks(records) {
    const byId = new Map(records.map(row => [row.id, row]));
    const applied = new Map();
    for (const row of records) {
      if (row.relatedId === undefined && row.linkBefore === undefined) continue;
      const target = byId.get(row.relatedId);
      const before = row.linkBefore;
      if (!target || target.owner !== row.owner || !before || typeof before.category !== 'string' ||
          !['income', 'reimbursement', 'neutralIn'].includes(before.movement)) return false;
      if (row.movement === 'reimbursement') {
        if (!['expense', 'cardPurchase'].includes(movementOf(target)) || before.targetMovement !== movementOf(target)) return false;
      } else if (row.movement !== 'neutralIn' || target.movement !== 'neutralOut' ||
          !['expense', 'neutralOut'].includes(before.targetMovement) || row.cents !== target.cents || row.date > target.date) {
        return false;
      }
      const sum = (applied.get(target.id) || 0) + row.cents;
      if (sum > target.cents) return false;
      applied.set(target.id, sum);
    }
    return true;
  }

  return { types, movementOf, movementLabel, cashDirection, expenseCents, isCredit, summarize, eligibleTargets, validLinks };
})();

// O Worker e os testes usam as mesmas regras da página, inclusive para dados antigos.
if (typeof module !== 'undefined') module.exports = ledger;
