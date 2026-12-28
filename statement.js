const statementAssistant = (() => {
  const get = (id) => document.getElementById(id);
  const panel = get('statement-panel');
  const form = get('statement-form');
  const setup = get('statement-setup');
  const log = get('statement-log');
  const fileInput = get('statement-file');
  const message = get('statement-message');
  const model = get('statement-model');
  const send = get('statement-send');
  const progress = get('statement-progress');
  const pastePanel = get('chatgpt-import');
  const pasteForm = get('chatgpt-import-form');
  const pasteInput = get('chatgpt-reply');
  const pasteBank = get('chatgpt-bank');
  const pasteButton = get('chatgpt-import-button');
  const pasteResults = get('chatgpt-import-results');
  const pasteStatus = get('chatgpt-import-status');
  const copyStatus = get('chatgpt-copy-status');
  const instructionsField = get('chatgpt-instructions-field');
  const instructionsInput = get('chatgpt-instructions');
  const maxFileBytes = 6 * 1024 * 1024;
  const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
  const fileTypes = new Map([
    ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
    ['png', 'image/png'], ['webp', 'image/webp']
  ]);

  const endpoint = (() => {
    try {
      const configured = new URL(statementEndpoint);
      if (configured.protocol === 'https:' && !configured.username && !configured.password) return configured.href;
    } catch {
      // O endereço local só é usado durante o desenvolvimento.
    }
    if (location.origin === 'http://127.0.0.1:4173') return 'http://127.0.0.1:8787/api/statement';
    return '';
  })();

  let transcript = [];
  let currentFile = '';
  let awaitingDetails = false;
  let pending = null;
  let conversation = new AbortController();
  let pastedImport = new AbortController();

  setup.hidden = Boolean(endpoint);
  form.hidden = !endpoint;

  const modelPreference = 'despesas.statement.model';
  try {
    const savedModel = localStorage.getItem(modelPreference);
    if ([...model.options].some((option) => option.value === savedModel)) model.value = savedModel;
  } catch {
    // A seleção continua disponível na aba atual.
  }
  model.addEventListener('change', () => {
    try {
      localStorage.setItem(modelPreference, model.value);
    } catch {
      // A seleção continua disponível na aba atual.
    }
  });

  function appendText(parent, tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }

  function scrollLog() {
    log.scrollTop = log.scrollHeight;
  }

  function addTurn(author, text, isError = false) {
    const turn = document.createElement('div');
    turn.className = 'statement-turn';
    turn.dataset.author = author;
    appendText(turn, 'strong', author === 'user' ? 'Você' : 'Assistente');
    appendText(turn, 'p', text, isError ? 'statement-error' : '');
    log.append(turn);
    scrollLog();
    return turn;
  }

  function setBusy(busy) {
    for (const control of [send, fileInput, message, model]) control.disabled = busy;
    progress.textContent = busy ? 'Analisando o arquivo…' : '';
  }

  function newConversation() {
    conversation.abort();
    conversation = new AbortController();
    pending?.abort();
    pending = null;
    transcript = [];
    currentFile = '';
    awaitingDetails = false;
    form.reset();
    setBusy(false);
    log.replaceChildren();
    if (endpoint) addTurn('assistant', 'Anexe o extrato bancário ou a fatura do cartão em PDF ou imagem. Você também pode indicar o mês e o ano.');
  }

  function documentType(file) {
    if (file.type === 'application/x-pdf') return 'application/pdf';
    if (!file.type || file.type === 'application/octet-stream') {
      return fileTypes.get(file.name.toLowerCase().split('.').at(-1));
    }
    return file.type;
  }

  function readFile(file, type) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = reader.result.slice(reader.result.indexOf(',') + 1);
        resolve('data:' + type + ';base64,' + base64);
      };
      reader.onerror = () => reject(new Error('Não foi possível abrir o arquivo. Selecione-o novamente.'));
      reader.readAsDataURL(file);
    });
  }

  async function documentFingerprint(attachment) {
    const content = attachment.slice(attachment.indexOf(',') + 1);
    const bytes = new TextEncoder().encode(content);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function reportList(turn, title) {
    const section = document.createElement('details');
    section.open = true;
    appendText(section, 'summary', title);
    const list = appendText(section, 'ul', '');
    turn.append(section);
    return list;
  }

  function appendReportLines(turn, title, rows) {
    if (!rows.length) return;
    const list = reportList(turn, title);
    for (const row of rows) {
      const item = appendText(list, 'li', expensesApp.formatExpense(row));
      appendText(item, 'p', row.reason);
    }
  }

  function showImport(turn, { added, duplicates, invalid, excluded }, skipped, signal, owner, documentType) {
    turn.classList.add('import-report');
    const totals = appendText(turn, 'div', '', 'report-totals');
    const amount = appendText(totals, 'div', '');
    appendText(amount, 'span', 'Total adicionado');
    const amountValue = appendText(amount, 'strong', '');
    const summary = appendText(totals, 'p', '');
    summary.setAttribute('role', 'status');
    const saved = [...added];
    const repeated = excluded.filter((row) => row.repeated);
    const ignored = excluded.filter((row) => !row.repeated);
    let pendingDuplicates = duplicates.length;
    const pendingList = reportList(turn, 'Possíveis duplicatas');
    pendingList.parentElement.className = 'duplicate-review';
    const savedList = reportList(turn, 'Despesas registradas');
    savedList.parentElement.open = !pendingDuplicates;
    const repeatedList = reportList(turn, 'Já registradas');
    repeatedList.parentElement.open = false;

    function updateSummary() {
      const savedCents = saved.reduce((sum, expense) => sum + expense.cents, 0);
      const uncategorized = saved.filter((expense) => expense.category === 'Outros').length;
      amountValue.textContent = expensesApp.formatMoney(savedCents);
      summary.textContent = [
        saved.length + (saved.length === 1 ? ' despesa registrada.' : ' despesas registradas.'),
        uncategorized ? uncategorized + ' em Outros.' : '',
        repeated.length ? repeated.length + (repeated.length === 1 ? ' já registrada.' : ' já registradas.') : '',
        pendingDuplicates ? pendingDuplicates + (pendingDuplicates === 1 ? ' possível duplicata.' : ' possíveis duplicatas.') : '',
        ignored.length ? ignored.length + (ignored.length === 1 ? ' linha ignorada.' : ' linhas ignoradas.') : '',
        invalid.length ? invalid.length + (invalid.length === 1 ? ' linha inválida.' : ' linhas inválidas.') : ''
      ].filter(Boolean).join(' ');
      pendingList.parentElement.hidden = !pendingDuplicates;
      savedList.parentElement.hidden = !saved.length;
      repeatedList.parentElement.hidden = !repeated.length;
    }

    for (const expense of saved) appendText(savedList, 'li', expensesApp.formatExpense(expense));
    for (const expense of repeated) appendText(repeatedList, 'li', expensesApp.formatExpense(expense));
    updateSummary();
    appendReportLines(turn, 'Dados inconsistentes · fora do total', invalid);
    appendReportLines(turn, 'Linhas ignoradas', ignored);
    if (skipped) {
      appendText(turn, 'p', skipped + (skipped === 1
        ? ' linha ficou sem detalhes na resposta da IA.' : ' linhas ficaram sem detalhes na resposta da IA.'));
    }

    for (const duplicate of duplicates) {
      const { row, documentId } = duplicate;
      const item = appendText(pendingList, 'li', '');
      appendText(item, 'strong', expensesApp.formatExpense(row));
      if (duplicate.repeatedFile) appendText(item, 'p', 'Este arquivo já teve despesas importadas. Confira a nova leitura.');
      const comparisons = appendText(item, 'div', '', 'duplicate-matches');
      const actions = appendText(item, 'div', '', 'form-actions');
      const ignore = appendText(actions, 'button', 'Já está na base', 'quiet-button');
      const accept = appendText(actions, 'button', 'Confirmar despesa distinta', 'quiet-button');
      ignore.type = accept.type = 'button';
      const status = appendText(item, 'p', '');
      status.setAttribute('role', 'status');
      status.hidden = true;

      function showMatches(matches) {
        for (const expense of matches) {
          appendText(comparisons, 'p', expensesApp.ownerName(expense.owner) + ' · ' + expensesApp.formatExpense(expense));
        }
      }

      function resolveDuplicate(expense) {
        pendingDuplicates--;
        if (expense) {
          saved.push(expense);
          appendText(savedList, 'li', expensesApp.formatExpense(expense));
          savedList.parentElement.open = true;
        } else {
          repeated.push(row);
          appendText(repeatedList, 'li', expensesApp.formatExpense(row));
        }
        item.remove();
        updateSummary();
      }

      showMatches(duplicate.matches);
      ignore.addEventListener('click', () => resolveDuplicate());
      accept.addEventListener('click', async () => {
        ignore.disabled = accept.disabled = true;
        try {
          const result = await expensesApp.importStatement([row], { owner, review: duplicate, signal, documentType, documentId });
          if (signal.aborted) return;
          if (result.excluded.some((line) => line.repeated)) {
            resolveDuplicate();
          } else if (result.duplicates.length) {
            const { matches } = result.duplicates[0];
            duplicate.matches.push(...matches);
            showMatches(matches);
            status.textContent = 'A base mudou. Confira também os lançamentos acima.';
            status.hidden = false;
          } else if (result.added.length === 1) {
            resolveDuplicate(result.added[0]);
          } else {
            throw new Error('Despesa inválida.');
          }
        } catch {
          if (signal.aborted) return;
          status.textContent = 'Não foi possível confirmar a gravação. Tente novamente.';
          status.hidden = false;
        } finally {
          ignore.disabled = accept.disabled = false;
        }
      });
    }
  }

  function importInstructions() {
    return [
      'Leia o extrato bancário ou a fatura de cartão que anexei. Confira todas as páginas. Em extratos, extraia despesas efetivamente debitadas em reais (BRL). Em faturas, extraia as compras, parcelas e tarifas individuais cobradas nesta fatura em BRL.',
      'Liste cada movimentação visível uma vez, em rows ou notes. Preserve linhas separadas com a mesma data, descrição e valor. Nos dois tipos de documento, registre em notes com kind ignored os pagamentos e totais de fatura, saldos, subtotais visíveis, entradas (inclusive resgates de investimentos), estornos, pendências e transferências identificadas entre minhas contas. Preserve pagamentos a comerciantes e contas de consumo que sejam despesas reais.',
      'Cada Pix de saída concluído com data e valor em reais deve entrar em rows. Se o destinatário ou a finalidade não estiver identificado, use categoria Outros e prossiga com a importação, sem pedir confirmação. Esta regra mantém fora pagamentos de fatura, Pix recebidos, devoluções, agendamentos e transferências identificadas entre contas próprias.',
      'Se faltarem data, valor, moeda ou informação suficiente para distinguir uma saída concluída de uma entrada, pendência ou possível pagamento de fatura, coloque a linha em notes com kind ignored e explique o motivo em reason. Em cada nota, use data AAAA-MM-DD e o valor em centavos com o sinal visível, ou null para campo incerto. Use cents null se a moeda for incerta ou diferente de BRL. O site verifica as possíveis duplicatas.',
      'Preserve a descrição sem CPF, números de conta ou cartão e chaves Pix. Em rows, use a data completa (AAAA-MM-DD). Copie o valor de cada movimentação em amountText com o sinal e os separadores do documento. Converta para centavos positivos inteiros em cents. Exemplo: -R$ 12,50 vira 1250. Confira cada data e cada valor com a linha original, sem usar saldos, subtotais ou o preço integral das compras parceladas. Se faltar ano ou moeda para todo o arquivo, pergunte antes de montar a lista. Se houver mais de 60 despesas ou 100 notas, peça que eu divida o arquivo em partes.',
      'Para cada despesa confirmada em rows, use uma destas categorias: ' + JSON.stringify(expensesApp.categoryNames().slice(0, 80)) + '. Se tiver certeza de que é despesa, mas não conseguir identificar uma categoria, mantenha a linha em rows com categoria Outros.',
      'Em cada linha de rows, use bank para o nome do banco da conta debitada (extrato) ou do emissor do cartão (fatura). Use o banco indicado no documento ou informado por mim. Não use o banco que recebeu o dinheiro nem a bandeira do cartão. Use null se o banco não puder ser identificado.',
      'Use reference somente para um identificador de transação visível na linha. Se estiver ausente, use null. Em documentType, escreva extrato, fatura, misto (se houver os dois) ou indefinido. Retorne um único bloco JSON no formato abaixo.',
      '{"documentType":"extrato","rows":[{"description":"Pix enviado","date":"2026-01-10","amountText":"-150,00","cents":15000,"category":"Outros","bank":"Banco de exemplo","reference":null}],"notes":[{"kind":"ignored","description":"Pix recebido","date":"2026-01-10","cents":1250,"reason":"Entrada na conta."}]}'
    ].join('\n\n');
  }

  function readAudit(payload) {
    const notes = payload?.notes === undefined ? [] : payload.notes;
    const skipped = payload?.skipped ?? 0;
    if (!Number.isSafeInteger(skipped) || skipped < 0 || skipped > 60 || !Array.isArray(notes) || notes.length > 100 ||
        notes.some((note) => !['review', 'ignored'].includes(note?.kind) ||
          typeof note.description !== 'string' || !note.description.trim() ||
          typeof note.reason !== 'string' || !note.reason.trim() ||
          (note.date !== null && typeof note.date !== 'string') ||
          (note.cents !== null && !Number.isSafeInteger(note.cents)))) return null;
    return {
      skipped,
      notes: notes.map(({ kind, description, date, cents, reason, bank, reference }) => ({
        kind, description: description.trim().slice(0, 100), date, cents, reason: reason.trim().slice(0, 200),
        bank: typeof bank === 'string' ? bank.trim().slice(0, 60) : '',
        reference: typeof reference === 'string' ? reference.trim().slice(0, 100) : ''
      }))
    };
  }

  function parsePastedReply(text) {
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      const blocks = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)];
      if (blocks.length !== 1) throw new Error('Cole o bloco JSON da resposta do ChatGPT.');
      try {
        payload = JSON.parse(blocks[0][1]);
      } catch {
        throw new Error('O bloco JSON está incompleto. Copie o bloco inteiro no ChatGPT.');
      }
    }
    const rows = Array.isArray(payload) ? payload : payload?.rows;
    const audit = readAudit(payload);
    if (!Array.isArray(rows) || !audit) {
      throw new Error('Peça ao ChatGPT para seguir o formato das instruções e cole a nova resposta.');
    }
    if (rows.length > 60) throw new Error('Importe até 60 despesas por vez. Divida o arquivo em partes menores.');
    return { rows, audit, documentType: payload?.documentType };
  }

  function setPasteStatus(text, isError = false) {
    pasteStatus.textContent = text;
    pasteStatus.classList.toggle('chatgpt-import-error', isError);
  }

  get('chatgpt-copy').addEventListener('click', async () => {
    const prompt = importInstructions();
    const signal = pastedImport.signal;
    try {
      await navigator.clipboard.writeText(prompt);
      if (signal.aborted) return;
      instructionsField.hidden = true;
      copyStatus.textContent = 'Instruções copiadas.';
    } catch {
      if (signal.aborted) return;
      instructionsInput.value = prompt;
      instructionsField.hidden = false;
      instructionsInput.focus();
      instructionsInput.select();
      copyStatus.textContent = 'Copie o texto das instruções abaixo.';
    }
  });

  pasteForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pasteButton.disabled) return;
    const owner = expensesApp.getExpenseOwner();
    let parsed;
    try {
      parsed = parsePastedReply(pasteInput.value.trim());
    } catch (error) {
      setPasteStatus(error.message, true);
      pasteInput.focus();
      return;
    }
    pastedImport.abort();
    pastedImport = new AbortController();
    const { signal } = pastedImport;
    pasteButton.disabled = true;
    pasteInput.readOnly = true;
    pasteBank.readOnly = true;
    setPasteStatus('Conferindo os lançamentos…');
    pasteResults.hidden = true;
    pasteResults.replaceChildren();
    try {
      const { rows, audit, documentType } = parsed;
      const imported = await expensesApp.importStatement(rows, { owner, signal, documentType, bank: pasteBank.value, notes: audit.notes });
      if (signal.aborted) return;
      pasteResults.hidden = false;
      showImport(pasteResults, imported, audit.skipped, signal, owner, documentType);
      if (!imported.invalid.length) pasteForm.reset();
      setPasteStatus('');
    } catch {
      if (!signal.aborted) setPasteStatus('Não foi possível confirmar a gravação. Confira a base e tente novamente.', true);
    } finally {
      if (!signal.aborted) {
        pasteButton.disabled = false;
        pasteInput.readOnly = false;
        pasteBank.readOnly = false;
      }
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!endpoint || pending) return;
    const owner = expensesApp.getExpenseOwner();
    const file = fileInput.files[0];
    const text = message.value.trim();
    if (!file && !text) {
      addTurn('assistant', 'Anexe um extrato ou uma fatura, ou escreva uma mensagem.');
      return;
    }
    if (!file && !currentFile) {
      addTurn('user', text);
      addTurn('assistant', 'Anexe um extrato ou uma fatura em PDF ou imagem para começar.');
      return;
    }
    const type = file && documentType(file);
    if (file && (!allowedTypes.has(type) || !file.size || file.size > maxFileBytes)) {
      addTurn('assistant', 'Selecione um arquivo PDF, JPG, PNG ou WebP de até 6 MB.', true);
      fileInput.focus();
      return;
    }
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 100000);
    pending = request;
    setBusy(true);
    addTurn('user', [text, file ? 'Arquivo anexado: ' + file.name : ''].filter(Boolean).join('\n'));
    try {
      const attachment = file ? await readFile(file, type) : currentFile;
      const mode = file || awaitingDetails ? 'extract' : 'answer';
      const history = file ? [] : transcript.slice(-6);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: attachment, mode, history, message: text, model: model.value, categories: expensesApp.categoryNames(owner) }),
        credentials: 'omit',
        redirect: 'error',
        signal: request.signal
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'O serviço de IA está indisponível.');
      if (pending !== request || request.signal.aborted) return;
      const validStatuses = mode === 'extract' ? ['parsed', 'clarify', 'unreadable'] : ['answer'];
      const audit = readAudit(result);
      if (!validStatuses.includes(result.status) || typeof result.reply !== 'string'
        || !Array.isArray(result.rows) || !audit) {
        throw new Error('A resposta da IA veio incompleta. Tente novamente.');
      }

      let imported;
      if (result.status === 'parsed') {
        progress.textContent = 'Conferindo a base de despesas…';
        const documentId = await documentFingerprint(attachment);
        try {
          imported = await expensesApp.importStatement(result.rows, {
            owner, signal: request.signal, documentType: result.documentType, notes: audit.notes, documentId
          });
        } catch {
          throw new Error('Não foi possível confirmar a gravação. Confira a base e tente novamente.');
        }
      }
      if (pending !== request) return;
      currentFile = attachment;
      awaitingDetails = result.status === 'clarify';
      const answer = imported ? 'Leitura concluída.' : result.reply || 'Confira o arquivo e tente novamente.';
      const turn = addTurn('assistant', answer);
      if (imported) {
        showImport(turn, imported, audit.skipped, conversation.signal, owner, result.documentType);
        log.scrollTop += turn.getBoundingClientRect().top - log.getBoundingClientRect().top - log.clientTop;
      }
      transcript = [
        ...history,
        { author: 'user', text },
        { author: 'assistant', text: answer + (imported
          ? ' O aplicativo registrou ' + imported.added.length + ' despesa(s) e separou ' + imported.duplicates.length + ' possível(is) duplicata(s).'
          : '') }
      ].slice(-6);
      form.reset();
    } catch (error) {
      if (pending !== request) return;
      const explanation = request.signal.aborted ? 'A leitura demorou demais. Tente novamente.'
        : error instanceof TypeError ? 'Não foi possível conectar ao assistente. Verifique o serviço e a conexão.'
          : error.message;
      addTurn('assistant', explanation, true);
    } finally {
      clearTimeout(timeout);
      if (pending === request) {
        pending = null;
        setBusy(false);
      }
    }
  });

  get('statement-clear').addEventListener('click', () => {
    newConversation();
    fileInput.focus();
  });
  newConversation();

  return {
    endpoint,
    close() {
      newConversation();
      panel.open = false;
      pastedImport.abort();
      pastedImport = new AbortController();
      pasteForm.reset();
      pasteButton.disabled = false;
      pasteInput.readOnly = false;
      pasteBank.readOnly = false;
      pasteResults.replaceChildren();
      pasteResults.hidden = true;
      instructionsInput.value = '';
      instructionsField.hidden = true;
      copyStatus.textContent = '';
      setPasteStatus('');
      pastePanel.open = false;
    }
  };
})();
