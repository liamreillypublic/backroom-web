// What the web app looks up before it asks or shows something.
//
// "Is the thing in this photo an item the house already has?" "What did the shelf photo show
// against what is here?" "What has happened to this item?" The iPhone app answers each with a
// rule in its Inventory (BackroomCore/Sources/BackroomCore/Inventory/Inventory.swift). These
// are those rules, decided the same way: the same order, the same limits, the same tie-breaks.
//
// Every function takes the house first and only looks. What comes back is the house's own
// items, or new plain objects with ids in small letters. Nothing here changes anything, talks
// to the network or keeps anything: a house is never changed, a new one is built.
//
// One thing is not the same underneath. The iPhone keeps a log of movements beside its stock
// and reads its history from that. The web app has only the stock events, so the history here
// is worked out from them (see `movements`), to say what the phone that made each change wrote
// in its own log. What the events cannot say is listed there.

import { MAX_QUANTITY, nameKey, sameId } from './house.js';
import { Refusal } from './actions.js';

/** A scan of one thing is told about this many items at most (the iPhone's ScanRequest.maxKnown). */
export const MAX_KNOWN = 40;
/** "Used last" goes by the newest this many lines of the history, as on the iPhone. */
const HISTORY_WINDOW = 600;
/** "More in ..." on an item's page lists this many unless told otherwise. */
const MOST_OTHERS = 6;

const time = (text) => Date.parse(text) || 0;
/** An id from an id, or from the thing that has it. */
const idOf = (thing) => sameId(thing !== null && typeof thing === 'object' ? thing.id : thing);
/** A limit as the iPhone reads one: never less than none. With none given, the usual one. */
const atMost = (limit, usual) => Math.max(0, Math.trunc(Number(limit ?? usual)) || 0);

/** Names as a person reads a list: capitals do not matter ("bowls" before "Whisks"). */
const reading = new Intl.Collator(undefined, { sensitivity: 'accent' });
const byName = (left, right) => reading.compare(left.name, right.name);
/** Names as the iPhone's store hands items over: capitals after letters, numbers as numbers ("Thing 2" before "Thing 10"). */
const stored = new Intl.Collator(undefined, { numeric: true });

/** An item as a scan is told about it. */
const known = (item) => ({ id: item.id, name: item.name, unit: item.unit, details: item.details });

const kept = new WeakMap();
/** Worked out once for each house. */
function once(house, name, work) {
  if (!kept.has(house)) kept.set(house, new Map());
  const held = kept.get(house);
  if (!held.has(name)) held.set(name, work());
  return held.get(name);
}

/** The location a question is about, or a refusal: the iPhone's scan that was given up. */
function place(house, locationId) {
  const location = house.location(idOf(locationId));
  if (!location) throw new Refusal('That location is not in the house any more.');
  return location;
}

/** The counted things at a location, by name, each with how many. Whole bins are described, not counted. */
const countedAt = (house, location) =>
  house.stockAt(location.id).filter((line) => !line.item.isWholeBin).sort((left, right) => byName(left.item, right.item));

// ---- barcodes ----

// Every character the iPhone counts as a space or a new line.
const SPACE = '\\t-\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const OUTER_SPACE = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, 'g');
const ANY_SPACE = new RegExp(`[${SPACE}]`, 'g');

/**
 * One form for a product's barcode number, however it got in (the iPhone's Barcode.canonical):
 * the number without spaces, a 13-digit code starting with 0 shortened to 12. Null for nothing.
 * Anything that is not all digits is kept as typed.
 */
function canonicalBarcode(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).replace(OUTER_SPACE, '');
  if (!trimmed) return null;
  const compact = trimmed.replace(ANY_SPACE, '');
  if (!/^[0-9]+$/.test(compact)) return trimmed;
  return compact.length === 13 && compact.startsWith('0') ? compact.slice(1) : compact;
}

// ---- which item something is ----

/** Every item, the one made first first. */
const oldestFirst = (house) => once(house, 'oldest', () => {
  const made = (item) => time(item.row?.data?.created_at) || time(item.row?.updated_at);
  return [...house.items].sort((left, right) => made(left) - made(right));
});

/**
 * An item already in the house that a new entry is probably the same thing as: the same
 * barcode, or failing that the same name ignoring capitals and spacing. The oldest, when
 * there are two. A general entry for a whole bin is never the answer by name.
 */
function existingItem(house, { name = '', barcode = null }) {
  const items = oldestFirst(house);
  const code = canonicalBarcode(barcode);
  if (code !== null) {
    const match = items.find((item) => canonicalBarcode(item.barcode) === code);
    if (match) return match;
  }
  const key = nameKey(name);
  if (!key) return null;
  // A whole bin is its own entry: counted things are never "more of" it.
  return items.find((item) => nameKey(item.name) === key && !item.isWholeBin) ?? null;
}

/**
 * Every item already in the house that a form being saved could be, best first and each once:
 * by its barcode, then by its name, then by what a scan said it looks the same as (`sameAs`,
 * an item's id). Never a whole-bin entry. This is "Add to the X you already have?".
 */
export function itemsLike(house, { name = '', barcode = null, sameAs = null } = {}) {
  const found = [];
  const add = (item) => {
    if (item && !item.isWholeBin && !found.some((other) => other.id === item.id)) found.push(item);
  };
  // With a barcode, the barcode answers first.
  if (canonicalBarcode(barcode) !== null) add(existingItem(house, { name: '', barcode }));
  add(existingItem(house, { name }));
  if (sameAs) add(house.item(idOf(sameAs)));
  return found;
}

/**
 * Every item already in the house that a scanned photo could be, best first and each once: by
 * the barcode read off the photo, then by the name the scan gave it, then by what the scan
 * said it looks the same as. `draft` is what the scan made of the photo ({ name, sameAs, ... }).
 *
 * More than one matters twice. After "no, not that one" the next is offered, so a second item
 * with the same name or barcode is not made without a question. And a take goes to the one
 * there is some of, not a namesake with none left.
 */
export function itemsSeen(house, { draft, barcode = null } = {}) {
  return itemsLike(house, { name: draft?.name, barcode, sameAs: draft?.sameAs });
}

/** The item already in the house that a scanned photo shows, if it is one: the best of `itemsSeen`. Null if none. */
export function itemSeen(house, { draft, barcode = null } = {}) {
  return itemsSeen(house, { draft, barcode })[0] ?? null;
}

// ---- what a scan is told ----

/**
 * Every item, the one used or edited most recently first. "Used" is its newest line in the
 * history: a take or an add counts, though it is not an edit of the item.
 */
const usedLastFirst = (house) => once(house, 'used', () => {
  const lastUse = new Map();
  for (const { at, entry } of movements(house).slice(0, HISTORY_WINDOW)) {
    if (!lastUse.has(entry.itemId)) lastUse.set(entry.itemId, at);
  }
  const when = (item) => Math.max(time(item.row?.updated_at), lastUse.get(item.id) ?? 0);
  return [...house.items]
    .sort((left, right) => stored.compare(left.name, right.name))
    .sort((left, right) => when(right) - when(left));
});

/**
 * What a scan of one thing is told is already in the house, so it can say "this is more of
 * that": what is at the location `near` first (by name), then everything else, the one used
 * last first. General entries for whole bins are left out: nothing counted is ever more of one.
 * With no location, or one that is not in the house, it is everything, the one used last first.
 */
export function knownItems(house, { near = null, limit = MAX_KNOWN } = {}) {
  const location = house.location(idOf(near));
  const here = location ? countedAt(house, location).map((line) => line.item) : [];
  const hereIds = new Set(here.map((item) => item.id));
  const rest = usedLastFirst(house).filter((item) => !hereIds.has(item.id) && !item.isWholeBin);
  return [...here, ...rest].slice(0, atMost(limit, MAX_KNOWN)).map(known);
}

/**
 * What a take-by-photo scan is told is in the house, so it can say which one the photo shows:
 * counted things there are some of, the one used last first.
 */
export function takeCandidates(house, { limit = MAX_KNOWN } = {}) {
  return usedLastFirst(house)
    .filter((item) => !item.isWholeBin && house.total(item.id) > 0)
    .slice(0, atMost(limit, MAX_KNOWN))
    .map(known);
}

// ---- the shelf scan ----

/**
 * What a shelf scan of a location is told: `here`, the counted things the house says are
 * there, by name, each { item, count }; and `elsewhere`, every other item, the one used last
 * first. Whole-bin entries are in neither list: they are described, not counted.
 * Refused when the location is not in the house.
 */
export function shelfKnown(house, { location: locationId } = {}) {
  const lines = countedAt(house, place(house, locationId));
  const hereIds = new Set(lines.map((line) => line.item.id));
  return {
    here: lines.map((line) => ({ item: known(line.item), count: line.quantity })),
    elsewhere: usedLastFirst(house).filter((item) => !hereIds.has(item.id) && !item.isWholeBin).map(known),
  };
}

/** The counted item a sighting is: the one the scan matched it to, or failing that the one with the same name. Never a whole-bin entry. */
function countedItem(house, sighting) {
  const matched = sighting.match ? house.item(sighting.match) : null;
  if (matched && !matched.isWholeBin) return matched;
  return existingItem(house, { name: sighting.name });
}

/** True when the shelf photo should give a line its picture: it was seen, the scan said where, and it has no picture yet. */
function wantsPicture(kind, item, box) {
  if (!box || kind === 'notSeen') return false;
  if (kind === 'new') return true;
  return !item?.photo;
}

/**
 * The list a shelf scan puts in front of the person: what the photo showed against what the
 * house has at the location. Looking only: nothing is changed, and the scan is left as it was.
 *
 * `scan.sightings` are { match, name, unit, category, details, count, isRough, box }.
 * In the order seen: things already here (kind "counted", with how many there `was`), things
 * the house knows that had none here ("arrived"), and things that are new ("new", with the
 * `draft` it would be made from). Then, by name, what the house has here that the photo did
 * not show ("notSeen", with how many there `was`). Whole-bin entries are left out of all of it.
 *
 * Each line is { id, kind: { kind, was? }, item, draft, name, unit, seen, isRough, box,
 * wantsPicture }. `id` is the item's, or one of its own for a thing that is new.
 * Refused when the location is not in the house.
 */
export function shelfLines(house, { scan, location: locationId } = {}) {
  const here = countedAt(house, place(house, locationId));
  const wasHere = new Map(here.map((line) => [line.item.id, line.quantity]));

  // Two sightings of one item (matched once, named once) are one line.
  const seen = [];
  for (const given of scan?.sightings ?? []) {
    // A thing that was not seen is simply not in the list.
    if (!Number.isInteger(given?.count) || given.count < 1) continue;
    const sighting = {
      match: given.match ?? null, name: String(given.name ?? ''), unit: given.unit ?? 'each',
      category: given.category ?? 'Other', details: given.details ?? '', count: given.count,
      isRough: Boolean(given.isRough), box: given.box ?? null,
    };
    const item = countedItem(house, sighting);
    const key = nameKey(sighting.name);
    const same = seen.find((other) => (item
      ? other.item?.id === item.id
      : !other.item && nameKey(other.sighting.name) === key));
    if (same) {
      same.sighting.count = Math.min(same.sighting.count + sighting.count, MAX_QUANTITY);
      same.sighting.isRough = same.sighting.isRough || sighting.isRough;
      // Its picture comes from the first place it could be seen.
      same.sighting.box = same.sighting.box ?? sighting.box;
    } else {
      seen.push({ item, sighting });
    }
  }

  const line = (id, kind, was, item, draft, name, unit, sighting) => ({
    id, kind: was === null ? { kind } : { kind, was }, item, draft, name, unit,
    seen: sighting?.count ?? 0, isRough: sighting?.isRough ?? false, box: sighting?.box ?? null,
    wantsPicture: wantsPicture(kind, item, sighting?.box ?? null),
  });
  const lines = seen.map(({ item, sighting }) => {
    if (!item) {
      const draft = {
        name: sighting.name, unit: sighting.unit, category: sighting.category, details: sighting.details,
        barcode: null, photoFilename: null, expiresOn: null,
      };
      return line(globalThis.crypto.randomUUID(), 'new', null, null, draft, sighting.name, sighting.unit, sighting);
    }
    const was = wasHere.get(item.id) ?? 0;
    return line(item.id, was > 0 ? 'counted' : 'arrived', was > 0 ? was : null, item, null, item.name, item.unit, sighting);
  });
  const seenIds = new Set(seen.map((each) => each.item?.id).filter(Boolean));
  for (const held of here) {
    if (seenIds.has(held.item.id)) continue;
    lines.push(line(held.item.id, 'notSeen', held.quantity, held.item, null, held.item.name, held.item.unit, null));
  }
  return lines;
}

// ---- a whole bin ----

/**
 * The general entries already at a location that one about to be recorded as `name` might be
 * the same bin as, by name. Empty when one there already has that name (it is simply brought
 * up to date), when there are none, or when the location is not in the house.
 */
export function wholeBinsToAskAbout(house, { name, location: locationId } = {}) {
  const location = house.location(idOf(locationId));
  if (!location) return [];
  const here = house.stockAt(location.id).map((line) => line.item).filter((item) => item.isWholeBin).sort(byName);
  const key = nameKey(name);
  return here.some((item) => nameKey(item.name) === key) ? [] : here;
}

// ---- one item's page ----

/**
 * Other things of the same category that there are some of, by name. An item's page lists
 * them with where they are, so one look answers "where is the rest of this kind of thing".
 * `item` is the item's id, or the item.
 */
export function others(house, { item, limit = MOST_OTHERS } = {}) {
  const like = house.item(idOf(item));
  const most = atMost(limit, MOST_OTHERS);
  if (!like || most === 0) return [];
  return house.items
    .filter((other) => other.category === like.category && other.id !== like.id && house.total(other.id) > 0)
    .sort(byName)
    .slice(0, most);
}

/** What the iPhone's log calls a line, from the kind of change it was part of. */
function lineKind(action, delta, shownBefore, made) {
  switch (action) {
    case 'add': return made && delta > 0 ? 'add' : 'addMore';
    case 'take': return 'take';
    case 'discard': return 'discard';
    case 'move': return delta < 0 ? 'moveOut' : 'moveIn';
    case 'undo': return 'undo';
    // A shelf scan's line is a new item, more of something that had none here, or a count put right.
    case 'shelf':
      if (made && delta > 0) return 'add';
      return delta > 0 && shownBefore === 0 ? 'addMore' : 'fixCount';
    // A count put right, and any kind this build does not know.
    default: return 'fixCount';
  }
}

/**
 * Every line of the house's history, newest first, as the phone that made each change wrote
 * it in its own log: { at, entry }, where `at` is the line's time as a number.
 *
 * One action is one group of events (a big one is cut into several, each small enough to
 * send), and makes one line for each item at each location it touched, with what the count
 * there then was. Lines of one action are a millisecond apart, in the order it touched them,
 * so a move always reads out, then in.
 *
 * As on the iPhone, some events are not lines at all: what was already there when a phone
 * began keeping events, a shortfall written off, and a date changed (the count did not change).
 * A change to an item or at a location that is not in the house any more has no line either:
 * that is the rule for a phone that joins the house and builds its log from the same events.
 *
 * What the events cannot say, so is not the same as on the phone that made the change:
 * - anything from before that phone kept events;
 * - the name an item or a location had at the time (lines here have today's);
 * - which of "none of the expired ones are still there" was thrown out and which was never
 *   there (the iPhone logs two lines; the events hold one change);
 * - the count afterwards as that phone saw it, when two phones changed one place at once:
 *   here it is what the events add up to in time order, never less than none, which is what
 *   the house shows after the newest line.
 */
const movements = (house) => once(house, 'movements', () => {
  const actions = new Map();
  for (const event of house.events ?? []) {
    const group = sameId(event.group ?? event.id);
    if (!actions.has(group)) actions.set(group, { group, kind: event.kind, start: time(event.at), changes: [] });
    for (const line of event.lines ?? []) {
      const delta = Number(line.delta);
      if (!Number.isInteger(delta) || delta === 0) continue;
      actions.get(group).changes.push({ item: sameId(line.item), location: sameId(line.location), delta });
    }
  }

  /** For each item at each location: what its events add up to so far. It can be less than none. */
  const sums = new Map();
  const changedBefore = new Set();
  const lines = [];
  for (const action of actions.values()) {
    // The net change to each item at each location, in the order they were touched.
    const spots = [];
    const net = new Map();
    for (const change of action.changes) {
      const key = `${change.item}|${change.location}`;
      if (!net.has(key)) {
        net.set(key, 0);
        spots.push({ key, item: change.item, location: change.location });
      }
      net.set(key, net.get(key) + change.delta);
    }
    /**
     * True when this action made the item. The iPhone makes a new item in the very moment of
     * its first add; a shelf scan's lines are each a millisecond after the one before. (Not
     * "its first change": another phone's clock can put a later change before it.)
     */
    const made = (item) => {
      const born = Date.parse(item.row?.data?.created_at);
      if (Number.isNaN(born)) return !changedBefore.has(item.id);
      return born >= action.start - 1 && born <= action.start + spots.length + 1;
    };
    const silent = action.kind === 'baseline' || action.kind === 'settle';
    // An undo puts things back newest change first, and logs them in the order the action touched them.
    const order = action.kind === 'undo' ? [...spots].reverse() : spots;
    order.forEach((spot, index) => {
      const delta = net.get(spot.key);
      const before = sums.get(spot.key) ?? 0;
      sums.set(spot.key, before + delta);
      // The iPhone logs an undo even when the count is as it was (a changed date taken back).
      if (silent || (delta === 0 && action.kind !== 'undo')) return;
      const item = house.item(spot.item);
      const location = house.location(spot.location);
      if (!item || !location) return;
      // Only a move names its other end.
      const other = action.kind === 'move'
        ? spots.find((each) => each.item === spot.item && each.location !== spot.location)
        : null;
      const at = action.start + index;
      lines.push({
        at,
        entry: {
          id: `${action.group}/${spot.item}/${spot.location}`,
          date: new Date(at).toISOString(),
          kind: lineKind(action.kind, delta, Math.max(0, before), made(item)),
          itemId: item.id, itemName: item.name, unit: item.unit,
          locationId: location.id, address: location.address,
          otherAddress: (other && house.location(other.location)?.address) ?? null,
          delta, countAfter: Math.max(0, before + delta),
        },
      });
    });
    for (const spot of spots) changedBefore.add(spot.item);
  }
  // Newest first; of two at the same moment, the one that came later.
  return lines.reverse().sort((left, right) => right.at - left.at);
});

/** A moment as a number, from a number, a date, or text like "2026-11-29T00:46:44.123Z". Unreadable is the start of time. */
function moment(when) {
  const at = when instanceof Date ? when.getTime() : typeof when === 'number' ? when : Date.parse(when);
  return Number.isNaN(at) ? -Infinity : at;
}

/**
 * Everything that has happened to an item, newest first: its page's history. `item` is the
 * item's id, or the item.
 *
 * Each line is { id, date, kind, itemId, itemName, unit, locationId, address, otherAddress,
 * delta, countAfter }. `kind` is the iPhone's word: add (a new item), addMore, take, discard,
 * moveOut, moveIn, fixCount or undo. `otherAddress` is the other end of a move, `delta` how
 * the count at `address` changed and `countAfter` what it then was. `date` is text like
 * "2026-11-29T00:46:44.123Z". See `movements` for what the events cannot say.
 */
export function history(house, { item } = {}) {
  const wanted = idOf(item);
  return movements(house).filter(({ entry }) => entry.itemId === wanted).map(({ entry }) => ({ ...entry }));
}

/**
 * What has been added at a location since a moment, newest first: the running list while
 * several things are put on one location after one scan. The same lines as `history`, of the
 * kinds add and addMore. `since` is a number, a date, or text; a change at that very moment
 * counts, and with no moment given it is everything ever added there.
 */
export function added(house, { location: locationId, since } = {}) {
  const wanted = idOf(locationId);
  const from = moment(since);
  return movements(house)
    .filter(({ at, entry }) => entry.locationId === wanted && at >= from && (entry.kind === 'add' || entry.kind === 'addMore'))
    .map(({ entry }) => ({ ...entry }));
}

/**
 * Where an item was last added, taken or moved, as an address like "Garage A1": says where
 * something with none left used to be. Null when nothing has happened to it.
 */
export function lastAddress(house, { item } = {}) {
  const wanted = idOf(item);
  return movements(house).find(({ entry }) => entry.itemId === wanted)?.entry.address ?? null;
}
