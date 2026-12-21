import type { SessionRow, SessionView } from '../agent/console.ts';
import type { SessionList } from '../bridge/console.ts';
import type { LiveSettings } from '../acp/controls.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};

const icons: Record<string, string> = {
  panel: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3 M9 4v16',
  plus: 'M12 5v14 M5 12h14', caret: 'M6 9l6 6 6-6',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  download: 'M12 3v12 M6 9l6 6 6-6 M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  search: 'M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0',
  newTab: 'M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5 M14 3h7v7 M21 3L10 14',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2 M3 15V5a2 2 0 0 1 2-2h10',
  code: 'M7 6l-6 6 6 6 M17 6l6 6-6 6 M14 3l-4 18',
  device: 'M5 4h14a2 2 0 0 1 2 2v10H3V6a2 2 0 0 1 2-2 M1 19h22',
  folder: 'M2 7V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z',
  refresh: 'M21 5v6h-6 M3 19v-6h6 M4 8a9 9 0 0 1 16-1l1 4 M20 16a9 9 0 0 1-16 1l-1-4',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4',
  up: 'M12 20V4m-7 7 7-7 7 7', left: 'M20 12H4m7-7-7 7 7 7', down: 'M12 4v16m-7-7 7 7 7-7',
  terminal: 'M4 5l7 7-7 7 M12 19h8', chevron: 'M9 6l6 6-6 6', effort: 'M4 19v-4m5 4v-8m5 8V7m5 12V3',
  cube: 'M12 2l9 5v10l-9 5-9-5V7z M12 22V12L3 7m9 5 9-5',
  opencode: 'M4 3h16v18H4z M9 9h6v7H9z',
  claude: 'M12 2v20M2 12h20M3.3 7l17.4 10M7 3.3l10 17.4M3.3 17l17.4-10M7 20.7 17 3.3',
};
function icon(kind: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[kind] ?? icons.terminal);
  svg.append(path);
  return svg;
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((node) => node.append(icon(node.dataset.icon!)));

function setTheme(theme: string) {
  document.documentElement.dataset.theme = theme;
  $('theme').replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
  $('theme').title = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`;
}
const appearance = () => setTheme(localStorage.getItem('theme') || 'dark');
appearance();
window.addEventListener('storage', appearance);
$('theme').onclick = () => {
  localStorage.setItem('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  appearance();
};

const id = decodeURIComponent(location.pathname.split('/session/')[1] ?? '');
const key = location.hash.slice(1) || sessionStorage.getItem('telepathy') || '';
if (location.hash) {
  history.replaceState(null, '', location.pathname);
  sessionStorage.setItem('telepathy', key);
}
// Same-origin child tabs inherit sessionStorage from their opener. Never put the server key in links.
const url = (keyId: string) => `/session/${encodeURIComponent(keyId)}`;
async function api<T>(route: string, value: unknown): Promise<T> {
  const res = await fetch('/api/' + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify(value), cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(route === 'send' ? 125_000 : route === 'model' ? 36_000 : 12_000),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error ?? 'Request failed.');
  return result;
}
function notice(node: HTMLElement, message?: string) {
  node.textContent = message || '';
  node.hidden = !message;
}
function connected(error?: string) {
  $('connection').className = error ? 'off' : 'live';
  $('connection').lastElementChild!.textContent = error ? 'Disconnected' : 'Connected';
  notice($('alert'), error);
}
function problem(e: unknown): string {
  return e instanceof TypeError ? 'Connection lost. Run telepathy web to reconnect.' : (e as Error).message;
}

const states = { working: 'Working', waiting: 'Waiting', idle: 'Idle', starting: 'Starting' };
function status(row: SessionRow) {
  const node = el('span', 'status ' + row.status);
  node.append(el('i', 'dot'), states[row.status]);
  return node;
}
function badge(row: SessionRow) {
  const node = el('div', 'badge');
  node.dataset.harness = row.harness;
  node.append(icon(row.harness));
  return node;
}
const title = (row: SessionRow) => row.address.split(':').slice(1).join(':').split('@')[0] || row.description;
const deviceName = (row: SessionRow) => row.device === 'local' ? 'Local' : row.device;
const folder = (row: SessionRow) => row.cwd.split(/[/\\]/).filter(Boolean).at(-1) || row.cwd;
const info = (row: SessionRow) => `${row.label} · ${deviceName(row)}`;
const since = (time: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
};
const query = $<HTMLInputElement>('query');
const device = $<HTMLSelectElement>('device');
let filter = '';
let sessions: SessionRow[] = [];
function names(row: SessionRow) {
  const node = el('div', 'grow');
  node.append(el('span', 'agentName', title(row)), el('span', 'address', info(row)));
  return node;
}

function tableRow(row: SessionRow) {
  const line = el('div', 'grid row');
  const link = el('a', 'agent target');
  link.href = url(row.id);
  link.title = row.description + '\n' + row.address;
  link.append(badge(row), names(row));
  const path = el('div', 'folder');
  path.title = row.cwd;
  path.append(icon('folder'), el('span', 'clip', folder(row)));
  const settings = el('div');
  settings.title = [row.model, row.effort].filter(Boolean).join(' · ');
  settings.append(el('div', 'model clip', row.model ?? 'Default'));
  if (row.effort) settings.append(el('div', 'sub', row.effort));
  const time = el('time', 'time', since(row.updatedAt));
  time.dataset.id = row.id;
  time.title = new Date(row.updatedAt).toLocaleString();
  const open = el('a', 'icon');
  open.href = url(row.id);
  open.title = `Open ${title(row)} in a new tab`;
  open.setAttribute('aria-label', open.title);
  open.target = '_blank';
  open.rel = 'opener';
  open.append(icon('newTab'));
  line.append(link, status(row), path, settings, time, open);
  return line;
}

let lastList = '';
function renderList() {
  const visible = sessions.filter((row) => (!device.value || row.device === device.value) &&
    [row.address, row.label, row.model, row.cwd, row.description, row.ref, row.device].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()));
  const counts = ['', 'working', 'waiting', 'idle'].map((key) => {
    const n = visible.filter((item) => !key || item.status === key || (key === 'working' && item.status === 'starting')).length;
    const label = states[key as keyof typeof states] ?? 'All';
    const button = el('button', '', label);
    button.append(el('span', '', String(n)));
    button.setAttribute('aria-pressed', String(filter === key));
    button.onclick = () => {
      filter = key;
      renderList();
      $('statuses').querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true });
    };
    return button;
  });
  $('statuses').replaceChildren(...counts);
  const items = visible.filter((item) => !filter || item.status === filter || (filter === 'working' && item.status === 'starting'));
  $('rows').replaceChildren(...items.map(tableRow));
  $('empty').hidden = !!items.length;
  $('example').hidden = !!sessions.length;
  $('emptyTitle').textContent = sessions.length ? 'No matching sessions' : 'No active sessions';
  $('emptyText').textContent = sessions.length ? 'Try another search or status.' : 'Start an ACP session from your terminal.';
  $('count').textContent = `${items.length} session${items.length === 1 ? '' : 's'}`;
}
const sideQuery = $<HTMLInputElement>('sideQuery');
function sidebar() {
  $('sideCount').textContent = String(sessions.length);
  const links: HTMLElement[] = [];
  const query = sideQuery.value.toLowerCase();
  const matches = sessions.filter((row) => [row.address, row.label, row.cwd, row.description, row.device].join(' ').toLowerCase().includes(query));
  for (const [label, group] of [['Needs permission', ['waiting']], ['Working', ['working', 'starting']], ['Idle', ['idle']]] as const) {
    const rows = matches.filter((row) => group.some((status) => status === row.status));
    if (!rows.length) continue;
    links.push(el('div', 'section-title', label));
    for (const row of rows) {
      const link = el('a', 'side ' + row.status);
      link.href = url(row.id);
      link.title = `${row.address} · ${states[row.status]}\n${row.cwd}`;
      if (row.id === id) link.setAttribute('aria-current', 'page');
      link.append(el('span', 'grow clip', row.address), el('i', 'dot'));
      links.push(link);
    }
  }
  if (!links.length && query) links.push(el('div', 'section-title', 'No matching sessions'));
  $('switcher').replaceChildren(...links);
}
const narrow = matchMedia('(max-width: 900px)');
function showRail(open: boolean) {
  document.body.classList.toggle('collapsed', !narrow.matches && !open);
  document.body.classList.toggle('expanded', narrow.matches && open);
  $('shade').hidden = !narrow.matches || !open;
}
narrow.onchange = () => showRail(!narrow.matches);
$('openRail').onclick = () => showRail(true);
$('closeRail').onclick = $('shade').onclick = () => showRail(false);
sideQuery.oninput = sidebar;
$('find').onclick = () => {
  sideQuery.hidden = !sideQuery.hidden;
  if (!sideQuery.hidden) sideQuery.focus();
  else {
    sideQuery.value = '';
    sidebar();
  }
};
function menu(button: string, panel: string, open: boolean) {
  $(button).setAttribute('aria-expanded', String(open));
  $(panel).hidden = !open;
}
$('identity').onclick = () => menu('identity', 'info', !!$('info').hidden);
$('plus').onclick = () => menu('plus', 'more', !!$('more').hidden);
document.addEventListener('click', (e) => {
  const target = e.target as Node;
  if (!$('identity').contains(target)) menu('identity', 'info', false);
  if (!$('plus').contains(target)) menu('plus', 'more', false);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  menu('identity', 'info', false);
  menu('plus', 'more', false);
  if (narrow.matches) showRail(false);
});
let listing = false;
async function loadList() {
  if (listing) return;
  listing = true;
  try {
    const data = await api<SessionList>('list', {});
    sessions = data.sessions;
    if (!id) {
      connected();
      $('notices').replaceChildren(...data.notices.map((msg) => el('p', '', msg)));
    }
    const next = JSON.stringify(sessions.map(({ updatedAt, ...rest }) => rest));
    if (next !== lastList) {
      lastList = next;
      sidebar();
      if (id) return;
      const old = device.value;
      const all = [...new Set(sessions.map((s) => s.device))];
      device.replaceChildren(new Option('All devices', ''), ...all.map((d) => new Option(d === 'local' ? 'Local' : d, d)));
      if (all.includes(old)) device.value = old;
      renderList();
    } else {
      document.querySelectorAll<HTMLElement>('.row time').forEach((time) => {
        const session = sessions.find((row) => row.id === time.dataset.id);
        if (session) {
          time.title = new Date(session.updatedAt).toLocaleString();
          time.textContent = since(session.updatedAt);
        }
      });
    }
  } catch (e) {
    if (!id) connected(problem(e));
  } finally { listing = false; }
}

query.oninput = renderList;
device.onchange = renderList;
$('refresh').onclick = () => { lastList = ''; void loadList(); };
window.addEventListener('keydown', (event) => {
  if (!id && event.key === '/' && event.target !== query) {
    event.preventDefault();
    query.focus();
  }
  if (event.key === 'Escape' && event.target === query) {
    query.value = '';
    renderList();
    query.blur();
  }
});

// Render a small safe subset of Markdown with DOM text nodes. Transcripts may contain tool output,
// arbitrary HTML and URLs. They must never initiate network requests, navigation or scripts.
function prose(text: string) {
  const block = el('div', 'prose');
  for (const [i, part] of text.split(/^```[^\n]*$/m).entries()) {
    if (i % 2) {
      block.append(el('pre', '', part.replace(/^\n|\n$/g, '')));
      continue;
    }
    for (const token of part.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
      if (/^`[^`\n]+`$/.test(token)) block.append(el('code', '', token.slice(1, -1)));
      else if (/^\*\*[^*\n]+\*\*$/.test(token)) block.append(el('strong', '', token.slice(2, -2)));
      else block.append(token);
    }
  }
  return block;
}
function toolActivity(data: string[]) {
  const details = el('details', 'tools');
  const summary = el('summary', 'toolsummary');
  const count = data.filter((s) => s.startsWith('- tool:')).length;
  const last = data.at(-1)?.replace(/^\s*- (?:tool: )?/, '') ?? '';
  const arrow = icon('chevron');
  arrow.classList.add('chevron');
  summary.append(arrow, icon('terminal'), el('span', 'clip', count > 1 ? `${count} tool calls · ${last}` : last));
  details.append(summary, el('pre', '', data.join('\n')));
  return details;
}

function readTranscript(text: string) {
  const nodes: HTMLElement[] = [];
  let author = '', time = '', lines: string[] = [], tools: string[] = [];
  function flush() {
    const body = lines.join('\n').trim();
    lines = [];
    if (!body) return;
    let message = body;
    let label = author;
    const wrapped = /^<telepathy-peer-message [^>]+>/.test(body);
    if (wrapped) {
      const sender = /\breply-to="([^"]+)"/.exec(body)?.[1];
      if (sender) label = sender;
      const split = body.indexOf('\n\n');
      message = (split < 0 ? body : body.slice(split + 2)).replace(/\s*<\/telepathy-peer-message>$/, '');
    }
    const group = el('article', 'entry' + (author === 'You' ? ' user' : wrapped || author === 'Message' ? ' peer' : ''));
    if (time) group.title = time;
    if (label && (wrapped || author === 'Message')) {
      const speaker = el('div', 'speaker', label);
      speaker.append(el('small', '', time));
      group.append(speaker);
    }
    if (!nodes.length && time) nodes.push(el('div', 'timestamp', time));
    group.append(prose(message));
    if (author !== 'You' && !wrapped && label) {
      const copy = el('button', 'icon replyCopy');
      copy.title = 'Copy response';
      copy.setAttribute('aria-label', copy.title);
      copy.append(icon('copy'));
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(message);
          feedback('Response copied.');
        } catch { feedback('Copy unavailable. Select the text to copy it.', true); }
      };
      group.append(copy);
    }
    nodes.push(group);
  }
  function flushTools() {
    if (tools.length) nodes.push(toolActivity(tools));
    tools = [];
  }
  for (const line of text.split('\n')) {
    if (/^(?:- tool:|  - .+: (?:completed|failed)$)/.test(line)) {
      flush();
      tools.push(line);
      continue;
    }
    if (line.trim()) flushTools();
    const header = /^## (.{1,200}) · (\d{1,2}:\d\d[^\n]*)$/.exec(line);
    if (header) {
      flush();
      author = header[1];
      time = header[2];
    } else if (/^(?:# .+ agent: |# Resumed by a message |Started by |— (?:turn ended|stopped|not resumed)|> (?:Reported to |Not delivered|Settings change|Applied |Sending that result)|- (?:permission requested|reviewing|allowed without asking):)/.test(line)) {
      flush();
      author = time = '';
      if (!/^(?:— turn ended: end_turn|# .+ agent: |Started by |# Resumed by a message |> Reported to )/.test(line)) {
        nodes.push(el('div', 'event', line.replace(/^[>#] /, '')));
      }
    } else lines.push(line);
  }
  flush();
  flushTools();
  return nodes;
}

const feed = $('scroll');
const message = $<HTMLTextAreaElement>('message');
const send = $<HTMLButtonElement>('send');
const model = $<HTMLSelectElement>('model');
const effort = $<HTMLSelectElement>('effort');
let raw = false, following = true, sending = false, updating = false, enabled = false;
let start = 0, end = 0, transcript = '', row: SessionRow | undefined;
let lastSettings = '', lastHeader = '', loading = false;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
function latest() {
  following = true;
  feed.scrollTop = feed.scrollHeight;
  $('latest').hidden = true;
}
feed.onscroll = () => {
  following = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 50;
  $('latest').hidden = following;
};
$('latest').onclick = latest;
function renderTranscript(prepend = false) {
  const root = $('conversation');
  const height = feed.scrollHeight;
  const position = feed.scrollTop;
  const open = new Set([...root.querySelectorAll('details[open]')].map((item) => item.textContent));
  if (raw) root.replaceChildren(el('pre', '', transcript));
  else {
    const nodes = readTranscript(transcript);
    // Keep existing nodes (including selections and expanded tool groups) on streaming updates.
    for (const [i, node] of nodes.entries()) {
      const existing = root.children[i];
      if (!existing) root.append(node);
      else if (existing.className !== node.className || existing.tagName !== node.tagName || existing.textContent !== node.textContent) {
        if (node instanceof HTMLDetailsElement && (open.has(node.textContent) || existing.matches('details[open]'))) node.open = true;
        existing.replaceWith(node);
      }
    }
    while (root.children.length > nodes.length) root.lastElementChild!.remove();
  }
  const blank = !start && !root.children.length && row?.status === 'idle';
  $('welcome').hidden = !blank;
  $('session').classList.toggle('blank', blank);
  if (blank && row) $('welcomeMeta').textContent = `${row.label} · ${folder(row)}`;
  $('older').hidden = !start;
  if (prepend) feed.scrollTop = position + feed.scrollHeight - height;
  else if (following) latest();
}
$('raw').onclick = () => {
  raw = !raw;
  $('raw').setAttribute('aria-pressed', String(raw));
  $('raw').title = raw ? 'Show conversation' : 'Show raw transcript';
  $('raw').setAttribute('aria-label', $('raw').title);
  renderTranscript();
};
function feedback(text: string, error = false) {
  $('feedback').className = error ? 'error' : '';
  clearTimeout(feedbackTimer);
  notice($('feedback'), text);
  if (!error && text) feedbackTimer = setTimeout(() => notice($('feedback')), 4000);
}
$('copy').onclick = async () => {
  if (!row) return;
  const command = 'telepathy web ' + row.address;
  try {
    await navigator.clipboard.writeText(command);
    feedback('Copied the command to reopen this session.');
  } catch { feedback(command); }
};
function buttons() {
  send.disabled = !enabled || sending || updating || !message.value.trim();
  message.disabled = !enabled;
}
$('download').onclick = async () => {
  if (!row) return;
  try {
    const parts: string[] = [];
    let cursor = 0, size = 0;
    do {
      const part = (await api<SessionView>('view', { id, after: cursor })).transcript;
      if (!cursor) size = part.size;
      if (part.end <= cursor && cursor < size) throw new Error('Transcript changed. Try again.');
      parts.push(part.text);
      cursor = part.end;
    } while (cursor < size);
    const link = el('a');
    link.href = URL.createObjectURL(new Blob(parts, { type: 'text/markdown' }));
    link.download = title(row) + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  } catch (e) { feedback(problem(e), true); }
};
function settingsUI(settings: LiveSettings | undefined) {
  const next = JSON.stringify([settings, row?.model, row?.effort, enabled, updating]);
  if (lastSettings === next) return;
  lastSettings = next;
  const fixed: string[] = [];
  for (const selector of [model, effort]) {
    const name = selector === model ? 'model' : 'effort';
    const field = $(name + 'Field');
    const config = settings?.offer[name];
    const current = config?.current ?? row?.[name];
    field.hidden = !config?.choices.length;
    if (field.hidden) {
      if (current) fixed.push(current);
      continue;
    }
    const labels = new Set<string>();
    const repeated = new Set<string>();
    for (const { name } of config!.choices) {
      if (!name) continue;
      if (labels.has(name)) repeated.add(name);
      labels.add(name);
    }
    const choices = config!.choices.map((choice) => {
      const option = new Option(choice.name && !repeated.has(choice.name) ? choice.name : choice.value, choice.value);
      option.title = choice.value;
      return option;
    });
    if (!choices.some((opt) => opt.value === current)) {
      const active = new Option(current ?? 'Default', current ?? '');
      active.disabled = true;
      choices.unshift(active);
    }
    selector.replaceChildren(...choices);
    selector.value = current ?? '';
    selector.disabled = updating || !!settings?.pending || !enabled;
    selector.title = current || 'Use the adapter default';
  }
  $('fixed').textContent = fixed.join(' · ');
  const note = row?.legacy ? 'Older host · peer messages only' : row?.parent ? `Reports to ${row.parent}` :
    !settings?.offer.model?.choices.length ? 'Model set by the adapter' : '';
  $('settingsNote').textContent = note;
}
function showView(view: SessionView, earlier: boolean) {
  row = view.row;
  const head = JSON.stringify([row.address, row.status, row.cwd, row.parent, row.description]);
  if (head !== lastHeader) {
    lastHeader = head;
    document.title = title(row) + ' · Telepathy';
    $('name').textContent = title(row);
    $('name').title = row.address;
    message.placeholder = `Message ${row.label}`;
    $('status').replaceChildren(status(row));
    $('meta').textContent = [row.address, info(row), row.cwd, row.ref, row.parent && `Started by ${row.parent}`].filter(Boolean).join('\n');

    $('waiting').hidden = row.status !== 'working';
    if (row.status !== 'idle') {
      $('welcome').hidden = true;
      $('session').classList.remove('blank');
    }
  }
  const { settings, permission } = view;
  const waiting = permission && (row.origin === 'cli'
    ? `Permission needed for ${permission.label}. Use telepathy answer-permission ${row.address} ${permission.id} allow or deny.`
    : `Waiting for permission from ${row.parent ?? 'the terminal'} · ${permission.label}`);
  const change = settings?.pending && `Applying ${[settings.pending.model, settings.pending.effort].filter(Boolean).join(' · ')} between turns…`;
  const queued = settings?.awaiting ? `${settings.awaiting} message${settings.awaiting === 1 ? '' : 's'} awaiting acceptance` : '';
  notice($('sessionNote'), [waiting, change || settings?.error, queued].filter(Boolean).join(' · '));
  enabled = row.status !== 'starting';
  buttons();
  settingsUI(settings);
  const chunk = view.transcript;
  if (earlier) {
    start = chunk.start;
    transcript = chunk.text + transcript;
    renderTranscript(true);
  } else if (chunk.start !== end || !end || chunk.text) {
    if (chunk.start !== end || !end) {
      transcript = '';
      start = chunk.start;
    }
    transcript += chunk.text;
    end = chunk.end;
    renderTranscript();
  }
}

async function refresh(earlier = false) {
  if (loading) return;
  loading = true;
  try {
    const range = earlier ? { before: start } : end ? { after: end } : {};
    const data = await api<SessionView>('view', { id, ...range });
    connected();
    showView(data, earlier);
  } catch (e) {
    enabled = false;
    buttons();
    model.disabled = effort.disabled = true;
    lastSettings = '';
    connected(problem(e));
  } finally { loading = false; }
}
$('older').onclick = () => void refresh(true);
async function changeModel(selector: HTMLSelectElement) {
  const value = selector.value;
  if (!value || updating) return;
  updating = true;
  buttons();
  model.disabled = effort.disabled = true;
  feedback('Updating settings…');
  try {
    const result = await api<{ text: string }>('model', { id, [selector.id]: value });
    feedback(result.text);
  } catch (e) { feedback(problem(e), true); }
  finally {
    updating = false;
    lastSettings = '';
    await refresh();
    buttons();
  }
}
model.onchange = () => void changeModel(model);
effort.onchange = () => void changeModel(effort);
$('composer').onsubmit = async (event) => {
  event.preventDefault();
  if (send.disabled) return;
  const text = message.value;
  sending = true;
  buttons();
  feedback('Sending…');
  try {
    const result = await api<{ text: string; pending?: boolean }>('send', { id, message: text });
    if (message.value === text) message.value = '';
    feedback(result.pending || row?.legacy ? result.text : '');
    following = true;
    await refresh();
  } catch (e) { feedback(problem(e), true); }
  finally {
    sending = false;
    buttons();
    message.focus();
  }
};
message.oninput = buttons;
message.onkeydown = (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $<HTMLFormElement>('composer').requestSubmit();
  }
};

if (id) {
  $('session').hidden = $('toolsBar').hidden = $('detail').hidden = false;
  $('pageName').hidden = true;
  $<HTMLAnchorElement>('popout').href = url(id);
  void refresh();
} else {
  $('dashboard').hidden = false;
  document.querySelector('.back')?.setAttribute('aria-current', 'page');
}
void loadList();
// A background transcript tab keeps the shared server alive, without fetching transcripts while hidden.
setInterval(() => { if (document.hidden && key) void api('ping', {}).catch(() => {}); }, 5 * 60_000);
setInterval(() => { if (!document.hidden) void loadList(); }, id ? 5500 : 3000);
if (id) setInterval(() => { if (!document.hidden) void refresh(); }, 1200);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void loadList();
  if (id) void refresh();
});
