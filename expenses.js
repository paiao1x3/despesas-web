const expensesApp = (() => {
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
      (record.bank !== undefined && (typeof record.bank !== 'string' || record.bank.length > 60)) ||
      (record.owner !== undefined && !Object.hasOwn(people, record.owner))
    )) {
      throw new Error('Dados de despesas inválidos');
    }
    return records.map((record) => {
      // A primeira versão podia gravar João em lançamentos antigos durante outro salvamento.
      const inheritedOwner = record.owner === 'joao' && record.ownerConfirmed !== true &&
        record.createdAt < firstOwnerDeployment;
      return record.owner === undefined || inheritedOwner ? { ...record, owner: 'camille' } : record;
    });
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
    viewTitle.textContent = isExpenseView ? 'Despesas de ' + people[view] : views[view].title;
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
    const adding = category.value === newCategoryValue;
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

  function expenseRow(expense, canEdit = false, showOwner = false) {
    const row = element('li', 'expense-row');
    const details = element('p', 'expense-details');
    const time = element('time', '', dateLabel.format(asUTC(expense.date)));
    time.dateTime = expense.date;
    details.append(time, element('span', 'expense-category-label', expense.category));
    if (expense.bank) details.append(element('span', '', expense.bank));
    if (showOwner) details.append(element('span', '', people[expense.owner]));
    row.append(
      element('strong', '', expense.description),
      element('span', 'expense-value', money.format(expense.cents / 100)),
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

  function categoryRow(name, cents, total, color) {
    const row = element('li');
    row.style.setProperty('--category-color', color);
    const line = element('div', 'category-line');
    const value = element('span', 'category-value', money.format(cents / 100) + ' ');
    value.append(element('span', 'category-share', percent.format(cents / total)));
    line.append(element('span', 'category-name', name), value);
    const track = element('div', 'category-bar');
    track.setAttribute('aria-hidden', 'true');
    const fill = element('span');
    fill.style.width = (cents / total) * 100 + '%';
    track.append(fill);
    row.append(line, track);
    return row;
  }

  function renderExpenses() {
    const visible = recordsForPeriod(activeOwner)
      .filter((expense) => !categoryFilter.value || expense.category === categoryFilter.value);
    const subtotal = get('expense-subtotal');
    subtotal.hidden = !visible.length;
    const cents = visible.reduce((sum, expense) => sum + expense.cents, 0);
    subtotal.replaceChildren(element('span', '', visible.length === 1 ? '1 lançamento' : visible.length + ' lançamentos'),
      element('strong', '', money.format(cents / 100)));
    get('expense-list').replaceChildren(...visible.map((expense) => expenseRow(expense, true)));
    const empty = get('expenses-empty');
    empty.hidden = visible.length > 0;
    empty.textContent = categoryFilter.value
      ? 'Nenhuma despesa nesta categoria para o período selecionado.'
      : 'Nenhuma despesa neste período.';
  }

  function renderDashboard() {
    const records = recordsForPeriod(dashboardOwner.value);
    const totals = new Map();
    let total = 0;
    for (const expense of records) {
      total += expense.cents;
      totals.set(expense.category, (totals.get(expense.category) || 0) + expense.cents);
    }
    const ranked = [...totals].sort(([firstName, firstCents], [secondName, secondCents]) =>
      secondCents - firstCents || firstName.localeCompare(secondName, 'pt-BR')
    );
    get('total-spending').textContent = money.format(total / 100);
    get('expense-count').textContent = records.length.toLocaleString('pt-BR');
    get('top-category').textContent = ranked[0]?.[0] || '—';
    const share = get('top-share');
    share.hidden = !total;
    share.textContent = total ? percent.format(ranked[0][1] / total) + ' do total' : '';
    const breakdown = get('spending-breakdown');
    breakdown.hidden = !total;
    const colors = ['#50c5a2', '#eab361', '#939fea', '#e9897b', '#5faad0', '#a3c868', '#c088bb', '#69b7b8', '#a4b2bd'];
    let runningTotal = 0;
    const segments = [];
    const categoryRows = ranked.map(([name, cents], index) => {
      const color = colors[index % colors.length];
      const start = 100 * runningTotal / total;
      runningTotal += cents;
      segments.push(color + ' ' + start + '% ' + (100 * runningTotal / total) + '%');
      return categoryRow(name, cents, total, color);
    });
    breakdown.style.background = total ? 'conic-gradient(' + segments.join(', ') + ')' : '';
    get('category-list').replaceChildren(...categoryRows);
    get('categories-empty').hidden = records.length > 0;
    get('recent-list').replaceChildren(...records.slice(0, 5)
      .map((expense) => expenseRow(expense, false, dashboardOwner.value === 'all')));
    get('recent-empty').hidden = records.length > 0;
  }

  function renderRecords() {
    const query = normalizedWords(recordsSearch.value);
    const rows = recordsForPeriod(recordsOwner.value, recordsPeriod.value)
      .filter((expense) => !query || normalizedWords(expense.description).includes(query) ||
        normalizedWords(expense.category).includes(query) || normalizedWords(expense.bank || '').includes(query));
    const total = rows.reduce((sum, expense) => sum + expense.cents, 0);
    const count = rows.length.toLocaleString('pt-BR') + (rows.length === 1 ? ' lançamento' : ' lançamentos');
    get('records-summary').textContent = count + ' · ' + money.format(total / 100);

    const fragment = document.createDocumentFragment();
    for (const expense of rows) {
      const row = element('tr');
      const dateCell = element('td');
      const time = element('time', '', dateLabel.format(asUTC(expense.date)));
      time.dateTime = expense.date;
      dateCell.append(time);
      const action = element('td', 'records-action');
      action.append(recordAction('Editar', expense.description, () => {
        showView(expense.owner);
        editExpense(expense);
      }, 'quiet-button'));
      row.append(element('td', 'records-description', expense.description),
        element('td', 'expense-value', money.format(expense.cents / 100)), dateCell,
        element('td', '', people[expense.owner]), element('td', '', expense.category),
        element('td', '', expense.bank || '—'), action);
      fragment.append(row);
    }
    get('records-body').replaceChildren(fragment);
    get('records-table').hidden = rows.length === 0;
    const empty = get('records-empty');
    empty.hidden = rows.length > 0;
    empty.textContent = expenses.length ? 'Nenhum lançamento corresponde aos filtros.' : 'Nenhuma despesa cadastrada.';
  }

  function render() {
    renderDashboard();
    renderExpenses();
    if (!views.records.panel.hidden) renderRecords();
  }

  function setStatus(message, isError = false) {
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
    formTitle.textContent = 'Registrar despesa';
    saveButton.textContent = 'Salvar despesa';
    cancelButton.hidden = true;
    setStatus('');
  }

  function editExpense(expense) {
    editingExpense = expense;
    expenseOwner.value = expense.owner;
    expenseOwnerField.hidden = false;
    description.value = expense.description;
    amount.value = (expense.cents / 100).toFixed(2).replace('.', ',');
    date.value = expense.date;
    category.value = categoryValue(expense.category);
    bank.value = expense.bank || '';
    customCategory.value = '';
    syncCustomField();
    formTitle.textContent = 'Editar despesa';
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

  async function writeChanges(id, update, original) {
    const session = remoteSession;
    try {
      const issue = await withExpenseWrite(({ records: latest }) => {
        const existing = latest.find((expense) => expense.id === id);
        if (original && !existing) return { value: 'Este lançamento não está mais disponível.' };
        if (expenseSync.enabled && original && JSON.stringify(original) !== JSON.stringify(existing)) {
          return { value: 'Este lançamento mudou em outro aparelho. Abra-o novamente antes de fazer a alteração.' };
        }
        const next = latest.filter((expense) => expense.id !== id);
        const changesIdentity = update && (!existing || update.description !== existing.description ||
          update.cents !== existing.cents || update.date !== existing.date || update.owner !== existing.owner ||
          bankKey(update.bank) !== bankKey(existing.bank));
        if (changesIdentity && findDuplicate(update, next.filter((expense) => expense.owner === update.owner),
          existing?.statementSource?.reference).confirmed) {
          return { value: 'Essa despesa já está registrada para ' + people[update.owner] + '.' };
        }
        if (update) next.push({ ...existing, ...update, createdAt: existing?.createdAt ?? Date.now() });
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
    if (!window.confirm('Excluir a despesa “' + expense.description + '”?')) return;
    if (!await writeChanges(expense.id, null, expense)) return;
    syncFilters(period.value, categoryFilter.value);
    render();
    if (activeOwner === expense.owner && !views.expenses.panel.hidden) {
      if (editingExpense?.id === expense.id) resetForm();
      setStatus('Despesa excluída.');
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
      setStatus('Informe uma descrição para a despesa.', true);
      description.focus();
      return;
    }
    if (label !== editingExpense?.description && isCardBillSummary(label)) {
      setStatus('O pagamento da fatura é ignorado. Registre as compras e tarifas da fatura individualmente.', true);
      description.focus();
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

    let name = category.value.slice('category:'.length);
    if (category.value === newCategoryValue) {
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
      date: date.value, cents, owner, ownerConfirmed: true };
    const moved = owner !== sourceOwner;
    const message = moved ? 'Despesa movida para ' + people[owner] + '.'
      : editingExpense ? 'Despesa atualizada.' : 'Despesa registrada.';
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
    description.focus();
  });
  period.addEventListener('change', render);
  dashboardOwner.addEventListener('change', renderDashboard);
  recordsSearch.addEventListener('input', renderRecords);
  recordsOwner.addEventListener('change', renderRecords);
  recordsPeriod.addEventListener('change', renderRecords);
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
          item.owner === known.owner && item.bank === known.bank)) matches.push(known);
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
    if (typeof value !== 'string') return 0;
    // A transcrição inclui o sinal. Um crédito ou formato ambíguo não vira despesa.
    const amount = value.toUpperCase().replace(/\s/g, '').replace('R$', '').replace('−', '-');
    const unsigned = amount.replace(/^\((.+)\)$/, '$1').replace(/^-/, '').replace(/(?:D|-)$/, '');
    if (!/^(?:\d+(?:[.,]\d{2})?|\d{1,3}(?:\.\d{3})+,\d{2})$/.test(unsigned)) return 0;
    return toCents(unsigned);
  }

  function nonExpenseReason(description, documentType) {
    if (isCardBillSummary(description, documentType)) return 'Pagamento ou total da fatura do cartão.';
    const words = normalizedWords(description);
    if (isNonExpensePix(words)) return 'Esta movimentação Pix não é uma despesa concluída.';
    if (/^(?:saldo|subtotal|total de (?:entradas|saidas|debitos|creditos|compras)|total geral|limite disponivel)\b/.test(words)) {
      return 'Saldo, limite ou total do documento.';
    }
    if (/^(?:estorno|reembolso|devolucao|resgate de investimento|deposito recebido|salario recebido)\b/.test(words) ||
        /\b(?:ted|doc|transferencia) (?:recebid[oa]|entre (?:minhas )?contas proprias)\b/.test(words) ||
        /\b(?:mesma titularidade|entre minhas contas)\b/.test(words)) {
      return 'Entrada, devolução ou transferência entre contas próprias.';
    }
    return '';
  }

  async function importStatement(rows, {
    owner = activeOwner, signal, documentType, bank: documentBank, notes = [], documentId, review
  } = {}) {
    if (!Array.isArray(rows) || rows.length > 60) throw new Error('A leitura devolveu uma lista inválida.');
    if (!Object.hasOwn(people, owner)) throw new Error('Pessoa inválida para a importação.');
    const candidates = [...rows];
    const ignoredNotes = [];
    for (const note of notes) {
      const recovered = recoverPixDebit(note, documentType);
      if (recovered) candidates.push(recovered);
      else ignoredNotes.push(note);
    }
    const result = await withExpenseWrite(({ records: latest }) => {
      const personal = latest.filter((expense) => expense.owner === owner);
      const categories = [...defaultCategories, ...personal.map((expense) => expense.category)];
      const known = [...latest];
      const repeatedFile = documentId && latest.some((expense) => expense.statementSource?.documentId === documentId);
      const added = [];
      const duplicates = [];
      const invalid = [];
      const excluded = [...ignoredNotes];
      for (const [index, row] of candidates.entries()) {
        const rawDescription = typeof row?.description === 'string' ? row.description.trim() : '';
        const label = rawDescription.slice(0, 100);
        const bank = bankName(row?.bank) || bankName(documentBank);
        const line = { description: label || 'Linha ' + (index + 1), date: row?.date, cents: row?.cents, bank };
        const reason = nonExpenseReason(rawDescription, documentType);
        if (reason) {
          excluded.push({ ...line, reason });
          continue;
        }
        const issues = [];
        if (!label) issues.push('descrição ausente');
        if (!validDate(line.date)) issues.push('data ausente ou inválida');
        if (!Number.isSafeInteger(line.cents) || line.cents < 1 || line.cents > maxCents) issues.push('valor inválido para uma despesa em reais');
        if (row?.amountText !== undefined && statementAmount(row.amountText) !== line.cents) {
          const text = typeof row.amountText === 'string' ? row.amountText.trim().slice(0, 40) : '';
          issues.push(text ? 'valor transcrito “' + text + '” incompatível com o débito em centavos' : 'valor transcrito ausente');
        }
        if (issues.length) {
          invalid.push({ ...line, reason: 'Dados insuficientes para registrar a despesa (' + issues.join(', ') + ').' });
          continue;
        }
        const category = isUnidentifiedPix(rawDescription) ? 'Outros' : categories.find((name) => name === row.category) || 'Outros';
        const candidate = { ...line, category, owner };
        const reference = typeof row.reference === 'string'
          ? normalizedWords(row.reference.slice(0, 100)).replaceAll(' ', '') : '';
        const { confirmed, matches } = findDuplicate(candidate, known, reference, review?.matches);
        if (confirmed) {
          excluded.push({ ...candidate, repeated: true, reason: 'Despesa já registrada neste lote ou na base.' });
          continue;
        }
        if (matches.length || (repeatedFile && !review)) {
          duplicates.push({ row: { ...candidate, reference }, matches, repeatedFile, documentId });
          continue;
        }
        const { date, cents, description } = candidate;
        const expense = { ...candidate, ownerConfirmed: true, id: expenseId(), createdAt: Date.now(),
          statementSource: { date, cents, description, bank, reference, documentId } };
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

  return {
    categoryNames,
    getExpenseOwner: () => activeOwner,
    importStatement,
    readExpenses,
    formatMonth,
    localDate,
    normalizedWords,
    ownerName: (owner) => people[owner],
    formatMoney: (cents) => money.format(cents / 100),
    formatExpense({ description, date, cents, category, bank }) {
      const details = [description];
      if (validDate(date)) details.push(dateLabel.format(asUTC(date)));
      if (Number.isSafeInteger(cents)) details.push(money.format(cents / 100));
      if (category) details.push(category);
      if (bank) details.push(bank);
      return details.join(' · ');
    },
    open() {
      syncButton.hidden = !expenseSync.enabled;
      importButton.hidden = !expenseSync.enabled;
      if (expenseSync.enabled) get('records-note').textContent = 'Despesas sincronizadas entre seus dispositivos.';
      activeOwner = defaultOwner;
      dashboardOwner.value = 'all';
      recordsSearch.value = '';
      recordsOwner.value = 'all';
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
