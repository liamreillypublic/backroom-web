// An item's own page (what it is, how many, where, its history), editing it, and the two
// "scan where you are, then say how many" flows: from Find, and from the Expired tab.
import {
  app, el, house, pushedHeader, thumb, push, back, render, openLocation, act, run, did, sheet, openSheet, confirmSheet, askWhere,
  numberBox, expiryWords, batchWords, daysLeft, purposeWords, timeWords, wordsFor, keep, CATEGORIES,
} from './kit.js';
import { pushed } from './screens.js';
import { rules } from './rules.js';
import { takePhoto, keepAsItemPhoto, zoomPhoto, jpeg, shown } from './camera.js';
import { Refusal } from '../core/actions.js';

// ---------- the item page ----------

function historyWords(entry) {
  const amount = Math.abs(entry.delta);
  const sign = entry.delta > 0 ? '+' : '−';
  switch (entry.kind) {
    case 'add': return `Added ${amount} at ${entry.address}`;
    case 'addMore': return `Added ${amount} more at ${entry.address}`;
    case 'take': return `Took ${amount} from ${entry.address}`;
    case 'discard': return `Threw out ${amount} at ${entry.address}`;
    case 'moveOut': return `Moved ${amount} from ${entry.address} to ${entry.otherAddress ?? '?'}`;
    case 'moveIn': return `${amount} arrived at ${entry.address} from ${entry.otherAddress ?? '?'}`;
    case 'fixCount': return `Count fixed at ${entry.address} (${sign}${amount})`;
    case 'undo': return `Undone at ${entry.address} (${sign}${amount})`;
    default: return `${entry.address} (${sign}${amount})`;
  }
}

function placeRow(current, item, place, here, opens) {
  const host = current.parkedAt(place.location.id);
  const expiry = item.isWholeBin ? null : expiryWords(place.batches);
  return el(opens ? 'button' : 'div', {
    class: 'row place', dataset: { address: place.location.address },
    onclick: opens ? () => openLocation(place.location, false) : null,
  },
    el('div', { class: 'grow' },
      el('p', { class: 'tight' }, el('span', { class: 'address', text: place.location.address }), place.location.id === here && el('span', { class: 'small', text: '  here' })),
      place.location.nickname && el('p', { class: 'small tight', text: place.location.nickname }),
      host && el('p', { class: 'small tight', text: `on ${host.address}` }),
      expiry && el('p', { class: expiry.expired ? 'small expired tight' : 'small tight', text: expiry.text })),
    el('span', { class: 'count' }, item.isWholeBin ? '1 set' : [el('b', { text: String(place.quantity) }), ` ${item.unit}`]));
}

function itemScreen(current, screen) {
  const item = current.item(screen.id);
  if (!item) return null;
  const total = current.total(item.id);
  const places = current.places(item.id);
  const others = rules.othersLike(current, item.id);
  const history = rules.historyFor(current, item.id);
  const last = places.length === 0 ? rules.lastAddress(current, item.id) : null;
  const since = item.row.data?.created_at;
  const problem = el('p', { class: 'problem', id: 'item-problem', role: 'alert', text: app.notice });
  // Opened from a shelf that is unlocked: looking only, as in the iPhone's sheet.
  const inSheet = Boolean(screen.inSheet);

  return [
    pushedHeader('Item', el('button', { class: 'plain', id: 'item-edit', text: 'Edit', onclick: () => editItem(item) })),
    el('main', {},
      el('section', { class: 'card', id: 'item-what' },
        item.photo && el('button', { class: 'thumb big', id: 'item-photo', 'aria-label': `Photo of ${item.name}`, onclick: () => zoomPhoto(item.name, item.photo) }, thumb(item, { big: true })),
        el('h2', { id: 'item-name', text: item.name }),
        el('p', { class: 'small', text: item.category }),
        item.details && el('p', { text: item.details }),
        item.barcode && el('p', { class: 'small', text: `Barcode ${item.barcode}` }),
        since && el('p', { class: 'small', text: `In Backroom since ${new Date(since).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` })),

      !item.isWholeBin && el('section', { class: 'card' },
        el('h2', { text: 'How many' }),
        el('p', { class: 'count', id: 'item-total' }, el('b', { text: String(total) }), ` ${item.unit} in all`)),

      total > 0 && !inSheet && !item.isWholeBin && el('section', { class: 'card' },
        el('button', { class: 'big', id: 'item-take', text: 'Scan to take', onclick: () => takeByScan(item) }),
        el('p', { class: 'small', text: "Scan the label where you're standing, then say how many you took." })),

      el('section', { class: 'card', id: 'item-where' },
        el('h2', { text: 'Where' }),
        places.length === 0 && el('p', { class: 'note', text: last ? `None left. Last in ${last}.` : 'None left.' }),
        places.map((place) => placeRow(current, item, place, screen.here, !inSheet))),

      others.length > 0 && el('section', { class: 'card', id: 'item-others' },
        el('h2', { text: `More in ${item.category}` }),
        others.map((other) => {
          const where = current.places(other.id);
          return el('button', { class: 'row', dataset: { open: other.name }, onclick: () => push({ kind: 'item', id: other.id, here: screen.here, inSheet }) },
            thumb(other),
            el('div', { class: 'grow' }, el('p', { class: 'strong tight', text: other.name }),
              el('p', { class: 'small tight', text: where.length === 0 ? 'none left' : where.length === 1 ? where[0].location.address : `${where[0].location.address} and ${where.length - 1} more` })),
            el('span', { class: 'count', text: `${current.total(other.id)} ${other.unit}` }));
        })),

      el('section', { class: 'card', id: 'item-history' },
        el('h2', { text: 'History' }),
        history.length === 0 && el('p', { class: 'note', text: 'Nothing yet.' }),
        history.slice(0, 40).map((entry) => el('div', { class: 'recent' },
          el('div', { class: 'row' }, el('span', { class: 'grow', text: historyWords(entry) }), Number.isFinite(entry.countAfter) && el('span', { class: 'small', text: `now ${entry.countAfter}` })),
          el('p', { class: 'small tight', text: timeWords(entry.date) })))),

      total === 0 && el('section', { class: 'card' },
        el('button', {
          class: 'danger', id: 'item-delete', text: 'Delete item',
          onclick: async () => {
            if (!(await confirmSheet(`Delete ${item.name}?`, 'There are none left, so it can be removed from Backroom. Its history stays.', 'Delete item'))) return;
            try {
              const made = run(rules.deleteItem, { item: item.id });
              forgetWaitingPhoto(made.photo);
              back();
              await did(made);
            } catch (error) {
              app.notice = wordsFor(error, "That didn't delete. Try again.");
              render();
            }
          },
        }),
        problem,
        el('p', { class: 'small', text: 'There are none left, so it can be removed from Backroom. Its history stays.' }))),
  ];
}

/** A picture that is no longer any item's, and had not gone up yet, does not need to go up at all. */
function forgetWaitingPhoto(name) {
  if (!name || !app.photosToSend[name]) return;
  delete app.photosToSend[name];
  keep('photos-to-send', app.photosToSend);
}

// ---------- editing an item ----------

function editItem(item) {
  const name = el('input', { id: 'edit-name', value: item.name, placeholder: 'Name', 'aria-label': 'Name', autocomplete: 'off', maxlength: 120 });
  const unit = el('input', { id: 'edit-unit', value: item.unit, placeholder: 'jars, rolls, each', 'aria-label': 'Counted in', autocapitalize: 'off', maxlength: 30 });
  const categories = CATEGORIES.includes(item.category) ? CATEGORIES : [...CATEGORIES, item.category];
  const category = el('select', { id: 'edit-category' }, categories.map((each) => el('option', { value: each, text: each, selected: each === item.category })));
  const details = el('input', { id: 'edit-details', value: item.details, placeholder: 'Details: brand, size, colour', 'aria-label': 'Details', maxlength: 400 });
  // The picture: kept as it is, replaced by a new one, or taken away.
  let newPhoto = null;
  let removesPhoto = false;
  const shows = el('div', { id: 'edit-photo' });
  const paint = () => {
    const has = newPhoto || (!removesPhoto && item.photo);
    shows.replaceChildren(...[
      newPhoto ? el('img', { class: 'photo', src: newPhoto.shown, alt: 'The new photo' }) : (!removesPhoto && item.photo ? thumb(item, { big: true }) : null),
      el('button', {
        id: 'edit-photo-take', text: has ? 'Take a new photo' : 'Add a photo',
        onclick: async () => {
          const photo = await takePhoto();
          if (!photo) return;
          newPhoto = { photo, shown: shown(jpeg(photo, 800, 0.7).text) };
          removesPhoto = false;
          paint();
        },
      }),
      has ? el('button', { class: 'danger', id: 'edit-photo-remove', text: 'Remove photo', onclick: () => { newPhoto = null; removesPhoto = true; paint(); } }) : null,
    ].filter(Boolean));
  };
  paint();
  sheet('Edit item', () => [
    el('label', { for: 'edit-name', text: 'Name' }), name,
    item.isWholeBin ? null : [el('label', { for: 'edit-unit', text: 'Counted in' }), unit],
    el('label', { for: 'edit-category', text: 'Category' }), category, details,
    el('label', { text: 'Photo' }), shows,
  ], async () => {
    if (!name.value.trim()) throw new Refusal('Give it a name.');
    // Left alone, the picture is not mentioned at all, so one another phone gave it meanwhile stays.
    let photo;
    if (newPhoto) photo = (await keepAsItemPhoto(newPhoto.photo)) ?? undefined;
    else if (removesPhoto) photo = null;
    try {
      const made = run(rules.editItem, {
        item: item.id, name: name.value, unit: item.isWholeBin ? item.unit : unit.value, category: category.value, details: details.value, photo,
      });
      forgetWaitingPhoto(made.replacedPhoto);
      return made;
    } catch (error) {
      forgetWaitingPhoto(photo);
      throw error;
    }
  });
}

// ---------- scan where you are, then say how many ----------

function whereItIs(current, item) {
  const places = current.places(item.id).map((place) => `${place.location.address} (${place.quantity})`);
  if (places.length === 0) return 'There are none left anywhere.';
  return `It's at ${places.length === 1 ? places[0] : `${places.slice(0, -1).join(', ')} and ${places.at(-1)}`}.`;
}

/** "Scan to take": scan the label of where it is being taken from, then say how many. */
export async function takeByScan(item) {
  for (;;) {
    const location = await askWhere("Scan where you're taking it from");
    if (!location) return;
    const here = house().countAt(item.id, location.id).quantity;
    if (here > 0) {
      let box;
      sheet('How many did you take?', (say) => {
        const label = (value) => say(value === '' ? 'Take' : `Take ${value}`);
        box = numberBox('qty', 1, label, 1);
        label('1');
        return [el('p', { class: 'small tight', text: `${item.name} from` }), el('p', { class: 'address big-address', text: location.address.toUpperCase() }),
          el('p', { class: 'small', text: `${here} ${item.unit} here` }), box.node];
      }, () => act('take', { item: item.id, location: location.id, quantity: box.read() }));
      return;
    }
    const again = await new Promise((resolve) => {
      let answer = false;
      openSheet('Not at that location', (close) => [
        el('p', { class: 'problem', text: `No ${item.name} at ${location.address.toUpperCase()}. Nothing was changed.` }),
        el('p', { text: whereItIs(house(), item) }),
        el('button', { class: 'big', id: 'take-again', text: 'Scan again', onclick: () => { answer = true; close(); } }),
        el('button', { class: 'plain', id: 'take-cancel', text: 'Cancel', onclick: close }),
      ], { id: 'not-here', onClose: () => resolve(answer) });
    });
    if (!again) return;
  }
}

/**
 * One item at one location, found by searching or listed on the Expired tab. Nothing can be
 * changed until that location's own label is scanned; then it asks how many.
 * `screen.day` is the expiry day of the batch for the Expired tab, absent for a found item.
 */
function countScreen(current, screen) {
  const item = current.item(screen.item);
  const location = current.location(screen.location);
  if (!item || !location) return null;
  const day = screen.day ?? null;
  const line = current.countAt(item.id, location.id);
  const here = day ? (line.batches.find((batch) => batch.expiresOn === day)?.quantity ?? 0) : line.quantity;
  const isPast = Boolean(day) && daysLeft(day) < 0;

  async function scanIt() {
    const scanned = await askWhere(`Scan ${location.address.toUpperCase()}`, { scanWords: 'SCAN LOCATION' });
    if (!scanned) return;
    if (scanned.id !== location.id) {
      app.notice = `That's ${scanned.address.toUpperCase()}, not ${location.address.toUpperCase()}. Nothing was changed.`;
      render();
      return;
    }
    app.notice = '';
    ask('take');
  }

  function ask(mode) {
    const fresh = house().countAt(item.id, location.id);
    const now = day ? (fresh.batches.find((batch) => batch.expiresOn === day)?.quantity ?? 0) : fresh.quantity;
    const title = mode === 'add' ? 'How many did you add?' : (day ? 'How many did you remove?' : 'How many did you take?');
    const verb = mode === 'add' ? 'Add' : (day ? 'Remove' : 'Take');
    const least = mode === 'take' && isPast ? 0 : 1;
    const start = mode === 'take' && day ? Math.max(now, 1) : 1;
    let box;
    sheet(title, (say) => {
      const label = (value) => say(value === '' ? verb : `${verb} ${value}`);
      box = numberBox('qty', start, label, least);
      label(String(start));
      return [
        el('p', { class: 'small', id: 'qty-hint', text: day ? `${now} ${item.unit}, ${batchWords(day)}` : `${now} ${item.unit} here` }),
        box.node,
        !day && el('button', { class: 'plain', id: 'count-switch', text: mode === 'take' ? 'I added some instead' : 'I took some instead', onclick: () => { document.getElementById('sheet-cancel')?.click(); ask(mode === 'take' ? 'add' : 'take'); } }),
      ];
    }, async () => {
      const text = box.read();
      if (mode === 'add') return act('addMore', { item: item.id, location: location.id, quantity: text });
      if (!day) return act('take', { item: item.id, location: location.id, quantity: text });
      const removed = Number(text);
      if (!/^\d+$/.test(text)) throw new Refusal("That number isn't allowed.");
      if (removed > now) throw new Refusal(`Only ${now} there.`);
      // Fewer removed than the app listed, and their day has passed: are the rest still there?
      if (isPast && removed < now) {
        const answer = await leftQuestion(removed, now);
        if (answer === null) return null;
        if (!answer) return run(rules.clearExpired, { item: item.id, location: location.id, thrownOut: removed });
        if (removed === 0) return null;
      }
      return run(rules.discardExpiring, { item: item.id, location: location.id, quantity: removed, expiring: day });
    }, { after: (made) => { if (made) back(); } });
  }

  return [
    pushedHeader(item.name),
    el('main', {},
      el('section', { class: 'card' },
        el('h2', { text: item.name }),
        el('p', { class: 'address big-address', id: 'count-address', text: location.address.toUpperCase() }),
        el('p', { class: 'small', text: [purposeWords(location.purpose), location.nickname].filter(Boolean).join(' · ') }),
        el('p', { class: isPast ? 'strong expired' : 'strong', id: 'count-here', text: day ? `${here} ${item.unit}, ${batchWords(day)}` : `${here} ${item.unit} here` })),
      el('section', { class: 'card' },
        app.notice && el('p', { class: 'problem', id: 'count-problem', role: 'alert', text: app.notice }),
        here === 0 && el('p', { class: 'note', text: day ? 'That batch is gone.' : 'None here now.' }),
        el('button', { class: 'big scan', id: 'count-scan', text: 'Scan location', onclick: scanIt }),
        el('p', { class: 'small', text: `Scan the label on ${location.address.toUpperCase()}, then say how many you ${day ? 'removed' : 'took'}.` })),
      el('section', { class: 'card' },
        el('button', { class: 'row', id: 'count-item', onclick: () => push({ kind: 'item', id: item.id, here: location.id }) }, thumb(item), el('span', { class: 'grow', text: 'Details and history' })))),
  ];
}

/** "Are any expired ones still there?" Resolves true (some are), false (all gone), or null (cancelled). */
function leftQuestion(removed, listed) {
  return new Promise((resolve) => {
    let answer = null;
    openSheet('Are any expired ones still there?', (close) => [
      el('p', { text: `You removed ${removed} of ${listed}. If none are left, the rest come off the count. Anything still in date stays.` }),
      el('button', { class: 'big quiet', id: 'left-none', text: "No, they're all gone", onclick: () => { answer = false; close(); } }),
      el('button', { class: 'big quiet', id: 'left-some', text: 'Yes, some are still there', onclick: () => { answer = true; close(); } }),
      el('button', { class: 'plain', id: 'left-cancel', text: 'Cancel', onclick: close }),
    ], { id: 'left', onClose: () => resolve(answer) });
  });
}

pushed.item = itemScreen;
pushed.count = countScreen;

