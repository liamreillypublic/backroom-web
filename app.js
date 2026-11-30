// Backroom for any phone with a browser (made for Android): the screens.
//
// It is one more phone in the house. It joins with a code from a phone that is in, keeps the
// whole house on this phone, and counts exactly as the iPhone app does (see core/).
//
// The scan rule is kept here: taking, adding and fixing are only offered at a location whose
// label was scanned, or whose address was typed, in this visit. Found by searching, a
// location is for looking.

import { CLOUD } from './config.js';
import * as store from './store.js';
import * as sync from './core/sync.js';
import * as actions from './core/actions.js';

const PURPOSES = [['shelfSpot', 'Shelf spot'], ['bin', 'Bin'], ['drawer', 'Drawer'], ['cabinet', 'Cabinet'], ['floorOrWall', 'Floor or wall'], ['other', 'Other']];
const CATEGORIES = [
  'Kitchen', 'Food & pantry', 'Cleaning', 'Tools & hardware', 'Electronics & cables', 'Seasonal & holiday', 'Clothing',
  'Bedding & linens', 'Outdoor & garden', 'Sports & camping', 'Automotive', 'Paper & office', 'Toys & games',
  'Books & media', 'Health & beauty', 'Baby & kids', 'Pet supplies', 'Decor & furniture', 'Keepsakes', 'Other',
];

const app = {
  state: sync.newState(),
  api: null,
  isDemo: false,
  /** What is on screen: { name: 'home' | 'location' | 'settings', id? }. */
  view: { name: 'home' },
  /** The location whose label was scanned in this visit. Leaving its screen gives it up. */
  unlocked: null,
  syncing: false,
  wantsSync: null,
  thumbs: new Map(),
  query: '',
};

// ---------- small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

const house = () => sync.houseOf(app.state);
const me = () => app.state.identity?.device;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function dayWords(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/** "2 expired 1 Dec 2026" or "2 by 1 Dec 2026": the soonest dated batch, if there is one. */
function expiryWords(batches) {
  const dated = batches.find((batch) => batch.expiresOn);
  if (!dated) return null;
  const expired = dated.expiresOn < today();
  return { text: `${dated.quantity} ${expired ? 'expired' : 'by'} ${dayWords(dated.expiresOn)}`, expired };
}

function syncWords() {
  if (app.syncing) return 'Syncing…';
  if (app.state.problem) return app.state.problem;
  if (!app.state.lastSyncedAt) return 'Not synced yet';
  const when = new Date(app.state.lastSyncedAt);
  const sameDay = when.toDateString() === new Date().toDateString();
  return `Synced ${when.toLocaleString(undefined, sameDay ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

// ---------- keeping and syncing ----------

async function persist() {
  if (app.isDemo) return;
  try { await store.save('state', app.state); } catch { /* nothing more to do: it is still on screen */ }
}

async function syncNow() {
  if (!sync.isIn(app.state) || app.syncing) return;
  app.syncing = true;
  paintSyncLine();
  let received = 0;
  try {
    received = (await sync.sync(app.state, app.api)).received;
  } catch { /* the reason is kept in state.problem and shown */ }
  app.syncing = false;
  await persist();
  // Something arrived from another phone: show it. Otherwise only the line under the title changes.
  if (received > 0 && !document.querySelector('dialog[open]')) render(); else paintSyncLine();
}

/** Syncs a moment from now. A run of changes is one sync; no screen ever waits for it. */
function syncSoon(delay = 1500) {
  clearTimeout(app.wantsSync);
  app.wantsSync = setTimeout(syncNow, delay);
}

/** Keeps what an action made, shows it, and sends it soon. */
function did(made) {
  sync.keep(app.state, made);
  persist();
  render();
  syncSoon();
}

function act(name, input) {
  return actions[name](house(), { device: me(), now: Date.now(), ...input });
}

// ---------- pictures ----------

/** A small picture for an item, fetched once from the cloud and kept on the phone. */
function thumb(item) {
  const box = el('div', { class: 'thumb', 'aria-hidden': 'true' });
  if (!item.photo) return box;
  const kept = app.thumbs.get(item.photo);
  if (typeof kept === 'string') {
    box.append(el('img', { src: kept, alt: '' }));
  } else if (kept === undefined && sync.isIn(app.state) && typeof app.api.photo === 'function') {
    app.thumbs.set(item.photo, null);
    app.api.photo(me(), app.state.identity.secret, item.photo, false).then((address) => {
      if (!address) return;
      app.thumbs.set(item.photo, address);
      if (!app.isDemo) store.save('thumbs', Object.fromEntries([...app.thumbs].filter(([, value]) => typeof value === 'string').slice(-400)));
      if (box.isConnected) box.replaceChildren(el('img', { src: address, alt: '' }));
    }).catch(() => app.thumbs.delete(item.photo));
  }
  return box;
}

// ---------- scanning ----------

/** Opens the camera and hands back the first QR code it reads. Null if cancelled or it cannot scan here. */
function scan(title) {
  return new Promise((resolve) => {
    const video = el('video', { playsinline: true, muted: true });
    const note = el('p', { class: 'note', id: 'scan-note', text: 'Point the camera at the code.' });
    const dialog = el('dialog', { class: 'scanner', id: 'scanner' },
      el('h2', { text: title }), video, note,
      el('button', { class: 'plain', id: 'scan-cancel', onclick: () => finish(null), text: 'Cancel' }));
    let stream = null;
    let timer = null;
    function finish(value) {
      clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
    document.body.append(dialog);
    dialog.showModal();
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
      note.textContent = "This browser can't scan codes. Type it in instead.";
      video.remove();
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then(async (media) => {
      stream = media;
      video.srcObject = media;
      await video.play();
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      timer = setInterval(async () => {
        try {
          const [found] = await detector.detect(video);
          if (found?.rawValue) finish(found.rawValue);
        } catch { /* a frame that could not be read: the next one will be */ }
      }, 250);
    }).catch(() => {
      note.textContent = "The camera isn't allowed here. Allow it for this page, or type it in instead.";
      video.remove();
    });
  });
}

// ---------- screens ----------

function header(title, back) {
  return el('header', {},
    back ? el('button', { class: 'plain', id: 'back', onclick: back, text: '‹ Back' }) : el('span', {}),
    el('h1', { text: title }),
    back ? el('span', {}) : el('button', { class: 'plain', id: 'open-settings', onclick: () => go({ name: 'settings' }), text: 'Settings' }));
}

function paintSyncLine() {
  const line = document.getElementById('sync-line');
  if (!line) return;
  line.textContent = syncWords();
  line.className = app.state.problem && !app.syncing ? 'sync problem' : 'sync';
}

function go(view) {
  // Leaving a location gives its scan up: the next change there needs a new one.
  if (view.name !== 'location' || view.id !== app.unlocked) app.unlocked = null;
  app.view = view;
  render();
  window.scrollTo(0, 0);
}

function render() {
  const root = document.getElementById('app');
  const screens = { home: homeScreen, location: locationScreen, settings: settingsScreen };
  const screen = !sync.isIn(app.state) || (app.state.wasRemoved && app.view.name === 'join')
    ? joinScreen()
    : (screens[app.view.name] ?? homeScreen)();
  root.replaceChildren(...screen);
  paintSyncLine();
}

// ----- join -----

function joinScreen() {
  const code = el('textarea', { id: 'join-code', rows: 3, placeholder: 'Or type the code here', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const name = el('input', { id: 'join-name', value: app.state.identity?.name ?? 'Android phone', placeholder: "Name, like Mom's phone" });
  const problem = el('p', { class: 'problem', id: 'join-problem', role: 'alert' });
  const button = el('button', { class: 'big', id: 'join-go', text: 'Join' });
  async function join(text) {
    problem.textContent = '';
    button.disabled = true;
    button.textContent = 'Joining…';
    try {
      await sync.join(app.state, app.api, { invite: text, name: name.value });
      await persist();
      app.view = { name: 'home' };
      render();
    } catch (error) {
      problem.textContent = error?.message ?? "That didn't work. Try again.";
      button.disabled = false;
      button.textContent = 'Join';
    }
  }
  button.addEventListener('click', () => join(code.value));
  return [
    el('header', {}, el('span', {}), el('h1', { text: 'Backroom' }), el('span', {})),
    el('main', {},
      app.state.wasRemoved && el('p', { class: 'banner', id: 'removed', text: 'This phone was removed from the house. Join again with a new code.' }),
      el('section', { class: 'card' },
        el('h2', { text: 'Join a house' }),
        el('p', { text: 'On a phone that is already in the house, open Backroom, Settings, Add a phone. Then scan the code it shows.' }),
        el('button', {
          class: 'big', id: 'join-scan', text: 'Scan the code',
          onclick: async () => {
            const scanned = await scan('Scan the code');
            if (scanned) { code.value = scanned; join(scanned); }
          },
        }),
        code,
        el('label', { for: 'join-name', text: "This phone's name" }), name,
        button, problem,
        el('p', { class: 'note', text: 'A code works once, and for 10 minutes.' }))),
  ];
}

// ----- home -----

function undoRow(current) {
  const action = actions.undoable(current, { device: me(), now: Date.now() });
  if (!action) return null;
  const problem = el('p', { class: 'problem', id: 'undo-problem', role: 'alert' });
  return el('section', { class: 'card undo', id: 'undo-row' },
    el('div', {}, el('p', { class: 'small', text: 'Last change' }), el('p', { class: 'strong', id: 'undo-what', text: undoWords(action) })),
    el('button', {
      id: 'undo', text: 'Undo',
      onclick: () => {
        try { did(act('undo', { action })); } catch (error) { problem.textContent = error.message; }
      },
    }),
    problem);
}

/** One action in a line: "Took 4 × Mason jars, quart, Garage B4". */
function undoWords(action) {
  const [first, second] = action.parts;
  if (!first) return 'A change';
  if (action.kind === 'move' && action.parts.length === 2 && first.item.id === second.item.id) {
    const [out, into] = first.delta < 0 ? [first, second] : [second, first];
    return `Moved ${Math.abs(out.delta)} × ${out.item.name}, ${out.location.address} to ${into.location.address}`;
  }
  if (action.parts.length > 1) return `${action.parts.length} changes`;
  const amount = Math.abs(first.delta);
  const thing = `${first.item.name}, ${first.location.address}`;
  return {
    add: `Added ${amount} × ${thing}`, take: `Took ${amount} × ${thing}`, discard: `Threw out ${amount} × ${thing}`,
  }[action.kind] ?? `Count fixed (${first.delta > 0 ? '+' : '−'}${amount}): ${thing}`;
}

function placeLine(current, item, place) {
  const host = current.parkedAt(place.location.id);
  return el('button', {
    class: 'row place', dataset: { address: place.location.address },
    onclick: () => go({ name: 'location', id: place.location.id }),
  },
    el('span', { class: 'address', text: place.location.address }),
    el('span', { class: 'grow small', text: [place.location.nickname, host && `on ${host.address}`].filter(Boolean).join(' · ') }),
    el('span', { class: 'count', text: item.isWholeBin ? '1 set' : `${place.quantity} ${item.unit}` }));
}

function searchResults(current) {
  const hits = current.search(app.query);
  if (!app.query.trim()) return [];
  if (hits.length === 0) return [el('p', { class: 'note', id: 'no-hits', text: 'Nothing in Backroom matches that.' })];
  return hits.slice(0, 30).map(({ item, places }) =>
    el('section', { class: 'card hit', dataset: { item: item.name } },
      el('div', { class: 'row' }, thumb(item),
        el('div', { class: 'grow' }, el('p', { class: 'strong', text: item.name }), item.details && el('p', { class: 'small', text: item.details }))),
      places.length === 0 ? el('p', { class: 'note', text: 'None left.' }) : places.map((place) => placeLine(current, item, place))));
}

function homeScreen() {
  const current = house();
  const problem = el('p', { class: 'problem', id: 'address-problem', role: 'alert' });
  const address = el('input', { id: 'address', placeholder: 'Or type an address, like pantry a1', autocapitalize: 'off', autocomplete: 'off', enterkeyhint: 'go' });
  const results = el('div', { id: 'results' }, searchResults(current));
  const rest = el('div', { id: 'home-rest', hidden: Boolean(app.query.trim()) });

  function openByLabel(text) {
    const location = current.findByLabel(text);
    if (location) return openUnlocked(location);
    problem.textContent = /^BR1:/i.test(String(text).trim()) ? "That label's location isn't in this house." : 'That is not a Backroom label.';
  }
  function openByAddress() {
    const found = current.findByAddress(address.value);
    if (found.length === 1) return openUnlocked(found[0]);
    problem.textContent = found.length > 1 ? 'Two places have that address. Scan the label instead.' : 'No location with that address.';
  }
  address.addEventListener('keydown', (event) => { if (event.key === 'Enter') openByAddress(); });

  const search = el('input', { id: 'search', type: 'search', value: app.query, placeholder: 'Find something…', autocapitalize: 'off', autocomplete: 'off' });
  search.addEventListener('input', () => {
    app.query = search.value;
    results.replaceChildren(...searchResults(house()));
    rest.hidden = Boolean(app.query.trim());
  });

  const recent = current.history(8);
  // (An undo row is only there when there is something to take back.)
  rest.append(...[
    el('section', { class: 'card' },
      el('button', {
        class: 'big scan', id: 'scan', text: 'SCAN A LABEL',
        onclick: async () => { problem.textContent = ''; const text = await scan('Scan a label'); if (text) openByLabel(text); },
      }),
      el('div', { class: 'row' }, address, el('button', { id: 'address-go', text: 'Open', onclick: openByAddress })),
      problem),
    undoRow(current),
    el('section', { class: 'card' },
      el('h2', { text: 'Recent' }),
      recent.length === 0 && el('p', { class: 'note', text: 'Nothing yet.' }),
      recent.map((line) => el('div', { class: 'row recent' },
        el('span', { class: line.delta < 0 ? 'delta down' : 'delta up', text: `${line.delta > 0 ? '+' : '−'}${Math.abs(line.delta)}` }),
        el('div', { class: 'grow' }, el('p', { class: 'strong', text: line.item.name }),
          el('p', { class: 'small', text: [line.location.address, sync.isIn(app.state) && line.device && String(line.device).toLowerCase() !== String(me()).toLowerCase() && 'another phone'].filter(Boolean).join(' · ') }))))),
  ].filter(Boolean));

  return [
    header(app.state.identity?.houseName ?? 'Backroom'),
    el('p', { id: 'sync-line', class: 'sync' }),
    el('main', {}, el('section', { class: 'card' }, search), results, rest),
  ];
}

// ----- a location -----

function openUnlocked(location) {
  app.unlocked = location.id;
  // The first scan of a label is noted, as on the iPhone, so the house knows it has been used.
  if (!location.firstScannedAt && location.purpose) {
    sync.keep(app.state, act('firstScan', { location: location.id }));
    persist();
    syncSoon();
  }
  go({ name: 'location', id: location.id });
}

/** A number box with minus and plus. Returns the element and a way to read it. */
function numberBox(id, start) {
  const input = el('input', { id, inputmode: 'numeric', pattern: '[0-9]*', value: String(start) });
  const step = (by) => { input.value = String(Math.max(0, (Number(input.value) || 0) + by)); };
  return {
    node: el('div', { class: 'row number' },
      el('button', { class: 'round', id: `${id}-minus`, 'aria-label': 'Fewer', text: '−', onclick: () => step(-1) }),
      input,
      el('button', { class: 'round', id: `${id}-plus`, 'aria-label': 'More', text: '+', onclick: () => step(1) })),
    read: () => input.value.trim(),
  };
}

/** A small sheet that asks one thing and does it. What cannot be done is said in the sheet. */
function sheet(title, body, confirmWords, onConfirm) {
  const problem = el('p', { class: 'problem', id: 'sheet-problem', role: 'alert' });
  const dialog = el('dialog', { class: 'sheet', id: 'sheet' },
    el('h2', { text: title }), body, problem,
    el('div', { class: 'row' },
      el('button', { class: 'plain', id: 'sheet-cancel', text: 'Cancel', onclick: () => close() }),
      el('button', {
        class: 'big', id: 'sheet-ok', text: confirmWords,
        onclick: () => {
          try {
            const made = onConfirm();
            close();
            did(made);
          } catch (error) {
            problem.textContent = error?.message ?? "That didn't save. Try again.";
          }
        },
      })));
  function close() { dialog.close(); dialog.remove(); }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  document.body.append(dialog);
  dialog.showModal();
}

function itemActions(line, location) {
  const { item } = line;
  const choose = el('dialog', { class: 'sheet', id: 'actions' },
    el('h2', { text: item.name }),
    el('p', { class: 'small', text: [item.details, `${line.quantity} ${item.unit} here`].filter(Boolean).join(' · ') }));
  const close = () => { choose.close(); choose.remove(); };
  const option = (id, words, open) => el('button', { class: 'big quiet', id, text: words, onclick: () => { close(); open(); } });
  if (item.isWholeBin) {
    choose.append(el('p', { class: 'note', text: 'One entry for the whole bin. It is described, not counted. Change it on the iPhone.' }));
  } else {
    choose.append(
      option('action-take', 'Take some', () => {
        const box = numberBox('qty', 1);
        sheet(`Take ${item.name}`, [box.node, el('p', { class: 'small', id: 'qty-hint', text: `1 to ${line.quantity} ${item.unit}` })], 'Take',
          () => act('take', { item: item.id, location: location.id, quantity: box.read() }));
      }),
      option('action-add', 'Add more', () => {
        const box = numberBox('qty', 1);
        const date = el('input', { id: 'expires', type: 'date' });
        sheet(`Add more ${item.name}`, [box.node, el('label', { for: 'expires', text: 'Expires (leave empty if it does not)' }), date], 'Add',
          () => act('addMore', { item: item.id, location: location.id, quantity: box.read(), expiresOn: date.value }));
      }),
      option('action-fix', 'Fix the count', () => {
        const box = numberBox('qty', line.quantity);
        sheet(`How many ${item.name} are really here?`, [box.node], 'Set the count',
          () => act('fixCount', { item: item.id, location: location.id, to: box.read() }));
      }),
      option('action-throw', 'Throw some out', () => {
        const box = numberBox('qty', 1);
        sheet(`Throw out ${item.name}`, [box.node], 'Throw out',
          () => act('throwOut', { item: item.id, location: location.id, quantity: box.read() }));
      }));
  }
  choose.append(el('button', { class: 'plain', id: 'actions-cancel', text: 'Cancel', onclick: close }));
  choose.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  document.body.append(choose);
  choose.showModal();
}

function addItemSheet(location) {
  const current = house();
  const name = el('input', { id: 'new-name', placeholder: 'Name, like Mason jars, quart', autocomplete: 'off', list: 'known-items' });
  const known = el('datalist', { id: 'known-items' }, current.items.filter((item) => !item.isWholeBin).map((item) => el('option', { value: item.name })));
  const unit = el('input', { id: 'new-unit', value: 'each', autocapitalize: 'off', placeholder: 'Counted in, like jars or rolls' });
  const category = el('select', { id: 'new-category' }, CATEGORIES.map((each) => el('option', { value: each, text: each, selected: each === 'Other' })));
  const details = el('input', { id: 'new-details', placeholder: 'Details: brand, size, colour (optional)' });
  const date = el('input', { id: 'new-expires', type: 'date' });
  const box = numberBox('new-qty', 1);
  const extra = el('div', { id: 'new-extra' },
    el('label', { for: 'new-unit', text: 'Counted in' }), unit,
    el('label', { for: 'new-category', text: 'Category' }), category, details);
  // Something the house already has needs only its name and how many.
  name.addEventListener('input', () => {
    const match = house().items.find((item) => !item.isWholeBin && item.name.toLowerCase() === name.value.trim().toLowerCase());
    extra.hidden = Boolean(match);
  });
  sheet(`Add to ${location.address}`,
    [name, known, el('label', { for: 'new-qty', text: 'How many' }), box.node, extra,
      el('label', { for: 'new-expires', text: 'Expires (leave empty if it does not)' }), date],
    'Add',
    () => act('addNew', {
      name: name.value, unit: unit.value, category: category.value, details: details.value,
      location: location.id, quantity: box.read(), expiresOn: date.value,
    }));
}

function locationScreen() {
  const current = house();
  const location = current.location(app.view.id);
  if (!location) {
    return [header('Gone', () => go({ name: 'home' })), el('main', {}, el('p', { class: 'note', text: 'This location is not in the house any more.' }))];
  }
  const unlocked = app.unlocked === location.id;
  const lines = current.stockAt(location.id);
  const host = current.parkedAt(location.id);
  const bins = current.binsAt(location.id);
  const purpose = PURPOSES.find(([raw]) => raw === location.purpose)?.[1];

  // A label nobody has scanned before: what kind of place is it?
  const asksPurpose = unlocked && !location.purpose;

  return [
    header(location.address, () => go({ name: 'home' })),
    el('p', { id: 'sync-line', class: 'sync' }),
    el('main', {},
      el('section', { class: 'card' },
        el('div', { class: 'row' },
          el('p', { class: 'address big-address grow', id: 'loc-address', text: location.address.toUpperCase() }),
          el('span', { class: unlocked ? 'badge open' : 'badge', id: 'loc-badge', text: unlocked ? 'Unlocked' : 'Locked' })),
        el('p', { class: 'small', id: 'loc-kind', text: [purpose ?? 'New', location.nickname].filter(Boolean).join(' · ') }),
        location.isLoose && el('p', { class: 'strong', id: 'loc-place', text: host ? `Sitting at ${host.address}` : 'Not on a shelf yet' })),

      asksPurpose && el('section', { class: 'card', id: 'purpose' },
        el('h2', { text: 'What is this?' }),
        PURPOSES.map(([raw, words]) => el('button', {
          class: 'big quiet', dataset: { purpose: raw }, text: words,
          onclick: () => did(act('firstScan', { location: location.id, purpose: raw })),
        }))),

      current.needsCount(location.id) && el('section', { class: 'card banner', id: 'needs-count' },
        el('p', { class: 'strong', text: "Needs a count. Two phones changed this at the same time and the numbers don't add up. Count what's here and fix it." }),
        unlocked && el('button', {
          id: 'needs-count-confirm', text: "I counted, and it's right",
          onclick: () => did(act('confirmCounts', { location: location.id })),
        })),

      bins.length > 0 && el('section', { class: 'card', id: 'bins-here' },
        el('h2', { text: 'Bins sitting here' }),
        bins.map((bin) => el('button', { class: 'row place', dataset: { address: bin.address }, onclick: () => go({ name: 'location', id: bin.id }) },
          el('span', { class: 'address', text: bin.address }), el('span', { class: 'grow small', text: bin.nickname ?? '' })))),

      unlocked && undoRow(current),

      el('section', { class: 'card', id: 'stock' },
        el('h2', { text: 'On it' }),
        lines.length === 0 && el('p', { class: 'note', id: 'nothing-here', text: 'Nothing here yet.' }),
        lines.map((line) => {
          const expiry = line.item.isWholeBin ? null : expiryWords(line.batches);
          return el('button', {
            class: 'row stock-row', dataset: { item: line.item.name }, disabled: !unlocked,
            'aria-label': `${line.item.name}: ${line.quantity} ${line.item.unit}`,
            onclick: () => itemActions(line, location),
          },
            thumb(line.item),
            el('div', { class: 'grow' },
              el('p', { class: 'strong', text: line.item.name }),
              line.item.details && el('p', { class: 'small', text: line.item.details }),
              expiry && el('p', { class: expiry.expired ? 'small expired' : 'small', text: expiry.text })),
            el('span', { class: 'count' }, el('b', { text: String(line.quantity) }), ` ${line.item.unit}`));
        })),

      unlocked
        ? el('section', { class: 'card' }, el('button', { class: 'big', id: 'add-item', text: 'Add item', onclick: () => addItemSheet(location) }))
        : el('section', { class: 'card', id: 'locked-note' },
          el('p', { class: 'strong', text: 'Scan this label to add or take.' }),
          el('p', { class: 'small', text: 'Looking changes nothing. Go back and scan it, or type its address.' }))),
  ];
}

// ----- settings -----

function settingsScreen() {
  const phones = el('div', { id: 'phones' }, el('p', { class: 'note', text: 'Looking…' }));
  if (typeof app.api.devicesOf === 'function') {
    app.api.devicesOf(me(), app.state.identity.secret).then((found) => {
      phones.replaceChildren(...found.map((phone) => el('div', { class: 'row' },
        el('span', { class: 'grow', text: phone.name }), phone.isThisPhone && el('span', { class: 'small', text: 'This phone' }))));
    }).catch(() => phones.replaceChildren(el('p', { class: 'note', text: "Couldn't look just now." })));
  }
  const current = house();
  return [
    header('Settings', () => go({ name: 'home' })),
    el('p', { id: 'sync-line', class: 'sync' }),
    el('main', {},
      el('section', { class: 'card' },
        el('h2', { text: app.state.identity.houseName ?? 'Home' }),
        el('p', { class: 'small', id: 'house-size', text: `${plural(current.locations.length, 'location')}, ${plural(current.items.length, 'item')}` }),
        el('p', { class: 'small', text: `This phone: ${app.state.identity.name}` }),
        el('button', { id: 'sync-now', text: 'Sync now', onclick: syncNow }),
        store.isTemporary() && el('p', { class: 'problem', text: 'This browser is not letting Backroom keep anything, so it will ask you to join again next time.' })),
      el('section', { class: 'card' }, el('h2', { text: 'Phones in the house' }), phones),
      el('section', { class: 'card' },
        el('h2', { text: 'Leave' }),
        el('p', { class: 'small', text: "Forgets the house on this phone. Changes that have not synced yet are lost. To take this phone off the house's list, remove it from another phone." }),
        el('button', {
          class: 'danger', id: 'leave', text: 'Forget the house on this phone',
          onclick: async () => {
            const waiting = app.state.unsentEvents.length;
            const words = waiting > 0
              ? `Forget the house on this phone? ${plural(waiting, 'change')} made here ${waiting === 1 ? 'has' : 'have'} not synced and will be lost.`
              : 'Forget the house on this phone?';
            if (!window.confirm(words)) return;
            app.state = sync.newState();
            app.thumbs.clear();
            if (!app.isDemo) { await store.forget('state'); await store.forget('thumbs'); }
            go({ name: 'home' });
          },
        })),
      el('p', { class: 'note', text: 'Made for Android and any browser. Labels, pictures of new things, the AI scan and setting up places are on the iPhone app.' })),
  ];
}

// ---------- start ----------

async function start() {
  app.isDemo = new URLSearchParams(location.search).has('demo');
  if (app.isDemo) {
    const { demoCloud } = await import('./demo.js');
    app.api = demoCloud();
    document.body.classList.add('demo');
  } else {
    app.api = sync.cloudApi(CLOUD);
    app.state = sync.restore(await store.load('state').catch(() => null));
    const kept = await store.load('thumbs').catch(() => null);
    for (const [name, address] of Object.entries(kept ?? {})) app.thumbs.set(name, address);
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
    // Ask the browser to keep what is saved here for good, so the phone stays in the house and
    // is never asked to join again just because the phone ran short of space.
    navigator.storage?.persist?.().catch(() => {});
  }
  render();
  if (sync.isIn(app.state)) syncNow();
  // It also catches up whenever the page comes back to the front, and every minute while open.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  setInterval(syncNow, 60_000);
}

start();
