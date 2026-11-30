// Adding things: the Add tab (say what it is first, then scan where it is going), the item
// form, picking an item the house already has, and "Add to one location" for putting a lot away.
//
// An "entry" is what the form hands on, as on the iPhone:
//   { draft: { name, unit, category, details, barcode, expiresOn }, photo, existing, replacePhoto,
//     wholeBin, confirmExpiry, expiryIsEstimate }
// and "finish" says what happens next: { at: location } saves it there now; { then: fn } hands
// the entry on, to be placed once the label of where it is going has been scanned.
import {
  app, el, house, header, pushedHeader, undoRow, thumb, push, back, render, act, run, did, openSheet, sheet, askWhere, numberBox,
  expiryPicker, wordsFor, canScan, scan, BARCODES, CATEGORIES, plural, isBusy,
} from './kit.js';
import { pushed } from './screens.js';
import { rules } from './rules.js';
import { adding, askPurpose } from './location.js';
import { takePhoto, keepAsItemPhoto, jpeg, shown } from './camera.js';
import { Refusal } from '../core/actions.js';
import { MAX_QUANTITY, WHOLE_BIN_UNIT } from '../core/house.js';

/** The AI ways of adding, when that part of the app is loaded. Set by ui/ai.js: scan({ kind, finish, location }). */
export const aiAdding = { scan: null };

const WHOLE_BIN_WORDS = 'One entry for the whole bin. It is not counted.';

// ---------- saving an entry at a location ----------

const together = (...made) => ({
  rows: made.flatMap((each) => each?.rows ?? []),
  events: made.flatMap((each) => each?.events ?? []),
  scans: made.flatMap((each) => each?.scans ?? []),
});

/** Keeps what was made, or refuses in words when this phone would not save it (it has then been taken back). */
async function saved(made) {
  if (!(await did(made))) throw new Refusal("This phone isn't saving, so nothing was added.");
}

/** Takes a picture back off the waiting list when what it was for did not save. */
function unkeep(name) {
  if (name) delete app.photosToSend[name];
}

/**
 * Saves an entry at a location whose label has been scanned. Returns the words to show
 * ("3 jars added to PANTRY A1"). Throws a refusal, having changed nothing, when it cannot.
 */
export async function saveEntry(entry, quantity, replacing, location) {
  const address = location.address.toUpperCase();
  const firstScan = !location.firstScannedAt && location.purpose ? act('firstScan', { location: location.id }) : null;
  let photoName = null;
  try {
    if (entry.wholeBin) {
      if (entry.photo) photoName = await keepAsItemPhoto(entry.photo);
      const record = run(rules.recordWholeBin, {
        location: location.id, replacing: replacing?.id ?? null,
        draft: { ...entry.draft, unit: WHOLE_BIN_UNIT, photo: photoName },
      });
      await saved(together(record, firstScan));
      const name = String(entry.draft.name ?? '').trim();
      return record.refreshed ? `${name} at ${address} updated` : `${name} added to ${address}`;
    }
    const unit = entry.existing?.unit ?? (String(entry.draft.unit ?? '').trim() || 'each');
    if (entry.existing) {
      const added = act('addMore', { item: entry.existing.id, location: location.id, quantity, expiresOn: entry.draft.expiresOn ?? '' });
      let pictured = null;
      if (entry.photo && (!entry.existing.photo || entry.replacePhoto)) {
        photoName = await keepAsItemPhoto(entry.photo);
        if (photoName) pictured = run(rules.setPhoto, { item: entry.existing.id, photo: photoName });
      }
      await saved(together(pictured, added, firstScan));
    } else {
      if (entry.photo) photoName = await keepAsItemPhoto(entry.photo);
      const added = run(rules.addNewItem, { ...entry.draft, photo: photoName, location: location.id, quantity });
      await saved(together(added, firstScan));
    }
    return `${quantity} ${unit} added to ${address}`;
  } catch (error) {
    unkeep(photoName);
    throw error;
  }
}

/** "PANTRY A1 already has Mugs and Hockey gear": is this bin one of those, looked at again? Resolves { replacing } or null if cancelled. */
function askWholeBin(entry, location) {
  if (!entry.wholeBin) return Promise.resolve({ replacing: null });
  const others = rules.wholeBinsToAskAbout(house(), { before: entry.draft.name, location: location.id });
  if (others.length === 0) return Promise.resolve({ replacing: null });
  const names = others.map((item) => item.name);
  const list = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  return new Promise((resolve) => {
    let answer = null;
    openSheet(`${location.address.toUpperCase()} already has ${list}`, (close) => [
      el('p', { text: 'Same bin, looked at again? Update it. Something else kept in there too? Add it as another.' }),
      others.slice(0, 3).map((item) => el('button', { class: 'big quiet', dataset: { update: item.name }, text: `Update ${item.name}`, onclick: () => { answer = { replacing: item }; close(); } })),
      el('button', { class: 'big quiet', id: 'bin-another', text: 'Add as another', onclick: () => { answer = { replacing: null }; close(); } }),
      el('button', { class: 'plain', id: 'bin-cancel', text: 'Cancel', onclick: close }),
    ], { id: 'whole-bin', onClose: () => resolve(answer) });
  });
}

// ---------- item first: scan where it is going, then say how many ----------

/** After the form: scan the label of where it is going, then how many. Calls onSaved(words). */
export async function placeEntry(entry, onSaved) {
  const location = await askWhere("Scan where it's going");
  if (!location) return;
  if (!location.purpose) {
    // Whether or not it is said what the place is, what was typed still gets its "how many".
    await new Promise((resolve) => askPurpose(location, { onClose: resolve }));
  }
  countEntryAt(entry, house().location(location.id) ?? location, onSaved);
}

function countEntryAt(entry, location, onSaved) {
  const name = entry.existing?.name ?? entry.draft.name;
  const unit = entry.existing?.unit ?? (String(entry.draft.unit ?? '').trim() || 'each');
  const asksExpiry = !entry.wholeBin && Boolean(entry.existing) && (entry.confirmExpiry || (!entry.draft.expiresOn && !entry.photo));
  const unseen = entry.confirmExpiry ? entry.draft.expiresOn : null;
  const picker = asksExpiry ? expiryPicker('place-expires', unseen ?? null, entry.expiryIsEstimate ? 'Estimated, no date was readable. Check the date.' : null) : null;
  const problem = el('p', { class: 'problem', id: 'place-problem', role: 'alert' });
  const box = entry.wholeBin ? null : numberBox('place-qty', 1, null, 1);
  const { close } = openSheet(entry.wholeBin ? 'Add it here?' : 'How many did you add?', (shut) => [
    el('p', { class: 'small tight', text: `${name} is going to` }),
    el('p', { class: 'address big-address', id: 'place-address', text: location.address.toUpperCase() }),
    entry.wholeBin ? el('p', { class: 'small', text: WHOLE_BIN_WORDS }) : [box.node, el('p', { class: 'small', text: unit })],
    picker?.nodes, problem,
    el('button', {
      class: 'big', id: 'place-add', text: 'Add',
      onclick: async (event) => {
        const button = event.currentTarget;
        if (button.disabled) return;
        const quantity = entry.wholeBin ? 1 : box.read();
        const placed = { ...entry, draft: { ...entry.draft } };
        if (asksExpiry) placed.draft.expiresOn = picker.read();
        const asked = await askWholeBin(placed, location);
        if (!asked) return;
        button.disabled = true;
        try {
          const words = await saveEntry(placed, quantity, asked.replacing, location);
          close();
          onSaved(words);
        } catch (error) {
          button.disabled = false;
          problem.textContent = wordsFor(error, "That didn't save. Try again.");
        }
      },
    }),
    el('button', { class: 'plain', id: 'place-cancel', text: 'Cancel', onclick: shut }),
  ], { id: 'place' });
}

// ---------- the item form ----------

const FIELDS = ['name', 'unit', 'category', 'details', 'expiry'];

/**
 * The form for one thing. `start` is what is already known: { photo, scan (what the AI read:
 * name, unit, category, details, expiresOn, expiryIsEstimate, unsure, note, sameAs), barcode,
 * notice, wholeBin, notThis }. `finish` is { at: location } or { then: fn }; `done(words)` is
 * called once it is saved or handed on.
 */
export function itemForm({ finish, start = {}, done = () => {} }) {
  const scanned = start.scan ?? null;
  const wholeBin = Boolean(start.wholeBin);
  const itemFirst = typeof finish.then === 'function';
  let photo = start.photo ?? null;
  let estimate = Boolean(scanned?.expiryIsEstimate);
  const flagged = new Set((scanned?.unsure ?? []).filter((field) => FIELDS.includes(field)));

  const input = (id, props) => el('input', { id: `form-${id}`, autocomplete: 'off', ...props });
  const name = input('name', { value: scanned?.name ?? '', placeholder: wholeBin ? 'Name, like Mugs or Hockey gear' : 'Name, like Mason jars, quart', 'aria-label': 'Name', maxlength: 120 });
  const unit = input('unit', { value: wholeBin ? WHOLE_BIN_UNIT : (scanned?.unit ?? 'each'), placeholder: 'Counted in, like jars or rolls', 'aria-label': 'Counted in', autocapitalize: 'off', maxlength: 30 });
  const categoryNow = scanned?.category ?? 'Other';
  const category = el('select', { id: 'form-category', 'aria-label': 'Category' }, (CATEGORIES.includes(categoryNow) ? CATEGORIES : [...CATEGORIES, categoryNow]).map((each) => el('option', { value: each, text: each, selected: each === categoryNow })));
  const details = input('details', { value: scanned?.details ?? '', placeholder: wholeBin ? "What's inside: helmet, sticks, skates (optional)" : 'Details: brand, size, colour (optional)', 'aria-label': 'Details', maxlength: 400 });
  const barcode = input('barcode', { value: start.barcode ?? '', placeholder: 'Barcode number (optional)', 'aria-label': 'Barcode number', inputmode: 'numeric', maxlength: 40 });
  const quantity = numberBox('form-qty', scanned ? '' : 1, null, 1);
  const picker = expiryPicker('form-expires', scanned?.expiresOn ?? null, estimate ? 'Estimated, no date was readable. Check the date.' : null);
  const problem = el('p', { class: 'problem', id: 'form-problem', role: 'alert' });

  // "Check this" under what the scan was unsure of, until the person changes it.
  const flags = Object.fromEntries(FIELDS.map((field) => [field, el('p', { class: 'flag', dataset: { flag: field }, text: 'Check this', hidden: !flagged.has(field) })]));
  const clears = (node, field) => node.addEventListener('input', () => { flagged.delete(field); flags[field].hidden = true; });
  clears(name, 'name'); clears(unit, 'unit'); clears(category, 'category'); clears(details, 'details');
  category.addEventListener('change', () => { flagged.delete('category'); flags.category.hidden = true; });

  // ----- the photo -----
  const photoBox = el('div', { id: 'form-photo' });
  const paintPhoto = () => {
    photoBox.replaceChildren(...(photo
      ? [el('img', { class: 'photo', src: shown(jpeg(photo, 800, 0.7).text), alt: wholeBin ? 'Photo of the whole bin' : 'Photo of the item' }),
        el('div', { class: 'row' },
          el('button', { id: 'form-photo-again', text: 'Take it again', onclick: addPhoto }),
          el('button', { class: 'danger', id: 'form-photo-remove', text: 'Remove photo', onclick: () => { photo = null; paintPhoto(); } }))]
      : [el('button', { id: 'form-photo-add', text: 'Add a photo', onclick: addPhoto })]));
  };
  async function addPhoto() {
    const taken = await takePhoto();
    if (!taken) return;
    photo = taken;
    paintPhoto();
  }
  paintPhoto();

  // ----- the barcode, and what the product lists say it is -----
  const lookupLine = el('div', { id: 'form-lookup' });
  const lookupButton = el('button', { id: 'form-lookup-go', text: 'Look it up', onclick: () => lookUp() });
  let lookedUp = null;
  let asking = 0;
  const say = (words, kind = 'small') => lookupLine.replaceChildren(el('p', { class: kind, id: 'lookup-words', text: words }));
  const blank = (node) => node.value.trim() === '';
  const use = (found) => {
    name.value = found.name;
    if (blank(details)) details.value = found.details ?? '';
    if (category.value === 'Other' && CATEGORIES.includes(found.category)) category.value = found.category;
    say(`Found on ${found.source}. Check the name.`, 'good');
    paintExtras();
  };
  async function lookUp() {
    const code = rules.askable(barcode.value);
    if (!code) return;
    lookedUp = code;
    const mine = rules.itemsLike(house(), { name: '', barcode: code, sameAs: null }).find((item) => item.id !== start.notThis);
    if (mine) {
      if (blank(name)) {
        name.value = mine.name; unit.value = mine.unit;
        if (CATEGORIES.includes(mine.category)) category.value = mine.category;
        if (blank(details)) details.value = mine.details;
      }
      say(`That's ${mine.name}, already in Backroom.`, 'good');
      paintExtras();
      return;
    }
    if (app.prefs.looksUpBarcodes === false) { lookedUp = null; lookupLine.replaceChildren(); return; }
    const mineTurn = ++asking;
    lookupLine.replaceChildren(el('div', { class: 'spinner' }), el('p', { class: 'small', text: 'Looking it up…' }));
    paintExtras();
    const answer = await rules.lookUp(code);
    // Typed over, or asked again, while it was looking: this answer is for an old question.
    if (mineTurn !== asking || lookedUp !== code) return;
    if (answer.status === 'found') {
      if (blank(name) || name.value.trim() === answer.found.name) use(answer.found);
      else {
        lookupLine.replaceChildren(
          el('p', { class: 'small', id: 'lookup-words', text: `${answer.found.source} calls it “${answer.found.name}”.` }),
          el('button', { id: 'lookup-use', text: 'Use that name', onclick: () => use(answer.found) }));
      }
    } else if (answer.status === 'unknown') {
      say('No list knew this barcode. Type the name and Backroom will know it next time.');
    } else {
      say("Couldn't look it up just now. Type the name.", 'flag');
    }
    paintExtras();
  }
  barcode.addEventListener('input', () => {
    if (rules.askable(barcode.value) !== lookedUp) { asking += 1; lookedUp = null; lookupLine.replaceChildren(); }
    paintExtras();
  });
  const barcodeProblem = el('p', { class: 'small', id: 'form-barcode-note', text: 'If it has one, Backroom recognises the same thing next time.' });
  async function scanBarcode() {
    const code = await scan('Scan its barcode', { formats: BARCODES, cantWords: "This browser can't scan barcodes. Type the number instead." });
    if (!code) return;
    barcode.value = code;
    lookUp();
  }
  const fillFromBarcode = el('button', { id: 'form-fill-by-barcode', text: 'Scan its barcode to fill this in', onclick: scanBarcode });
  function paintExtras() {
    lookupButton.hidden = !(rules.askable(barcode.value) && lookedUp === null && lookupLine.childElementCount === 0);
    fillFromBarcode.hidden = !(!wholeBin && !scanned && canScan() && app.prefs.looksUpBarcodes !== false && blank(name));
  }
  name.addEventListener('input', paintExtras);

  const draft = () => (wholeBin
    ? { name: name.value, unit: WHOLE_BIN_UNIT, category: category.value, details: details.value, barcode: '', expiresOn: '' }
    : { name: name.value, unit: unit.value, category: category.value, details: details.value, barcode: barcode.value, expiresOn: picker.read() });

  const title = wholeBin ? 'Whole bin' : (scanned ? 'Check it' : 'Type it in');
  const saveButton = el('button', { class: 'big', id: 'form-save', text: itemFirst ? 'Next' : 'Save' });
  const { close } = openSheet(title, (shut) => [
    start.notice && el('p', { class: 'card banner', id: 'form-notice', text: `${start.notice} Type it in below.${photo ? ' The photo is kept.' : ''}` }),
    scanned && el('div', { class: 'card', id: 'form-from-scan' },
      el('p', { class: 'strong', text: flagged.size > 0 ? 'Check the marked fields.' : wholeBin ? 'Filled in from the photo. Check it.' : 'Filled in from the photo. Check it, then say how many.' }),
      wholeBin && el('p', { class: 'small', text: WHOLE_BIN_WORDS }),
      scanned.note && el('p', { class: 'small', text: scanned.note })),
    !scanned && wholeBin && el('p', { class: 'small', text: WHOLE_BIN_WORDS }),
    el('label', { text: 'Photo' }), photoBox,
    el('label', { for: 'form-name', text: wholeBin ? "What's in it?" : 'What is it?' }), name, flags.name, fillFromBarcode,
    !wholeBin && [
      !itemFirst && [el('label', { for: 'form-qty', text: 'How many' }), quantity.node],
      el('label', { for: 'form-unit', text: 'Counted in' }), unit, flags.unit,
      el('p', { class: 'small', text: itemFirst ? "You say how many after you scan where it's going." : "Count in what you'd take. A case of 12 jars is 12 jars." }),
      el('label', { text: 'Expiry' }), picker.nodes, flags.expiry,
      el('p', { class: 'small', text: 'For food and anything else that goes off. It shows on the Expired tab when its day passes.' }),
      el('label', { for: 'form-barcode', text: 'Barcode' }), barcode,
      el('div', { class: 'row' }, canScan() && el('button', { id: 'form-barcode-scan', text: 'Scan its barcode', onclick: scanBarcode }), lookupButton),
      lookupLine, barcodeProblem,
    ],
    el('label', { for: 'form-category', text: wholeBin ? "What you'd search for" : 'More' }), category, flags.category, details, flags.details,
    problem,
    saveButton,
    el('button', { class: 'plain', id: 'form-cancel', text: 'Cancel', onclick: shut }),
  ], { id: 'form' });
  paintExtras();

  async function complete(entry) {
    if (itemFirst) { close(); finish.then(entry); return; }
    const count = wholeBin ? 1 : quantity.read();
    const asked = await askWholeBin(entry, finish.at);
    if (!asked) return;
    saveButton.disabled = true;
    try {
      const words = await saveEntry(entry, count, asked.replacing, finish.at);
      close();
      done(words);
    } catch (error) {
      saveButton.disabled = false;
      problem.textContent = wordsFor(error, "That didn't save. Try again.");
    }
  }

  saveButton.addEventListener('click', () => {
    if (saveButton.disabled) return;
    problem.textContent = '';
    const made = draft();
    if (!made.name.trim()) { problem.textContent = 'Give it a name.'; return; }
    if (!itemFirst && !wholeBin && !/^\d+$/.test(quantity.read())) { problem.textContent = 'Say how many.'; return; }
    if (wholeBin) { complete({ draft: made, photo, wholeBin: true }); return; }
    // Something the house already has, by barcode or by name: more of that, or its own thing?
    const alike = rules.itemsLike(house(), { name: made.name, barcode: made.barcode, sameAs: scanned?.sameAs ?? null }).find((item) => item.id !== start.notThis);
    if (!alike) { complete({ draft: made, photo, expiryIsEstimate: estimate && picker.read() === (scanned?.expiresOn ?? '') }); return; }
    const total = house().total(alike.id);
    openSheet(`Add to the ${alike.name} you already have?`, (shut) => [
      el('p', { text: `There ${total === 1 ? 'is' : 'are'} ${total} ${alike.unit} of it in Backroom. Adding to it keeps one item with one count.` }),
      el('button', { class: 'big quiet', id: 'match-add', text: 'Add to it', onclick: () => { shut(); complete({ draft: made, photo, existing: alike }); } }),
      photo && alike.photo && el('button', { class: 'big quiet', id: 'match-add-photo', text: 'Add to it, use new photo', onclick: () => { shut(); complete({ draft: made, photo, existing: alike, replacePhoto: true }); } }),
      el('button', { class: 'big quiet', id: 'match-separate', text: 'Keep separate', onclick: () => { shut(); complete({ draft: made, photo }); } }),
      el('button', { class: 'plain', id: 'match-cancel', text: 'Cancel', onclick: shut }),
    ], { id: 'match' });
  });
}

// ---------- picking an item the house already has ----------

/**
 * A list of the house's items to pick from, with a box to narrow it. `onPick(item)` gets the
 * choice. `inStockOnly` leaves out whole-bin entries and anything there is none of.
 */
export function pickExisting({ onPick, inStockOnly = false, title = 'Pick an existing item' }) {
  const list = el('div', { id: 'pick-list' });
  const box = el('input', { id: 'pick-find', type: 'search', placeholder: 'Find an item', 'aria-label': 'Find an item', autocomplete: 'off', maxlength: 80 });
  const { close } = openSheet(title, (shut) => [box, list, el('button', { class: 'plain', id: 'pick-cancel', text: 'Cancel', onclick: shut })], { id: 'pick' });
  const paint = () => {
    const current = house();
    const typed = box.value.trim();
    let found = typed ? rules.searchItems(current, typed) : current.items;
    if (inStockOnly) found = found.filter((item) => !item.isWholeBin && current.total(item.id) > 0);
    list.replaceChildren(...(found.length === 0
      ? [el('p', { class: 'note', text: typed ? 'Nothing matches.' : 'Nothing in Backroom yet.' })]
      : found.slice(0, 60).map((item) => el('button', { class: 'row', dataset: { pick: item.name }, onclick: () => { close(); onPick(item); } },
        thumb(item),
        el('div', { class: 'grow' }, el('p', { class: 'strong tight', text: item.name }), item.details && el('p', { class: 'small tight', text: item.details })),
        el('span', { class: 'count', text: item.isWholeBin ? 'set' : `${current.total(item.id)} ${item.unit}` })))));
  };
  box.addEventListener('input', paint);
  paint();
}

/** "Add how many?" of an item the house has, at a location, with its expiry date. */
export function addMoreOf(item, location, { startingExpiry = null, expiryNote = null, photo = null, onSaved = () => {} } = {}) {
  const picker = expiryPicker('more-expires', startingExpiry, expiryNote);
  let box;
  sheet('Add how many?', (say) => {
    const label = (value) => say(value === '' ? 'Add' : `Add ${value}`);
    box = numberBox('qty', 1, label, 1);
    label('1');
    return [el('p', { class: 'small', text: `${item.name} · ${item.unit}` }), box.node, ...picker.nodes];
  }, async () => {
    const quantity = box.read();
    if (!/^\d+$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
    const words = await saveEntry({ draft: { expiresOn: picker.read() }, photo, existing: item }, quantity, null, location);
    onSaved(words);
    return null;
  });
}

// ---------- the ways to add at a location that is already unlocked ----------

function waysToAdd(location, done) {
  const finish = { at: location };
  return [
    aiAdding.scan && ['add-ai', 'Scan with AI', () => aiAdding.scan({ kind: 'item', finish, location, done })],
    aiAdding.scan && ['add-bin', 'Scan a whole bin', () => aiAdding.scan({ kind: 'wholeBin', finish, location, done })],
    ['add-typed', 'Type it in', () => itemForm({ finish, done })],
    ['add-pick', 'Pick an existing item', () => pickExisting({ onPick: (item) => addMoreOf(item, location, { onSaved: done }) })],
  ].filter(Boolean);
}

/** "Add item" at an unlocked location: choose how. */
adding.at = (location) => {
  openSheet('Add item', (close) => [
    waysToAdd(location, () => {}).map(([id, words, go]) => el('button', { class: 'big quiet', id, text: words, onclick: () => { close(); go(); } })),
    aiAdding.scan && el('p', { class: 'small', text: 'Scan with AI takes one photo and fills the form for you to check. Scan a whole bin is a general scan: one photo of a bin, cabinet or drawer, like mugs or hockey gear, saved as one entry and not counted.' }),
    el('button', { class: 'plain', id: 'add-cancel', text: 'Cancel', onclick: close }),
  ], { id: 'add-ways' });
};

// ---------- putting a lot away at one location ----------

async function startSession() {
  const location = await askWhere("Scan where they're going");
  if (!location) return;
  app.done = '';
  push({ kind: 'session', id: location.id, started: Date.now(), visited: [location.id] });
  if (!location.purpose) askPurpose(location);
}

function sessionSummary(current, screen) {
  const counts = screen.visited
    .map((id) => ({ location: current.location(id), count: current.location(id) ? rules.addedAt(current, { location: id, since: screen.started }).length : 0 }))
    .filter((each) => each.location && each.count > 0);
  const total = counts.reduce((sum, each) => sum + each.count, 0);
  if (total === 0) return '';
  const things = `${total} ${total === 1 ? 'thing' : 'things'}`;
  return counts.length === 1 ? `${things} added to ${counts[0].location.address.toUpperCase()}` : `${things} added to ${counts.length} locations`;
}

function sessionScreen(current, screen) {
  const location = current.location(screen.id);
  if (!location) return null;
  const added = rules.addedAt(current, { location: location.id, since: screen.started });
  const again = () => { if (!isBusy()) render(); };
  const finish = () => { app.done = sessionSummary(house(), screen); back(); };
  return [
    pushedHeader('Add to one location', el('button', { class: 'plain strong', id: 'session-done', text: 'Done', onclick: finish })),
    el('main', {},
      el('section', { class: 'card' },
        el('p', { class: 'small tight', text: 'Everything you add goes to' }),
        el('div', { class: 'row' },
          el('p', { class: 'address big-address grow', id: 'session-address', text: location.address.toUpperCase() }),
          el('span', { class: 'badge open', text: 'Unlocked' })),
        location.nickname && el('p', { class: 'small', text: location.nickname })),
      el('section', { class: 'card steps' },
        waysToAdd(location, again).map(([id, words, go]) => el('button', { class: 'big quiet', id: `session-${id}`, text: words, onclick: go }))),
      undoRow(current),
      el('section', { class: 'card', id: 'session-added' },
        el('h2', { text: added.length === 0 ? 'Added here just now' : `Added here just now (${added.length})` }),
        added.length === 0 && el('p', { class: 'note', text: 'Nothing yet. No more scanning: pick a way to add above, and keep going.' }),
        added.map((entry) => el('div', { class: 'row recent' },
          el('span', { class: 'delta up', text: `+${entry.delta}` }), el('span', { class: 'grow strong', text: entry.itemName }), el('span', { class: 'small', text: entry.unit })))),
      el('section', { class: 'card' },
        el('button', {
          id: 'session-next', text: 'Scan a different location',
          onclick: async () => {
            const next = await askWhere('Scan the next location');
            if (!next) return;
            screen.id = next.id;
            if (!screen.visited.includes(next.id)) screen.visited.push(next.id);
            render();
            if (!next.purpose) askPurpose(next);
          },
        }))),
  ];
}

pushed.session = sessionScreen;

// ---------- the Add tab ----------

export function addScreen(current) {
  const placed = (words) => { app.done = words; render(); window.scrollTo(0, 0); };
  const place = (entry) => placeEntry(entry, placed);
  const finish = { then: place };
  return [
    header('Add item'),
    el('main', {},
      app.done && el('p', { class: 'card good', id: 'add-done', role: 'status', text: app.done }),
      undoRow(current),
      el('section', { class: 'card steps' },
        aiAdding.scan && el('button', { class: 'big', id: 'add-ai', text: 'Scan with AI', onclick: () => { app.done = ''; aiAdding.scan({ kind: 'item', finish, location: null, done: placed }); } }),
        el('button', { class: aiAdding.scan ? 'big quiet' : 'big', id: 'add-typed', text: 'Type it in', onclick: () => { app.done = ''; itemForm({ finish }); } }),
        el('button', {
          class: 'big quiet', id: 'add-pick', text: 'Pick an existing item',
          onclick: () => { app.done = ''; pickExisting({ onPick: (item) => place({ draft: { name: item.name, unit: item.unit, expiresOn: '' }, existing: item }) }); },
        }),
        el('p', { class: 'small', text: "Say what it is first. Then scan the label of where it's going, and say how many you added." })),
      el('section', { class: 'card steps' },
        el('button', { class: 'big quiet', id: 'add-session', text: 'Add to one location', onclick: startSession }),
        el('p', { class: 'small', text: 'Putting a lot away? Scan the label once. Everything you add after that goes there, with no more scanning.' }),
        aiAdding.scan && el('button', { class: 'big quiet', id: 'add-bin', text: 'Scan a whole bin', onclick: () => { app.done = ''; aiAdding.scan({ kind: 'wholeBin', finish, location: null, done: placed }); } }),
        aiAdding.scan && el('p', { class: 'small', text: "A general scan: one photo of a whole bin, cabinet or drawer, like mugs or hockey gear. It's saved as one entry and not counted." }))),
  ];
}

export { plural };
