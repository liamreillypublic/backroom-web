// What a person can do to the stock from the web app.
//
// Each action looks at the house as it stands and returns the rows and stock events it makes;
// the caller keeps them and sends them at the next sync. An event is written exactly as the
// iPhone writes one (which batches went up or down, with each batch's expiry day), so both
// count the same. Nothing here changes anything by itself, and anything that cannot be done
// is refused in words a person would use.
//
// The scan rule lives in the screens: these are only offered at a location whose label was
// scanned, or whose address was typed, in this visit.

import { MAX_QUANTITY, WHOLE_BIN_UNIT, nameKey, sameId } from './house.js';

/** A change that was refused. `message` is for the person. */
export class Refusal extends Error {
  constructor(words) {
    super(words);
    this.name = 'Refusal';
  }
}

/** An event holds at most this many changes, so it stays small enough to send. */
export const MAX_LINES = 10;
/** A change can be taken back for this long after it was made. */
export const UNDO_WINDOW = 600_000;

const newId = () => globalThis.crypto.randomUUID();
const stamp = (time) => new Date(time).toISOString();
const tidy = (text) => String(text ?? '').split(/\s+/).filter(Boolean).join(' ');

function wholeNumber(value, least) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isInteger(number) || number < least || number > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
  return number;
}

function day(text) {
  if (text === undefined || text === null || text === '') return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(text));
  const date = match && new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
  if (!date || date.getUTCMonth() !== +match[2] - 1 || date.getUTCDate() !== +match[3]) throw new Refusal("That date isn't a day.");
  return match[0];
}

/** The item and location an action is about, or a refusal when either is not in the house. */
function spot(house, itemId, locationId, { counted = true } = {}) {
  const location = house.location(locationId);
  if (!location) throw new Refusal('That location is not in the house any more.');
  const item = itemId === null ? null : house.item(itemId);
  if (itemId !== null && !item) throw new Refusal("That item isn't in Backroom any more.");
  if (counted && item?.isWholeBin) throw new Refusal('A whole bin is described, not counted.');
  return { item, location };
}

const line = (itemId, locationId, delta, expiresOn) =>
  (expiresOn ? { item: itemId, location: locationId, delta, expires_on: expiresOn } : { item: itemId, location: locationId, delta });

/** One action, in as many events as it takes to keep each small enough to send. */
function eventsFor(kind, lines, { device, now, undoes }) {
  if (lines.length === 0) return [];
  const group = newId();
  const events = [];
  for (let from = 0; from < lines.length; from += MAX_LINES) {
    const index = from / MAX_LINES;
    events.push({
      id: index === 0 ? group : newId(), group, at: stamp(now + index), kind, device,
      lines: lines.slice(from, from + MAX_LINES),
      ...(undoes ? { undoes } : {}),
    });
  }
  return events;
}

/**
 * At a spot where the events add up to less than none (it shows none, and the location needs
 * a count), a change made by someone standing there starts from what is shown. The shortfall
 * is written off first, as its own record, so the events add up to what is really there.
 */
function settling(house, itemId, locationId, context) {
  const short = house.shortBy(itemId, locationId);
  return short > 0 ? eventsFor('settle', [line(itemId, locationId, short)], { ...context, now: context.now - 1 }) : [];
}

/** Lines that take `quantity` out of a spot, soonest-expiring batch first. */
function pull(house, itemId, locationId, quantity) {
  const lines = [];
  let left = quantity;
  for (const batch of house.countAt(itemId, locationId).batches) {
    if (left <= 0) break;
    const part = Math.min(left, batch.quantity);
    lines.push(line(itemId, locationId, -part, batch.expiresOn));
    left -= part;
  }
  return lines;
}

function remove(kind, house, { item: itemId, location: locationId, quantity, device, now }) {
  const { item, location } = spot(house, itemId, locationId);
  const amount = wholeNumber(quantity, 1);
  const held = house.countAt(item.id, location.id).quantity;
  if (amount > held) throw new Refusal(`Only ${held} there.`);
  return { rows: [], events: eventsFor(kind, pull(house, item.id, location.id, amount), { device, now }) };
}

/** Takes some of an item from a location, soonest-expiring batch first. */
export const take = (house, input) => remove('take', house, input);
/** The same, but the history says it was thrown out. */
export const throwOut = (house, input) => remove('discard', house, input);

/** Adds more of an item that is already in the house. It joins the batch with that date, or starts one. */
export function addMore(house, { item: itemId, location: locationId, quantity, expiresOn, device, now }) {
  const { item, location } = spot(house, itemId, locationId);
  const amount = wholeNumber(quantity, 1);
  const date = day(expiresOn);
  if (house.countAt(item.id, location.id).quantity + amount > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
  return {
    rows: [],
    events: [
      ...settling(house, item.id, location.id, { device, now }),
      ...eventsFor('add', [line(item.id, location.id, amount, date)], { device, now }),
    ],
  };
}

/** Adds something new. A thing the house already has under that name is that item, not a second one. */
export function addNew(house, { name, unit, category, details, barcode, location: locationId, quantity, expiresOn, device, now }) {
  const { location } = spot(house, null, locationId);
  const cleanName = tidy(name);
  if (!cleanName) throw new Refusal('Give it a name.');
  const amount = wholeNumber(quantity, 1);
  const date = day(expiresOn);
  const known = house.items.find((item) => !item.isWholeBin && nameKey(item.name) === nameKey(cleanName));
  if (known) return addMore(house, { item: known.id, location: location.id, quantity: amount, expiresOn: date, device, now });

  // Kept as typed, as the iPhone's form keeps it. Exactly "set" marks a whole-bin entry, which
  // is never counted, so a counted thing must not be made with it.
  let counted = tidy(unit) || 'each';
  if (counted === WHOLE_BIN_UNIT) counted = 'sets';
  const data = { name: cleanName, unit: counted, category: tidy(category) || 'Other', details: tidy(details), created_at: stamp(now) };
  const code = String(barcode ?? '').replace(/\s+/g, '');
  if (code) data.barcode = /^\d{13}$/.test(code) && code.startsWith('0') ? code.slice(1) : code;
  const row = { kind: 'item', id: newId(), data, updated_at: stamp(now), deleted: false };
  return { rows: [row], events: eventsFor('add', [line(row.id, location.id, amount, date)], { device, now }) };
}

/** Sets the count to what was really counted. 0 is allowed. Lowering uses the soonest date first; raising adds undated. */
export function fixCount(house, { item: itemId, location: locationId, to, device, now }) {
  const { item, location } = spot(house, itemId, locationId);
  const wanted = wholeNumber(to, 0);
  const held = house.countAt(item.id, location.id).quantity;
  const short = settling(house, item.id, location.id, { device, now });
  if (wanted === held) return { rows: [], events: short };
  const lines = wanted < held
    ? pull(house, item.id, location.id, held - wanted)
    : [line(item.id, location.id, wanted - held)];
  return { rows: [], events: [...short, ...eventsFor('fix', lines, { device, now })] };
}

/** "I counted, and what it says is right": writes off every shortfall at the location. No count changes. */
export function confirmCounts(house, { location: locationId, device, now }) {
  const { location } = spot(house, null, locationId);
  const lines = house.shortAt(location.id).map(({ item, by }) => line(item.id, location.id, by));
  return { rows: [], events: eventsFor('settle', lines, { device, now }) };
}

// ---- undo ----

const canBeUndone = (event, device) =>
  event.device === device && !['undo', 'baseline', 'settle'].includes(event.kind);

/** The events of one of this phone's actions, if it is recent enough and has not been taken back. */
function actionEvents(house, group, { device, now }) {
  const events = house.events.filter((event) => sameId(event.group ?? event.id) === sameId(group));
  if (events.length === 0 || !events.every((event) => canBeUndone(event, device))) return null;
  if (now - Date.parse(events[0].at) > UNDO_WINDOW) return null;
  if (house.events.some((event) => event.undoes && sameId(event.undoes) === sameId(group))) return null;
  return events;
}

/**
 * The last thing this phone did to the stock, if it can still be taken back: its newest
 * action in the last ten minutes that has not been taken back already. An undo is not itself
 * offered, so tapping Undo again goes one more change back.
 */
export function undoable(house, { device, now }) {
  for (const event of [...house.events].reverse()) {
    if (!canBeUndone(event, device)) continue;
    const group = sameId(event.group ?? event.id);
    const events = actionEvents(house, group, { device, now });
    if (!events) continue;
    const order = [];
    const net = new Map();
    for (const change of events.flatMap((each) => each.lines ?? [])) {
      const key = `${sameId(change.item)}|${sameId(change.location)}`;
      if (!net.has(key)) { net.set(key, 0); order.push([change.item, change.location, key]); }
      net.set(key, net.get(key) + change.delta);
    }
    const parts = order
      .map(([itemId, locationId, key]) => ({ item: house.item(itemId), location: house.location(locationId), delta: net.get(key) }))
      .filter((part) => part.item && part.location);
    return { group, kind: events[0].kind, at: events[0].at, parts };
  }
  return null;
}

/** Takes an action back, exactly: every batch it changed goes back by the same amount. All of it or none. */
export function undo(house, { action, device, now }) {
  const events = action && actionEvents(house, action.group, { device, now });
  if (!events) throw new Refusal('Too late to undo that. Scan the shelf to change it.');
  // Newest change first, each one turned round.
  const steps = events.flatMap((event) => event.lines ?? []).reverse()
    .map((change) => line(sameId(change.item), sameId(change.location), -change.delta, change.expires_on ?? null));
  const held = new Map();
  for (const step of steps) {
    if (!house.item(step.item) || !house.location(step.location)) throw new Refusal('Too late to undo that. Scan the shelf to change it.');
    // Where the numbers do not add up, taking a change back would also have to settle the
    // shortfall, and that is for someone standing at the shelf.
    if (house.needsCount(step.location)) throw new Refusal("That shelf needs a count first. Scan it and count what's there.");
    const key = `${step.item}|${step.location}|${step.expires_on ?? ''}`;
    if (!held.has(key)) {
      const batch = house.countAt(step.item, step.location).batches.find((each) => each.expiresOn === (step.expires_on ?? null));
      held.set(key, batch?.quantity ?? 0);
    }
    // What the action added has to still be there to be taken away again.
    if (held.get(key) + step.delta < 0) throw new Refusal("Can't undo that: some of what it added is already gone from there.");
    held.set(key, held.get(key) + step.delta);
  }
  return { rows: [], events: eventsFor('undo', steps, { device, now, undoes: sameId(action.group) }) };
}

// ---- first scans ----

/**
 * Notes the first time a label is scanned, and what kind of place it is when it had none.
 *
 * What comes back is a note of what happened ({ location, at, purpose }), not the place's
 * row. The row is written at the next sync, from the newest copy of the place, so a label
 * printed or a nickname given on the iPhone meanwhile is never undone by a scan made here.
 */
export function firstScan(house, { location: locationId, purpose, now }) {
  const { location } = spot(house, null, locationId);
  const wantsPurpose = !location.purpose && Boolean(purpose);
  if (location.firstScannedAt && !wantsPurpose) return { rows: [], events: [], scans: [] };
  const scan = { location: location.id, at: stamp(now) };
  if (wantsPurpose) scan.purpose = purpose;
  return { rows: [], events: [], scans: [scan] };
}
