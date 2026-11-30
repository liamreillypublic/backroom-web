// What every screen is made from: the app's state on this phone, saving and syncing, moving
// between screens, and the small pieces screens share (sheets, number boxes, the scanner).
//
// The scan rule is kept by the screens with `isUnlocked`: taking, adding and fixing are only
// offered at a location whose label was scanned, or whose address was typed, in this visit.

import * as store from '../store.js';
import * as sync from '../core/sync.js';
import * as actions from '../core/actions.js';
import * as photos from '../core/photos.js';

export const PURPOSES = [['shelfSpot', 'Shelf spot'], ['bin', 'Bin'], ['drawer', 'Drawer'], ['cabinet', 'Cabinet'], ['floorOrWall', 'Floor or wall'], ['other', 'Other']];
export const CATEGORIES = [
  'Kitchen', 'Food & pantry', 'Cleaning', 'Tools & hardware', 'Electronics & cables', 'Seasonal & holiday', 'Clothing',
  'Bedding & linens', 'Outdoor & garden', 'Sports & camping', 'Automotive', 'Paper & office', 'Toys & games',
  'Books & media', 'Health & beauty', 'Baby & kids', 'Pet supplies', 'Decor & furniture', 'Keepsakes', 'Other',
];
/** A scan that has not been used for this long is given up, so a shelf is never left open overnight. */
const UNLOCK_LASTS = 5 * 60_000;

export const app = {
  state: sync.newState(),
  api: null,
  isDemo: false,
  /** Backroom is already open in another tab or as the installed app on this phone. */
  isSecondCopy: false,
  /** The phone would not save. Nothing more is changed or sent until it will. */
  cantSave: false,
  tab: 'home',
  /** Screens opened on top of a tab, newest last: { kind, id, ... }. The phone's Back button closes the top one. */
  stack: [],
  /** The location whose label was scanned in this visit: { id, at }. Leaving its screen gives it up. */
  unlocked: null,
  syncing: false,
  wantsSync: null,
  /** Something arrived while the person was typing or had a sheet open: show it when they are done. */
  stale: false,
  hiddenAt: 0,
  justUndid: 0,
  thumbs: new Map(),
  /** Pictures taken here that have not gone up yet: name -> { thumb, image } as base64 text. */
  photosToSend: {},
  /** Small choices kept on this phone: { looksUpBarcodes, labelSize, scanModel, usage }. */
  prefs: { looksUpBarcodes: true, labelSize: 'small' },
  /** The last four characters of the Claude key saved on this phone, or null. Never the key. */
  keyEnding: null,
  query: '',
  /** Why the last thing asked for could not be done. */
  notice: '',
  /** What was just done, said once. */
  done: '',
};

// ---------- making elements ----------

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(3)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** A small line drawing, in the colour of the words beside it. */
export function icon(paths, size = 26) {
  const space = 'http://www.w3.org/2000/svg';
  const drawing = document.createElementNS(space, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    drawing.setAttribute(name, value);
  }
  for (const path of paths) {
    const line = document.createElementNS(space, 'path');
    line.setAttribute('d', path);
    drawing.append(line);
  }
  return drawing;
}

// ---------- small words ----------

export const house = () => sync.houseOf(app.state);
export const me = () => app.state.identity?.device;
export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const purposeWords = (raw) => PURPOSES.find(([each]) => each === raw)?.[1] ?? 'New';

export function dayWords(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function timeWords(stamp) {
  const when = new Date(stamp);
  const sameDay = when.toDateString() === new Date().toDateString();
  return when.toLocaleString(undefined, sameDay ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/** Whole days from today until a day ("YYYY-MM-DD"). Yesterday is -1. */
export function daysLeft(day) {
  const [year, month, date] = day.split('-').map(Number);
  const now = new Date();
  return Math.round((new Date(year, month - 1, date) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}

/** "3 Dec", or "3 Dec 2027" when it is not this year. */
export function shortDay(day) {
  const [year, month, date] = day.split('-').map(Number);
  const sameYear = year === new Date().getFullYear();
  return new Date(year, month - 1, date).toLocaleDateString(undefined, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The iPhone's words for how long something has left. */
export function relativeDay(left) {
  if (left < -1) return `expired ${-left} days ago`;
  if (left === -1) return 'expired yesterday';
  if (left === 0) return 'expires today';
  if (left === 1) return 'expires tomorrow';
  return `expires in ${left} days`;
}

/** One batch's date in words: "expires in 3 days (3 Dec)", or "no date". */
export const batchWords = (day) => (day ? `${relativeDay(daysLeft(day))} (${shortDay(day)})` : 'no date');

/**
 * What a row says about dates, as on the iPhone: one batch reads "expires in 3 days (3 Dec)";
 * several read "2 EXPIRED 28 Nov · 10 by 3 Jan · 4 no date". Null when nothing is dated.
 */
export function expiryWords(batches) {
  const dated = batches.filter((batch) => batch.expiresOn);
  if (dated.length === 0) return null;
  const expired = dated.some((batch) => daysLeft(batch.expiresOn) < 0);
  if (batches.length === 1) return { text: batchWords(dated[0].expiresOn), expired };
  const parts = batches.map((batch) => {
    if (!batch.expiresOn) return `${batch.quantity} no date`;
    return daysLeft(batch.expiresOn) < 0 ? `${batch.quantity} EXPIRED ${shortDay(batch.expiresOn)}` : `${batch.quantity} by ${shortDay(batch.expiresOn)}`;
  });
  return { text: parts.join(' · '), expired };
}

/** A week from today, as "YYYY-MM-DD": where a new expiry date starts, as on the iPhone. */
export function aWeekOn() {
  const then = new Date();
  then.setDate(then.getDate() + 7);
  return `${then.getFullYear()}-${String(then.getMonth() + 1).padStart(2, '0')}-${String(then.getDate()).padStart(2, '0')}`;
}

/**
 * "It has an expiry date" with a day to pick, as on the iPhone. `start` is a day or null.
 * read() gives the day ("YYYY-MM-DD") or '' when it has none.
 */
export function expiryPicker(id, start = null, note = null) {
  const has = el('input', { id: `${id}-has`, type: 'checkbox', checked: Boolean(start) });
  const day = el('input', { id, type: 'date', value: start ?? aWeekOn(), 'aria-label': 'Expires on' });
  const past = el('p', { class: 'flag', text: 'That date has already passed.' });
  const estimate = note ? el('p', { class: 'flag', id: `${id}-note`, text: note }) : null;
  const more = el('div', {}, el('label', { for: id, text: 'Expires on' }), day, past, estimate);
  const show = () => {
    more.hidden = !has.checked;
    past.hidden = !day.value || daysLeft(day.value) >= 0;
    // The note is about the date the scan guessed: once the date is changed it no longer applies.
    if (estimate) estimate.hidden = day.value !== start;
  };
  has.addEventListener('change', show);
  day.addEventListener('input', show);
  show();
  return {
    nodes: [el('label', { class: 'switch', for: `${id}-has` }, has, el('span', { text: 'It has an expiry date' })), more],
    read: () => (has.checked ? day.value : ''),
  };
}

export function syncWords() {
  if (app.syncing) return 'Syncing…';
  if (app.state.problem) return app.state.problem;
  if (!app.state.lastSyncedAt) return 'Not synced yet';
  return `Synced ${timeWords(app.state.lastSyncedAt)}`;
}

/** Someone is typing, or has a sheet open: the screen must not be redrawn under them. */
export const isBusy = () => Boolean(document.querySelector('dialog[open]'))
  || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

// ---------- drawing ----------

let draw = () => {};
/** The app gives the kit its one way of drawing the whole screen. */
export function setRender(render) { draw = render; }
export function render() {
  app.stale = false;
  draw();
}
/** Redraws now, or once the person has finished typing or closed the sheet they have open. */
export function renderWhenFree() {
  if (isBusy()) app.stale = true; else render();
}

export function paintSyncLine() {
  const line = document.getElementById('sync-line');
  if (!line) return;
  line.textContent = syncWords();
  line.className = app.state.problem && !app.syncing ? 'sync problem' : 'sync';
}

// ---------- keeping and syncing ----------

/** Saves the house on the phone. Throws when the phone will not save. */
export async function save() {
  if (app.isDemo) return;
  await store.save('state', app.state);
}

export function stopSaving() {
  app.cantSave = true;
  render();
}

/** Keeps something small on the phone that is not the house (choices, pictures waiting to go up). */
export function keep(name, value) {
  if (app.isDemo) return Promise.resolve();
  return store.save(name, value).catch(() => {});
}

/** The same, for something that must not be lost: resolves true only once it is really saved. */
export function keepForSure(name, value) {
  if (app.isDemo) return Promise.resolve(true);
  return store.save(name, value).then(() => true, () => false);
}

const fingerprint = () => `${Object.keys(app.state.rows).length}/${Object.keys(app.state.events).length}/${app.state.cursor}/${app.state.wasRemoved}`;

export async function syncNow() {
  if (!sync.isIn(app.state) || app.syncing || app.isSecondCopy || app.cantSave || app.state.wasRemoved) return;
  app.syncing = true;
  paintSyncLine();
  const before = fingerprint();
  try {
    await sync.sync(app.state, app.api);
  } catch { /* the reason is kept in state.problem and shown */ }
  app.syncing = false;
  try { await save(); } catch { stopSaving(); return; }
  // Pictures taken here go up after the rows that speak of them, a few each time.
  if (!app.state.problem && Object.keys(app.photosToSend).length > 0 && typeof app.api.putPhoto === 'function') {
    const { sent } = await photos.sendPhotos(app.state.identity, app.api, app.photosToSend);
    if (sent > 0) await keep('photos-to-send', app.photosToSend);
  }
  // Something arrived from another phone: show it, but never under someone's fingers.
  if (before !== fingerprint()) {
    if (app.state.wasRemoved) render(); else renderWhenFree();
  } else {
    paintSyncLine();
  }
  // A change made while that sync was in the air is still waiting: it goes with the next one, soon.
  const waiting = app.state.unsentEvents.length + app.state.unsentRows.length + app.state.scans.length;
  if (waiting > 0 && !app.state.problem && !app.state.wasRemoved) syncSoon();
}

/** Syncs a moment from now. A run of changes is one sync; no screen ever waits for it. */
export function syncSoon(delay = 1500) {
  clearTimeout(app.wantsSync);
  app.wantsSync = setTimeout(syncNow, delay);
}

/**
 * Keeps what an action made, shows it, and sends it soon. It is saved on the phone before it
 * can be sent: if the phone will not save it, it is taken back and nothing goes anywhere.
 */
export async function did(made) {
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

/** Refuses in words when nothing may be changed from this phone right now. */
export function mayChange() {
  if (app.cantSave) throw new actions.Refusal("This phone isn't saving, so nothing can be changed right now.");
  if (app.state.wasRemoved) throw new actions.Refusal("This phone isn't part of the house any more.");
}

/** Works out what an action would make. `rule` is a function from core/ taking (house, input). */
export function run(rule, input) {
  mayChange();
  return rule(house(), { device: me(), now: Date.now(), ...input });
}

/** The same, for the stock actions by name. */
export const act = (name, input) => run(actions[name], input);

/** Words for something that went wrong: a refusal's own words, or a plain "try again". */
export const wordsFor = (error, otherwise = "That didn't work. Try again.") =>
  (error instanceof actions.Refusal || error?.name === 'Refusal' || error?.name === 'CloudRefusal' || error?.forPerson === true
    ? error.message : otherwise);

/** Does something a tap asked for, and says why not when it cannot be done. */
export function attempt(work, onRefused) {
  try {
    return work();
  } catch (error) {
    const words = wordsFor(error);
    if (onRefused) onRefused(words); else { app.notice = words; render(); }
    return null;
  }
}

// ---------- moving between screens ----------

export const top = () => app.stack.at(-1) ?? null;
export const isUnlocked = (locationId) => app.unlocked?.id === locationId;

function dropUnlockIfClosed() {
  // The scan belongs to the location's screen: once that screen is closed, it is given up.
  if (app.unlocked && !app.stack.some((screen) => screen.kind === 'location' && screen.id === app.unlocked.id)) app.unlocked = null;
}

export function openTab(name) {
  const depth = app.stack.length;
  app.stack = [];
  dropUnlockIfClosed();
  if (depth > 0 && typeof history.state?.backroom === 'number') history.go(-Math.min(depth, history.state.backroom));
  app.tab = name;
  app.notice = '';
  app.done = '';
  render();
  window.scrollTo(0, 0);
}

/** Opens a screen on top of what is showing. The phone's Back button closes it again. */
export function push(screen) {
  app.stack.push(screen);
  history.pushState({ backroom: app.stack.length }, '');
  app.notice = '';
  render();
  window.scrollTo(0, 0);
}

/** Closes the top screen. */
export function back() {
  if (app.stack.length === 0) return;
  if (history.state?.backroom === app.stack.length) history.back(); else popTo(app.stack.length - 1);
}

/** The phone's Back button was used (or `back()` asked for it): close down to `depth` screens. */
export function popTo(depth) {
  if (app.stack.length <= depth) return;
  // A sheet belongs to the screen it was opened on: it never outlives it. (Most browsers
  // close the sheet first and leave the screen; one that does not must not leave a sheet
  // that can still change a shelf whose screen has gone.)
  for (const dialog of [...document.querySelectorAll('dialog[open]')].reverse()) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  }
  app.stack.length = Math.max(0, depth);
  dropUnlockIfClosed();
  app.notice = '';
  render();
}

/** Opens a location's own screen. `unlocked` only when its label was just scanned or its address typed. */
export function openLocation(location, unlocked) {
  if (unlocked) app.unlocked = { id: location.id, at: Date.now() };
  else if (app.unlocked?.id === location.id) app.unlocked = null;
  // Looking at another place from here is one more screen; the same place is shown again in place.
  if (top()?.kind === 'location' && top().id === location.id) { render(); return; }
  push({ kind: 'location', id: location.id });
}

/**
 * Back after a while away: every scan is given up. A sheet that was in the middle of a change
 * is closed with nothing saved, a shelf that was open is locked, and "Add to one location"
 * ends, so the next change anywhere needs its label scanned again.
 */
export function closeStaleUnlock() {
  if (!app.hiddenAt || Date.now() - app.hiddenAt <= UNLOCK_LASTS) return;
  app.hiddenAt = 0;
  // Each sheet closes itself the way its own Cancel does.
  for (const dialog of [...document.querySelectorAll('dialog[open]')].reverse()) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  }
  app.unlocked = null;
  const holdsAScan = (screen) => screen.kind === 'session';
  const keep = app.stack.findIndex(holdsAScan);
  if (keep >= 0) {
    if (typeof history.state?.backroom === 'number' && history.state.backroom === app.stack.length) history.go(keep - app.stack.length);
    app.stack.length = keep;
  }
  render();
}

// ---------- the frame every screen sits in ----------

export function header(title, { onBack = null, action = null } = {}) {
  return el('header', {},
    onBack ? el('button', { class: 'plain', id: 'back', onclick: onBack, text: '‹ Back' }) : el('span', {}),
    el('h1', { text: title }),
    action ?? el('span', {}));
}

/** A screen opened on top of a tab: its title with a Back button. */
export const pushedHeader = (title, action = null) => header(title, { onBack: back, action });

// ---------- pictures ----------

/** A small picture for an item, fetched once from the cloud and kept on the phone. */
export function thumb(item, { big = false } = {}) {
  const box = el('div', { class: big ? 'thumb big' : 'thumb', 'aria-hidden': 'true' });
  if (!item?.photo || !photos.isPhotoName(item.photo)) return box;
  const kept = app.thumbs.get(item.photo);
  if (typeof kept === 'string') {
    box.append(el('img', { src: kept, alt: '' }));
  } else if (kept === undefined && sync.isIn(app.state) && typeof app.api.photo === 'function') {
    app.thumbs.set(item.photo, null);
    app.api.photo(me(), app.state.identity.secret, item.photo, false).then((address) => {
      if (!address) { app.thumbs.delete(item.photo); return; }
      rememberThumb(item.photo, address);
      if (box.isConnected) box.replaceChildren(el('img', { src: address, alt: '' }));
    }).catch(() => app.thumbs.delete(item.photo));
  }
  return box;
}

/** Keeps a picture's small copy on the phone. Pictures are a nicety: if they cannot be kept, they are fetched again. */
export function rememberThumb(name, address) {
  app.thumbs.set(name, address);
  const small = Object.fromEntries([...app.thumbs].filter(([, value]) => typeof value === 'string').slice(-300));
  keep('thumbs', small);
}

// ---------- sheets ----------

/** After a sheet or the scanner closes: show anything that arrived meanwhile. */
export function afterSheet() {
  if (app.stale && !isBusy()) render();
}

/**
 * A sheet over the screen. `build(close)` gives what is in it. The phone's Back button, or a
 * tap on Cancel, closes it. Returns { dialog, close }.
 */
export function openSheet(title, build, { id = 'sheet', onClose = null } = {}) {
  const dialog = el('dialog', { class: 'sheet', id, 'aria-label': title });
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    dialog.close();
    dialog.remove();
    onClose?.();
    afterSheet();
  }
  dialog.append(el('h2', { text: title }), ...[build(close)].flat(3).filter(Boolean));
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}

/**
 * A small sheet that asks one thing and does it. `build(say)` gives what is in it (`say`
 * changes the words on the button); `onConfirm()` returns what the action made, or throws a
 * refusal, which is said in the sheet and nothing is changed.
 */
export function sheet(title, build, onConfirm, { confirmWords = 'Save', after = null } = {}) {
  const problem = el('p', { class: 'problem', id: 'sheet-problem', role: 'alert' });
  const ok = el('button', { class: 'big', id: 'sheet-ok', text: confirmWords });
  const { close } = openSheet(title, (shut) => [
    build((words) => { ok.textContent = words; }), problem,
    el('div', { class: 'row' }, el('button', { class: 'plain', id: 'sheet-cancel', text: 'Cancel', onclick: shut }), ok),
  ]);
  ok.addEventListener('click', async () => {
    // One tap does it once: a second tap while the first is still saving is not a second change.
    if (ok.disabled) return;
    ok.disabled = true;
    let made;
    try {
      made = await onConfirm();
    } catch (error) {
      ok.disabled = false;
      problem.textContent = wordsFor(error, "That didn't save. Try again.");
      return;
    }
    close();
    if (made) await did(made);
    after?.(made);
  });
}

/** A list of things to do, as big buttons. `options` are [id, words, run] (or null to leave a gap out). */
export function chooser(title, note, options, { id = 'actions' } = {}) {
  openSheet(title, (close) => [
    note && el('p', { class: 'small', text: note }),
    options.filter(Boolean).map(([optionId, words, runIt, more = {}]) => el('button', {
      class: more.danger ? 'big quiet danger' : 'big quiet', id: optionId, text: words,
      onclick: () => { close(); runIt(); },
    })),
    el('button', { class: 'plain', id: `${id}-cancel`, text: 'Cancel', onclick: close }),
  ], { id });
}

/** Asks "are you sure" in the page's own words. Resolves true only on the named button. */
export function confirmSheet(title, message, yesWords, { danger = true } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    openSheet(title, (close) => [
      message && el('p', { text: message }),
      el('button', { class: danger ? 'big quiet danger' : 'big', id: 'confirm-yes', text: yesWords, onclick: () => { answer = true; close(); } }),
      el('button', { class: 'plain', id: 'confirm-no', text: 'Cancel', onclick: close }),
    ], { id: 'confirm', onClose: () => resolve(answer) });
  });
}

/**
 * A number box with minus and plus. It only ever holds a whole number, and never one below
 * `least`: a count cannot be less than none, and taking or adding is at least one.
 */
export function numberBox(id, start, onChange, least = 0) {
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
    set: (value) => { input.value = String(value); changed(); },
  };
}

// ---------- the camera ----------

const QR = ['qr_code'];
// The kinds of product barcode the iPhone reads (a browser also tells UPC-A apart from EAN-13; they are the same code).
export const BARCODES = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

/** True when this browser can read codes with the camera (Android's Chrome can; an iPhone's Safari cannot). */
export const canScan = () => 'BarcodeDetector' in window && Boolean(navigator.mediaDevices?.getUserMedia);

/** Opens the camera and hands back the first code it reads. Null if cancelled or it cannot scan here. */
export function scan(title, { formats = QR, cantWords = "This browser can't scan codes. Type it in instead." } = {}) {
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
    if (!canScan()) {
      note.textContent = cantWords;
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
        const detector = new window.BarcodeDetector({ formats });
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

/** A big button to scan a label and a box to type its address instead. `onFound` is given the location. */
export function whereBox({ scanWords, placeholder, goWords, onFound, ids }) {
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

/**
 * Asks for a location by its label, in a sheet: "scan where it goes". Resolves with the
 * location (scanned or typed in this moment, so it counts as a scan), or null if cancelled.
 */
export function askWhere(title, { scanWords = 'SCAN THE LABEL', note = null } = {}) {
  return new Promise((resolve) => {
    let found = null;
    const { close } = openSheet(title, (shut) => [
      note && el('p', { class: 'small', text: note }),
      whereBox({ scanWords, placeholder: 'Or type the address, like pantry a1', goWords: 'Go', ids: 'where', onFound: (location) => { found = location; close(); } }),
      el('button', { class: 'plain', id: 'where-cancel', text: 'Cancel', onclick: shut }),
    ], { id: 'where', onClose: () => resolve(found) });
  });
}

// ---------- the last change, and taking it back ----------

/** One action in a line, in the iPhone's words: "Took 4 × Mason jars, quart, Garage B4". */
export function undoWords(action) {
  const [first, second] = action.parts;
  if (!first) return 'A change';
  if (action.kind === 'move' && action.parts.length === 2 && first.item.name === second.item.name) {
    const [out, into] = first.delta < 0 ? [first, second] : [second, first];
    return `Moved ${Math.abs(out.delta)} × ${out.item.name}, ${out.location.address} to ${into.location.address}`;
  }
  if (action.parts.length > 1) {
    const addresses = new Set(action.parts.map((part) => part.location.address));
    const place = addresses.size === 1 ? ` at ${first.location.address}` : '';
    if (action.kind === 'shelf') return `Shelf scan: ${action.parts.length} changes${place}`;
    if (action.kind === 'move') return `Moved ${Math.floor(action.parts.length / 2)} things`;
    return `${action.parts.length} changes${place}`;
  }
  const amount = Math.abs(first.delta);
  const thing = `${first.item.name}, ${first.location.address}`;
  return {
    add: `Added ${amount} × ${thing}`, take: `Took ${amount} × ${thing}`, discard: `Threw out ${amount} × ${thing}`,
    redate: `Date changed: ${thing}`,
  }[action.kind] ?? `Count fixed (${first.delta > 0 ? '+' : '−'}${amount}): ${thing}`;
}

export function undoRow(current) {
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
