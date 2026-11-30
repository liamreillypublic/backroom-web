// A location's own screen: what is on it, and (once its label is scanned) everything that
// can be done there: take, add, move, fix a count, change dates, move everything, a shelf scan,
// and for a loose bin, saying which shelf it is sitting on.
import {
  app, el, house, PURPOSES, purposeWords, expiryWords, batchWords, pushedHeader, thumb, undoRow, isUnlocked, openLocation, push, render,
  act, run, did, attempt, sheet, openSheet, chooser, confirmSheet, askWhere, numberBox, expiryPicker, wordsFor, plural,
} from './kit.js';
import { rules } from './rules.js';
import { zoomPhoto } from './camera.js';
import { Refusal } from '../core/actions.js';
import { MAX_QUANTITY } from '../core/house.js';

/** What the Add part of the app offers at an unlocked location. Set by ui/add.js. */
export const adding = { at: null };
/** The AI shelf scan, when that part of the app is loaded. Set by ui/ai.js. */
export const shelfScan = { start: null };

/** Asks for a number in a sheet, with the number on the button that does it ("Take 3"). */
export function askNumber({ title, verb, start, least, most = MAX_QUANTITY, unit = '', above = [], extra = () => [], run: doIt, after = null }) {
  let box;
  const limits = least === most ? `${least}` : `${least} to ${most.toLocaleString()}`;
  const hint = el('p', { class: 'small', id: 'qty-hint' });
  sheet(title, (say) => {
    const label = (value) => {
      const number = /^\d+$/.test(value) ? Number(value) : NaN;
      const fits = number >= least && number <= most;
      say(value === '' ? verb : `${verb} ${value}`);
      hint.textContent = fits ? `${unit} · ${limits}`.replace(/^ · /, '') : `Has to be ${limits} ${unit}`.trim();
      hint.className = fits ? 'small' : 'small problem';
    };
    box = numberBox('qty', Math.min(Math.max(start, least), most), label, least);
    label(box.read());
    return [...above, box.node, hint, ...extra()];
  }, () => doIt(box.read()), { after });
}

// ---------- what kind of place it is ----------

/** "What is it?": the kind of place, and a nickname. Asked the first time a label is scanned, and from the pencil. */
export function askPurpose(location, { onDone = null, onClose = null } = {}) {
  const isNew = !location.purpose;
  const nickname = el('input', { id: 'purpose-nickname', value: location.nickname ?? '', placeholder: 'Nickname, like Xmas lights (optional)', 'aria-label': 'Nickname', maxlength: 60 });
  const problem = el('p', { class: 'problem', id: 'purpose-problem', role: 'alert' });
  openSheet(isNew ? 'New location' : 'Change what it is', (close) => [
    el('p', { class: 'address big-address', text: location.address.toUpperCase() }),
    el('p', { class: 'strong', text: 'What is it?' }),
    nickname,
    PURPOSES.map(([raw, words]) => el('button', {
      class: 'big quiet', dataset: { purpose: raw }, text: words,
      onclick: async () => {
        try {
          const made = run(rules.setPurpose, { location: location.id, purpose: raw, nickname: nickname.value });
          // The first scan of the label is noted with it, as on the iPhone.
          if (isNew && isUnlocked(location.id)) made.scans = [...(made.scans ?? []), ...act('firstScan', { location: location.id, purpose: raw }).scans];
          close();
          await did(made);
          onDone?.();
        } catch (error) {
          problem.textContent = wordsFor(error, "That didn't save. Try again.");
        }
      },
    })),
    problem,
    el('button', { class: 'plain', id: 'purpose-cancel', text: 'Cancel', onclick: close }),
  ], { id: 'purpose', onClose });
}

function nameBin(location) {
  const box = el('input', { id: 'bin-name', value: location.nickname ?? '', placeholder: 'Name, like Xmas lights', 'aria-label': 'Name', maxlength: 60, enterkeyhint: 'done' });
  sheet(`Name ${location.address}`, () => [
    box,
    el('p', { class: 'small', text: `What's in it, or where it lives. Leave it empty for no name. The label still reads ${location.address}.` }),
  ], () => run(rules.setPurpose, { location: location.id, purpose: location.purpose ?? 'bin', nickname: box.value }));
}

// ---------- one item at an unlocked location ----------

function alsoIn(current, item, location) {
  const elsewhere = current.places(item.id).filter((place) => place.location.id !== location.id);
  if (elsewhere.length === 0) return null;
  const shown = elsewhere.slice(0, 3).map((place) => `${place.location.address}: ${place.quantity}`).join(', ');
  return `Also in ${shown}${elsewhere.length > 3 ? ` and ${elsewhere.length - 3} more` : ''}`;
}

function batchDates(item, location) {
  const list = el('div', { id: 'batches' });
  const editor = el('div', { id: 'batch-editor' });
  const problem = el('p', { class: 'problem', id: 'batch-problem', role: 'alert' });
  let editing;
  const paint = () => {
    const batches = house().countAt(item.id, location.id).batches;
    list.replaceChildren(...(batches.length === 0
      ? [el('p', { class: 'note', text: 'None here now.' })]
      : batches.map((batch) => el('button', {
        class: 'row', dataset: { batch: batch.expiresOn ?? 'none' },
        onclick: () => { editing = batch; problem.textContent = ''; paintEditor(); },
      },
        el('span', { class: 'strong', text: `${batch.quantity} ${item.unit}` }),
        el('span', { class: 'grow small', text: batchWords(batch.expiresOn) }),
        editing && editing.expiresOn === batch.expiresOn && el('span', { text: '✎' })))));
  };
  const paintEditor = () => {
    paint();
    if (editing === undefined) { editor.replaceChildren(); return; }
    const picker = expiryPicker('batch-day', editing.expiresOn);
    editor.replaceChildren(
      el('h2', { text: 'New date' }), ...picker.nodes,
      el('button', {
        class: 'big', id: 'batch-save', text: 'Save date',
        onclick: async () => {
          if (editing === undefined) return;
          try {
            const made = run(rules.setExpiry, { item: item.id, location: location.id, from: editing.expiresOn, to: picker.read() || null });
            editing = undefined;
            await did(made);
            paintEditor();
          } catch (error) {
            problem.textContent = wordsFor(error, "That didn't save. Try again.");
          }
        },
      }));
  };
  openSheet('Expiry dates', (close) => [
    el('p', { class: 'strong', text: `Batches of ${item.name}` }),
    list,
    el('p', { class: 'small', text: 'Tap a batch to change its date. Taking always uses the soonest date first.' }),
    editor, problem,
    el('button', { class: 'big quiet', id: 'batch-done', text: 'Done', onclick: close }),
  ], { id: 'dates' });
  paintEditor();
}

async function moveSome(item, location, quantity) {
  const destination = await askWhere("Scan where it's going");
  if (!destination) return;
  if (destination.id === location.id) { app.notice = "That's the same location."; render(); return; }
  if (!(await confirmSheet('Move', `Move ${quantity} ${item.unit} to ${destination.address.toUpperCase()}?`, 'Move', { danger: false }))) return;
  attempt(() => did(run(rules.move, { item: item.id, from: location.id, to: destination.id, quantity })));
}

function itemActions(item, location) {
  // Read afresh each time: the list behind a sheet may be a moment old.
  const held = () => house().countAt(item.id, location.id).quantity;
  const current = house();
  const onHand = held();
  const about = [
    el('div', { class: 'row' },
      item.photo && el('button', { class: 'thumb big', 'aria-label': `Photo of ${item.name}`, onclick: () => zoomPhoto(item.name, item.photo) }, thumb(item, { big: true })),
      el('div', { class: 'grow' },
        item.details && el('p', { class: 'small', text: item.details }),
        el('p', { class: 'strong', id: 'actions-here', text: item.isWholeBin ? 'One entry for the whole bin. It is not counted.' : `${onHand} ${item.unit} here` }))),
    alsoIn(current, item, location) && el('p', { class: 'small', id: 'also-in', text: alsoIn(current, item, location) }),
  ];
  const details = ['action-details', 'Details and history', () => push({ kind: 'item', id: item.id, here: location.id, inSheet: true })];
  // A whole bin is one entry, not a count: it can be carried somewhere else, or taken off here.
  const options = item.isWholeBin ? [
    ['action-move', 'Move', () => moveSome(item, location, 1)],
    ['action-remove', "It's not here any more", async () => {
      if (!(await confirmSheet(`Take ${item.name} off ${location.address.toUpperCase()}?`, 'The entry stays in Backroom with none left, and can be deleted from its page.', 'Take it off'))) return;
      attempt(() => did(run(rules.removeWholeBin, { item: item.id, location: location.id })));
    }],
    details,
  ] : [
    ['action-take', 'Take', () => askNumber({
      title: 'Take', verb: 'Take', start: 1, least: 1, most: Math.max(held(), 1), unit: item.unit,
      run: (quantity) => act('take', { item: item.id, location: location.id, quantity }),
    })],
    onHand < MAX_QUANTITY && ['action-add', 'Add more', () => {
      const picker = expiryPicker('expires');
      askNumber({
        title: 'Add more', verb: 'Add', start: 1, least: 1, most: Math.max(MAX_QUANTITY - held(), 1), unit: item.unit,
        extra: () => picker.nodes,
        run: (quantity) => act('addMore', { item: item.id, location: location.id, quantity, expiresOn: picker.read() }),
      });
    }],
    ['action-move', 'Move', () => {
      let chosen = null;
      askNumber({
        title: 'Move how many?', verb: 'Next:', start: held(), least: 1, most: Math.max(held(), 1), unit: item.unit,
        run: (quantity) => { chosen = Number(quantity); if (!(chosen >= 1 && chosen <= held())) throw new Refusal(`Only ${held()} there.`); return null; },
        after: () => { if (chosen) moveSome(item, location, chosen); },
      });
    }],
    ['action-fix', 'Fix count', () => askNumber({
      title: 'Fix count', verb: 'Set count to', start: held(), least: 0, unit: item.unit,
      run: (to) => act('fixCount', { item: item.id, location: location.id, to }),
    })],
    ['action-dates', 'Expiry dates', () => batchDates(item, location)],
    details,
  ];
  openSheet(item.name, (close) => [
    ...about,
    options.filter(Boolean).map(([id, words, doIt]) => el('button', { class: 'big quiet', id, text: words, onclick: () => { close(); doIt(); } })),
    el('button', { class: 'plain', id: 'actions-cancel', text: 'Cancel', onclick: close }),
  ], { id: 'actions' });
}

// ---------- the screen ----------

async function scanThisLabel(location) {
  const scanned = await askWhere('Scan this label');
  if (!scanned) return;
  // Whatever was scanned is where the person is standing: that is the location now open.
  openHere(scanned);
}

/** Opens a location whose label was just scanned or whose address was just typed. */
export function openHere(location) {
  // The first scan of a label is noted, as on the iPhone, so the house knows it has been used.
  if (!location.firstScannedAt && location.purpose) {
    attempt(() => did(act('firstScan', { location: location.id })), () => {});
  }
  openLocation(location, true);
  // A label nobody has scanned before: what kind of place is it?
  if (!location.purpose) askPurpose(location);
}

async function moveEverything(location) {
  const destination = await askWhere("Scan where it's going");
  if (!destination) return;
  if (destination.id === location.id) { app.notice = "That's the same location."; render(); return; }
  if (!(await confirmSheet('Move all', `Move everything from ${location.address.toUpperCase()} to ${destination.address.toUpperCase()}?`, 'Move all', { danger: false }))) return;
  attempt(() => did(run(rules.moveAll, { from: location.id, to: destination.id })));
}

async function putOnShelf(bin) {
  const hostLocation = await askWhere("Scan the shelf it's on");
  if (!hostLocation) return;
  if (!isUnlocked(bin.id)) { app.notice = "Scan this bin's label again first."; render(); return; }
  attempt(() => did(run(rules.park, { bin: bin.id, at: hostLocation.id })));
}

function binSection(current, bin, unlocked) {
  const host = current.parkedAt(bin.id);
  return el('section', { class: 'card', id: 'this-bin' },
    el('h2', { text: 'This bin' }),
    el('p', { class: 'strong', id: 'loc-place', text: host ? `Sitting at ${host.address}` : 'Not on a shelf yet' }),
    unlocked && el('button', { id: 'bin-park', text: host ? 'Move it to another shelf' : 'Put it on a shelf', onclick: () => putOnShelf(bin) }),
    unlocked && host && el('button', { id: 'bin-unpark', text: "It's not on a shelf any more", onclick: () => attempt(() => did(run(rules.unpark, { bin: bin.id }))) }),
    el('button', { id: 'bin-name-button', text: bin.nickname ? 'Change its name' : 'Name this bin', onclick: () => nameBin(bin) }),
    el('p', { class: 'small', text: unlocked
      ? "To say where it is: tap, then scan the label of the shelf it's on. What's in the bin stays in the bin."
      : "Scan this bin's label to say where it is." }));
}

export function locationScreen(current, screen) {
  const location = current.location(screen.id);
  if (!location) return null;
  const unlocked = isUnlocked(location.id);
  if (unlocked) app.unlocked.at = Date.now();
  const lines = current.stockAt(location.id);
  const bins = current.binsAt(location.id);

  return [
    pushedHeader(location.address),
    el('main', {},
      app.notice && el('p', { class: 'card problem', id: 'loc-problem', role: 'alert', text: app.notice }),
      el('section', { class: 'card' },
        el('div', { class: 'row' },
          el('p', { class: 'address big-address grow', id: 'loc-address', text: location.address.toUpperCase() }),
          el('span', { class: unlocked ? 'badge open' : 'badge', id: 'loc-badge', text: unlocked ? 'Unlocked' : 'Locked' })),
        el('button', { class: 'plain', id: 'loc-kind', 'aria-label': `${purposeWords(location.purpose)}. Change what it is`, onclick: () => askPurpose(location) }, `${purposeWords(location.purpose)} ✎`),
        location.nickname && el('p', { class: 'small', id: 'loc-nickname', text: location.nickname })),

      current.needsCount(location.id) && el('section', { class: 'card banner', id: 'needs-count' },
        el('p', { class: 'strong', text: "Needs a count. Two phones changed this at the same time and the numbers don't add up. Count what's here and fix it." }),
        unlocked && el('button', {
          id: 'needs-count-confirm', text: "I counted, and it's right",
          onclick: () => attempt(() => did(act('confirmCounts', { location: location.id }))),
        })),

      location.isLoose ? binSection(current, location, unlocked) : bins.length > 0 && el('section', { class: 'card', id: 'bins-here' },
        el('h2', { text: 'Bins sitting here' }),
        bins.map((bin) => el('button', { class: 'row place', dataset: { address: bin.address }, onclick: () => openLocation(bin, false) },
          el('span', { class: 'address', text: bin.address }), el('span', { class: 'grow small', text: bin.nickname ?? '' })))),

      undoRow(current),

      el('section', { class: 'card', id: 'stock' },
        el('h2', { text: 'On it' }),
        lines.length === 0 && el('p', { class: 'note', id: 'nothing-here', text: 'Nothing here yet.' }),
        lines.map((line) => {
          const expiry = line.item.isWholeBin ? null : expiryWords(line.batches);
          return el('button', {
            class: 'row stock-row', dataset: { item: line.item.name },
            'aria-label': `${line.item.name}: ${line.quantity} ${line.item.unit}`,
            // Unlocked, a tap asks what to do with it. Locked, it shows the item, as on the iPhone.
            onclick: () => { if (isUnlocked(location.id)) itemActions(line.item, location); else push({ kind: 'item', id: line.item.id, here: location.id }); },
          },
            thumb(line.item),
            el('div', { class: 'grow' },
              el('p', { class: 'strong', text: line.item.name }),
              line.item.details && el('p', { class: 'small', text: line.item.details }),
              expiry && el('p', { class: expiry.expired ? 'small expired' : 'small', text: expiry.text })),
            el('span', { class: 'count' }, line.item.isWholeBin ? 'set' : [el('b', { text: String(line.quantity) }), ` ${line.item.unit}`]));
        })),

      unlocked
        ? el('section', { class: 'card', id: 'loc-actions' },
          el('div', { class: 'row' },
            el('button', { class: 'big grow', id: 'add-item', text: 'Add item', onclick: () => { if (isUnlocked(location.id)) adding.at?.(location); } }),
            el('button', { class: 'big quiet grow', id: 'move-all', text: 'Move all', disabled: lines.length === 0, onclick: () => { if (isUnlocked(location.id)) moveEverything(location); } })),
          shelfScan.start && el('button', { class: 'big quiet', id: 'shelf-scan', text: 'Shelf scan', onclick: () => { if (isUnlocked(location.id)) shelfScan.start(location); } }),
          shelfScan.start && el('p', { class: 'small', text: 'One photo of everything here. It counts what it sees, and you check the list before anything changes.' }))
        : el('section', { class: 'card', id: 'locked-note' },
          el('p', { class: 'strong', text: 'Scan this label to add or take' }),
          el('button', { class: 'big scan', id: 'loc-scan', text: 'Scan', onclick: () => scanThisLabel(location) }))),
  ];
}

export { plural };
