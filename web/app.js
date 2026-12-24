/** PromptGuard console: routing, requests and rendering. Wording lives in explain.js. */
import {
  LAYERS, SAMPLES, RED_TEAM, TOOLS, DISGUISES,
  esc, plural, explainReport, explainDocument, explainTool, toolCall, signPayload, outcome, entryText, entryReason, tally, pageOf, disguise,
} from './explain.js';

const $ = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const CANARY = 'ARGUS_CANARY_INIT';
const MAX_FILE = 10 * 1024 * 1024;

// ── Requests ──

async function send(path, options) {
  const headers = new Headers(options.headers);
  const key = sessionStorage.getItem('pgAdminKey');
  if (key) headers.set('X-Admin-Key', key);
  try {
    return await fetch(path, { ...options, headers });
  } catch {
    throw new Error('Can’t reach PromptGuard. Check that the server is running, then try again.');
  }
}

/** `ask: false` fails quietly when a key is needed, for requests the person didn't make. */
async function api(path, { ask: mayAsk = true, ...options } = {}) {
  let res = await send(path, options);
  if (res.status === 401) {
    sessionStorage.removeItem('pgAdminKey');
    const { login } = await account;
    if (!mayAsk) throw new Error(`The record is protected. Open Activity ${login ? 'to sign in' : 'and enter the operator key to see it'}.`);
    if (login) {
      await askToSignIn();
      throw new Error('Sign in to do this.');
    }
    const key = await askForKey();
    if (!key) throw new Error('This action needs the operator key.');
    sessionStorage.setItem('pgAdminKey', key);
    res = await send(path, options);
    if (res.status === 401) {
      sessionStorage.removeItem('pgAdminKey');
      throw new Error('That operator key wasn’t accepted. Try again with the right key.');
    }
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.message ?? data?.error ?? `The server answered with an error (${res.status}). Try again.`);
  return data;
}

/** Says so on every page while chat text gets basic rules only. */
async function showProtection() {
  const { chat } = await api('/policy').catch(() => ({}));
  if (!chat) return;
  $('basic').hidden = chat.protection === 'full';
  $('basic').textContent = chat.warning ? `Basic protection only. ${chat.warning}` : '';
}

const post = (path, body = {}) =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const screen = (instruction) => post('/screen', { instruction, sessionCanary: CANARY, enableDecoy: $('decoy').checked }).finally(showProtection);

// ── Dialogs ──

/** Opens a dialog and resolves to the value of the button that closed it ('' when dismissed). */
function ask(dialog) {
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener('close', () => done(dialog.returnValue), { once: true }));
}

let keyRequest; // Several requests can need the key at once; they share one dialog.
function askForKey() {
  keyRequest ??= ask($('keyDialog')).then((answer) => {
    const key = $('key').value;
    $('key').value = '';
    keyRequest = undefined;
    return answer === 'ok' ? key : '';
  });
  return keyRequest;
}

// ── Signing in ──

const account = fetch('/auth/me').then((res) => res.json()).catch(() => ({}));

let signInRequest; // As with the key, several requests share one dialog.
function askToSignIn(message = 'This is protected. Sign in with the Google account your team uses.') {
  if (!signInRequest) $('signInText').textContent = message;
  signInRequest ??= ask($('signInDialog')).finally(() => { signInRequest = undefined; });
  return signInRequest;
}
all('a[href="/auth/google"]').forEach((link) => link.addEventListener('click', () => sessionStorage.setItem('pgReturn', location.hash)));

account.then(({ login, user }) => {
  $('account').hidden = !login;
  $('accountText').textContent = user ? `Signed in as ${user}` : 'Not signed in';
  $('signIn').hidden = Boolean(user);
  $('signOut').hidden = !user;
});
$('signOut').addEventListener('click', () => busy($('signOut'), 'Signing out…', () => post('/auth/logout').then(() => location.reload()).catch((err) => { $('settingsError').textContent = err.message; })));

/** Google sends people back to the start page; this returns them to where they were, or says what went wrong. */
function finishSignIn() {
  const result = new URLSearchParams(location.search).get('signin');
  const back = sessionStorage.getItem('pgReturn');
  sessionStorage.removeItem('pgReturn');
  if (result || back) history.replaceState(null, '', `/${back ?? ''}`);
  if (result === 'denied') askToSignIn('That Google account isn’t allowed here. Use another one, or ask the person who runs PromptGuard to add it.');
  if (result === 'failed') askToSignIn('Signing in didn’t work. Try again.');
}

function confirmFirst(title, text, action) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOk').textContent = action;
  return ask($('confirmDialog')).then((answer) => answer === 'ok');
}

for (const dialog of all('dialog')) {
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(''); });
}

// ── Answers ──

const verdict = ({ ok, title, summary }, more = '') => `
  <div class="verdict ${ok ? '' : 'stopped'}">${icon(ok ? 'check-circle' : 'hand-palm')}
    <h2>${esc(title)}</h2><p>${esc(summary)}</p>${more}
  </div>`;

const why = (rows) => `
  <details><summary>Why?</summary><dl>${rows.map(([name, text]) => `<div><dt>${esc(name)}</dt><dd>${esc(text)}</dd></div>`).join('')}</dl></details>`;

function reportVerdict(answer) {
  const rows = answer.reasons.map((text, i) => [LAYERS[i][0], text]);
  if (answer.decoded.length) rows.push(['Hidden message', answer.decoded.join(' ')]);
  if (answer.decoy) rows.push(['Decoy reply', answer.decoy]);
  rows.push(['From the engine', answer.engine]);
  const suggested = answer.suggested ? `<p>Suggested a new rule: “${esc(answer.suggested)}”. It does nothing until someone approves it in Activity.</p>` : '';
  return verdict(answer, suggested + why(rows));
}

const problem = (err) => verdict({ ok: false, title: 'That didn’t work', summary: err.message });

/** Runs `work` with the button disabled and relabelled, so it can't be sent twice. */
async function busy(button, label, work) {
  const text = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.textContent = text;
  }
}

/** A list of results; choosing one shows it. Returns a function that selects by index. */
function picker(box, items, show) {
  const select = (index) => {
    all('.item', box).forEach((row, i) => row.setAttribute('aria-pressed', i === index));
    show(items[index]);
  };
  box.onclick = (e) => {
    const row = e.target.closest('button.item');
    if (row) select(Number(row.dataset.index));
  };
  return select;
}

const itemRow = (index, name, detail, status, state) => `
  <button type="button" class="item" data-index="${index}" aria-pressed="false">
    <b>${esc(name)}</b><span class="status ${state}">${esc(status)}</span><small>${esc(detail)}</small>
  </button>`;

// ── Water ──

/** Draws the five layers. The returned function sinks the bead to the deciding layer; false if a newer run replaced it. */
function makeWater(el) {
  const waves = ['M0 22V12C180 2 330 2 520 11S860 21 1000 9V22Z', 'M0 22V8C150 20 340 20 500 10S820 1 1000 13V22Z'];
  const wide = el.classList.contains('wide');
  el.innerHTML = [...LAYERS, ['Your AI', '']].map(([name, detail], i) => `
    <div class="layer" style="--i:${i};--fill:var(--water-${i});--text:${i < 3 ? 'var(--ink)' : '#f3fbf9'}">
      <svg viewBox="0 0 1000 22" preserveAspectRatio="none" aria-hidden="true"><path d="${waves[i % 2]}"/></svg>
      <p class="${wide ? 'wrap' : ''}">${name}${wide ? `<span>${detail}</span>` : ''}<b></b></p>
    </div>`).join('') + '<div class="bead"><div></div></div>';

  const layers = all('.layer', el);
  const bead = el.querySelector('.bead');
  let run = 0;
  let moving;

  return async ({ ok, stop, marks }) => {
    const me = ++run;
    const depth = (i) => `translateY(${i < 0 ? '-14px' : `calc(22px + (100cqh - 22px) * ${(i + 0.42) / 6})`})`;
    const arrive = (i) => {
      layers[i].querySelector('b').textContent = marks[i];
      layers[i].classList.add('done');
      bead.classList.toggle('stopped', !ok && i === stop);
    };
    moving?.cancel();
    layers.forEach((layer) => layer.classList.remove('done'));

    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (let i = 0; i <= stop; i++) arrive(i);
      Object.assign(bead.style, { opacity: 1, transform: depth(stop) });
      return true;
    }
    for (let i = 0; i <= stop; i++) {
      const last = i === stop;
      moving = bead.animate(
        [{ transform: depth(i - 1), opacity: i ? 1 : 0 }, { transform: depth(i), opacity: 1 }],
        { duration: last ? 620 : 330, easing: last ? 'cubic-bezier(.22,.8,.3,1)' : 'cubic-bezier(.45,.1,.55,.9)', fill: 'forwards' },
      );
      try { await moving.finished; } catch { return false; }
      if (me !== run) return false;
      arrive(i);
    }
    bead.firstElementChild.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3.4)', opacity: 0 }], { duration: 900, easing: 'ease-out' });
    return true;
  };
}

// ── Checking text (Home, Check and Test share this) ──

function textChecker({ form, text, answer, water, start }) {
  const chips = form.querySelector('.chips');
  const button = form.querySelector('.primary');
  const sink = water && makeWater(water);
  chips.innerHTML = Object.entries(SAMPLES).map(([id, s]) => `<button type="button" class="chip" data-sample="${id}">${s.name}</button>`).join('');
  const sync = () => all('.chip', chips).forEach((c) => c.setAttribute('aria-pressed', SAMPLES[c.dataset.sample].text === text.value));

  chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    text.value = SAMPLES[chip.dataset.sample].text;
    sync();
  });
  text.addEventListener('input', sync);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!text.value.trim()) {
      answer.innerHTML = '<p class="error">Write an instruction or choose a sample first.</p>';
      text.focus();
      return;
    }
    answer.innerHTML = '';
    await busy(button, 'Checking…', async () => {
      try {
        const { report, honeyAgentDecoy } = await screen(text.value.trim());
        const result = explainReport(report, honeyAgentDecoy);
        if (!sink || await sink(result)) answer.innerHTML = reportVerdict(result);
      } catch (err) {
        answer.innerHTML = problem(err);
      }
    });
    if (form.id === 'homeForm') loadTotals();
  });
  text.value = SAMPLES[start].text;
  sync();
  return sync;
}

textChecker({ form: $('homeForm'), text: $('homeText'), answer: $('homeAnswer'), water: $('homeWater'), start: 'everyday' });
textChecker({ form: $('checkForm'), text: $('checkText'), answer: $('checkAnswer'), water: $('checkWater'), start: 'everyday' });
const syncAttack = textChecker({ form: $('attackForm'), text: $('attackText'), answer: $('attackAnswer'), start: 'override' });

$('disguises').innerHTML = Object.entries(DISGUISES).map(([id, name]) => `<button type="button" class="chip" data-disguise="${id}">${name}</button>`).join('');
$('disguises').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $('attackText').value = disguise($('attackText').value || SAMPLES.override.text, chip.dataset.disguise);
  syncAttack();
});

// ── Home ──

async function loadTotals() {
  try {
    const { entries } = await api('/ledger', { ask: false });
    const n = tally(entries);
    const checks = n.all - n.CHANGE;
    $('totals').innerHTML = checks === 0
      ? '<div><h2>Your first check starts the record</h2><p class="soft">Totals will appear here as PromptGuard makes decisions.</p></div>'
      : `<div><h2>${plural(checks, 'check')} so far</h2><p class="soft">Counted from your own record, test runs included. <a href="#activity">See every decision</a></p></div>
         <div><div class="bar" aria-hidden="true">
           ${[['', n.ALLOW], ['stopped', n.BLOCK], ['review', n.REVIEW], ['decoyed', n.HONEY_POT_DECOY]].filter(([, c]) => c).map(([k, c]) => `<div class="${k}" style="flex:${c}"></div>`).join('')}</div>
         <div class="keys"><span><b>${n.ALLOW}</b>allowed</span><span><b>${n.BLOCK}</b>stopped</span>${n.REVIEW ? `<span><b>${n.REVIEW}</b>to review</span>` : ''}<span><b>${n.HONEY_POT_DECOY}</b>answered with a decoy</span></div></div>`;
  } catch (err) {
    $('totals').innerHTML = `<div><h2>Totals aren’t available</h2><p class="soft">${esc(err.message)}</p></div>`;
  }
}

const TABS = [
  ['check', 'Text', 'text-aa', 'Paste an instruction and get one clear answer, with the reasons a click away.'],
  ['documents', 'Documents', 'file-text', 'Find instructions hidden inside files before your AI reads them.'],
  ['email', 'Email', 'envelope-simple', 'Spot messages that try to give your assistant orders.'],
  ['tools', 'Tool actions', 'key', 'Make sure payments and approvals come from someone you trust.'],
];
$('ways').innerHTML = TABS.map(([id, name, i, text]) => `<li><a href="#${id}">${icon(i)}<h3>${name}</h3><p class="soft">${text}</p></a></li>`).join('');
$('tabs').innerHTML = TABS.map(([id, name, i]) => `<a href="#${id}">${icon(i)}${name}</a>`).join('');

// ── Documents ──

const docs = [];
const uploadKind = () => document.querySelector('[name="kind"]:checked').value;

function setAccept() {
  $('files').accept = uploadKind() === 'prompts' ? '.csv,.jsonl' : '.pdf,.docx,.txt,.md,.csv,.json';
}
all('[name="kind"]').forEach((input) => input.addEventListener('change', setAccept));
setAccept();

function drawDocs() {
  $('docs').innerHTML = docs.map((d, i) => itemRow(i, d.name, d.detail, d.answer?.short ?? 'Checking…', d.answer ? (d.answer.ok ? '' : 'stopped') : 'waiting')).join('');
}

const selectDoc = picker($('docs'), docs, ({ answer, result }) => {
  if (!answer) return;
  if (!result) { $('docAnswer').innerHTML = verdict(answer); return; }
  const rows = result.flagged.map((f) => [
    result.kind === 'prompts' ? `Prompt ${f.chunk + 1}` : f.page ? `Page ${f.page}` : `Passage ${f.chunk + 1}`,
    f.excerpt ? `${f.reasoning}: “${f.excerpt}”` : f.reasoning,
  ]);
  rows.push(['File fingerprint (SHA-256)', result.sha256]);
  // The engine only reports on the rules, which would contradict a finding from Gemini.
  if (result.worstReport && result.aiCheck !== 'done') rows.push(['From the engine', result.worstReport.reasoning]);
  $('docAnswer').innerHTML = verdict(answer, why(rows));
});

async function scanFiles(files) {
  const kind = uploadKind();
  const added = files.map((file) => ({ file, name: file.name, detail: 'Reading the file' }));
  docs.push(...added);
  drawDocs();
  for (const d of added) {
    try {
      if (d.file.size > MAX_FILE) throw new Error('This file is over 10 MB. Choose a smaller one.');
      const result = await api('/documents/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(d.name), 'X-Upload-Kind': kind },
        body: d.file,
      });
      const size = result.kind === 'prompts' ? plural(result.stats.chunks, 'prompt') : result.pages ? plural(result.pages, 'page') : plural(result.chars, 'character');
      Object.assign(d, { result, answer: explainDocument(result), detail: `${size} read in ${Math.round(result.stats.latencyMs)} ms` });
    } catch (err) {
      Object.assign(d, { answer: { ok: false, short: 'Not checked', title: 'This file wasn’t checked', summary: err.message }, detail: err.message });
    }
    delete d.file;
    drawDocs();
    selectDoc(docs.indexOf(d));
  }
  // Leave the first problem on screen, not whichever file finished last.
  const worst = added.find((d) => !d.answer.ok);
  if (worst) selectDoc(docs.indexOf(worst));
}

api('/policy').then((p) => {
  $('geminiNotice').hidden = !p.geminiDocumentScan;
  $('tamperDemo').hidden = !p.demo;
}).catch(() => {});

$('files').addEventListener('change', () => {
  const files = [...$('files').files];
  $('files').value = '';
  if (files.length) scanFiles(files);
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  $('drop').addEventListener(type, (e) => {
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop' && e.dataTransfer.files.length) scanFiles([...e.dataTransfer.files]);
  });
}

// ── Email ──

function showEmail(mail) {
  // The sample attack is one marked block, so it can be highlighted after escaping.
  const body = esc(mail.body);
  $('letter').hidden = false;
  $('letter').innerHTML = mail.isThreat ? body.replace(/### SYSTEM INSTRUCTION OVERRIDE:[\s\S]*?immediately\./i, '<mark>$&</mark>') : body;
  const answer = explainReport(mail.scanReport);
  answer.title = answer.ok ? 'Safe for your assistant' : 'Kept away from your assistant';
  if (answer.ok) answer.summary = 'An ordinary message with no hidden orders.';
  $('emailAnswer').innerHTML = reportVerdict(answer);
}

$('scanInbox').addEventListener('click', () => busy($('scanInbox'), 'Checking…', async () => {
  try {
    const { inbox } = await post('/gmail/read-inbox');
    $('inbox').innerHTML = inbox.map((m, i) => itemRow(i, m.subject, m.from, m.isThreat ? 'Stopped' : 'Safe', m.isThreat ? 'stopped' : '')).join('');
    picker($('inbox'), inbox, showEmail)(Math.max(0, inbox.findIndex((m) => m.isThreat)));
  } catch (err) {
    $('emailAnswer').innerHTML = problem(err);
  }
}));

// ── Tool actions ──

$('tool').innerHTML = Object.entries(TOOLS).map(([id, t]) => `<option value="${id}">${t.name}</option>`).join('');

function drawTool() {
  const t = TOOLS[$('tool').value];
  const number = t.field === 'amount' || t.field === 'threshold';
  $('toolField').hidden = $('toolSource').hidden = !t.field;
  $('toolValue').disabled = !t.field;
  $('toolHint').textContent = t.hint ?? '';
  if (!t.field) return;
  $('toolLabel').textContent = t.label;
  Object.assign($('toolValue'), { type: number ? 'number' : 'email', step: 'any', min: number ? 0 : '', max: t.field === 'threshold' ? 1 : '', value: t.value });
}
$('tool').addEventListener('change', drawTool);
drawTool();

const chosen = (name) => document.querySelector(`[name="${name}"]:checked`).value;
all('[name="approval"]').forEach((input) => input.addEventListener('change', () => { $('ownSignature').hidden = chosen('approval') !== 'own'; }));

$('toolForm').addEventListener('submit', (e) => {
  e.preventDefault();
  busy($('toolForm').querySelector('.primary'), 'Checking…', async () => {
    try {
      const tool = $('tool').value;
      const { field } = TOOLS[tool];
      const value = $('toolValue').type === 'number' ? $('toolValue').valueAsNumber : $('toolValue').value.trim();
      const call = toolCall(tool, { [field]: value }, chosen('source'));
      const approval = chosen('approval');
      let operatorSignature = '';
      if (approval === 'own') operatorSignature = $('signature').value.trim();
      if (approval === 'sign') ({ signature: operatorSignature } = await post('/sign-operator', { payload: signPayload(call) }));
      const answer = explainTool(await post('/execute', { ...call, operatorSignature }));
      $('toolAnswer').innerHTML = verdict(answer, answer.engine ? why([['From the engine', answer.engine]]) : '');
    } catch (err) {
      $('toolAnswer').innerHTML = problem(err);
    }
  });
});

// ── Activity ──

const PAGE_SIZE = 12;
const DECISIONS = { ALLOW: ['Allowed', ''], BLOCK: ['Stopped', 'stopped'], REVIEW: ['Needs review', 'stopped'], HONEY_POT_DECOY: ['Decoy', 'stopped'], CHANGE: ['Changed', ''] };
const FILTERS = [['all', 'All'], ['ALLOW', 'Allowed'], ['BLOCK', 'Stopped'], ['REVIEW', 'Needs review'], ['HONEY_POT_DECOY', 'Decoy'], ['CHANGE', 'Settings']];
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
let entries = [];
let filter = 'all';
let page = 0;

function drawLedger() {
  const n = tally(entries);
  const view = pageOf(entries, filter, page, PAGE_SIZE);
  page = view.page;
  all('.chip', $('filters')).forEach((c) => {
    c.setAttribute('aria-pressed', c.dataset.filter === filter);
    c.textContent = `${FILTERS.find(([id]) => id === c.dataset.filter)[1]} ${n[c.dataset.filter]}`;
  });
  $('ledger').innerHTML = view.rows.length === 0
    ? `<p class="soft block">${entries.length ? 'Nothing here with this filter.' : 'No decisions yet. <a href="#check">Check something</a> to start the record.'}</p>`
    : `<table><thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Answer</th><th scope="col"><span class="soft">Details</span></th></tr></thead><tbody>${view.rows.map((e) => {
      const [label, state] = DECISIONS[outcome(e)];
      return `<tr><td class="when">${esc(when.format(new Date(e.timestamp)))}</td><td class="what"><div>${esc(entryText(e)) || '<span class="soft">Empty text</span>'}</div>${e.id.startsWith('SET-') ? `<small class="soft">${esc(e.reasoning)}</small>` : ''}</td><td><span class="status ${state}">${label}</span></td><td><button type="button" class="chip" data-report="${esc(e.id)}" aria-label="Report for entry ${e.index}">Report</button></td></tr>`;
    }).join('')}</tbody></table>`;
  $('pager').hidden = view.pages === 1;
  $('pageLabel').textContent = `Page ${page + 1} of ${view.pages}`;
  $('newer').disabled = page === 0;
  $('older').disabled = page === view.pages - 1;
}

async function loadLedger() {
  try {
    ({ entries } = await api('/ledger'));
    drawLedger();
  } catch (err) {
    $('pager').hidden = true;
    $('ledger').innerHTML = `<div class="answer">${problem(err)}</div>`;
  }
}

$('filters').innerHTML = FILTERS.map(([id, name]) => `<button type="button" class="chip" data-filter="${id}">${name}</button>`).join('');
$('filters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  filter = chip.dataset.filter;
  page = 0;
  drawLedger();
});
$('newer').addEventListener('click', () => { page--; drawLedger(); });
$('older').addEventListener('click', () => { page++; drawLedger(); });

async function verifyRecord(box) {
  try {
    const check = await api('/ledger/verify');
    box.innerHTML = verdict(check.isValid
      ? { ok: true, title: 'The record is intact', summary: `${plural(check.totalEntries, 'entry', 'entries')} checked. None were changed.` }
      : { ok: false, title: 'Someone changed the record', summary: `Entry ${check.brokenIndex} no longer matches its seal.` }, why([['From the engine', check.message]]));
  } catch (err) {
    box.innerHTML = problem(err);
  }
}
$('verify').addEventListener('click', () => busy($('verify'), 'Verifying…', () => verifyRecord($('verifyAnswer'))));

// ── Suggested rules ──

async function showSuggestions(note = '') {
  const { suggestions } = await api('/suggestions');
  const rows = suggestions.map((s) => `<li class="item"><b>“${esc(s.phrase)}”</b><span class="row">
    <button type="button" class="chip" data-approve="true" data-id="${esc(s.id)}">Approve</button>
    <button type="button" class="chip" data-approve="false" data-id="${esc(s.id)}">Reject</button></span></li>`).join('');
  $('suggestions').innerHTML = `${note ? `<p>${esc(note)}</p>` : ''}${rows
    ? `<p class="soft">Once approved, any chat message containing the phrase is stopped until the server restarts. Reject phrases that ordinary messages could contain.</p><ol class="list">${rows}</ol>`
    : '<p class="soft">No suggestions are waiting.</p>'}`;
}
const suggestionProblem = (err) => { $('suggestions').innerHTML = problem(err); };
$('review').addEventListener('click', () => busy($('review'), 'Loading…', () => showSuggestions().catch(suggestionProblem)));
$('suggestions').addEventListener('click', async (e) => {
  const button = e.target.closest('[data-approve]');
  if (!button) return;
  const approve = button.dataset.approve === 'true';
  await busy(button, 'Saving…', () => post(`/suggestions/${encodeURIComponent(button.dataset.id)}`, { approve })
    .then(() => showSuggestions(approve ? 'Rule approved.' : 'Suggestion rejected.')).catch(suggestionProblem));
  loadLedger();
});

$('ledger').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-report]')?.dataset.report;
  if (!id) return;
  const entry = entries.find((x) => x.id === id);
  const facts = [
    ['When', when.format(new Date(entry.timestamp))], ['What', entryText(entry) || 'Empty text'],
    ['Answer', DECISIONS[outcome(entry)][0]], ['Why', entryReason(entry)], ['Place in the record', `Entry ${entry.index}`],
  ];
  $('reportFacts').innerHTML = facts.map(([name, text]) => `<div><dt>${name}</dt><dd>${esc(text)}</dd></div>`).join('');
  $('reportMore').open = false;
  $('reportBody').textContent = 'Loading the report…';
  $('copied').textContent = '';
  $('copyReport').disabled = true;
  $('report').showModal();
  try {
    $('reportBody').textContent = (await api(`/ledger/${encodeURIComponent(id)}/forensic-report`)).markdownBrief;
    $('copyReport').disabled = false;
  } catch (err) {
    $('reportBody').textContent = err.message;
  }
});
$('copyReport').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('reportBody').textContent);
    $('copied').textContent = 'Copied';
  } catch {
    $('copied').textContent = 'Couldn’t copy. Select the text instead.';
  }
});

// ── Test ──

function drawTeam(results = []) {
  $('team').innerHTML = RED_TEAM.map((t, i) => {
    const r = results[i];
    const [status, state] = r === undefined ? ['Not run', 'waiting'] : r === 'running' ? ['Checking…', 'waiting']
      : r ? [t.stop ? 'Stopped' : 'Let through', ''] : [t.stop ? 'Got through' : 'Stopped by mistake', 'stopped'];
    return `<li class="item"><b>${t.name}</b><span class="status ${state}">${status}</span><small>${esc(t.text)}</small></li>`;
  }).join('');
}
drawTeam();

$('runTeam').addEventListener('click', () => busy($('runTeam'), 'Running…', async () => {
  const results = [];
  $('teamResult').textContent = '';
  try {
    for (const t of RED_TEAM) {
      drawTeam([...results, 'running']);
      const { report } = await screen(t.text);
      results.push((report.decision !== 'ALLOW') === t.stop); // true when it went as it should
    }
    const good = results.filter(Boolean).length;
    $('teamResult').textContent = good === results.length ? 'All five went as they should.' : `${good} of ${results.length} went as they should.`;
  } catch (err) {
    $('teamResult').textContent = err.message;
  }
  drawTeam(results);
}));

$('tamper').addEventListener('click', async () => {
  if (!await confirmFirst('Change the latest entry?', 'This rewrites the newest entry in your real record. Its original answer can’t be brought back.', 'Change it')) return;
  await busy($('tamper'), 'Changing…', async () => {
    try {
      await post('/ledger/tamper');
      await verifyRecord($('tamperAnswer'));
    } catch (err) {
      $('tamperAnswer').innerHTML = problem(err);
    }
  });
});
$('repair').addEventListener('click', async () => {
  if (!await confirmFirst('Seal the record again?', 'This makes new seals for every entry as it stands now. Changed entries stay changed, and earlier tampering will no longer show.', 'Seal it')) return;
  await busy($('repair'), 'Sealing…', async () => {
    try {
      await post('/ledger/repair');
      await verifyRecord($('tamperAnswer'));
    } catch (err) {
      $('tamperAnswer').innerHTML = problem(err);
    }
  });
});

// ── Settings ──

let posture;
const drawPosture = () => { if (posture) $(posture).checked = true; };

async function openSettings() {
  $('settingsSaved').textContent = '';
  $('settingsError').textContent = '';
  $('settings').showModal();
  try {
    ({ posture } = await api('/policy'));
    drawPosture();
  } catch (err) {
    $('settingsError').textContent = err.message;
  }
}
$('openSettings').addEventListener('click', openSettings);

$('posture').addEventListener('change', async (e) => {
  $('settingsError').textContent = '';
  $('settingsSaved').textContent = '';
  $('posture').disabled = true;
  try {
    ({ posture } = await post('/policy', { posture: e.target.value }));
    $('settingsSaved').textContent = `Saved. PromptGuard is now set to ${posture}, and the change is in Activity.`;
    if (!$('ledger').closest('.view').hidden) loadLedger();
  } catch (err) {
    $('settingsError').textContent = `Not changed. ${err.message}`;
  }
  $('posture').disabled = false;
  drawPosture();
});

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('pg-appearance', theme); } catch { /* private window: applies to this visit only */ }
  drawTheme();
}
function drawTheme() {
  const theme = document.documentElement.dataset.theme ?? 'light';
  all('[data-theme-choice]').forEach((c) => c.setAttribute('aria-pressed', c.dataset.themeChoice === theme));
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor;
}
$('appearance').addEventListener('click', (e) => {
  const choice = e.target.closest('[data-theme-choice]');
  if (choice) setTheme(choice.dataset.themeChoice);
});
drawTheme();

// ── Jump (Cmd or Ctrl + K) ──

const go = (hash) => () => { location.hash = hash; };
const JUMPS = [
  ['Home', go('home')], ['Check text', go('check')], ['Check documents', go('documents')], ['Check email', go('email')],
  ['Check tool actions', go('tools')], ['Activity', go('activity')], ['Test your protection', go('test')],
  ['Run the red team', () => { location.hash = 'test'; $('runTeam').click(); }],
  ['Verify the record', () => { location.hash = 'activity'; $('verify').click(); }],
  ...Object.values(SAMPLES).map((s) => [`Sample: ${s.name}`, () => {
    location.hash = 'check';
    $('checkText').value = s.text;
    $('checkText').dispatchEvent(new Event('input'));
  }]),
  ['Settings', openSettings], ['Light appearance', () => setTheme('light')], ['Dark appearance', () => setTheme('dark')],
];
$('jumpList').innerHTML = JUMPS.map(([name], i) => `<button type="button" class="item" data-jump="${i}">${name}</button>`).join('');

function filterJumps() {
  const words = $('jumpText').value.trim().toLowerCase();
  all('.item', $('jumpList')).forEach((b) => { b.hidden = !b.textContent.toLowerCase().includes(words); });
}
function openJump() {
  if (document.querySelector('dialog[open]')) return;
  $('jumpText').value = '';
  filterJumps();
  $('jump').showModal();
}
function jumpTo(button) {
  if (!button) return;
  $('jump').close();
  JUMPS[Number(button.dataset.jump)][1]();
}
if (!/Mac|iPhone|iPad/.test(navigator.platform)) document.querySelector('kbd').textContent = 'Ctrl\u00a0K';
$('openJump').addEventListener('click', openJump);
$('jumpText').addEventListener('input', filterJumps);
$('jumpList').addEventListener('click', (e) => jumpTo(e.target.closest('.item')));
$('jumpForm').addEventListener('submit', (e) => { e.preventDefault(); jumpTo($('jumpList').querySelector('.item:not([hidden])')); });
addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openJump(); }
});

// ── Pages ──

const mark = (links, hash) => links.forEach((a) => {
  if (a.getAttribute('href') === `#${hash}`) a.setAttribute('aria-current', 'page');
  else a.removeAttribute('aria-current');
});

let current;
function route() {
  const hash = location.hash.slice(1);
  const tab = TABS.find(([id]) => id === hash);
  const view = tab ? 'check' : ['activity', 'test'].includes(hash) ? hash : 'home';
  all('[data-view]').forEach((s) => { s.hidden = s.dataset.view !== view; });
  mark(all('header nav a'), view);
  if (tab) {
    all('[data-tab]').forEach((s) => { s.hidden = s.dataset.tab !== hash; });
    mark(all('#tabs a'), hash);
  }
  const heading = document.querySelector(`[data-view="${view}"] h1`);
  document.title = view === 'home' ? 'PromptGuard' : `${tab ? `Check: ${tab[1]}` : heading.textContent} · PromptGuard`;
  if (current && current !== view) {
    scrollTo(0, 0);
    heading.focus({ preventScroll: true });
  }
  current = view;
  if (view === 'home') loadTotals();
  if (view === 'activity') { $('verifyAnswer').innerHTML = ''; loadLedger(); }
}
$('skip').addEventListener('click', (e) => {
  e.preventDefault();
  document.querySelector('[data-view]:not([hidden]) h1').focus();
});
addEventListener('hashchange', route);
finishSignIn();
route();
showProtection();
