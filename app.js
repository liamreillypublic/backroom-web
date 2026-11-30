// Backroom for any phone with a browser (made for Android): the screens.
//
// It is one more phone in the house. It joins with a code from a phone that is in, keeps the
// whole house on this phone, and counts exactly as the iPhone app does (see core/).
//
// The scan rule is kept here: taking, adding and fixing are only offered at a location whose
// label was scanned, or whose address was typed, in this visit. Found by browsing or
// searching, a location is for looking.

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
/** The same five places as the bar along the bottom of the iPhone app. */
const TABS = [
  ['home', 'Home', ['M3 11l9-8 9 8', 'M5 10v10h14V10']],
  ['add', 'Add', ['M12 5v14', 'M5 12h14']],
  ['places', 'Places', ['M4 4h16v16H4z', 'M4 12h16', 'M12 4v16']],
  ['expired', 'Expired', ['M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z', 'M12 7v5l3 2']],
  ['settings', 'Settings', ['M4 7h10', 'M18 7h2', 'M16 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M4 17h2', 'M10 17h10', 'M8 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4z']],
];
/** A scan that has not been used for this long is given up, so a shelf is never left open overnight. */
const UNLOCK_LASTS = 5 * 60_000;

const app = {
  state: sync.newState(),
  api: null,
  isDemo: false,
  /** Backroom is already open in another tab or as the installed app on this phone. */
  isSecondCopy: false,
  /** The phone would not save. Nothing more is changed or sent until it will. */
  cantSave: false,
  tab: 'home',
  /** A location's own screen, on top of the tabs. */
  locationId: null,
  /** The location whose label was scanned in this visit. Leaving its screen gives it up. */
  unlocked: null,
  syncing: false,
  wantsSync: null,
  /** Something arrived while the person was typing or had a sheet open: show it when they are done. */
  stale: false,
  hiddenAt: 0,
  justUndid: 0,
  thumbs: new Map(),
  query: '',
  /** Why the last thing asked for could not be done. */
  notice: '',
  /** What the Add tab just did. */
  done: '',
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

/** A small line drawing for a tab, in the colour of its words. */
function icon(paths) {
  const space = 'http://www.w3.org/2000/svg';
  const drawing = document.createElementNS(space, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '26', height: '26', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    drawing.setAttribute(name, value);
  }
  for (const path of paths) {
    const line = document.createElementNS(space, 'path');
    line.setAttribute('d', path);
    drawing.append(line);
  }
  return drawing;
}

const house = () => sync.houseOf(app.state);
const me = () => app.state.identity?.device;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const purposeWords = (raw) => PURPOSES.find(([each]) => each === raw)?.[1] ?? 'New';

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

/** Someone is typing, or has a sheet open: the screen must not be redrawn under them. */
const isBusy = () => Boolean(document.querySelector('dialog[open]'))
  || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

// ---------- keeping and syncing ----------

/** Saves the house on the phone. Throws when the phone will not save. */
async function save() {
  if (app.isDemo) return;
  await store.save('state', app.state);
}

function stopSaving() {
  app.cantSave = true;
  render();
}

const fingerprint = () => `${Object.keys(app.state.rows).length}/${Object.keys(app.state.events).length}/${app.state.cursor}/${app.state.wasRemoved}`;

async function syncNow() {
  if (!sync.isIn(app.state) || app.syncing || app.isSecondCopy || app.cantSave || app.state.wasRemoved) return;
  app.syncing = true;
  paintSyncLine();
  const before = fingerprint();
  try {
    await sync.sync(app.state, app.api);
  } catch { /* the reason is kept in state.problem and shown */ }
  app.syncing = false;
  try { await save(); } catch { stopSaving(); return; }
  // Something arrived from another phone: show it, but never under someone's fingers.
  if (before !== fingerprint()) {
    if (isBusy() && !app.state.wasRemoved) app.stale = true; else render();
  } else {
    paintSyncLine();
  }
}

/** Syncs a moment from now. A run of changes is one sync; no screen ever waits for it. */
function syncSoon(delay = 1500) {
  clearTimeout(app.wantsSync);
  app.wantsSync = setTimeout(syncNow, delay);
}

/**
 * Keeps what an action made, shows it, and sends it soon. It is saved on the phone before it
 * can be sent: if the phone will not save it, it is taken back and nothing goes anywhere.
 */
async function did(made) {
  sync.keep(app.state, made);
  try {
    await save();
  } catch {
    sync.drop(app.state, made);
    app.done = '';
    stopSaving();
    return false;
  }
  render();
  syncSoon();
  return true;
}

/** Works out what an action would make. Refuses in words when it cannot be done. */
function act(name, input) {
  if (app.cantSave) throw new actions.Refusal("This phone isn't saving, so nothing can be changed right now.");
  if (app.state.wasRemoved) throw new actions.Refusal("This phone isn't part of the house any more.");
  return actions[name](house(), { device: me(), now: Date.now(), ...input });
}

/** Does something a tap asked for, and says why not when it cannot be done. */
function attempt(work, onRefused) {
  try {
    return work();
  } catch (error) {
    const words = error instanceof actions.Refusal ? error.message : "That didn't work. Try again.";
    if (onRefused) onRefused(words); else { app.notice = words; render(); }
    return null;
  }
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
      if (box.isConnected) box.replaceChildren(el('img', { src: address, alt: '' }));
      // Pictures are a nicety: if they cannot be kept, they are simply fetched again next time.
      if (!app.isDemo) {
        const small = Object.fromEntries([...app.thumbs].filter(([, value]) => typeof value === 'string').slice(-300));
        store.save('thumbs', small).catch(() => {});
      }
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
    const dialog = el('dialog', { class: 'scanner', id: 'scanner', 'aria-label': title },
      el('h2', { text: title }), video, note,
      el('button', { class: 'plain', id: 'scan-cancel', onclick: () => finish(null), text: 'Cancel' }));
    let stream = null;
    let timer = null;
    let done = false;
    const stop = (media) => media?.getTracks().forEach((track) => track.stop());
    const whenHidden = () => { if (document.hidden) finish(null); };
    function finish(value) {
      if (done) return;
      done = true;
      clearInterval(timer);
      stop(stream);
      document.removeEventListener('visibilitychange', whenHidden);
      dialog.close();
      dialog.remove();
      afterSheet();
      resolve(value);
    }
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
    // The camera is never left running behind a page that has been put away.
    document.addEventListener('visibilitychange', whenHidden);
    document.body.append(dialog);
    dialog.showModal();
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
      note.textContent = "This browser can't scan codes. Type it in instead.";
      video.remove();
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then(async (media) => {
      // Cancelled while the camera was still starting: it must not be left running.
      if (done) { stop(media); return; }
      stream = media;
      try {
        video.srcObject = media;
        await video.play();
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        timer = setInterval(async () => {
          try {
            const [found] = await detector.detect(video);
            if (found?.rawValue) finish(found.rawValue);
          } catch { /* a frame that could not be read: the next one will be */ }
        }, 250);
      } catch {
        stop(media);
        stream = null;
        note.textContent = "The camera wouldn't start. Type it in instead.";
        video.remove();
      }
    }).catch(() => {
      note.textContent = "The camera isn't allowed here. Allow it for this page, or type it in instead.";
      video.remove();
    });
  });
}

/** After a sheet or the scanner closes: show anything that arrived meanwhile. */
function afterSheet() {
  if (app.stale && !isBusy()) render();
}

// ---------- the frame every screen sits in ----------

function header(title, back) {
  return el('header', {},
    back ? el('button', { class: 'plain', id: 'back', onclick: back, text: '‹ Back' }) : el('span', {}),
    el('h1', { text: title }),
    el('span', {}));
}

function paintSyncLine() {
  const line = document.getElementById('sync-line');
  if (!line) return;
  line.textContent = syncWords();
  line.className = app.state.problem && !app.syncing ? 'sync problem' : 'sync';
}

function tabBar(current) {
  const gone = current.expiring(today(), 0).filter((line) => line.expired).length;
  return el('nav', { class: 'tabs', id: 'tabs', 'aria-label': 'Backroom' },
    TABS.map(([name, words, paths]) => el('button', {
      id: `tab-${name}`, 'aria-current': !app.locationId && app.tab === name ? 'page' : null,
      onclick: () => openTab(name),
    },
      icon(paths),
      el('span', {}, words, name === 'expired' && gone > 0 && el('span', { class: 'dot', text: ` ${gone}` })))));
}

function openTab(name) {
  // Leaving a location gives its scan up: the next change there needs a new one.
  app.unlocked = null;
  const wasInLocation = Boolean(app.locationId);
  app.locationId = null;
  if (wasInLocation && history.state?.backroom === 'location') history.back();
  app.tab = name;
  app.notice = '';
  app.done = '';
  render();
  window.scrollTo(0, 0);
}

/** Opens a location's own screen. `unlocked` only when its label was just scanned or its address typed. */
function openLocation(location, unlocked) {
  app.unlocked = unlocked ? { id: location.id, at: Date.now() } : null;
  // The phone's Back button comes back to the tabs instead of leaving Backroom.
  if (!app.locationId) history.pushState({ backroom: 'location' }, '');
  app.locationId = location.id;
  app.notice = '';
  render();
  window.scrollTo(0, 0);
}

function closeLocation() {
  if (history.state?.backroom === 'location') history.back(); else leaveLocation();
}

function leaveLocation() {
  app.unlocked = null;
  app.locationId = null;
  app.notice = '';
  render();
}

const isUnlocked = (locationId) => app.unlocked?.id === locationId;

function render() {
  app.stale = false;
  const root = document.getElementById('app');
  document.body.classList.remove('has-tabs');
  if (app.isSecondCopy) return void root.replaceChildren(...secondCopyScreen());
  if (!sync.isIn(app.state) || app.state.wasRemoved) return void root.replaceChildren(...joinScreen());
  const current = house();
  const screens = { home: homeScreen, add: addScreen, places: placesScreen, expired: expiredScreen, settings: settingsScreen };
  const [head, main] = app.locationId ? locationScreen(current) : (screens[app.tab] ?? homeScreen)(current);
  if (app.cantSave) {
    main.prepend(el('p', {
      class: 'card stop problem', id: 'cant-save', role: 'alert',
      text: "This phone isn't saving what Backroom needs to keep, so nothing can be changed here right now. Free up some space on the phone, then close Backroom and open it again.",
    }));
  }
  document.body.classList.add('has-tabs');
  root.replaceChildren(head, el('p', { id: 'sync-line', class: 'sync', 'aria-live': 'polite' }), main, tabBar(current));
  paintSyncLine();
}

// ----- another copy is open -----

function secondCopyScreen() {
  return [
    el('header', {}, el('span', {}), el('h1', { text: 'Backroom' }), el('span', {})),
    el('main', {}, el('section', { class: 'card', id: 'second-copy' },
      el('h2', { text: 'Backroom is already open on this phone' }),
      el('p', { text: 'It is open in another tab, or as the app on the home screen. Use that one and close this.' }),
      el('p', { class: 'small', text: 'Two at once could lose track of the changes made on this phone.' }),
      el('button', { class: 'big', id: 'second-retry', text: 'I closed the other one', onclick: () => location.reload() }))),
  ];
}

// ----- join -----

function joinScreen() {
  const code = el('textarea', { id: 'join-code', rows: 3, placeholder: 'Or type the code here', 'aria-label': 'The code', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
  const name = el('input', { id: 'join-name', value: app.state.identity?.name ?? 'Android phone', placeholder: "Name, like Mom's phone", maxlength: 60 });
  const problem = el('p', { class: 'problem', id: 'join-problem', role: 'alert' });
  const button = el('button', { class: 'big', id: 'join-go', text: 'Join' });
  async function join(text) {
    if (button.disabled) return;
    problem.textContent = '';
    button.disabled = true;
    button.textContent = 'Joining…';
    const fresh = sync.newState();
    let failure = null;
    try {
      await sync.join(fresh, app.api, { invite: text, name: name.value });
    } catch (error) {
      failure = error;
    }
    // Let in by the server, even if fetching the house then failed: the code is used and the
    // house has this phone, so the phone has to remember it is in. The next sync fills it.
    if (sync.isIn(fresh)) {
      app.state = fresh;
      app.thumbs.clear();
      app.cantSave = false;
      try { await save(); } catch { stopSaving(); return; }
      app.tab = 'home';
      app.locationId = null;
      render();
      if (failure) syncSoon(3000);
      return;
    }
    problem.textContent = failure?.message ?? "That didn't work. Try again.";
    button.disabled = false;
    button.textContent = 'Join';
  }
  button.addEventListener('click', () => join(code.value));
  return [
    el('header', {}, el('span', {}), el('h1', { text: 'Backroom' }), el('span', {})),
    el('main', {},
      app.state.wasRemoved && el('p', { class: 'card banner', id: 'removed', text: 'This phone was removed from the house, so it no longer syncs. Anything changed here since then did not reach the house. To use Backroom again, join with a new code.' }),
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

// ----- pieces several screens share -----

function undoRow(current) {
  const action = actions.undoable(current, { device: me(), now: Date.now() });
  if (!action) return null;
  const problem = el('p', { class: 'problem', id: 'undo-problem', role: 'alert' });
  const button = el('button', {
    id: 'undo', text: 'Undo',
    onclick: () => attempt(() => {
      const made = act('undo', { action });
      app.justUndid = Date.now();
      app.done = '';
      did(made);
    }, (words) => { problem.textContent = words; }),
  });
  // After an undo, the Undo for the change before it lands under the same finger. A second
  // tap has to be meant, so the button waits a moment.
  const wait = 900 - (Date.now() - app.justUndid);
  if (wait > 0) {
    button.disabled = true;
    setTimeout(() => { button.disabled = false; }, wait);
  }
  return el('section', { class: 'card undo', id: 'undo-row' },
    el('div', {}, el('p', { class: 'small', text: 'Last change' }), el('p', { class: 'strong', id: 'undo-what', text: undoWords(action) })),
    button, problem);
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
  }[action.kind] ?? `Count set ${first.delta > 0 ? 'up' : 'down'} by ${amount}: ${thing}`;
}

function placeLine(current, item, place) {
  const host = current.parkedAt(place.location.id);
  return el('button', {
    class: 'row place', dataset: { address: place.location.address },
    onclick: () => openLocation(place.location, false),
  },
    el('span', { class: 'address', text: place.location.address }),
    el('span', { class: 'grow small', text: [place.location.nickname, host && `on ${host.address}`].filter(Boolean).join(' · ') }),
    el('span', { class: 'count', text: item.isWholeBin ? '1 set' : `${place.quantity} ${item.unit}` }));
}

/** A big button to scan a label and a box to type its address instead. `onFound` is given the location. */
function whereBox({ scanWords, placeholder, goWords, onFound, ids }) {
  const problem = el('p', { class: 'problem', id: `${ids}-problem`, role: 'alert' });
  const address = el('input', { id: `${ids}-address`, placeholder, 'aria-label': placeholder, autocapitalize: 'off', autocomplete: 'off', enterkeyhint: 'go', maxlength: 80 });
  function byLabel(text) {
    const location = house().findByLabel(text);
    if (location) return onFound(location);
    problem.textContent = /^BR1:/i.test(String(text).trim()) ? "That label's location isn't in this house." : 'That is not a Backroom label.';
  }
  function byAddress() {
    problem.textContent = '';
    const found = house().findByAddress(address.value);
    if (found.length === 1) return onFound(found[0]);
    problem.textContent = found.length > 1 ? 'Two places have that address. Scan the label instead.' : 'No location with that address.';
  }
  address.addEventListener('keydown', (event) => { if (event.key === 'Enter') byAddress(); });
  return [
    el('button', {
      class: 'big scan', id: `${ids}-scan`, text: scanWords,
      onclick: async () => { problem.textContent = ''; const text = await scan(scanWords); if (text) byLabel(text); },
    }),
    el('div', { class: 'row' }, address, el('button', { id: `${ids}-go`, text: goWords, onclick: byAddress })),
    problem,
  ];
}

// ----- Home -----

function searchResults(current) {
  if (!app.query.trim()) return [];
  const hits = current.search(app.query);
  if (hits.length === 0) return [el('p', { class: 'note', id: 'no-hits', text: 'Nothing in Backroom matches that.' })];
  return hits.slice(0, 30).map(({ item, places }) =>
    el('section', { class: 'card hit', dataset: { item: item.name } },
      el('div', { class: 'row' }, thumb(item),
        el('div', { class: 'grow' }, el('p', { class: 'strong', text: item.name }), item.details && el('p', { class: 'small', text: item.details }))),
      places.length === 0 ? el('p', { class: 'note', text: 'None left.' }) : places.map((place) => placeLine(current, item, place))));
}

function homeScreen(current) {
  const results = el('div', { id: 'results' }, searchResults(current));
  const rest = el('div', { id: 'home-rest', hidden: Boolean(app.query.trim()) });
  const search = el('input', { id: 'search', type: 'search', value: app.query, placeholder: 'Find something…', 'aria-label': 'Find something', autocapitalize: 'off', autocomplete: 'off', maxlength: 80 });
  search.addEventListener('input', () => {
    app.query = search.value;
    results.replaceChildren(...searchResults(house()));
    rest.hidden = Boolean(app.query.trim());
  });
  const recent = current.history(8);
  rest.append(...[
    el('section', { class: 'card' }, whereBox({
      scanWords: 'SCAN A LABEL', placeholder: 'Or type an address, like pantry a1', goWords: 'Open', ids: 'home',
      onFound: (location) => openUnlocked(location),
    })),
    undoRow(current),
    el('section', { class: 'card' },
      el('h2', { text: 'Recent' }),
      recent.length === 0 && el('p', { class: 'note', text: 'Nothing yet.' }),
      recent.map((line) => el('div', { class: 'row recent' },
        el('span', { class: line.delta < 0 ? 'delta down' : 'delta up', 'aria-label': `${line.delta < 0 ? 'down' : 'up'} ${Math.abs(line.delta)}`, text: `${line.delta > 0 ? '+' : '−'}${Math.abs(line.delta)}` }),
        el('div', { class: 'grow' }, el('p', { class: 'strong', text: line.item.name }),
          el('p', { class: 'small', text: [line.location.address, recentWords(line)].filter(Boolean).join(' · ') })))),
      recent.length > 0 && el('p', { class: 'small', text: 'These are changes, not counts: −3 means three were taken.' })),
  ].filter(Boolean));
  return [
    header(app.state.identity?.houseName ?? 'Backroom'),
    el('main', {}, el('section', { class: 'card' }, search), results, rest),
  ];
}

function recentWords(line) {
  const what = { add: 'added', take: 'taken', discard: 'thrown out', fix: 'count fixed', shelf: 'shelf scan', move: 'moved', undo: 'undone', settle: 'count settled', redate: 'date changed' }[line.kind] ?? '';
  const who = line.device && String(line.device).toLowerCase() !== String(me()).toLowerCase() ? 'another phone' : '';
  return [what, who].filter(Boolean).join(', ');
}

// ----- Add -----

/** The boxes for a thing to add: its name, how many, and what a new thing needs said about it. */
function itemBoxes(ids) {
  const name = el('input', { id: `${ids}-name`, placeholder: 'Name, like Mason jars, quart', 'aria-label': 'Name', autocomplete: 'off', list: `${ids}-known`, maxlength: 120 });
  const known = el('datalist', { id: `${ids}-known` }, house().items.filter((item) => !item.isWholeBin).map((item) => el('option', { value: item.name })));
  const unit = el('input', { id: `${ids}-unit`, value: 'each', autocapitalize: 'off', placeholder: 'Counted in, like jars or rolls', maxlength: 30 });
  const category = el('select', { id: `${ids}-category` }, CATEGORIES.map((each) => el('option', { value: each, text: each, selected: each === 'Other' })));
  const details = el('input', { id: `${ids}-details`, placeholder: 'Details: brand, size, colour (optional)', 'aria-label': 'Details', maxlength: 400 });
  const date = el('input', { id: `${ids}-expires`, type: 'date' });
  const box = numberBox(`${ids}-qty`, 1, null, 1);
  const extra = el('div', { id: `${ids}-extra` },
    el('label', { for: `${ids}-unit`, text: 'Counted in' }), unit,
    el('label', { for: `${ids}-category`, text: 'Category' }), category, details);
  // Something the house already has needs only its name and how many.
  name.addEventListener('input', () => {
    const typed = name.value.trim().toLowerCase();
    extra.hidden = house().items.some((item) => !item.isWholeBin && item.name.toLowerCase() === typed);
  });
  return {
    nodes: [name, known, el('label', { for: `${ids}-qty`, text: 'How many' }), box.node, extra,
      el('label', { for: `${ids}-expires`, text: 'Expires (leave empty if it does not)' }), date],
    read: (location) => ({
      name: name.value, unit: unit.value, category: category.value, details: details.value,
      location: location.id, quantity: box.read(), expiresOn: date.value,
    }),
  };
}

function addScreen(current) {
  const boxes = itemBoxes('add');
  const problem = el('p', { class: 'problem', id: 'add-problem', role: 'alert' });
  const put = (location) => attempt(() => {
    problem.textContent = '';
    const input = boxes.read(location);
    const made = act('addNew', input);
    // The first scan of a label is noted here too, as when it is opened from Home.
    if (!location.firstScannedAt && location.purpose) {
      made.scans = [...(made.scans ?? []), ...act('firstScan', { location: location.id }).scans];
    }
    app.done = `Added ${input.quantity} × ${String(input.name).trim()} to ${location.address}.`;
    did(made);
    window.scrollTo(0, 0);
  }, (words) => { problem.textContent = words; });
  return [
    header('Add'),
    el('main', {},
      app.done && el('p', { class: 'card good', id: 'add-done', role: 'status', text: app.done }),
      undoRow(current),
      el('section', { class: 'card' }, el('h2', { text: 'What are you putting away?' }), boxes.nodes),
      el('section', { class: 'card' },
        el('h2', { text: 'Where is it going?' }),
        whereBox({ scanWords: 'SCAN WHERE IT GOES', placeholder: 'Or type the address, like pantry a1', goWords: 'Add there', ids: 'add', onFound: put }),
        problem,
        el('p', { class: 'small', text: 'Nothing is added until the label of where it goes is scanned, or its address typed.' }))),
  ];
}

// ----- Places -----

function placesScreen(current) {
  const byArea = new Map();
  for (const location of current.locations) {
    if (!byArea.has(location.areaName)) byArea.set(location.areaName, []);
    byArea.get(location.areaName).push(location);
  }
  return [
    header('Places'),
    el('main', {},
      current.locations.length === 0 && el('p', { class: 'note', text: 'No places yet. They are set up on the iPhone app.' }),
      [...byArea.entries()].map(([area, locations]) => el('section', { class: 'card area', dataset: { area } },
        el('h2', { text: `${area} · ${plural(locations.length, 'place')}` }),
        locations.map((location) => {
          const things = current.stockAt(location.id).length;
          const host = current.parkedAt(location.id);
          return el('button', { class: 'row place', dataset: { address: location.address }, onclick: () => openLocation(location, false) },
            el('span', { class: 'address', text: location.address }),
            el('span', { class: 'grow small', text: [purposeWords(location.purpose), location.nickname, host && `on ${host.address}`, current.needsCount(location.id) && 'needs a count'].filter(Boolean).join(' · ') }),
            el('span', { class: 'count', text: things === 0 ? 'empty' : plural(things, 'thing') }));
        }))),
      el('p', { class: 'note', text: 'Looking only. To change what is on one, scan its label from Home.' })),
  ];
}

// ----- Expired -----

function expiredScreen(current) {
  const lines = current.expiring(today(), 7);
  const gone = lines.filter((line) => line.expired);
  const soon = lines.filter((line) => !line.expired);
  const row = (line) => el('button', { class: 'row place', dataset: { item: line.item.name }, onclick: () => openLocation(line.location, false) },
    thumb(line.item),
    el('div', { class: 'grow' },
      el('p', { class: 'strong', text: line.item.name }),
      el('p', { class: line.expired ? 'small expired' : 'small', text: `${line.quantity} ${line.item.unit} ${line.expired ? 'expired' : 'by'} ${dayWords(line.expiresOn)}` })),
    el('span', { class: 'address', text: line.location.address }));
  return [
    header('Expired'),
    el('main', {},
      el('section', { class: 'card', id: 'expired-list' },
        el('h2', { text: 'Gone off' }),
        gone.length === 0 ? el('p', { class: 'note', id: 'nothing-expired', text: 'Nothing has gone off.' }) : gone.map(row)),
      el('section', { class: 'card', id: 'soon-list' },
        el('h2', { text: 'Within a week' }),
        soon.length === 0 ? el('p', { class: 'note', text: 'Nothing is about to.' }) : soon.map(row)),
      el('p', { class: 'note', text: 'To throw something out, scan its shelf from Home, tap the item and choose Throw some out.' })),
  ];
}

// ----- a location -----

function openUnlocked(location) {
  // The first scan of a label is noted, as on the iPhone, so the house knows it has been used.
  if (!location.firstScannedAt && location.purpose) {
    attempt(() => did(act('firstScan', { location: location.id })), () => {});
  }
  openLocation(location, true);
}

/**
 * A number box with minus and plus. It only ever holds a whole number, and never one below
 * `least`: a count cannot be less than none, and taking or adding is at least one.
 */
function numberBox(id, start, onChange, least = 0) {
  const input = el('input', { id, inputmode: 'numeric', pattern: '[0-9]*', value: String(start), 'aria-label': 'How many', maxlength: 6, autocomplete: 'off' });
  const changed = () => onChange?.(input.value);
  // Typing replaces what is there rather than adding to it ("1" then "3" must not make 13).
  input.addEventListener('focus', () => input.select());
  // Nothing but digits can be typed or pasted: no minus sign, no fraction.
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); changed(); });
  const step = (by) => { input.value = String(Math.max(least, (Number(input.value) || 0) + by)); changed(); };
  return {
    node: el('div', { class: 'row number' },
      el('button', { class: 'round', id: `${id}-minus`, 'aria-label': 'Fewer', text: '−', onclick: () => step(-1) }),
      input,
      el('button', { class: 'round', id: `${id}-plus`, 'aria-label': 'More', text: '+', onclick: () => step(1) })),
    read: () => input.value.trim(),
  };
}

/** A small sheet that asks one thing and does it. What cannot be done is said in the sheet. */
function sheet(title, build, onConfirm) {
  const problem = el('p', { class: 'problem', id: 'sheet-problem', role: 'alert' });
  const ok = el('button', { class: 'big', id: 'sheet-ok', text: 'Save' });
  const body = build((words) => { ok.textContent = words; });
  const dialog = el('dialog', { class: 'sheet', id: 'sheet', 'aria-label': title },
    el('h2', { text: title }), body, problem,
    el('div', { class: 'row' }, el('button', { class: 'plain', id: 'sheet-cancel', text: 'Cancel', onclick: () => close() }), ok));
  function close() { dialog.close(); dialog.remove(); afterSheet(); }
  ok.addEventListener('click', () => {
    if (ok.disabled) return;
    let made;
    try {
      made = onConfirm();
    } catch (error) {
      problem.textContent = error instanceof actions.Refusal ? error.message : "That didn't save. Try again.";
      return;
    }
    ok.disabled = true;
    dialog.close();
    dialog.remove();
    did(made);
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  document.body.append(dialog);
  dialog.showModal();
}

function itemActions(item, location) {
  // Read afresh each time: the list behind a sheet may be a moment old.
  const held = () => house().countAt(item.id, location.id).quantity;
  const choose = el('dialog', { class: 'sheet', id: 'actions', 'aria-label': item.name },
    el('h2', { text: item.name }),
    el('p', { class: 'small', text: [item.details, `${held()} ${item.unit} here`].filter(Boolean).join(' · ') }));
  const close = () => { choose.close(); choose.remove(); };
  const option = (id, words, open) => el('button', { class: 'big quiet', id, text: words, onclick: () => { close(); open(); } });
  /** Asks for a number, with the number on the button that does it ("Take 3"). */
  const asking = (title, verb, start, least, run, extra = () => []) => () => {
    let box;
    sheet(title, (say) => {
      const label = (value) => say(value === '' ? verb : `${verb} ${value}`);
      box = numberBox('qty', start(), label, least);
      label(String(start()));
      return [box.node, el('p', { class: 'small', id: 'qty-hint', text: `${held()} ${item.unit} here now` }), ...extra()];
    }, () => run(box.read()));
  };
  if (item.isWholeBin) {
    choose.append(el('p', { class: 'note', text: 'One entry for the whole bin. It is described, not counted. Change it on the iPhone.' }));
  } else {
    const date = el('input', { id: 'expires', type: 'date' });
    choose.append(
      option('action-take', 'Take some', asking(`Take ${item.name}`, 'Take', () => 1, 1,
        (quantity) => act('take', { item: item.id, location: location.id, quantity }))),
      option('action-add', 'Add more', asking(`Add more ${item.name}`, 'Add', () => 1, 1,
        (quantity) => act('addMore', { item: item.id, location: location.id, quantity, expiresOn: date.value }),
        () => [el('label', { for: 'expires', text: 'Expires (leave empty if it does not)' }), date])),
      option('action-fix', 'Fix the count', asking(`How many ${item.name} are really here?`, 'Set it to', held, 0,
        (to) => act('fixCount', { item: item.id, location: location.id, to }))),
      option('action-throw', 'Throw some out', asking(`Throw out ${item.name}`, 'Throw out', () => 1, 1,
        (quantity) => act('throwOut', { item: item.id, location: location.id, quantity }))));
  }
  choose.append(el('button', { class: 'plain', id: 'actions-cancel', text: 'Cancel', onclick: () => { close(); afterSheet(); } }));
  choose.addEventListener('cancel', (event) => { event.preventDefault(); close(); afterSheet(); });
  document.body.append(choose);
  choose.showModal();
}

function addItemSheet(location) {
  let boxes;
  sheet(`Add to ${location.address}`, (say) => { say('Add'); boxes = itemBoxes('new'); return boxes.nodes; },
    () => act('addNew', boxes.read(location)));
}

function locationScreen(current) {
  const location = current.location(app.locationId);
  if (!location) {
    return [header('Gone', closeLocation), el('main', {}, el('p', { class: 'note', text: 'This location is not in the house any more.' }))];
  }
  const unlocked = isUnlocked(location.id);
  if (unlocked) app.unlocked.at = Date.now();
  const lines = current.stockAt(location.id);
  const host = current.parkedAt(location.id);
  const bins = current.binsAt(location.id);
  // A label nobody has scanned before: what kind of place is it?
  const asksPurpose = unlocked && !location.purpose;

  return [
    header(location.address, closeLocation),
    el('main', {},
      app.notice && el('p', { class: 'card problem', id: 'loc-problem', role: 'alert', text: app.notice }),
      el('section', { class: 'card' },
        el('div', { class: 'row' },
          el('p', { class: 'address big-address grow', id: 'loc-address', text: location.address.toUpperCase() }),
          el('span', { class: unlocked ? 'badge open' : 'badge', id: 'loc-badge', text: unlocked ? 'Unlocked' : 'Locked' })),
        el('p', { class: 'small', id: 'loc-kind', text: [purposeWords(location.purpose), location.nickname].filter(Boolean).join(' · ') }),
        location.isLoose && el('p', { class: 'strong', id: 'loc-place', text: host ? `Sitting at ${host.address}` : 'Not on a shelf yet' })),

      asksPurpose && el('section', { class: 'card', id: 'purpose' },
        el('h2', { text: 'What is this?' }),
        PURPOSES.map(([raw, words]) => el('button', {
          class: 'big quiet', dataset: { purpose: raw }, text: words,
          onclick: () => attempt(() => did(act('firstScan', { location: location.id, purpose: raw }))),
        }))),

      current.needsCount(location.id) && el('section', { class: 'card banner', id: 'needs-count' },
        el('p', { class: 'strong', text: "Needs a count. Two phones changed this at the same time and the numbers don't add up. Count what's here and fix it." }),
        unlocked && el('button', {
          id: 'needs-count-confirm', text: "I counted, and it's right",
          onclick: () => attempt(() => did(act('confirmCounts', { location: location.id }))),
        })),

      bins.length > 0 && el('section', { class: 'card', id: 'bins-here' },
        el('h2', { text: 'Bins sitting here' }),
        bins.map((bin) => el('button', { class: 'row place', dataset: { address: bin.address }, onclick: () => openLocation(bin, false) },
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
            onclick: () => { if (isUnlocked(location.id)) itemActions(line.item, location); },
          },
            thumb(line.item),
            el('div', { class: 'grow' },
              el('p', { class: 'strong', text: line.item.name }),
              line.item.details && el('p', { class: 'small', text: line.item.details }),
              expiry && el('p', { class: expiry.expired ? 'small expired' : 'small', text: expiry.text })),
            el('span', { class: 'count' }, el('b', { text: String(line.quantity) }), ` ${line.item.unit}`));
        })),

      unlocked
        ? el('section', { class: 'card' }, el('button', { class: 'big', id: 'add-item', text: 'Add item', onclick: () => { if (isUnlocked(location.id)) addItemSheet(location); } }))
        : el('section', { class: 'card', id: 'locked-note' },
          el('p', { class: 'strong', text: 'Scan this label to add or take.' }),
          el('p', { class: 'small', text: 'Looking changes nothing. Scan it from Home, or type its address there.' }))),
  ];
}

// ----- Settings -----

function settingsScreen(current) {
  const phones = el('div', { id: 'phones' }, el('p', { class: 'note', text: 'Looking…' }));
  if (typeof app.api.devicesOf === 'function') {
    app.api.devicesOf(me(), app.state.identity.secret).then((found) => {
      phones.replaceChildren(...found.map((phone) => el('div', { class: 'row' },
        el('span', { class: 'grow', text: phone.name }), phone.isThisPhone && el('span', { class: 'small', text: 'This phone' }))));
    }).catch(() => phones.replaceChildren(el('p', { class: 'note', text: "Couldn't look just now." })));
  }
  const waiting = app.state.unsentEvents.length + app.state.unsentRows.length + app.state.scans.length;
  return [
    header('Settings'),
    el('main', {},
      el('section', { class: 'card' },
        el('h2', { text: app.state.identity.houseName ?? 'Home' }),
        el('p', { class: 'small', id: 'house-size', text: `${plural(current.locations.length, 'location')}, ${plural(current.items.length, 'item')}` }),
        el('p', { class: 'small', text: `This phone: ${app.state.identity.name}` }),
        waiting > 0 && el('p', { class: 'small', id: 'waiting', text: `${plural(waiting, 'change')} made here ${waiting === 1 ? 'is' : 'are'} waiting to go up.` }),
        el('button', { id: 'sync-now', text: 'Sync now', onclick: syncNow }),
        store.isTemporary() && el('p', { class: 'problem', text: 'This browser is not letting Backroom keep anything, so it will ask you to join again next time.' })),
      el('section', { class: 'card' }, el('h2', { text: 'Phones in the house' }), phones),
      el('section', { class: 'card' },
        el('h2', { text: 'If the numbers here ever look wrong' }),
        el('p', { class: 'small', text: "Forget the house on this phone, then join again with a new code from the iPhone. It fetches everything fresh. Changes that have not synced yet are lost, and this phone's old name stays in the house's list until it is removed on the iPhone." }),
        el('button', {
          class: 'danger', id: 'leave', text: 'Forget the house on this phone',
          onclick: async () => {
            const words = waiting > 0
              ? `Forget the house on this phone? ${plural(waiting, 'change')} made here ${waiting === 1 ? 'has' : 'have'} not synced and will be lost.`
              : 'Forget the house on this phone?';
            if (!window.confirm(words)) return;
            app.state = sync.newState();
            app.thumbs.clear();
            app.cantSave = false;
            if (!app.isDemo) { await store.forget('state').catch(() => {}); await store.forget('thumbs').catch(() => {}); }
            app.tab = 'home';
            render();
          },
        }))),
  ];
}

// ---------- start ----------

/** Only one copy of Backroom runs on a phone at a time. Resolves true when this is the one. */
function claimThePhone() {
  return new Promise((resolve) => {
    if (!navigator.locks?.request) return resolve(true);
    navigator.locks.request('backroom-web', { ifAvailable: true }, (lock) => {
      resolve(Boolean(lock));
      // Held for as long as this page lives.
      return lock ? new Promise(() => {}) : undefined;
    }).catch(() => resolve(true));
  });
}

async function start() {
  app.isDemo = new URLSearchParams(location.search).has('demo');
  if (app.isDemo) {
    const { demoCloud } = await import('./demo.js');
    app.api = demoCloud();
    document.body.classList.add('demo');
  } else {
    // Two copies (a tab and the installed app) each saving their own idea of the house would
    // lose track of this phone's own changes for good, so the second one stands aside.
    app.isSecondCopy = !(await claimThePhone());
    app.api = sync.cloudApi(CLOUD);
    if (!app.isSecondCopy) {
      app.state = sync.restore(await store.load('state'));
      const kept = await store.load('thumbs').catch(() => null);
      for (const [name, address] of Object.entries(kept ?? {})) app.thumbs.set(name, address);
      if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
      // Ask the browser to keep what is saved here for good, so the phone stays in the house and
      // is never asked to join again just because the phone ran short of space.
      navigator.storage?.persist?.().catch(() => {});
    }
  }
  render();
  if (sync.isIn(app.state)) syncNow();

  // The phone's Back button leaves a location for the tabs, instead of leaving Backroom.
  window.addEventListener('popstate', () => { if (app.locationId) leaveLocation(); });
  // Show what arrived once the person has finished typing.
  document.addEventListener('focusout', () => setTimeout(() => { if (app.stale && !isBusy()) render(); }, 150));
  // It catches up whenever the page comes back to the front, and every minute while it is in front.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      app.hiddenAt = Date.now();
      return;
    }
    // A shelf left open is closed after a while away: the next change there needs a new scan.
    if (app.unlocked && Date.now() - Math.max(app.hiddenAt, app.unlocked.at) > UNLOCK_LASTS) {
      app.unlocked = null;
      if (isBusy()) app.stale = true; else render();
    }
    syncNow();
  });
  setInterval(() => { if (!document.hidden) syncNow(); }, 60_000);
}

start().catch(() => {
  document.getElementById('app').replaceChildren(el('main', {},
    el('section', { class: 'card stop' },
      el('h2', { text: "Backroom couldn't open" }),
      el('p', { text: 'Close it and open it again. If it keeps happening, the phone may be out of space, or it needs signal once to fetch its newest files.' }))));
});
