// What the person's own Claude key adds: "Scan with AI" (one photo fills in the form), "Scan a
// whole bin", the shelf scan (one photo of everything at a location, checked before anything
// changes), and "Take by photo".
//
// A photo goes to Anthropic only when one of these is tapped, with the names of items already
// in Backroom so it can spot more of the same. The key is read from this phone's storage at
// that moment and handed straight to the request; it is never kept in memory, shown or logged.
import {
  app, el, house, openSheet, wordsFor, keep, canScan, BARCODES, numberBox, isUnlocked, run, did, thumb,
} from './kit.js';
import { Refusal } from '../core/actions.js';
import { rules } from './rules.js';
import { readKey, keyExtras, setPref } from './settings.js';
import { takePhoto, jpeg, shown, keepAsItemPhoto, AI_PHOTO } from './camera.js';
import { aiAdding, itemForm, addMoreOf, pickExisting } from './add.js';
import { shelfScan } from './location.js';
import { takeByScan } from './item.js';
import { homeExtras } from './home.js';
import * as photos from '../core/photos.js';
import { MAX_QUANTITY } from '../core/house.js';

// ---------- asking Claude ----------

/** A stand-in for Claude in the demo house, so the screens can be tried with no key and no cost. */
export const demo = { ask: null };

async function ask(kind, input) {
  if (app.isDemo && demo.ask) return demo.ask(kind, input);
  const key = await readKey();
  const result = await rules.ai[kind]({ ...input, key, model: app.prefs.scanModel ?? rules.ai.defaultModel });
  if (result?.usage) {
    app.prefs = { ...app.prefs, usage: rules.ai.addUsage(app.prefs.usage, result.usage, new Date()) };
    keep('prefs', app.prefs);
  }
  return result;
}

/** A barcode that happens to be in the photo, read on the phone. Null when there is none or it cannot look. */
async function barcodeIn(photo) {
  if (!canScan()) return null;
  try {
    const found = await new window.BarcodeDetector({ formats: BARCODES }).detect(photo.bitmap);
    // The first that is a product's barcode: a Backroom label in the picture is not one.
    return rules.ai.productBarcode(found.map((each) => each.rawValue));
  } catch {
    return null;
  }
}

/** The photo as it is sent: its long edge at most 1568 pixels, as on the iPhone. */
const forClaude = (photo) => jpeg(photo, AI_PHOTO.edge, AI_PHOTO.quality);

/**
 * Shows the photo with "working on it" words while `work()` runs. `other` is a way out
 * ([words, run]) that gives up waiting. Resolves with what `work` gave, { failed: words } if
 * it could not, or null if the person gave up (their way out has then been run).
 */
function whileReading(title, photo, words, more, work, other) {
  return new Promise((resolve) => {
    let over = false;
    const settle = (value) => { if (!over) { over = true; close(); resolve(value); } };
    const { close } = openSheet(title, () => [
      el('img', { class: 'photo', src: shown(jpeg(photo, 800, 0.7).text), alt: 'The photo' }),
      el('div', { class: 'spinner' }),
      el('p', { class: 'strong', id: 'reading-words', text: words }),
      more && el('p', { class: 'small', text: more }),
      el('button', { class: 'plain', id: 'reading-other', text: other[0], onclick: () => { if (!over) { over = true; close(); resolve(null); other[1](); } } }),
    ], { id: 'reading', onClose: () => { if (!over) { over = true; resolve(null); } } });
    work().then(settle, (error) => settle({ failed: wordsFor(error, "The photo couldn't be read.") }));
  });
}

/** "Is it this item?" with the photo beside what Backroom has. Resolves true, false, or null if closed. */
function sameItemQuestion({ title, item, whereWords, photo, yesWords, noWords, caption }) {
  return new Promise((resolve) => {
    let answer = null;
    const current = house();
    openSheet(title, (close) => [
      photo && el('img', { class: 'photo', src: shown(jpeg(photo, 800, 0.7).text), alt: 'The photo' }),
      el('p', { class: 'strong', text: 'Is it this item?' }),
      el('div', { class: 'row', id: 'same-item' },
        thumb(current.item(item.id) ?? item),
        el('div', { class: 'grow' }, el('p', { class: 'strong tight', text: item.name }), item.details && el('p', { class: 'small tight', text: item.details }), el('p', { class: 'small tight', text: whereWords }))),
      el('button', { class: 'big', id: 'same-yes', text: yesWords, onclick: () => { answer = true; close(); } }),
      el('button', { class: 'big quiet', id: 'same-no', text: noWords, onclick: () => { answer = false; close(); } }),
      el('p', { class: 'small', text: caption }),
    ], { id: 'same', onClose: () => resolve(answer) });
  });
}

// ---------- Scan with AI, and Scan a whole bin ----------

function whereWords(item, location) {
  const current = house();
  if (location) {
    const here = current.countAt(item.id, location.id).quantity;
    if (here > 0) return `${here} ${item.unit} here`;
  }
  const places = current.places(item.id);
  if (places.length === 0) return 'none left';
  const more = places.length - 1;
  return `${places[0].quantity} ${item.unit} at ${places[0].location.address}${more > 0 ? ` and ${more} more place${more === 1 ? '' : 's'}` : ''}`;
}

aiAdding.scan = async ({ kind, finish, location, done }) => {
  const wholeBin = kind === 'wholeBin';
  const photo = await takePhoto();
  if (!photo) return;
  const title = wholeBin ? 'Scan a whole bin' : 'Scan with AI';
  const known = wholeBin ? [] : rules.knownItems(house(), { near: location?.id ?? null });
  const code = barcodeIn(photo);
  const sent = forClaude(photo);
  const result = await whileReading(title, photo, 'Reading the photo…', null,
    () => ask('scanItem', { photo: sent.text, known, kind }),
    ['Type it in instead', () => itemForm({ finish, start: { photo, wholeBin }, done })]);
  if (!result) return;
  const barcode = wholeBin ? null : await code;
  if (result.failed) {
    itemForm({ finish, start: { photo, barcode, notice: result.failed, wholeBin }, done });
    return;
  }
  const start = { photo, scan: result.draft, barcode, wholeBin };
  const seen = wholeBin ? null : rules.itemSeen(house(), { draft: result.draft, barcode });
  if (!seen) { itemForm({ finish, start, done }); return; }

  const yes = await sameItemQuestion({
    title, item: seen, whereWords: whereWords(seen, location), photo,
    yesWords: 'Yes, add more of it', noWords: "No, it's something else",
    caption: "Yes uses what Backroom already knows about it. You only say how many you're adding.",
  });
  if (yes === null) return;
  if (!yes) { itemForm({ finish, start: { ...start, notThis: seen.id }, done }); return; }
  const lot = {
    name: result.draft.name ?? '', unit: result.draft.unit ?? 'each', category: result.draft.category ?? 'Other',
    details: result.draft.details ?? '', barcode: barcode ?? '', expiresOn: result.draft.expiresOn ?? '',
  };
  const estimated = Boolean(result.draft.expiryIsEstimate);
  if (finish.at) {
    addMoreOf(seen, finish.at, {
      startingExpiry: result.draft.expiresOn ?? null, photo,
      expiryNote: estimated ? 'Estimated, no date was readable. Check the date.' : null, onSaved: done,
    });
  } else {
    finish.then({ draft: lot, photo, existing: seen, confirmExpiry: true, expiryIsEstimate: estimated });
  }
};

// ---------- the shelf scan ----------

shelfScan.start = async (location) => {
  const photo = await takePhoto();
  if (!photo) return;
  const failed = (why) => openSheet('Shelf scan', (close) => [
    el('p', { class: 'problem', id: 'shelf-failed', text: `${why} Nothing was changed.` }),
    el('button', { class: 'big', id: 'shelf-again', text: 'Try again', onclick: () => { close(); shelfScan.start(location); } }),
    el('p', { class: 'small', text: 'You can still add, take and fix counts by hand.' }),
    el('button', { class: 'plain', id: 'shelf-close', text: 'Close', onclick: close }),
  ], { id: 'shelf-failed-sheet' });

  if (!isUnlocked(location.id)) { failed("Scan this location's label again first."); return; }
  const known = rules.shelfKnown(house(), { location: location.id });
  const sent = forClaude(photo);
  const result = await whileReading('Shelf scan', photo, "Counting what's on it…",
    "A whole shelf can take up to a minute. Nothing changes until you've checked the list.",
    () => ask('scanShelf', { photo: sent.text, here: known.here, elsewhere: known.elsewhere }),
    ['Cancel', () => {}]);
  if (!result) return;
  if (result.failed) { failed(result.failed); return; }
  let lines;
  try {
    lines = rules.shelfLines(house(), { scan: result.scan, location: location.id });
  } catch (error) {
    failed(wordsFor(error, "The photo couldn't be read."));
    return;
  }
  // Each thing's own picture, cut from the photo that was taken (sharper than the smaller one
  // that was sent). A box is a fraction of the photo, so it reads the same against either.
  const cuts = new Map();
  for (const line of lines) {
    if (!line.wantsPicture || !line.box) continue;
    const crop = rules.ai.cropRect(line.box, { width: photo.width, height: photo.height });
    if (!crop || crop.width < 2 || crop.height < 2) continue;
    cuts.set(line.id, { crop, small: shown(jpeg(photo, photos.THUMB.edge, photos.THUMB.quality, crop).text) });
  }
  reviewShelf({ location, scan: result.scan, lines, photo, cuts });
};

function reviewShelf({ location, scan, lines, photo, cuts }) {
  const notSeen = (line) => line.kind.kind === 'notSeen';
  const was = (line) => (line.kind.kind === 'counted' || line.kind.kind === 'notSeen' ? line.kind.was : 0);
  const seenLines = lines.filter((line) => !notSeen(line));
  const unseenLines = lines.filter(notSeen);
  const boxes = new Map();
  const kept = new Set(scan.mayHaveMissedThings ? unseenLines.map((line) => line.id) : []);
  const refused = new Set();
  const summary = el('p', { class: 'strong', id: 'shelf-summary' });
  const pictureNote = el('p', { class: 'small', id: 'shelf-pictures' });
  const problem = el('p', { class: 'problem', id: 'shelf-problem', role: 'alert' });
  const update = el('button', { class: 'big', id: 'shelf-update' });
  const details = new Map();

  const count = (line) => {
    if (notSeen(line)) return null;
    const text = boxes.get(line.id).read();
    return /^\d+$/.test(text) && Number(text) <= MAX_QUANTITY ? Number(text) : null;
  };
  const rough = (line, now) => line.isRough && now === line.seen;
  const detail = (line) => {
    const now = count(line);
    if (now === null) return 'Type a number';
    const parts = line.kind.kind === 'counted' ? [now === line.kind.was ? 'No change' : (now === 0 ? `Was ${line.kind.was}, set to none` : `Was ${line.kind.was}`)]
      : line.kind.kind === 'arrived' ? [now === 0 ? "Won't be added" : 'None here before']
        : [now === 0 ? "Won't be added" : 'New'];
    if (rough(line, now)) parts.push('rough count');
    return parts.join(' · ');
  };
  const gettingPictures = () => seenLines.filter((line) => cuts.has(line.id) && !refused.has(line.id) && (count(line) ?? 0) > 0);
  const updates = (stored = new Map()) => lines.flatMap((line) => {
    const now = count(line);
    switch (line.kind.kind) {
      case 'counted': return now !== null && now !== line.kind.was ? [{ item: line.id, count: now }] : [];
      case 'arrived': return now !== null && now > 0 ? [{ item: line.id, count: now }] : [];
      case 'new': return now !== null && now > 0 && line.draft ? [{ new: { ...line.draft, photoFilename: stored.get(line.id) ?? null }, count: now }] : [];
      default: return kept.has(line.id) ? [] : [{ item: line.id, count: 0 }];
    }
  });
  const unseenGoing = () => unseenLines.filter((line) => !kept.has(line.id));
  const unreadable = () => seenLines.find((line) => count(line) === null);

  function paint() {
    for (const line of seenLines) details.get(line.id).textContent = detail(line);
    const bad = unreadable();
    const pictures = gettingPictures().length;
    let changed = 0, added = 0, emptied = 0;
    for (const line of lines) {
      const now = count(line);
      if (line.kind.kind === 'counted') { if (now === 0) emptied += 1; else if (now !== null && now !== line.kind.was) changed += 1; }
      else if (line.kind.kind === 'notSeen') { if (!kept.has(line.id)) emptied += 1; }
      else if ((now ?? 0) > 0) added += 1;
    }
    const parts = [changed > 0 && `${changed} count${changed === 1 ? ' changes' : 's change'}`, added > 0 && `${added} added`, emptied > 0 && `${emptied} set to none`].filter(Boolean);
    summary.textContent = bad ? `Type a number for ${bad.name}.` : (parts.length === 0 ? (pictures > 0 ? 'No counts change.' : 'Nothing changes.') : parts.join(', '));
    pictureNote.textContent = pictures > 0 ? `${pictures} thing${pictures === 1 ? ' gets' : 's get'} a picture from your photo.` : '';
    pictureNote.hidden = pictures === 0;
    update.textContent = !bad && updates().length === 0 && pictures === 0 ? 'Done' : 'Update this location';
    update.disabled = Boolean(bad);
  }

  function picture(line) {
    const cut = cuts.get(line.id);
    if (!cut) return thumb(line.item ? house().item(line.id) : null);
    const image = el('img', { src: cut.small, alt: '' });
    const button = el('button', { class: 'thumb', dataset: { picture: line.name }, 'aria-label': `Picture of ${line.name}, cut from your photo` }, image);
    button.addEventListener('click', () => {
      const isRefused = refused.has(line.id);
      openSheet(line.name, (close) => [
        el('div', { class: 'zoom' }, el('img', { src: shown(jpeg(photo, 1024, 0.8, cut.crop).text), alt: line.name })),
        el('button', {
          class: 'big quiet', id: isRefused ? 'shelf-picture-use' : 'shelf-picture-skip', text: isRefused ? 'Use this picture' : "Don't use this picture",
          onclick: () => {
            if (isRefused) refused.delete(line.id); else refused.add(line.id);
            image.className = refused.has(line.id) ? 'faded' : '';
            button.setAttribute('aria-label', refused.has(line.id) ? `Picture of ${line.name}, not used` : `Picture of ${line.name}, cut from your photo`);
            close();
            paint();
          },
        }),
        el('button', { class: 'plain', text: 'Close', onclick: close }),
      ], { id: 'shelf-zoom' });
    });
    return button;
  }

  const seenRow = (line) => {
    const box = numberBox(`shelf-${line.id}`, line.seen, paint, 0);
    boxes.set(line.id, box);
    const words = el('p', { class: 'small tight' });
    details.set(line.id, words);
    return el('div', { class: 'card shelf-line', dataset: { line: line.name } },
      el('div', { class: 'row' }, picture(line), el('div', { class: 'grow' }, el('p', { class: 'strong tight', text: line.name }), words), el('span', { class: 'small', text: line.unit })),
      box.node);
  };
  const unseenRow = (line) => {
    const toggle = el('input', { type: 'checkbox', id: `still-${line.id}`, checked: kept.has(line.id) });
    const words = el('span', {});
    const say = () => { words.textContent = kept.has(line.id) ? `Still there: ${was(line)} ${line.unit}` : `Still there? The app says ${was(line)} ${line.unit}`; };
    toggle.addEventListener('change', () => { if (toggle.checked) kept.add(line.id); else kept.delete(line.id); say(); paint(); });
    say();
    return el('div', { class: 'card shelf-line', dataset: { line: line.name } }, el('p', { class: 'strong tight', text: line.name }), el('label', { class: 'switch', for: `still-${line.id}` }, toggle, words));
  };

  const { close } = openSheet('Check it', (shut) => [
    el('p', { class: 'strong', text: 'Check the list, then tap Update.' }),
    el('p', { class: 'small', text: "Nothing changes until you do. A photo can't see behind things, so fix any count that's off." }),
    scan.note && el('p', { class: 'small', text: scan.note }),
    scan.mayHaveMissedThings && el('p', { class: 'flag', text: "The photo may not show everything here. What wasn't seen is kept unless you say it's gone." }),
    lines.length === 0 && el('p', { class: 'note', text: 'Nothing was seen, and the app had nothing here. There is nothing to update.' }),
    seenLines.length > 0 && [
      el('h2', { text: 'Seen in the photo' }), seenLines.map(seenRow),
      cuts.size > 0 && el('p', { class: 'small', text: "Each picture is cut from your photo. Tap one to see it bigger, or to say it's the wrong thing. A thing that already has a picture keeps it." }),
    ],
    unseenLines.length > 0 && [
      el('h2', { text: 'Not seen in the photo' }), unseenLines.map(unseenRow),
      el('p', { class: 'small', text: "Turn on Still there for anything that's just out of sight. Left off, it's taken off this location, and you're asked first." }),
    ],
    summary, pictureNote, problem, update,
    el('button', { class: 'plain', id: 'shelf-cancel', text: 'Cancel', onclick: shut }),
  ], { id: 'shelf-review' });
  paint();

  async function save() {
    problem.textContent = '';
    update.disabled = true;
    const stored = new Map();
    try {
      for (const line of gettingPictures()) {
        const name = await keepAsItemPhoto(photo, cuts.get(line.id).crop);
        if (name) stored.set(line.id, name);
      }
      const pictures = lines.filter((line) => line.item && stored.has(line.id)).map((line) => ({ item: line.id, filename: stored.get(line.id) }));
      if (!isUnlocked(location.id)) throw new Refusal('Scan the label again.');
      const made = run(rules.applyShelf, { location: location.id, updates: updates(stored), pictures });
      // A picture the update did not use (the thing already had one) is not sent.
      for (const unused of made.outcome?.unusedPictures ?? []) delete app.photosToSend[unused];
      close();
      await did(made);
    } catch (error) {
      for (const name of stored.values()) delete app.photosToSend[name];
      update.disabled = false;
      problem.textContent = wordsFor(error, "That didn't save. Try again.");
    }
  }

  update.addEventListener('click', () => {
    if (update.disabled || unreadable()) return;
    const going = unseenGoing();
    if (going.length === 0) { save(); return; }
    const names = going.map((line) => line.name);
    const shownNames = names.slice(0, 4);
    const list = names.length === 1 ? names[0]
      : names.length > 4 ? `${shownNames.join(', ')} and ${names.length - 4} more`
        : `${shownNames.slice(0, -1).join(', ')} and ${shownNames.at(-1)}`;
    openSheet(`Take ${going.length} thing${going.length === 1 ? '' : 's'} off this location?`, (shut) => [
      el('p', { text: `${list} ${going.length === 1 ? 'was' : 'were'} not in the photo. If any of it is just out of sight, keep it.` }),
      el('button', { class: 'big quiet danger', id: 'unseen-gone', text: "They're gone", onclick: () => { shut(); save(); } }),
      el('button', { class: 'big quiet', id: 'unseen-keep', text: 'Keep them', onclick: () => { for (const line of going) kept.add(line.id); shut(); save(); } }),
      el('button', { class: 'plain', id: 'unseen-cancel', text: 'Cancel', onclick: shut }),
    ], { id: 'unseen' });
  });
}

// ---------- Take by photo ----------

async function takeByPhoto() {
  const pick = () => pickExisting({ inStockOnly: true, onPick: (item) => takeByScan(item) });
  const noMatch = (why) => openSheet('Take by photo', (close) => [
    el('p', { class: 'strong', id: 'no-match', text: why }),
    el('button', { class: 'big', id: 'no-match-pick', text: 'Pick it from the list', onclick: () => { close(); pick(); } }),
    el('button', { class: 'big quiet', id: 'no-match-again', text: 'Try another photo', onclick: () => { close(); takeByPhoto(); } }),
    el('p', { class: 'small', text: 'Nothing was changed.' }),
    el('button', { class: 'plain', text: 'Cancel', onclick: close }),
  ], { id: 'no-match-sheet' });

  const photo = await takePhoto();
  if (!photo) return;
  const known = rules.takeCandidates(house());
  if (known.length === 0) { noMatch('Backroom has nothing in it to take yet.'); return; }
  const code = barcodeIn(photo);
  const sent = forClaude(photo);
  const result = await whileReading('Take by photo', photo, 'Working out which item it is…', null,
    () => ask('scanItem', { photo: sent.text, known, kind: 'item' }),
    ['Pick it from the list instead', pick]);
  if (!result) return;
  const barcode = await code;
  const draft = result.failed ? { name: '' } : result.draft;
  const current = house();
  const seen = rules.itemsSeen(current, { draft, barcode });
  const item = seen.find((each) => current.total(each.id) > 0) ?? seen[0];
  if (!item) {
    noMatch(result.failed ?? (draft.name ? `That looks like ${draft.name}. Couldn't match it to anything in Backroom.` : "Couldn't match that to anything in Backroom."));
    return;
  }
  if (current.total(item.id) === 0) { noMatch(`That looks like ${item.name}, and Backroom says there are none left.`); return; }
  const yes = await sameItemQuestion({
    title: 'Take by photo', item, whereWords: `${current.total(item.id)} ${item.unit} in Backroom`, photo,
    yesWords: 'Yes, take some', noWords: 'No, pick it from the list',
    caption: 'Next you scan the label of where you took it from, and say how many.',
  });
  if (yes === null) return;
  if (yes) takeByScan(item); else pick();
}

homeExtras.push(() => el('section', { class: 'card' },
  el('button', { class: 'big quiet', id: 'take-by-photo', text: 'Take by photo', onclick: takeByPhoto }),
  el('p', { class: 'small', text: "Photograph what you're taking and Backroom works out which item it is. Then you scan where it came from." })));

// ---------- Settings: test the key, choose the model, what it has cost ----------

keyExtras.push(() => {
  const result = el('p', { id: 'key-test-result', role: 'status' });
  const test = el('button', {
    id: 'key-test', text: 'Test key',
    onclick: async () => {
      test.disabled = true;
      result.textContent = 'Testing…';
      result.className = 'small';
      try {
        await ask('testKey', {});
        result.textContent = 'Key works';
        result.className = 'good';
      } catch (error) {
        result.textContent = wordsFor(error, "The test didn't finish. Try again.");
        result.className = 'problem';
      }
      test.disabled = false;
    },
  });
  return [test, result];
});

keyExtras.push(() => {
  const chosen = app.prefs.scanModel ?? rules.ai.defaultModel;
  const model = el('select', { id: 'scan-model', 'aria-label': 'Model' }, rules.ai.models.map((each) => el('option', { value: each.id, text: each.name, selected: each.id === chosen })));
  model.addEventListener('change', () => setPref('scanModel', model.value));
  return [el('label', { for: 'scan-model', text: 'Model' }), model, el('p', { class: 'small', id: 'scan-usage', text: rules.ai.usageLine(app.prefs.usage, new Date()) })];
});
