const advisorApp = (() => {
  const get = (id) => document.getElementById(id);
  const owner = get('advisor-owner');
  const period = get('advisor-period');
  const model = get('advisor-model');
  const log = get('advisor-log');
  const prompts = get('advisor-prompts');
  const form = get('advisor-form');
  const input = get('advisor-question');
  const send = get('advisor-send');
  const clear = get('advisor-clear');
  const status = get('advisor-status');
  const setup = get('advisor-setup');
  const endpoint = statementAssistant.endpoint && new URL('/api/advisor', statementAssistant.endpoint).href;
  const modelPreference = 'despesas.advisor.model';
  const historyKey = 'despesas.advisor.history.v1';
  const historyLimit = 6;
  const monthNames = 'janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro'.split(' ');
  const ignoredWords = new Set([
    ...monthNames, ...'banco bancos entrou entradas entrada recebimentos saiu saida saidas saldo fluxo caixa liquido liquida bruto bruta'.split(' '),
    ...('agora ainda algum alguns analise assessor ate cada como com comparacao compare comparar compra compras das deles dentro desses dia dias dos entre essa esse esta este essas estes foi gastei gastamos gasto gastos gastando houve isso isto mais maior maiores media mesmo menores menos mensal meu meus minha minhas mes meses muda mudou nao nosso onde outro outros para passado passada paguei pagamentos pelo pelos pela pelas periodo pode por porque quais qual quando quanto recebi reais registrados resumo seja sim sobre tem tenha teve tivemos todos total totais uma valores ver veja ano anos despesa despesas categorias categoria lancamento lancamentos').split(' ')
  ]);
  let messages = [];
  let loaded = false;
  let pending;

  setup.hidden = Boolean(endpoint);
  form.hidden = !endpoint;

  try {
    const preferred = localStorage.getItem(modelPreference);
    if ([...model.options].some((option) => option.value === preferred)) model.value = preferred;
  } catch {
    // A preferência continua disponível nesta aba.
  }
  model.addEventListener('change', () => {
    try {
      localStorage.setItem(modelPreference, model.value);
    } catch {
      // A preferência continua disponível nesta aba.
    }
  });

  function setStatus(text, isError = false) {
    status.textContent = text;
    status.classList.toggle('chatgpt-import-error', isError);
  }

  function render() {
    const turns = messages.map(({ role, text }) => {
      const turn = document.createElement('div');
      turn.className = 'statement-turn';
      turn.dataset.author = role;
      const author = document.createElement('strong');
      author.textContent = role === 'user' ? 'Você' : 'Assessor';
      const content = document.createElement('p');
      content.textContent = text;
      turn.append(author, content);
      return turn;
    });
    prompts.hidden = messages.length > 0;
    log.replaceChildren(prompts, ...turns);
    log.scrollTop = log.scrollHeight;
    clear.hidden = !messages.length;
  }

  function scopedHistoryKey() {
    return owner.value === 'all' ? historyKey : historyKey + '.' + owner.value;
  }

  function loadHistory() {
    try {
      const stored = JSON.parse(localStorage.getItem(scopedHistoryKey()) || '[]');
      return Array.isArray(stored) ? stored.filter((entry) =>
        ['user', 'assistant'].includes(entry?.role) && typeof entry.text === 'string'
      ).slice(-historyLimit).map(({ role, text }) => ({ role, text: text.slice(0, 1400) })) : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      if (messages.length) localStorage.setItem(scopedHistoryKey(), JSON.stringify(messages));
      else localStorage.removeItem(scopedHistoryKey());
    } catch {
      setStatus('O histórico só pôde ser mantido nesta aba.', true);
    }
  }

  function syncPeriods(records) {
    const current = period.value;
    const months = [...new Set(records.map(({ date }) => date.slice(0, 7)))].sort().reverse();
    period.replaceChildren(new Option('Todos os meses', 'all'),
      ...months.map((month) => new Option(expensesApp.formatMonth(month), month)));
    period.value = months.includes(current) ? current : 'all';
  }

  function scopedRecords() {
    return expensesApp.readExpenses().filter((record) => owner.value === 'all' || record.owner === owner.value);
  }

  function refreshPeriods() {
    try {
      syncPeriods(scopedRecords());
    } catch {
      syncPeriods([]);
      setStatus('Não foi possível consultar os lançamentos.', true);
    }
  }

  const monthOf = (row) => row.date.slice(0, 7);
  const bankOf = (row) => row.bank || 'Não informado';
  const personOf = (row) => expensesApp.ownerName(row.owner);
  const wordsOf = (row) => new Set(expensesApp.normalizedWords([row.description, row.category, row.bank].join(' ')).split(' '));
  const latestFirst = ([first], [second]) => second.localeCompare(first);

  function groupBy(rows, keyOf) {
    const groups = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  }

  function summaries(groups) {
    return [...groups].map(([key, rows]) => {
      const { net, inflow, outflow, balance, gross, reimbursements } = ledger.summarize(rows);
      return [key, net, rows.length, inflow, outflow, balance, gross, reimbursements];
    });
  }

  function movementTotals(rows) {
    return [...groupBy(rows, ledger.movementOf)].map(([type, group]) =>
      [type, group.reduce((total, row) => total + row.cents, 0), group.length]);
  }

  // Preserve os totais e os meses pedidos antes de descartar detalhes pelo limite do serviço.
  function limitContext(data) {
    const encoder = new TextEncoder();
    const fits = () => encoder.encode(JSON.stringify(data)).length <= 14000;
    if (fits()) return data;
    data.truncated = true;
    const lists = [
      [data.monthBanks, 1], [data.monthPeople, 1], [data.monthCategories, 1], [data.monthMovements, 1],
      ...data.matches.map(({ months }) => [months, 2]), [data.months, 2], [data.banks, 2],
      [data.largestExamples, 1], [data.categories, 2], [data.monthBanks, 0], [data.monthCategories, 0]
    ];
    for (const [list, keep] of lists) {
      while (list.length > keep) {
        list.pop();
        if (fits()) return data;
      }
    }
    return data;
  }

  function buildContext(records, scope, question, previousQuestion) {
    const selected = records.filter(({ date }) => scope === 'all' || date.startsWith(scope + '-'));
    const originals = new Map(records.map(row => [row.id, row]));
    const totals = ledger.summarize(selected);
    const byMonth = groupBy(selected, monthOf);
    const today = expensesApp.localDate();
    const thisMonth = today.slice(0, 7);
    const [year, month] = thisMonth.split('-').map(Number);
    const previousMonth = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
    const monthly = summaries(byMonth).sort(latestFirst);
    const periodMatches = (text) => {
      const normalized = expensesApp.normalizedWords(text);
      const tokens = new Set(normalized.split(' '));
      const years = new Set([...tokens].filter((token) => /^\d{4}$/.test(token)));
      const numbers = new Set(monthNames.flatMap((name, index) => tokens.has(name) ? [index + 1] : []));
      const exact = new Set([
        ...[...text.matchAll(/\b(\d{4})[-/](0[1-9]|1[0-2])\b/g)].map(([, year, month]) => year + '-' + month),
        ...[...text.matchAll(/\b(0[1-9]|1[0-2])\/(\d{4})\b/g)].map(([, month, year]) => year + '-' + month)
      ]);
      if (/\b(este mes|mes atual|nesse mes)\b/.test(normalized)) exact.add(thisMonth);
      if (/\b(mes passado|mes anterior)\b/.test(normalized)) exact.add(previousMonth);
      return monthly.map(([key]) => key).filter((key) => {
        if (exact.has(key)) return true;
        const [year, number] = key.split('-');
        return (numbers.size > 0 || (years.size > 0 && !exact.size)) &&
          (!years.size || years.has(year)) && (!numbers.size || numbers.has(Number(number)));
      });
    };
    const asked = periodMatches(question);
    const requested = asked.length || !previousQuestion ? asked : periodMatches(previousQuestion);
    const largestMonths = monthly.slice().sort((first, second) => second[1] - first[1]).slice(0, 3);
    const monthsToSend = new Set([...requested.slice(0, 24), ...largestMonths.map(([key]) => key),
      ...monthly.map(([key]) => key)].slice(0, 48));
    const requestedFirst = (a, b) => Number(requested.includes(b[0])) - Number(requested.includes(a[0])) || latestFirst(a, b);
    const termMatches = (text) => {
      const terms = [...new Set(expensesApp.normalizedWords(text).split(' '))]
        .filter((word) => (['99', 'bb', 'c6', 'nu'].includes(word) || (word.length >= 3 && /[a-z]/.test(word))) && !ignoredWords.has(word));
      const matches = new Map(terms.map((term) => [term, []]));
      if (!matches.size) return [];
      for (const row of selected) {
        const words = wordsOf(row);
        const original = row.movement === 'reimbursement' && originals.get(row.relatedId);
        if (original) {
          for (const word of expensesApp.normalizedWords(original.description).split(' ')) words.add(word);
        }
        for (const word of words) matches.get(word)?.push(row);
      }
      const best = [...matches].sort((a, b) => Number(Boolean(b[1].length)) - Number(Boolean(a[1].length))).slice(0, 3);
      const found = best.filter(([, rows]) => rows.length);
      if (found.length > 1) {
        const others = found.slice(1).map(([, rows]) => new Set(rows));
        best.push([found.map(([term]) => term).join(' + '), found[0][1].filter((row) => others.every((set) => set.has(row)))]);
      }
      return best.map(([term, rows]) => {
        const totals = ledger.summarize(rows);
        return {
          term, cents: totals.net, count: rows.length, totals,
          people: owner.value === 'all' ? summaries(groupBy(rows, personOf)) : [],
          months: summaries(groupBy(rows, monthOf)).filter(([key]) => monthsToSend.has(key)).sort(requestedFirst).slice(0, 24)
        };
      });
    };
    let matches = termMatches(question);
    if (!matches.length && previousQuestion) matches = termMatches(previousQuestion);
    const relevant = new Set(matches.map(({ term }) => term));
    const mentioned = ([name]) => expensesApp.normalizedWords(name).split(' ').some((word) => relevant.has(word));
    const mentionedFirst = (a, b) => Number(mentioned(b)) - Number(mentioned(a));
    const topCategories = (rows, limit) => [...groupBy(rows.filter((row) => ledger.expenseCents(row)), (row) => row.category)]
      .map(([name, group]) => [name.slice(0, 60), ledger.summarize(group).net, group.length])
      .sort((a, b) => mentionedFirst(a, b) || b[1] - a[1]).slice(0, limit);
    const banks = (rows) => summaries(groupBy(rows, bankOf)).sort((a, b) => mentionedFirst(a, b) || b[2] - a[2]).slice(0, 12);
    const people = (rows) => summaries(groupBy(rows, personOf));
    const detailedMonths = [...new Set([...requested, ...monthly.map(([key]) => key)])].slice(0, 6);
    const details = (summarize) => detailedMonths.map((key) => [key, summarize(byMonth.get(key))]);
    const normalized = expensesApp.normalizedWords(question);
    const wantsTransactions = /\b(?:maior|maiores|mais caras?|lancamentos|transacoes|itens)\b/.test(normalized);
    const wantsInflow = /\b(?:entradas?|recebi|entrou|recebimentos?)\b/.test(normalized);
    const wantsOutflow = /\b(?:saidas?|saiu)\b/.test(normalized);
    const expensesOnly = !wantsInflow && !wantsOutflow && /\b(?:gastos?|despesas?|compras?|caras?)\b/.test(normalized);
    const matchedWords = matches.filter(({ count }) => count > 0).map(({ term }) => term);
    const sample = wantsTransactions ? selected
      .filter(({ date }) => !requested.length || requested.includes(date.slice(0, 7)))
      .filter((row) => !expensesOnly || ledger.expenseCents(row) > 0)
      .filter((row) => !wantsInflow && !wantsOutflow || (wantsInflow && ledger.cashDirection(row) > 0) ||
        (wantsOutflow && ledger.cashDirection(row) < 0))
      .filter((row) => {
        if (!matchedWords.length) return true;
        const words = wordsOf(row);
        return matchedWords.some((term) => words.has(term));
      })
      .sort((first, second) => second.cents - first.cents)
      .slice(0, 6)
      .map((row) => [row.date, row.description.slice(0, 100), row.cents, row.category.slice(0, 40),
        ledger.movementOf(row), bankOf(row), personOf(row)]) : [];
    return limitContext({
      scope, person: owner.selectedOptions[0].textContent, today,
      totalCents: totals.net, totals, count: selected.length, monthCount: monthly.length,
      legacyCount: selected.filter(row => !row.movement).length,
      firstMonth: monthly.at(-1)?.[0], lastMonth: monthly[0]?.[0],
      months: monthly.filter(([key]) => monthsToSend.has(key)).sort(requestedFirst),
      movements: movementTotals(selected), monthMovements: details(movementTotals),
      people: people(selected), monthPeople: owner.value === 'all' ? details(people) : [],
      banks: banks(selected), monthBanks: details(banks),
      categories: topCategories(selected, 12), monthCategories: details((rows) => topCategories(rows, 6)),
      matches, largestExamples: sample
    });
  }

  function setBusy(active) {
    send.disabled = active;
    input.readOnly = active;
    owner.disabled = active;
    period.disabled = active;
    model.disabled = active || !endpoint;
    clear.disabled = active;
  }

  prompts.addEventListener('click', (event) => {
    const question = event.target.closest('[data-question]')?.dataset.question;
    if (!question) return;
    input.value = question;
    input.focus();
  });

  clear.addEventListener('click', () => {
    messages = [];
    render();
    setStatus('Conversa limpa.');
    saveHistory();
    input.focus();
  });

  owner.addEventListener('change', () => {
    messages = loadHistory();
    setStatus('');
    refreshPeriods();
    render();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending || !endpoint) return;
    const question = input.value.trim();
    if (!question) {
      setStatus('Escreva uma pergunta para o assessor.', true);
      return;
    }
    const previousQuestion = messages.findLast(({ role }) => role === 'user')?.text || '';
    let data;
    try {
      const records = scopedRecords();
      syncPeriods(records);
      data = buildContext(records, period.value, question, previousQuestion);
    } catch {
      setStatus('Não foi possível consultar os lançamentos deste navegador.', true);
      return;
    }
    if (!data.count) {
      setStatus('Cadastre ou importe uma movimentação para começar a análise.', true);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 50000);
    pending = controller;
    setBusy(true);
    setStatus('Analisando com ' + model.selectedOptions[0].label + '…');
    try {
      const history = messages.slice(-4).map(({ role, text }) => ({ role, text: text.slice(0, 500) }));
      const payload = { question, history, data, model: model.value };
      while (history.length && new TextEncoder().encode(JSON.stringify(payload)).length > 24000) history.shift();
      const result = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const response = await result.json();
      if (!result.ok) throw new Error(response.error || 'O assessor está indisponível.');
      if (typeof response.answer !== 'string' || !response.answer.trim()) throw new Error('O assessor devolveu uma resposta vazia.');
      if (pending !== controller) return;
      messages = [...messages, { role: 'user', text: question }, { role: 'assistant', text: response.answer.slice(0, 1400) }]
        .slice(-historyLimit);
      form.reset();
      setStatus('');
      saveHistory();
      render();
    } catch (error) {
      if (pending !== controller) return;
      const text = controller.signal.aborted ? 'A análise demorou demais. Tente novamente.'
        : error instanceof TypeError ? 'Não foi possível se conectar ao assessor.' : error.message;
      setStatus(text, true);
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = undefined;
        setBusy(false);
      }
    }
  });

  return {
    open() {
      if (!loaded) messages = loadHistory();
      loaded = true;
      refreshPeriods();
      render();
    },
    close() {
      pending?.abort();
      pending = undefined;
      messages = [];
      loaded = false;
      owner.value = 'all';
      period.value = 'all';
      form.reset();
      setBusy(false);
      setStatus('');
      render();
    }
  };
})();
