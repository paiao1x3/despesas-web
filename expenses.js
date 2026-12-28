const expensesApp = (() => {
  const { types, movementOf, movementLabel, cashDirection, expenseCents, summarize, isCredit, eligibleTargets } = ledger;
  const currency = cents => money.format(cents / 100);
  const storageKey = 'despesas.records.v1';
  const people = { joao: 'João', camille: 'Camille' };
  const defaultOwner = 'joao';
  const firstOwnerDeployment = Date.parse('2026-11-26T14:35:58Z');
  const newCategoryValue = 'new';
  const defaultCategories = [
    'Alimentação', 'Assinaturas', 'Compras', 'Educação', 'Lazer',
    'Moradia e contas', 'Saúde', 'Transporte', 'Outros'
  ];
  const maxCents = 999999999;
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
  const monthLabel = new Intl.DateTimeFormat('pt-BR', {
    month: 'long', year: 'numeric', timeZone: 'UTC'
  });
  const dateLabel = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' });

  const get = (id) => document.getElementById(id);
  const account = get('account');
  const viewTitle = get('view-title');
  const navButtons = document.querySelectorAll('.app-nav [data-view]');
  const views = {
    dashboard: { title: 'Dashboard', panel: get('dashboard-view') },
    expenses: { title: 'Despesas', panel: get('expenses-view') },
    records: { title: 'Base de despesas', panel: get('records-view') },
    advisor: { title: 'Assessor', panel: get('advisor-view') }
  };
  const newExpense = get('new-expense');
  const period = get('period');
  const viewControls = get('view-controls');
  const dashboardOwnerFilter = get('dashboard-owner-filter');
  const dashboardOwner = get('dashboard-owner');
  const recordsSearch = get('records-search');
  const recordsOwner = get('records-owner');
  const recordsPeriod = get('records-period');
  const recordsMovement = get('records-movement');
  const movement = get('expense-movement');
  const linkDialog = get('link-dialog');
  const linkMode = get('link-mode');
  const linkTarget = get('link-target');
  const linkPreview = get('link-preview');
  const linkSave = get('link-save');
  for (const [key, type] of Object.entries(types)) {
    movement.add(new Option(type.label, key));
    recordsMovement.add(new Option(type.label, key));
  }
  const storageError = get('storage-error');
  const syncButton = get('sync-expenses');
  const exportButton = get('export-expenses');
  const importButton = get('import-expenses');
  const importFile = get('import-expenses-file');
  const syncStatus = get('sync-status');
  const categoryFilter = get('category-filter');
  const expenseForm = get('expense-form');
  const expenseOwnerField = get('expense-owner-field');
  const expenseOwner = get('expense-owner');
  const description = get('expense-description');
  const amount = get('expense-amount');
  const date = get('expense-date');
  const category = get('expense-category');
  const bank = get('expense-bank');
  const customField = get('custom-category-field');
  const customCategory = get('custom-category');
  const expenseStatus = get('expense-status');
  const formTitle = get('expense-form-title');
  const saveButton = get('save-expense');
  const cancelButton = get('cancel-edit');

  let expenses = [];
  let activeOwner = defaultOwner;
  let editingExpense = null;
  let draftId = null;
  let remoteSession;

  function localDate() {
    const today = new Date();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return today.getFullYear() + '-' + month + '-' + day;
  }

  function asUTC(isoDate) {
    return new Date(isoDate + 'T00:00:00Z');
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return false;
    const parsed = asUTC(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function toCents(value) {
    let normalized = value.trim();
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(normalized)) {
      normalized = normalized.replaceAll('.', '');
    }
    const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(normalized);
    if (!parts) return 0;
    const cents = Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
    return cents > 0 && cents <= maxCents ? cents : 0;
  }

  function parseExpenses(records) {
    if (!Array.isArray(records) || records.some((record) =>
      !record || typeof record.id !== 'string' || typeof record.description !== 'string' ||
      typeof record.category !== 'string' || !validDate(record.date) ||
      !Number.isSafeInteger(record.cents) || record.cents < 1 || record.cents > maxCents ||
      !Number.isFinite(record.createdAt) ||
      (record.movement !== undefined && (typeof record.movement !== 'string' || !Object.hasOwn(types, record.movement))) ||
      (record.statementSource?.movement !== undefined && !Object.hasOwn(types, record.statementSource.movement)) ||
      (record.relatedId !== undefined && typeof record.relatedId !== 'string') ||
      (record.bank !== undefined && (typeof record.bank !== 'string' || record.bank.length > 60)) ||
      (record.owner !== undefined && !Object.hasOwn(people, record.owner))
    )) {
      throw new Error('Dados de despesas inválidos');
    }
    const parsed = records.map((record) => {
      // A primeira versão podia gravar João em lançamentos antigos durante outro salvamento.
      const inheritedOwner = record.owner === 'joao' && record.ownerConfirmed !== true &&
        record.createdAt < firstOwnerDeployment;
      return record.owner === undefined || inheritedOwner ? { ...record, owner: 'camille' } : record;
    });
    if (!ledger.validLinks(parsed)) throw new Error('Há vínculos inválidos entre os lançamentos.');
    return parsed;
  }

  function readLocalExpenses() {
    const stored = localStorage.getItem(storageKey);
    return parseExpenses(stored === null ? [] : JSON.parse(stored));
  }

  function readExpenses() {
    if (!expenseSync.enabled) return readLocalExpenses();
    if (!remoteSession?.loaded) throw new Error('A base compartilhada ainda não foi carregada.');
    return expenses;
  }

  function expenseId() {
    return crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  }

  function withRemoteTask(task) {
    const session = remoteSession;
    if (!session) return Promise.reject(new Error('Entre novamente para acessar a base compartilhada.'));
    const result = session.queue.then(() => {
      session.signal.throwIfAborted();
      return task(session);
    });
    session.queue = result.catch(() => {});
    return result;
  }

  function setRemoteExpenses(records) {
    expenses = records;
    remoteSession.loaded = true;
    storageError.hidden = true;
  }

  function withExpenseWrite(update, signal) {
    if (!expenseSync.enabled) {
      const task = () => {
        signal?.throwIfAborted();
        const snapshot = { records: readLocalExpenses() };
        const { records, value } = update(snapshot);
        if (records && !ledger.validLinks(records)) throw new Error('Vínculo inválido. Confira as movimentações.');
        if (records) localStorage.setItem(storageKey, JSON.stringify(records));
        expenses = records || snapshot.records;
        exportButton.hidden = !expenses.length;
        storageError.hidden = true;
        return value;
      };
      return navigator.locks ? navigator.locks.request(storageKey, task) : Promise.resolve().then(task);
    }
    return withRemoteTask(async (session) => {
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted();
        const snapshot = await expenseSync.read(session.signal);
        snapshot.records = parseExpenses(snapshot.records);
        session.signal.throwIfAborted();
        signal?.throwIfAborted();
        const { records, importedLocalIds, value } = update(snapshot);
        const next = records || snapshot.records;
        if (records || importedLocalIds) {
          try {
            await expenseSync.write({ revision: snapshot.revision, records: next,
              importedLocalIds: importedLocalIds || snapshot.importedLocalIds }, session.signal);
          } catch (error) {
            if (error.status === 409 && attempt < 2) continue;
            throw error;
          }
        }
        session.signal.throwIfAborted();
        setRemoteExpenses(next);
        return value;
      }
    });
  }

  function showView(view, moveFocus = false) {
    const isExpenseView = Object.hasOwn(people, view);
    const panelKey = isExpenseView ? 'expenses' : view;
    for (const [key, { panel }] of Object.entries(views)) panel.hidden = key !== panelKey;
    if (isExpenseView && activeOwner !== view) {
      statementAssistant.close();
      activeOwner = view;
      resetForm();
      syncFilters(period.value, '');
      renderExpenses();
    }
    newExpense.hidden = view !== 'dashboard';
    dashboardOwnerFilter.hidden = view !== 'dashboard';
    viewControls.hidden = view === 'advisor' || view === 'records';
    viewTitle.textContent = isExpenseView ? 'Lançamentos de ' + people[view] : views[view].title;
    document.title = 'Despesas | ' + viewTitle.textContent;
    for (const button of navButtons) {
      if (button.dataset.view === view) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    }
    if (view === 'advisor') advisorApp.open();
    if (view === 'records') renderRecords();
    if (moveFocus) viewTitle.focus();
  }

  function categoryNames(owner = activeOwner) {
    const categories = expenses.filter((expense) => expense.owner === owner).map((expense) => expense.category);
    return [...new Set([...defaultCategories, ...categories])]
      .sort((first, second) => first.localeCompare(second, 'pt-BR'));
  }

  function categoryValue(name) {
    return 'category:' + name;
  }

  function syncCustomField() {
    const type = types[movement.value];
    get('movement-help').textContent = type.hint;
    get('expense-category-field').hidden = !type.cost;
    category.required = type.cost > 0;
    const adding = type.cost && category.value === newCategoryValue;
    customField.hidden = !adding;
    customCategory.required = adding;
  }

  function formatMonth(month) {
    return monthLabel.format(asUTC(month + '-01'));
  }

  function setMonthOptions(select, months, selected, fallback) {
    select.replaceChildren(
      ...[...months].sort().reverse().map((month) => new Option(formatMonth(month), month)),
      new Option('Todos os meses', 'all')
    );
    select.value = selected === 'all' || months.has(selected) ? selected : fallback;
  }

  function syncFilters(selectedPeriod, selectedCategory) {
    const current = localDate().slice(0, 7);
    const months = new Set([current, ...expenses.map((expense) => expense.date.slice(0, 7))]);
    setMonthOptions(recordsPeriod, months, recordsPeriod.value, 'all');
    if (selectedPeriod && selectedPeriod !== 'all') months.add(selectedPeriod);
    setMonthOptions(period, months, selectedPeriod, current);

    const names = categoryNames();
    const currentCategory = category.value;
    category.replaceChildren(
      new Option('Selecione uma categoria', ''),
      ...names.map((name) => new Option(name, categoryValue(name))),
      new Option('Nova categoria…', newCategoryValue)
    );
    category.value = Array.from(category.options).some((option) => option.value === currentCategory)
      ? currentCategory : '';
    syncCustomField();

    categoryFilter.replaceChildren(
      new Option('Todas', ''),
      ...names.map((name) => new Option(name, name))
    );
    categoryFilter.value = names.includes(selectedCategory) ? selectedCategory : '';
  }

  function recordsForPeriod(owner, selectedPeriod = period.value) {
    return expenses
      .filter((expense) =>
        (owner === 'all' || expense.owner === owner) &&
        (selectedPeriod === 'all' || expense.date.startsWith(selectedPeriod + '-'))
      )
      .sort((first, second) =>
        second.date.localeCompare(first.date) || second.createdAt - first.createdAt
      );
  }

  function element(tag, className = '', label = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = label;
    return node;
  }

  function recordAction(label, description, action, className = '') {
    const button = element('button', className, label);
    button.type = 'button';
    button.setAttribute('aria-label', label + ' ' + description);
    button.addEventListener('click', action);
    return button;
  }

  function amountCell(tag, row) {
    const direction = cashDirection(row);
    const sign = direction > 0 ? '+' : direction < 0 ? '−' : '';
    const cell = element(tag, 'expense-value', sign + currency(row.cents));
    cell.dataset.flow = direction > 0 ? 'in' : direction < 0 ? 'out' : 'card';
    return cell;
  }

  function expenseRow(expense, canEdit = false, showOwner = false) {
    const row = element('li', 'expense-row');
    const details = element('p', 'expense-details');
    const time = element('time', '', dateLabel.format(asUTC(expense.date)));
    time.dateTime = expense.date;
    details.append(time, element('span', 'expense-category-label', movementLabel(expense)));
    if (expenseCents(expense)) details.append(element('span', '', expense.category));
    if (expense.bank) details.append(element('span', '', expense.bank));
    if (showOwner) details.append(element('span', '', people[expense.owner]));
    row.append(
      element('strong', '', expense.description),
      amountCell('span', expense),
      details
    );
    if (canEdit) {
      const actions = element('div', 'record-actions');
      actions.append(
        recordAction('Editar', expense.description, () => editExpense(expense)),
        recordAction('Excluir', expense.description, () => deleteExpense(expense), 'delete-expense')
      );
      row.append(actions);
    }
    return row;
  }

  function categoryRow(name, cents, total, color, returned) {
    const row = element('li');
    row.style.setProperty('--category-color', color);
    const line = element('div', 'category-line');
    const value = element('span', 'category-value', money.format(cents / 100) + ' ');
    if (total) value.append(element('span', 'category-share', percent.format(cents / total)));
    line.append(element('span', 'category-name', name), value);
    const track = element('div', 'category-bar');
    track.setAttribute('aria-hidden', 'true');
    const fill = element('span');
    fill.style.width = (total ? (cents / total) * 100 : 0) + '%';
    track.append(fill);
    row.append(line, track);
    if (returned) row.append(element('p', 'category-net',
      'Líquido ' + currency(cents - returned) + ' · Abatimentos ' + currency(returned)));
    return row;
  }

  function renderExpenses() {
    const visible = recordsForPeriod(activeOwner)
      .filter((expense) => !categoryFilter.value || expense.category === categoryFilter.value);
    const subtotal = get('expense-subtotal');
    subtotal.hidden = !visible.length;
    const { net, inflow, outflow } = summarize(visible);
    subtotal.replaceChildren(element('span', '', visible.length === 1 ? '1 lançamento' : visible.length + ' lançamentos'),
      element('strong', '', 'Gasto líquido ' + currency(net)),
      element('span', 'flow-subtotal', 'Entradas ' + currency(inflow) + ' · Saídas ' + currency(outflow)));
    get('expense-list').replaceChildren(...visible.map((expense) => expenseRow(expense, true)));
    const empty = get('expenses-empty');
    empty.hidden = visible.length > 0;
    empty.textContent = categoryFilter.value
      ? 'Nenhum lançamento nesta categoria para o período selecionado.'
      : 'Nenhum lançamento neste período.';
  }

  function renderDashboard() {
    const records = recordsForPeriod(dashboardOwner.value);
    const { inflow, outflow, net, balance, gross: total, reimbursements, byType } = summarize(records);
    const totals = new Map();
    const refunds = new Map();
    for (const expense of records) {
      const cost = expenseCents(expense);
      if (!cost) continue;
      totals.set(expense.category, (totals.get(expense.category) || 0) + Math.max(0, cost));
      if (cost < 0) refunds.set(expense.category, (refunds.get(expense.category) || 0) - cost);
    }
    const ranked = [...totals].sort(([firstName, firstCents], [secondName, secondCents]) =>
      secondCents - firstCents || firstName.localeCompare(secondName, 'pt-BR')
    );
    get('total-spending').textContent = currency(net);
    get('cash-in').textContent = currency(inflow);
    get('cash-out').textContent = currency(outflow);
    get('cash-balance').textContent = currency(balance);
    get('net-detail').textContent = currency(total) + ' em gastos − ' + currency(reimbursements) + ' em reembolsos e estornos';
    get('legacy-note').hidden = !records.some(row => row.movement === undefined);
    function detail(id, items) {
      get(id).replaceChildren(...items.map(([label, value]) => {
        const line = element('div');
        line.append(element('dt', '', label), element('dd', '', currency(value || 0)));
        return line;
      }));
    }
    detail('cost-detail', [
      ['Despesas à vista', byType.expense], ['Compras na fatura', byType.cardPurchase],
      ['Reembolsos recebidos', -byType.reimbursement], ['Estornos na fatura', -byType.cardRefund],
      ['Gasto líquido', net]
    ]);
    detail('cash-detail', [
      ['Entradas comuns', byType.income], ['Reembolsos recebidos', byType.reimbursement],
      ['Empréstimos e transferências recebidas', byType.neutralIn], ['Despesas à vista', -byType.expense],
      ['Devoluções e transferências enviadas', -byType.neutralOut], ['Faturas pagas', -byType.cardPayment],
      ['Saldo do período', balance]
    ]);
    const breakdown = get('spending-breakdown');
    breakdown.hidden = !total;
    const colors = ['#50c5a2', '#eab361', '#939fea', '#e9897b', '#5faad0', '#a3c868', '#c088bb', '#69b7b8', '#a4b2bd'];
    let runningTotal = 0;
    const segments = [];
    const categoryRows = ranked.map(([name, cents], index) => {
      const color = colors[index % colors.length];
      if (cents) {
        const start = 100 * runningTotal / total;
        runningTotal += cents;
        segments.push(color + ' ' + start + '% ' + (100 * runningTotal / total) + '%');
      }
      return categoryRow(name, cents, total, color, refunds.get(name));
    });
    breakdown.style.background = total ? 'conic-gradient(' + segments.join(', ') + ')' : '';
    get('category-list').replaceChildren(...categoryRows);
    get('categories-empty').hidden = ranked.length > 0;
    get('recent-list').replaceChildren(...records.slice(0, 5)
      .map((expense) => expenseRow(expense, false, dashboardOwner.value === 'all')));
    get('recent-empty').hidden = records.length > 0;
  }

  function renderRecords() {
    const query = normalizedWords(recordsSearch.value);
    const rows = recordsForPeriod(recordsOwner.value, recordsPeriod.value)
      .filter(row => recordsMovement.value === 'all' || movementOf(row) === recordsMovement.value)
      .filter(row => !query || normalizedWords([row.description, row.category, row.bank, movementLabel(row)].join(' ')).includes(query));
    const { inflow, outflow, net, balance } = summarize(rows);
    const count = rows.length.toLocaleString('pt-BR') + (rows.length === 1 ? ' lançamento' : ' lançamentos');
    get('records-summary').replaceChildren(...[count, 'Gasto líquido ' + currency(net), 'Entradas ' + currency(inflow),
      'Saídas ' + currency(outflow), 'Saldo ' + currency(balance)].map(value => element('span', '', value)));

    const related = new Map(expenses.map(row => [row.id, row]));
    const applied = new Map();
    for (const item of expenses) {
      if (item.relatedId) applied.set(item.relatedId, (applied.get(item.relatedId) || 0) + item.cents);
    }
    const fragment = document.createDocumentFragment();
    for (const expense of rows) {
      const row = element('tr');
      const dateCell = element('td');
      const time = element('time', '', dateLabel.format(asUTC(expense.date)));
      time.dateTime = expense.date;
      dateCell.append(time);
      const description = element('td', 'records-description');
      description.append(element('strong', '', expense.description), element('small', '', movementLabel(expense)));
      const target = related.get(expense.relatedId);
      if (target) description.append(element('small', 'linked', 'Vinculado a ' + target.description));
      if (applied.has(expense.id)) {
        const note = movementOf(expense) === 'neutralOut' ? 'Empréstimo devolvido'
          : 'Sua parte ' + currency(expense.cents - applied.get(expense.id));
        description.append(element('small', 'linked', note));
      }
      const action = element('td', 'records-action');
      const buttons = element('div', 'record-actions');
      if (cashDirection(expense) > 0) {
        buttons.append(target
          ? recordAction('Desvincular', expense.description, () => unlinkReceipt(expense, target))
          : recordAction('Vincular', expense.description, () => openLink(expense)));
      }
      buttons.append(recordAction('Editar', expense.description, () => {
        showView(expense.owner);
        editExpense(expense);
      }), recordAction('Excluir', expense.description, () => deleteExpense(expense), 'delete-expense'));
      action.append(buttons);
      row.append(description, amountCell('td', expense), dateCell,
        element('td', '', people[expense.owner]), element('td', '', expenseCents(expense) ? expense.category : '—'),
        element('td', '', expense.bank || '—'), action);
      fragment.append(row);
    }
    get('records-body').replaceChildren(fragment);
    get('records-table').hidden = rows.length === 0;
    const empty = get('records-empty');
    empty.hidden = rows.length > 0;
    empty.textContent = expenses.length ? 'Nenhum lançamento corresponde aos filtros.' : 'Nenhum lançamento cadastrado.';
  }

  let linking = null;
  function withoutLink(row) {
    const { relatedId, linkBefore, ...single } = row;
    return single;
  }

  async function unlinkReceipt(receipt, target) {
    if (!window.confirm('Desvincular “' + receipt.description + '” de “' + target.description +
        '”? Os tipos anteriores serão restaurados e os dois lançamentos continuam na base.')) return;
    const session = remoteSession;
    try {
      const issue = await withExpenseWrite(({ records }) => {
        if ([receipt, target].some(item => JSON.stringify(records.find(row => row.id === item.id)) !== JSON.stringify(item))) {
          return { value: 'Esses lançamentos mudaram. Confira a versão atualizada antes de desvincular.' };
        }
        const before = receipt.linkBefore;
        return { records: records.map(row => {
          if (row.id === receipt.id) return { ...withoutLink(row), movement: before.movement, category: before.category };
          if (row.id === target.id && receipt.movement === 'neutralIn') return { ...row, movement: before.targetMovement };
          return row;
        }) };
      });
      if (session?.signal.aborted) return;
      syncFilters(period.value, categoryFilter.value);
      render();
      showSyncStatus(issue || 'Vínculo desfeito. Os dois lançamentos foram mantidos.');
    } catch (error) {
      if (!session?.signal.aborted) showSyncStatus(error.message);
    }
  }

  function openLink(receipt) {
    linking = { receipt, records: expenses };
    get('link-receipt').textContent = people[receipt.owner] + ' · ' + formatExpense(receipt);
    linkMode.value = movementOf(receipt) === 'neutralIn' ? 'neutralIn' : 'reimbursement';
    populateLinkTargets();
    linkDialog.showModal();
  }

  function populateLinkTargets() {
    const { records, receipt } = linking;
    const borrowed = linkMode.value === 'neutralIn';
    const distance = row => Math.abs(asUTC(row.date) - asUTC(receipt.date));
    const options = eligibleTargets(records, receipt, linkMode.value).sort((a, b) => distance(a) - distance(b));
    get('target-label').textContent = borrowed ? 'Devolução do mesmo valor' : 'Despesa original';
    linkTarget.replaceChildren(new Option('Escolha o lançamento', ''), ...options.map(row =>
      new Option([dateLabel.format(asUTC(row.date)), currency(row.cents), row.description, row.bank].filter(Boolean).join(' · '), row.id)));
    linkTarget.disabled = !options.length;
    previewLink();
  }

  function previewLink() {
    const { records, receipt } = linking;
    const target = records.find(row => row.id === linkTarget.value);
    const borrowed = linkMode.value === 'neutralIn';
    linkSave.disabled = !target;
    if (!target) {
      linkPreview.textContent = linkTarget.disabled
        ? (borrowed ? 'Nenhuma saída do mesmo valor a partir dessa data.' : 'Nenhuma despesa com valor suficiente para este reembolso.') +
          ' Importe ou registre a outra movimentação primeiro.'
        : 'A lista inclui todos os meses de ' + people[receipt.owner] + ', com as datas mais próximas primeiro.';
      return;
    }
    const previous = records.reduce((sum, row) => sum + (row.relatedId === target.id ? row.cents : 0), 0);
    linkPreview.textContent = borrowed
      ? 'As duas movimentações ficam no fluxo da conta. O gasto desse empréstimo será ' + currency(0) + '.'
      : 'Sua parte será ' + currency(target.cents - previous - receipt.cents) +
        '. O reembolso reduz o gasto em ' + formatMonth(receipt.date.slice(0, 7)) + '.';
  }

  linkMode.addEventListener('change', populateLinkTargets);
  linkTarget.addEventListener('change', previewLink);
  get('link-cancel').addEventListener('click', () => linkDialog.close());
  linkDialog.addEventListener('close', () => { linking = null; });
  linkDialog.addEventListener('cancel', event => { if (linkMode.disabled) event.preventDefault(); });

  get('link-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!linking || linkSave.disabled) return;
    const { receipt, records } = linking;
    const target = records.find(row => row.id === linkTarget.value);
    const mode = linkMode.value;
    const session = remoteSession;
    const peers = list => list.filter(row => row.relatedId === target.id);
    linkSave.disabled = linkMode.disabled = linkTarget.disabled = get('link-cancel').disabled = true;
    try {
      const issue = await withExpenseWrite(({ records: latest }) => {
        if ([receipt, target].some(item => JSON.stringify(latest.find(row => row.id === item.id)) !== JSON.stringify(item)) ||
            JSON.stringify(peers(latest)) !== JSON.stringify(peers(records)) ||
            !eligibleTargets(latest, receipt, mode).some(row => row.id === target.id)) {
          return { value: 'Esses lançamentos mudaram. Abra o vínculo novamente para conferir.' };
        }
        return { records: latest.map(row => {
          if (row.id === receipt.id) return { ...row, movement: mode, relatedId: target.id,
            linkBefore: { movement: movementOf(row), category: row.category, targetMovement: movementOf(target) },
            category: mode === 'reimbursement' ? target.category : 'Outros' };
          if (row.id === target.id && mode === 'neutralIn') return { ...row, movement: 'neutralOut' };
          return row;
        }) };
      });
      if (session?.signal.aborted) return;
      linkDialog.close();
      syncFilters(period.value, categoryFilter.value);
      render();
      showSyncStatus(issue || 'Vínculo salvo. Os totais foram atualizados.');
    } catch (error) {
      if (!session?.signal.aborted) linkPreview.textContent = error.message;
    } finally {
      linkSave.disabled = linkMode.disabled = linkTarget.disabled = get('link-cancel').disabled = false;
    }
  });

  function render() {
    renderDashboard();
    renderExpenses();
    if (!views.records.panel.hidden) renderRecords();
  }

  function setStatus(message, isError = false) {
    if (isError && !views.records.panel.hidden) showSyncStatus(message);
    expenseStatus.dataset.error = String(isError);
    expenseStatus.textContent = message;
  }

  function resetForm() {
    editingExpense = null;
    draftId = null;
    expenseForm.reset();
    expenseOwner.value = activeOwner;
    expenseOwnerField.hidden = true;
    date.value = localDate();
    category.value = '';
    syncCustomField();
    formTitle.textContent = 'Novo lançamento';
    saveButton.textContent = 'Salvar lançamento';
    cancelButton.hidden = true;
    setStatus('');
  }

  function editExpense(expense) {
    editingExpense = expense;
    movement.value = movementOf(expense);
    expenseOwner.value = expense.owner;
    expenseOwnerField.hidden = false;
    description.value = expense.description;
    amount.value = (expense.cents / 100).toFixed(2).replace('.', ',');
    date.value = expense.date;
    category.value = categoryValue(expense.category);
    bank.value = expense.bank || '';
    customCategory.value = '';
    syncCustomField();
    formTitle.textContent = 'Editar lançamento';
    saveButton.textContent = 'Salvar alterações';
    cancelButton.hidden = false;
    setStatus('');
    description.focus();
  }

  function refreshLocal() {
    try {
      expenses = readLocalExpenses();
      storageError.hidden = true;
    } catch {
      storageError.textContent = 'Não foi possível carregar as despesas armazenadas neste navegador.';
      storageError.hidden = false;
    }
    syncFilters(period.value, categoryFilter.value);
    render();
  }

  function refreshRemote() {
    const session = remoteSession;
    if (!session) return Promise.resolve(false);
    if (session.refresh) return session.refresh;
    const load = session.localExpenses.length ? mergeLocalExpenses(session.localExpenses).then(() => {
      session.localExpenses = [];
    }) : withRemoteTask(async () => {
      const snapshot = await expenseSync.read(session.signal);
      session.signal.throwIfAborted();
      setRemoteExpenses(parseExpenses(snapshot.records));
    });
    session.refresh = load.then(() => {
      session.signal.throwIfAborted();
      syncFilters(period.value, categoryFilter.value);
      render();
      return true;
    }).catch((error) => {
      if (!session.signal.aborted) {
        storageError.textContent = error.message;
        storageError.hidden = false;
      }
      return false;
    }).finally(() => { session.refresh = null; });
    return session.refresh;
  }

  function linksFor(row, records) {
    if (!row) return [];
    return records.filter(item => item.relatedId === row.id || item.id === row.relatedId);
  }

  async function writeChanges(id, update, original) {
    const session = remoteSession;
    const links = linksFor(original, expenses);
    const unlink = original && (!update || update.cents !== original.cents || update.owner !== original.owner ||
      update.date !== original.date || update.movement !== movementOf(original));
    if (links.length && unlink && update && !window.confirm('A alteração desfaz o vínculo. Os outros lançamentos mantêm seus tipos e valores. Continuar?')) return false;
    try {
      const issue = await withExpenseWrite(({ records: latest }) => {
        const existing = latest.find((expense) => expense.id === id);
        if (original && !existing) return { value: 'Este lançamento não está mais disponível.' };
        if (original && (JSON.stringify(original) !== JSON.stringify(existing) ||
            JSON.stringify(links) !== JSON.stringify(linksFor(existing, latest)))) {
          return { value: 'Este lançamento mudou em outro aparelho. Abra-o novamente antes de fazer a alteração.' };
        }
        const next = latest.filter((expense) => expense.id !== id).map(row => {
          if (row.relatedId !== id) return row;
          if (unlink) return withoutLink(row);
          return row.movement === 'reimbursement' ? { ...row, category: update.category } : row;
        });
        const changesIdentity = update && (!existing || update.description !== existing.description ||
          update.cents !== existing.cents || update.date !== existing.date || update.owner !== existing.owner ||
          isCredit(update) !== isCredit(existing) || bankKey(update.bank) !== bankKey(existing.bank));
        if (changesIdentity && findDuplicate(update, next.filter((expense) => expense.owner === update.owner),
          existing?.statementSource?.reference).confirmed) {
          return { value: 'Esse lançamento já está registrado para ' + people[update.owner] + '.' };
        }
        if (update) {
          const saved = { ...existing, ...update, createdAt: existing?.createdAt ?? Date.now() };
          next.push(unlink ? withoutLink(saved) : saved);
        }
        return { records: next };
      });
      if (session?.signal.aborted) return false;
      if (!issue) return true;
      if (editingExpense?.id === id) resetForm();
      syncFilters(period.value, categoryFilter.value);
      render();
      setStatus(issue, true);
      return false;
    } catch (error) {
      if (!session?.signal.aborted) {
        setStatus(expenseSync.enabled ? error.message : 'Não foi possível salvar a alteração neste navegador.', true);
      }
      return false;
    }
  }

  async function deleteExpense(expense) {
    const warning = linksFor(expense, expenses).length
      ? '\n\nO vínculo será desfeito. Os outros lançamentos mantêm seus tipos e valores.' : '';
    if (!window.confirm('Excluir este lançamento de ' + people[expense.owner] + '?\n' + formatExpense(expense) + warning)) return;
    if (!await writeChanges(expense.id, null, expense)) return;
    if (editingExpense?.id === expense.id) resetForm();
    syncFilters(period.value, categoryFilter.value);
    render();
    if (!views.records.panel.hidden) showSyncStatus('Lançamento excluído. Totais atualizados.');
    else if (activeOwner === expense.owner && !views.expenses.panel.hidden) {
      setStatus('Lançamento excluído.');
      get('expense-list-title').focus();
    }
  }

  expenseForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saveButton.disabled) return;
    const label = description.value.trim();
    const cents = toCents(amount.value);
    const sourceOwner = activeOwner;
    const owner = editingExpense ? expenseOwner.value : sourceOwner;

    if (!label) {
      setStatus('Informe uma descrição para o lançamento.', true);
      description.focus();
      return;
    }
    if (types[movement.value].cost > 0 && isCardBillSummary(label)) {
      setStatus('Para registrar a saída da conta sem duplicar as compras, escolha “Pagamento de fatura”.', true);
      movement.focus();
      return;
    }
    if (!cents) {
      setStatus('Informe um valor entre R$ 0,01 e R$ 9.999.999,99, com até duas casas decimais.', true);
      amount.focus();
      return;
    }
    if (!validDate(date.value)) {
      setStatus('Informe uma data válida.', true);
      date.focus();
      return;
    }

    let name = types[movement.value].cost && category.value.slice('category:'.length) || 'Outros';
    if (types[movement.value].cost && category.value === newCategoryValue) {
      const customName = customCategory.value.trim();
      if (!customName) {
        setStatus('Informe o nome da nova categoria.', true);
        customCategory.focus();
        return;
      }
      name = categoryNames(owner).find((item) => item.localeCompare(customName, 'pt-BR', { sensitivity: 'base' }) === 0)
        || customName;
    }

    const id = editingExpense?.id || (draftId ??= expenseId());
    const updated = { id, description: label, category: name, bank: bankName(bank.value),
      date: date.value, cents, owner, movement: movement.value, ownerConfirmed: true };
    const moved = owner !== sourceOwner;
    const message = moved ? 'Lançamento movido para ' + people[owner] + '.'
      : editingExpense ? 'Lançamento atualizado.' : 'Lançamento registrado.';
    saveButton.disabled = true;
    const saved = await writeChanges(id, updated, editingExpense);
    saveButton.disabled = false;
    if (!saved) return;
    if (activeOwner !== sourceOwner) {
      syncFilters(period.value, categoryFilter.value);
      render();
      return;
    }

    const visibleMonth = period.value === 'all' ? 'all' : updated.date.slice(0, 7);
    const visibleCategory = categoryFilter.value === name ? name : '';
    if (moved && !views.expenses.panel.hidden) showView(owner);
    else resetForm();
    syncFilters(visibleMonth, visibleCategory);
    setStatus(message);
    render();
    description.focus();
  });

  for (const button of navButtons) {
    button.addEventListener('click', () => showView(button.dataset.view, true));
  }
  newExpense.addEventListener('click', () => {
    showView(dashboardOwner.value === 'all' ? activeOwner : dashboardOwner.value);
    resetForm();
    description.focus();
  });
  get('view-period-records').addEventListener('click', () => {
    recordsOwner.value = dashboardOwner.value;
    recordsPeriod.value = period.value;
    recordsSearch.value = '';
    recordsMovement.value = 'all';
    showView('records', true);
  });
  period.addEventListener('change', render);
  dashboardOwner.addEventListener('change', renderDashboard);
  recordsSearch.addEventListener('input', renderRecords);
  recordsOwner.addEventListener('change', renderRecords);
  recordsPeriod.addEventListener('change', renderRecords);
  recordsMovement.addEventListener('change', renderRecords);
  movement.addEventListener('change', syncCustomField);
  categoryFilter.addEventListener('change', renderExpenses);
  category.addEventListener('change', syncCustomField);
  cancelButton.addEventListener('click', () => {
    resetForm();
    description.focus();
  });
  window.addEventListener('storage', (event) => {
    if (account.hidden || (event.key !== storageKey && event.key !== null)) return;
    if (!expenseSync.enabled) {
      refreshLocal();
      exportButton.hidden = !expenses.length;
    }
  });

  function availableLocalExpenses() {
    try {
      return readLocalExpenses();
    } catch {
      // A base compartilhada pode ser usada mesmo com dados locais ilegíveis.
      return [];
    }
  }

  function showSyncStatus(message) {
    syncStatus.textContent = message;
    syncStatus.hidden = !message;
  }

  function mergeLocalExpenses(source) {
    return withExpenseWrite(({ records, importedLocalIds }) => {
      const existing = new Set(records.map((expense) => expense.id));
      const imported = new Set(importedLocalIds);
      const added = [];
      for (const expense of source) {
        if (imported.has(expense.id)) continue;
        imported.add(expense.id);
        if (!existing.has(expense.id)) added.push(expense);
      }
      if (imported.size === importedLocalIds.length) return { value: 0 };
      return { records: [...records, ...added], importedLocalIds: [...imported], value: added.length };
    });
  }

  async function importBackup(load) {
    const session = remoteSession;
    importButton.disabled = true;
    showSyncStatus('Importando lançamentos…');
    try {
      const source = await load();
      session.signal.throwIfAborted();
      const count = await mergeLocalExpenses(source);
      syncFilters(period.value, categoryFilter.value);
      render();
      showSyncStatus(count === 0 ? 'Nenhum lançamento novo para importar.' :
        count === 1 ? '1 lançamento importado.' : count + ' lançamentos importados.');
    } catch (error) {
      if (!session.signal.aborted) showSyncStatus(error.message);
    } finally {
      importButton.disabled = false;
    }
  }

  syncButton.addEventListener('click', async () => {
    const session = remoteSession;
    syncButton.disabled = true;
    showSyncStatus('Atualizando a base…');
    const loaded = await refreshRemote();
    syncButton.disabled = false;
    if (session === remoteSession) showSyncStatus(loaded ? 'Base atualizada.' : '');
  });

  importButton.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', () => {
    const file = importFile.files[0];
    importFile.value = '';
    if (!file) return;
    importBackup(async () => {
      try {
        if (file.size > 5_000_000) throw new Error();
        const backup = JSON.parse(await file.text());
        if (backup.schema !== 1) throw new Error();
        return parseExpenses(backup.records);
      } catch {
        throw new Error('Escolha um arquivo de cópia dos dados locais baixado no site Despesas.');
      }
    });
  });

  exportButton.addEventListener('click', () => {
    try {
      const backup = JSON.stringify({ schema: 1, records: readLocalExpenses() });
      const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'despesas-backup.json';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      showSyncStatus('Não foi possível baixar os dados deste navegador.');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && remoteSession) refreshRemote();
  });

  function normalizedWords(text) {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function bankName(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
  }

  function bankKey(value) {
    return normalizedWords(value || '').replace(/\b(?:banco|unibanco|s a)\b/g, '').replaceAll(' ', '');
  }

  function expenseMatch(candidate, known, reference) {
    const original = known.statementSource;
    const sameReference = reference && reference === original?.reference;
    const differentReferences = reference && original?.reference && !sameReference;
    const sameOwner = candidate.owner === known.owner;
    let possible = false;
    for (const row of [known, original]) {
      if (!row) continue;
      if (isCredit(candidate) !== isCredit(row)) continue;
      // A quitação em conta e uma compra do cartão podem ter o mesmo valor e data.
      if ((movementOf(candidate) === 'cardPayment') !== (movementOf(row) === 'cardPayment') &&
          !sameReference && !isCardBillSummary(row.description)) continue;
      const sameAmount = row.cents === candidate.cents;
      if (!sameAmount && !sameReference && row.date !== candidate.date) continue;
      const daysApart = Math.abs(asUTC(row.date) - asUTC(candidate.date)) / 86400000;
      const candidateBank = bankKey(candidate.bank);
      const knownBank = bankKey(row.bank ?? known.bank);
      const differentBanks = candidateBank && knownBank && candidateBank !== knownBank;
      if (sameReference) {
        if (sameAmount && !differentBanks && sameOwner && daysApart <= 3) return 'confirmed';
        // Uma referência repetida com valor, data ou titular divergente exige conferência.
        possible = true;
      }
      if (daysApart > 3) continue;
      const exact = normalizedWords(row.description) === normalizedWords(candidate.description);
      if (!sameAmount) {
        if (exact && sameOwner && daysApart === 0 && !differentBanks && !differentReferences &&
            !isUnidentifiedPix(candidate.description)) possible = true;
        continue;
      }
      if (sameOwner && !differentBanks && !differentReferences && daysApart === 0 && exact) {
        return 'confirmed';
      }
      const name = comparableDescription(candidate.description);
      const knownName = comparableDescription(row.description);
      const [shorter, longer] = name.length <= knownName.length ? [name, knownName] : [knownName, name];
      const similar = exact || name.replaceAll(' ', '') === knownName.replaceAll(' ', '') ||
        (shorter.length >= 5 && (' ' + longer + ' ').includes(' ' + shorter + ' '));
      if (similar && (sameOwner || daysApart === 0)) possible = true;
      if (sameOwner && !differentBanks && !differentReferences && daysApart === 0) possible = true;
    }
    if (possible) return 'possible';
  }

  function findDuplicate(candidate, records, reference, reviewed = []) {
    const matches = [];
    for (const known of records) {
      const match = expenseMatch(candidate, known, reference);
      if (match === 'confirmed') return { confirmed: known, matches: [] };
      if (match === 'possible' && !reviewed.some((item) => item.id === known.id &&
          item.date === known.date && item.description === known.description && item.cents === known.cents &&
          item.owner === known.owner && item.bank === known.bank && movementOf(item) === movementOf(known))) matches.push(known);
    }
    return { matches };
  }

  function comparableDescription(text) {
    const normalized = normalizedWords(text);
    // Bancos e leitores podem incluir o tipo de pagamento no nome da compra.
    return normalized.replace(/\b(?:pix|debito|compra|pagamento|cartao|efetuado|realizado|transferencia|enviado|pgto|pagto|cred|credito)\b/g, ' ')
      .replace(/\s+/g, ' ').trim().replace(/^(?:(?:p|para|de|via|em|no|na|ao) )+/, '') || normalized;
  }

  function isUnidentifiedPix(description) {
    const words = normalizedWords(description);
    return /^(?:(?:transferencia|pagamento|debito|saida) (?:por |via )?)?pix(?: (?:enviado|efetuado|realizado|saida|debito))?$/.test(words) ||
      (/\bpix\b/.test(words) && /\b(?:sem (?:destino|destinatario|favorecido|identificacao|finalidade)|(?:destino|destinatario|favorecido|finalidade) nao identificad[oa])\b/.test(words));
  }

  function isNonExpensePix(words) {
    return /\bpix\b/.test(words) && /\b(?:recebid[oa]|recebimento|estorno|estornad[oa]|devolucao|devolvid[oa]|agendad[oa]|pendente|cancelad[oa]|contas? proprias?|(?:mesma|propria) titularidade|minhas contas)\b/.test(words);
  }

  function recoverPixDebit(note, documentType) {
    if (note.kind !== 'review' || documentType === 'fatura' || !validDate(note.date) ||
        !Number.isSafeInteger(note.cents) || !note.cents || Math.abs(note.cents) > maxCents) return null;
    const words = normalizedWords(note.description);
    const reason = normalizedWords(note.reason);
    if (!/\bpix\b/.test(words) || isNonExpensePix(words) || isCardBillSummary(note.description, documentType) ||
        isNonExpensePix('pix ' + reason) || /\b(?:fatura|entrada|moeda incerta)\b/.test(reason)) return null;
    const debit = note.cents < 0 || /\b(?:enviad[oa]|saida|debito|debitad[oa]|pagamento)\b/.test(words);
    return debit ? { ...note, cents: Math.abs(note.cents), category: 'Outros' } : null;
  }

  function isCardBillSummary(description, documentType) {
    const words = normalizedWords(description);
    const payment = /\b(?:pagamento|pagto|pagt|pgto|pgt|pag|pagar|liquidacao|quitacao|debito|deb aut(?:o)?)\b/;
    const issuer = /^(?:banco|itau|nubank|nu pagamentos|bradesco|santander|inter|c6|btg|picpay|credicard|visa|mastercard|amex|ourocard|bb|caixa cartoes)\b/;
    const [beforeBill, afterBill] = words.split(/\b(?:fatura|fat)\b/, 2).map((part) => part.trim());
    if (afterBill !== undefined) {
      const billDetail = afterBill.replace(/^(?:(?:parcial|minima|via pix|por pix|por boleto) )*(?:d[aeo] )?/, '');
      const cardDetail = /^(?:cartao|cartoes|cart|credito|cc)\b/.test(billDetail) || issuer.test(billDetail);
      const genericDetail = /^(?:(?:do mes|mensal|atual|anterior|vencida|paga|quitada|liquidada|via pix|por pix|por boleto|em debito automatico|parcial|minima) *)*(?:\d[\d ]*)?$/;
      const paid = payment.test(beforeBill) || /\b(?:pix|boleto)\b/.test(beforeBill) ||
        /^(?:paga|quitada|liquidada)\b/.test(afterBill);
      const summary = /^(?:total|valor|saldo)(?: (?:da|de))?$/.test(beforeBill);
      if ((paid || summary) && (cardDetail || genericDetail.test(afterBill))) return true;
      if (!beforeBill && (cardDetail || genericDetail.test(afterBill))) return true;
    }

    // Uma despesa paga com cartão é diferente de um pagamento feito ao emissor do cartão.
    const cardPayment = /^(?:(?:pix|boleto) (?:enviado )?(?:para )?)?(?:pagamento|pagto|pgto|pagt|pgt|pag|pagar|quitacao|liquidacao|debito automatico|deb aut(?:o)?)(?: (?:parcial|minimo|automatico))? (?:d[eo] )?(?:cartao|cart|cc)(?: (?:de )?credito)?\b\s*/;
    if (cardPayment.test(words)) {
      const detail = words.replace(cardPayment, '');
      if (/^(?:(?:final )?\d[\d ]*)?$/.test(detail) || issuer.test(detail)) return true;
    }
    if (/\bpara pagar (?:o |meu )?cartao (?:de )?credito\b/.test(words)) return true;
    if (/^pagamento recebido(?: obrigad[oa])?$/.test(words)) return true;
    if (documentType !== 'fatura' && documentType !== 'misto') return false;
    return /^(?:pagamento|pagto|pgto|pag)(?: (?:recebido|efetuado|realizado|confirmado|registrado|processado|automatico|on line|online|em dinheiro|via pix|por pix|pix|obrigad[oa]))*(?: \d[\d ]*)?$/.test(words) ||
      /^(?:credito (?:de |do )?pagamento|debito automatico|saldo anterior|total (?:geral|a pagar)|valor a pagar|pagamento minimo)$/.test(words);
  }

  function statementAmount(value) {
    if (typeof value !== 'string') return {};
    const amount = value.toUpperCase().replace(/\s/g, '').replace('R$', '').replace('−', '-');
    const negative = /^[-(]|[D)-]$/.test(amount);
    const positive = /^\+|[C+]$/.test(amount);
    if (positive && negative) return {};
    const unsigned = amount.replace(/^\((.+)\)$/, '$1').replace(/^[-+]/, '').replace(/[CD+-]$/, '');
    if (!/^(?:\d+(?:[.,]\d{2})?|\d{1,3}(?:\.\d{3})+,\d{2})$/.test(unsigned)) return {};
    return { cents: toCents(unsigned), sign: positive ? 1 : negative ? -1 : 0 };
  }

  function classifyStatement(row, description, documentType, sign) {
    const words = normalizedWords(description);
    const invoice = documentType === 'fatura';
    const explicit = row?.movement;
    if (explicit !== undefined && (typeof explicit !== 'string' || !Object.hasOwn(types, explicit))) {
      return { issue: 'tipo de lançamento desconhecido' };
    }
    if (/\b(?:agendad[oa]|agendamento|pendente|cancelad[oa]|em processamento)\b/.test(words)) {
      return { reason: 'Movimentação ainda não concluída ou cancelada.' };
    }
    if (/^(?:saldo|subtotal|total|limite|valor a pagar|valor da fatura)\b/.test(words)) {
      return { reason: 'Saldo, limite ou total do documento.' };
    }
    const received = /\b(?:pix|transferencia|ted|doc|deposito|salario) (?:recebid[oa]|de entrada)|^(?:recebimento|credito via pix|entrada pix|salario)\b/.test(words);
    const sent = /\b(?:pix|transferencia|ted|doc) (?:enviad[oa]|de saida)|^(?:debito via pix|saida pix)\b/.test(words);
    const refund = /^(?:estorno|reembolso|devolucao recebida|pix estornado|pix devolvido recebido)\b/.test(words);
    const own = /\b(?:mesma titularidade|entre minhas contas|contas? proprias?|resgate de investimento)\b/.test(words);
    const bill = isCardBillSummary(description, documentType);
    let movement = explicit;
    if (bill) {
      if (invoice || /\b(?:pagamento recebido|credito de pagamento|pagamento registrado)\b/.test(words) ||
          (/^(?:fat|fatura)\b/.test(words) && explicit !== 'cardPayment' && sign !== -1) ||
          (!explicit && !/\b(?:pagamento|pagto|pgto|pagt|pgt|pag|debito|deb aut|pix|boleto|liquidacao|quitacao|paga|quitada)\b/.test(words))) {
        return { reason: 'Resumo ou confirmação de pagamento na fatura.' };
      }
      if (!received && !refund) movement = 'cardPayment';
    }
    if (invoice && ['cardPayment', 'income', 'neutralIn', 'neutralOut'].includes(movement)) {
      return { reason: 'Na fatura entram apenas compras, encargos e estornos individuais.' };
    }
    if (invoice) {
      movement = refund || movement === 'reimbursement' || movement === 'cardRefund' ? 'cardRefund' : 'cardPurchase';
    } else if (own && (!movement || ['income', 'expense'].includes(movement))) {
      if (!received && !sent && !sign && !movement && !words.startsWith('resgate')) return { issue: 'sentido da transferência incerto' };
      movement = received || sign > 0 || movement === 'income' || words.startsWith('resgate') ? 'neutralIn' : 'neutralOut';
    } else if (refund && !sent && (!movement || movement === 'income' || movement === 'expense')) {
      movement = 'reimbursement';
    } else if (!movement) {
      movement = received || sign > 0 ? 'income' : 'expense';
    }
    const credit = isCredit({ movement });
    if ((sign && (sign > 0) !== credit) || (received && !credit) || (sent && credit)) {
      return { issue: 'sentido do valor incompatível com a descrição ou o tipo' };
    }
    return { movement };
  }

  function recoverLegacyNote(note, documentType) {
    if (!validDate(note.date) || !Number.isSafeInteger(note.cents) || !note.cents || Math.abs(note.cents) > maxCents) return null;
    const words = normalizedWords(note.description);
    const reason = normalizedWords(note.reason);
    if (/\b(?:incert[oa]|incomplet[oa]|ilegivel|duvida|agendad[oa]|pendente|cancelad[oa]|duplicad[oa]|estrangeira|dolar|usd|moeda|nao confirmad[oa])\b/.test(reason)) return null;
    if (documentType === 'extrato' && note.kind === 'ignored' &&
        (/\b(?:pix recebido|transferencia recebida|deposito recebido|salario recebido)\b/.test(words) ||
         (isCardBillSummary(note.description, documentType) && /\b(?:pagamento|pgto|debito|pix|pagto)\b/.test(words)))) {
      return { ...note, cents: Math.abs(note.cents), category: 'Outros' };
    }
    return recoverPixDebit(note, documentType);
  }

  async function importStatement(rows, {
    owner = activeOwner, signal, documentType, bank: documentBank, notes = [], documentId, review
  } = {}) {
    if (!Array.isArray(rows) || rows.length > 60) throw new Error('A leitura devolveu uma lista inválida.');
    if (!Object.hasOwn(people, owner)) throw new Error('Pessoa inválida para a importação.');
    const candidates = [...rows];
    const legacyReply = !rows.some(row => row?.movement !== undefined);
    const ignoredNotes = [];
    for (const note of notes) {
      const recovered = legacyReply || note.kind === 'review' ? recoverLegacyNote(note, documentType) : null;
      if (recovered) candidates.push(recovered);
      else ignoredNotes.push(note);
    }
    const result = await withExpenseWrite(({ records: latest }) => {
      const personal = latest.filter((expense) => expense.owner === owner);
      const categories = [...defaultCategories, ...personal.map((expense) => expense.category)];
      const known = [...latest];
      const previousRows = documentId ? latest.filter(row => row.statementSource?.documentId === documentId) : [];
      const added = [];
      const duplicates = [];
      const invalid = [];
      const excluded = [...ignoredNotes];
      for (const [index, row] of candidates.entries()) {
        const rawDescription = typeof row?.description === 'string' ? row.description.trim() : '';
        const label = rawDescription.slice(0, 100);
        const bank = bankName(row?.bank) || bankName(documentBank);
        const line = { description: label || 'Linha ' + (index + 1), date: row?.date, cents: row?.cents, bank };
        const amount = statementAmount(row?.amountText);
        const { reason, movement, issue } = classifyStatement(row, rawDescription, documentType, amount.sign);
        if (reason) {
          excluded.push({ ...line, reason });
          continue;
        }
        const issues = [];
        if (issue) issues.push(issue);
        if (!label) issues.push('descrição ausente');
        if (!validDate(line.date)) issues.push('data ausente ou inválida');
        if (!Number.isSafeInteger(line.cents) || line.cents < 1 || line.cents > maxCents) issues.push('valor inválido em reais');
        if (row?.amountText !== undefined && amount.cents !== line.cents) {
          const text = typeof row.amountText === 'string' ? row.amountText.trim().slice(0, 40) : '';
          issues.push(text ? 'valor transcrito “' + text + '” incompatível com o valor em centavos' : 'valor transcrito ausente');
        }
        if (issues.length) {
          invalid.push({ ...line, reason: 'Dados insuficientes para salvar (' + issues.join(', ') + ').' });
          continue;
        }
        const category = !types[movement].cost || isUnidentifiedPix(rawDescription) ? 'Outros' : categories.find((name) => name === row.category) || 'Outros';
        const candidate = { ...line, category, owner, movement };
        const reference = typeof row.reference === 'string'
          ? normalizedWords(row.reference.slice(0, 100)).replaceAll(' ', '') : '';
        const { confirmed, matches } = findDuplicate(candidate, known, reference, review?.matches);
        if (confirmed) {
          excluded.push({ ...candidate, repeated: true, reason: 'Lançamento já registrado neste lote ou na base.' });
          continue;
        }
        // Extratos antigos só continham despesas. Permitir recuperar entradas
        // e quitações ausentes, sem liberar uma segunda leitura dos débitos.
        const repeatedFile = previousRows.some(row => {
          const source = row.statementSource;
          return row.owner !== owner || (isCredit(source) === isCredit(candidate) &&
            (movementOf(source) === 'cardPayment') === (movement === 'cardPayment'));
        });
        if (matches.length || (repeatedFile && !review)) {
          duplicates.push({ row: { ...candidate, reference }, matches, repeatedFile, documentId });
          continue;
        }
        const { date, cents, description } = candidate;
        const expense = { ...candidate, ownerConfirmed: true, id: expenseId(), createdAt: Date.now(),
          statementSource: { date, cents, description, bank, reference, documentId, movement } };
        added.push(expense);
        known.push(expense);
      }
      return { records: added.length ? [...latest, ...added] : undefined,
        value: { added, duplicates, invalid, excluded } };
    }, signal);
    storageError.hidden = true;
    const { added } = result;
    const months = new Set(added.map((expense) => expense.date.slice(0, 7)));
    const visibleMonth = months.size === 1 && period.value !== 'all' ? [...months][0] : 'all';
    const changedCurrentOwner = owner === activeOwner && added.length > 0;
    syncFilters(changedCurrentOwner ? visibleMonth : period.value, changedCurrentOwner ? '' : categoryFilter.value);
    render();
    return result;
  }

  function formatExpense(row) {
    const { description, date, cents, category, bank } = row;
    const details = [description];
    if (row.movement && Object.hasOwn(types, row.movement)) details.push(movementLabel(row));
    if (validDate(date)) details.push(dateLabel.format(asUTC(date)));
    if (Number.isSafeInteger(cents)) details.push(currency(cents));
    if (category && (!row.movement || types[row.movement]?.cost)) details.push(category);
    if (bank) details.push(bank);
    return details.join(' · ');
  }

  return {
    categoryNames,
    summarize,
    formatExpense,
    getExpenseOwner: () => activeOwner,
    importStatement,
    readExpenses,
    formatMonth,
    localDate,
    normalizedWords,
    ownerName: (owner) => people[owner],
    formatMoney: (cents) => money.format(cents / 100),
    open() {
      syncButton.hidden = !expenseSync.enabled;
      importButton.hidden = !expenseSync.enabled;
      if (expenseSync.enabled) get('records-note').textContent = 'Lançamentos sincronizados. Use Vincular em uma entrada para indicar um reembolso ou empréstimo devolvido.';
      activeOwner = defaultOwner;
      dashboardOwner.value = 'all';
      recordsSearch.value = '';
      recordsOwner.value = 'all';
      recordsMovement.value = 'all';
      recordsPeriod.value = 'all';
      showView('dashboard');
      syncFilters(expenseSync.enabled ? 'all' : '', '');
      resetForm();
      if (!expenseSync.enabled) {
        refreshLocal();
        exportButton.hidden = !expenses.length;
        return;
      }
      const controller = new AbortController();
      remoteSession = { controller, signal: controller.signal, queue: Promise.resolve(),
        loaded: false, localExpenses: availableLocalExpenses(),
        timer: setInterval(() => { if (!document.hidden) refreshRemote(); }, 30_000) };
      storageError.textContent = 'Carregando a base compartilhada…';
      storageError.hidden = false;
      refreshRemote();
    },
    close() {
      if (linkDialog.open) linkDialog.close();
      if (!remoteSession) return;
      remoteSession.controller.abort();
      clearInterval(remoteSession.timer);
      remoteSession = null;
      expenses = [];
      storageError.hidden = true;
      showSyncStatus('');
      resetForm();
      syncFilters('', '');
      render();
      renderRecords();
    }
  };
})();
