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
// One form for a barcode, however it got in: the iPhone's own rule, kept in one place.
import { canonical as cleanBarcode } from './barcode.js';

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
/** As the iPhone cleans what was typed into a form: the ends trimmed, the inside left as it is. */
const trimmed = (text) => String(text ?? '').trim();
const blankToNull = (text) => trimmed(text) || null;

/**
 * When a row edited now says it was edited: later than the copy it was made from, whatever
 * this phone's clock says, so every phone takes it as the newest. Two milliseconds later at
 * the least, as the iPhone stamps its own deletes: it keeps times finer than a millisecond and
 * rounds them to compare, so one more than the time it sent is not always later there.
 */
const editedAt = (held, now) => stamp(Math.max(now, (Date.parse(held.updated_at) || 0) + 2));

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

/**
 * The same for an action that touches several spots (a move, a shelf scan's Update): every
 * shortfall under the changes it is about to make, written off together as one record just
 * before it. In item order, as the iPhone writes it.
 */
function settlingUnder(house, lines, context) {
  const seen = new Set();
  const short = [];
  for (const change of lines) {
    const key = `${sameId(change.item)}|${sameId(change.location)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const by = house.shortBy(change.item, change.location);
    if (by > 0) short.push(line(change.item, change.location, by));
  }
  short.sort((left, right) => (sameId(left.item) < sameId(right.item) ? -1 : sameId(left.item) > sameId(right.item) ? 1 : 0));
  // However many records it takes, the last of them is still before the change itself.
  return eventsFor('settle', short, { ...context, now: context.now - Math.ceil(short.length / MAX_LINES) });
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

/**
 * Adds something new. A thing the house already has under that name is that item, not a second
 * one, unless `keepSeparate` says the person was asked and chose to keep it apart (the iPhone's
 * "Keep separate"): then it is always a new item, as the iPhone's own add makes one.
 *
 * `photo` is the new item's picture, already stored. When the thing turned out to be an item
 * the house has, the picture is not used and comes back as `unusedPhoto`.
 */
export function addNew(house, { name, unit, category, details, barcode, photo, keepSeparate = false, location: locationId, quantity, expiresOn, device, now }) {
  const { location } = spot(house, null, locationId);
  const cleanName = tidy(name);
  if (!cleanName) throw new Refusal('Give it a name.');
  const amount = wholeNumber(quantity, 1);
  const date = day(expiresOn);
  const picture = blankToNull(photo);
  const known = keepSeparate ? null : house.items.find((item) => !item.isWholeBin && nameKey(item.name) === nameKey(cleanName));
  if (known) {
    const more = addMore(house, { item: known.id, location: location.id, quantity: amount, expiresOn: date, device, now });
    return picture ? { ...more, unusedPhoto: picture } : more;
  }

  // Kept as typed, as the iPhone's form keeps it. Exactly "set" marks a whole-bin entry, which
  // is never counted, so a counted thing must not be made with it.
  let counted = tidy(unit) || 'each';
  if (counted === WHOLE_BIN_UNIT) counted = 'sets';
  const data = { name: cleanName, unit: counted, category: tidy(category) || 'Other', details: tidy(details), created_at: stamp(now) };
  const code = cleanBarcode(barcode);
  if (code) data.barcode = code;
  if (picture) data.photo = picture;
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

// ---- throwing out what has expired ----

/** The calendar day a moment falls on, on this phone. */
function localDay(time) {
  const date = new Date(time);
  const two = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * Throws out some of one batch: the one with this expiry day (`expiring`, a "YYYY-MM-DD" day;
 * nothing is the undated batch). This is what the list of expired things does, so the batches
 * that are still good are left alone.
 */
export function throwOutBatch(house, { item: itemId, location: locationId, quantity, expiring, device, now }) {
  const { item, location } = spot(house, itemId, locationId);
  const amount = wholeNumber(quantity, 1);
  const wanted = day(expiring);
  const available = house.countAt(item.id, location.id).batches.find((batch) => batch.expiresOn === wanted)?.quantity ?? 0;
  if (amount > available) throw new Refusal(`Only ${available} there.`);
  return { rows: [], events: eventsFor('discard', [line(item.id, location.id, -amount, wanted)], { device, now }) };
}

/**
 * "None of the expired ones are still there": takes every expired batch of an item off a
 * location's count. Batches that are still good (dated `today` or later, or undated) are not
 * touched: the day something expires is its last good day.
 *
 * The house said so many were expired; the person threw out `thrownOut` of them and found no
 * more. It is one record, of every expired batch going: a throw-out when any were thrown out,
 * a count put right when none were. `notThere` in what comes back is how many were not there.
 * `today` is this phone's calendar day ("YYYY-MM-DD"); left out, it is the day `now` falls on here.
 */
export function clearExpired(house, { item: itemId, location: locationId, thrownOut, today, device, now }) {
  const { item, location } = spot(house, itemId, locationId);
  const removed = typeof thrownOut === 'string' && /^\d+$/.test(thrownOut.trim()) ? Number(thrownOut) : thrownOut;
  if (!Number.isInteger(removed) || removed < 0) throw new Refusal("That number isn't allowed.");
  const firstGoodDay = day(today) ?? localDay(now);
  const expired = house.countAt(item.id, location.id).batches.filter((batch) => batch.expiresOn && batch.expiresOn < firstGoodDay);
  const total = expired.reduce((sum, batch) => sum + batch.quantity, 0);
  if (removed > total) throw new Refusal(`Only ${total} there.`);
  const lines = expired.map((batch) => line(item.id, location.id, -batch.quantity, batch.expiresOn));
  return { rows: [], events: eventsFor(removed > 0 ? 'discard' : 'fix', lines, { device, now }), notThere: total - removed };
}

// ---- moving ----

/** Both ends of a move. They have to be two different places that are both still there. */
function bothEnds(house, fromId, toId) {
  const from = house.location(fromId);
  const to = house.location(toId);
  if (!from || !to) throw new Refusal('That location is not in the house any more.');
  if (from.id === to.id) throw new Refusal("That's the same location.");
  return { from, to };
}

/** One checked move: what leaves, soonest-expiring batch first, then the same batches arriving with their dates. */
function carry(house, itemId, quantity, from, to) {
  const out = pull(house, itemId, from.id, quantity);
  return [...out, ...out.map((left) => line(itemId, to.id, -left.delta, left.expires_on ?? null))];
}

/**
 * Moves some of an item between two locations, soonest-expiring batch first. Each batch keeps
 * its date and joins the batch with the same date where it arrives. A whole bin's entry moves
 * like anything else: it is carried, not counted.
 */
export function move(house, { item: itemId, from: fromId, to: toId, quantity, device, now }) {
  const { from, to } = bothEnds(house, fromId, toId);
  const item = house.item(itemId);
  if (!item) throw new Refusal("That item isn't in Backroom any more.");
  const amount = wholeNumber(quantity, 1);
  const held = house.countAt(item.id, from.id).quantity;
  if (amount > held) throw new Refusal(`Only ${held} there.`);
  if (house.countAt(item.id, to.id).quantity + amount > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
  const lines = carry(house, item.id, amount, from, to);
  const context = { device, now };
  return { rows: [], events: [...settlingUnder(house, lines, context), ...eventsFor('move', lines, context)] };
}

/** Moves everything at one location to another, as one action. This is how a bin's contents are carried. An empty place does nothing. */
export function moveAll(house, { from: fromId, to: toId, device, now }) {
  const { from, to } = bothEnds(house, fromId, toId);
  const stock = house.stockAt(from.id);
  for (const each of stock) {
    if (house.countAt(each.item.id, to.id).quantity + each.quantity > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
  }
  const lines = stock.flatMap((each) => carry(house, each.item.id, each.quantity, from, to));
  const context = { device, now };
  return { rows: [], events: [...settlingUnder(house, lines, context), ...eventsFor('move', lines, context)] };
}

// ---- expiry dates ----

/**
 * Changes a batch's expiry day: the batch of an item at a location dated `from` becomes dated
 * `to` (a "YYYY-MM-DD" day; nothing is the undated batch). Where a batch dated `to` is already
 * there, the two become one. It is written as the same things under another date: out of one
 * batch, into the other.
 *
 * The iPhone changes a whole batch. `quantity` changes only that many of it, and is written
 * the same way.
 */
export function redate(house, { item: itemId, location: locationId, from, to, quantity, device, now }) {
  const { item, location } = spot(house, itemId, locationId, { counted: false });
  const oldDay = day(from);
  const newDay = day(to);
  const batch = house.countAt(item.id, location.id).batches.find((each) => each.expiresOn === oldDay);
  if (!batch) throw new Refusal('Only 0 there.');
  const amount = quantity === undefined || quantity === null ? batch.quantity : wholeNumber(quantity, 1);
  if (amount > batch.quantity) throw new Refusal(`Only ${batch.quantity} there.`);
  if (oldDay === newDay) return { rows: [], events: [] };
  const lines = [line(item.id, location.id, -amount, oldDay), line(item.id, location.id, amount, newDay)];
  return { rows: [], events: eventsFor('redate', lines, { device, now }) };
}

// ---- what an item is ----

/** An item's row as it is now, with some of what it says changed. Everything else it says is carried over. */
const editedRow = (held, data, now, deleted = false) =>
  ({ kind: 'item', id: held.id, data, updated_at: editedAt(held, now), deleted });

/** A new item's row, made the way the iPhone makes one from what a form or a scan says it is. */
function newItemRow({ name, unit, category, details, barcode, photo }, at) {
  const data = {
    name: trimmed(name), unit: trimmed(unit) || 'each', category: trimmed(category) || 'Other',
    details: trimmed(details), created_at: at,
  };
  const code = cleanBarcode(barcode);
  if (code) data.barcode = code;
  const picture = blankToNull(photo);
  if (picture) data.photo = picture;
  return { kind: 'item', id: newId(), data, updated_at: at, deleted: false };
}

/**
 * Changes what an item is called and described as. This is not a stock change, so it makes no
 * stock event: it returns the item's row, newer. What is left out (undefined) stays as it was.
 *
 * As on the iPhone: a name is needed; an empty unit is "each" and an empty category "Other";
 * a barcode replaces the item's only when one is given; and nothing stops two items sharing a
 * name. `photo` is a picture's file name, or null for none; `replacedPhoto` in what comes back
 * names the picture it had when that one is no longer the item's, so its file can be removed.
 *
 * The one rule the iPhone's edit does not have: exactly "set" marks a whole bin's entry, so an
 * edit never gives that unit to a counted thing (it becomes "sets") or takes it from a whole bin.
 */
export function editItem(house, { item: itemId, name, unit, category, details, barcode, photo, now }) {
  const item = house.item(itemId);
  if (!item) throw new Refusal("That item isn't in Backroom any more.");
  const held = item.row;
  const data = { ...held.data };
  if (name !== undefined) {
    const cleanName = trimmed(name);
    if (!cleanName) throw new Refusal('Give it a name.');
    data.name = cleanName;
  }
  if (unit !== undefined && !item.isWholeBin) {
    const counted = trimmed(unit) || 'each';
    data.unit = counted === WHOLE_BIN_UNIT ? 'sets' : counted;
  }
  if (category !== undefined) data.category = trimmed(category) || 'Other';
  if (details !== undefined) data.details = trimmed(details);
  const code = cleanBarcode(barcode);
  if (code) data.barcode = code;
  let replacedPhoto = null;
  if (photo !== undefined) {
    const picture = blankToNull(photo);
    const had = held.data?.photo ?? null;
    if (had && had !== picture) replacedPhoto = had;
    if (picture) data.photo = picture; else delete data.photo;
  }
  return { rows: [editedRow(held, data, now)], events: [], replacedPhoto };
}

/**
 * Deletes an item for good. Only when there are none left anywhere, so this can never change
 * the stock of a location nobody scanned. `photo` in what comes back is the picture it had.
 */
export function deleteItem(house, { item: itemId, now }) {
  const item = house.item(itemId);
  if (!item) throw new Refusal("That item isn't in Backroom any more.");
  const total = house.total(item.id);
  if (total !== 0) throw new Refusal(`There are still ${total} of these. Take them all first.`);
  return { rows: [editedRow(item.row, { ...item.row.data }, now, true)], events: [], photo: item.photo ?? null };
}

// ---- a whole bin ----

/**
 * Records what a bin holds in general, like "Mugs" or "Hockey gear": one entry of one set,
 * described and not counted. It never has a barcode or a date.
 *
 * An entry describes one bin. The same name in another bin is its own entry, and a counted
 * item of the same name is left alone. Recording the same bin again under the same name brings
 * its entry up to date instead of making a second: that changes no count and makes no stock
 * event, because looking again is not adding. `replacing` is the entry the person said this is
 * (the same bin under another name): it only counts when it is a whole-bin entry at this same
 * location. Bringing an entry up to date never empties it: no list keeps the list there is,
 * no category (or "Other") keeps the category, no picture keeps the picture.
 *
 * What comes back also says which `item` it is, whether it was `refreshed`, and the picture a
 * new one replaced (`replacedPhoto`), so its file can be removed.
 */
export function recordWholeBin(house, { name, category, details, photo, replacing, location: locationId, device, now }) {
  const { location } = spot(house, null, locationId);
  const cleanName = trimmed(name);
  if (!cleanName) throw new Refusal('Give it a name.');
  const here = house.wholeBinsAt(location.id);
  const already = here.find((entry) => replacing && entry.id === sameId(replacing))
    ?? here.find((entry) => nameKey(entry.name) === nameKey(cleanName));
  if (!already) {
    const row = newItemRow({ name: cleanName, unit: WHOLE_BIN_UNIT, category, details, photo }, stamp(now));
    const events = eventsFor('add', [line(row.id, location.id, 1)], { device, now });
    return { rows: [row], events, item: row.id, refreshed: false, replacedPhoto: null };
  }

  const held = already.row;
  const data = { ...held.data, name: cleanName };
  const kind = trimmed(category);
  if (kind && kind !== 'Other') data.category = kind;
  const list = trimmed(details);
  if (list) data.details = list;
  const picture = blankToNull(photo);
  const had = held.data?.photo ?? null;
  let replacedPhoto = null;
  if (picture && picture !== had) {
    replacedPhoto = had;
    data.photo = picture;
  }
  return { rows: [editedRow(held, data, now)], events: [], item: already.id, refreshed: true, replacedPhoto };
}

/**
 * The bin is gone from here, or holds something else now: takes its entry off this location.
 * On the iPhone this is the entry's own Take, of the one set. The entry itself stays, with
 * none left, and can then be deleted like anything else with none left.
 */
export function removeWholeBin(house, { item: itemId, location: locationId, device, now }) {
  const { item, location } = spot(house, itemId, locationId, { counted: false });
  if (!item.isWholeBin) throw new Refusal('That is a counted item, not a whole bin.');
  const held = house.countAt(item.id, location.id).quantity;
  if (held < 1) throw new Refusal('Only 0 there.');
  return { rows: [], events: eventsFor('take', pull(house, item.id, location.id, held), { device, now }) };
}

// ---- a shelf scan's Update ----

/**
 * Makes a location hold what the person settled on after a shelf scan. `updates` say, for each
 * line, how many of it are here from now on: { item, count } for something in the house, or
 * { new: { name, unit, category, details, barcode, photoFilename, expiresOn }, count } for
 * something that is not. 0 takes it off this location; a count that is already right changes
 * nothing. `pictures` are { item, filename }: pictures cut from the shelf photo, already
 * stored, for things already in the house.
 *
 * Everything is checked before anything is made, so one bad line means nothing changes. Like
 * fixing a count by hand, lowering uses up the soonest-expiring batch first and raising adds
 * undated stock. A new thing the house already has under that name is that item, not a second
 * one. It is all one action (kind "shelf"), in the order of the list.
 *
 * An item with no picture takes the first one offered to it; a picture never replaces one the
 * item has. `outcome` in what comes back is { changed, added, emptied, unusedPictures }: how
 * many counts changed, how many things had none here and now do, how many now have none, and
 * every picture handed in that no item took, so those files can be removed.
 */
export function applyShelf(house, { location: locationId, updates, pictures, device, now }) {
  const { location } = spot(house, null, locationId);
  const refuse = () => { throw new Refusal("That number isn't allowed."); };
  const changes = [];
  const itemsSeen = new Set();
  const newNames = new Set();
  // Who gets which picture, settled before anything is made. The first one offered wins.
  const giving = [];
  const unused = [];
  const offer = (filename, item) => {
    const picture = blankToNull(filename);
    if (!picture) return;
    if (!item || item.isWholeBin || item.photo || giving.some((given) => given.item.id === item.id)) unused.push(picture);
    else giving.push({ item, filename: picture });
  };
  for (const update of updates ?? []) {
    const count = wholeNumber(update?.count, 0);
    let item = null;
    let draft = null;
    if (update.new) {
      draft = { ...update.new, photo: update.new.photoFilename ?? update.new.photo };
      if (!trimmed(draft.name)) throw new Refusal('Give it a name.');
      // "set" marks a whole-bin entry. A counted thing must not be made as one.
      if (trimmed(draft.unit).toLowerCase() === WHOLE_BIN_UNIT) draft.unit = 'sets';
      draft.expiresOn = day(draft.expiresOn);
      // A thing the house already has under that name is that item, not a second one.
      const existing = house.itemNamed(draft.name);
      if (existing) {
        item = existing;
        // The picture cut for it goes to the item it turned out to be, if that has none.
        offer(draft.photo, count > 0 ? existing : null);
      } else {
        if (newNames.has(nameKey(draft.name))) refuse();
        newNames.add(nameKey(draft.name));
        // Not added after all, so its picture is not wanted.
        if (count === 0) offer(draft.photo, null);
      }
    } else {
      item = house.item(update.item);
      if (!item) throw new Refusal("That item isn't in Backroom any more.");
      // A whole bin is described, not counted: a shelf scan never changes one.
      if (item.isWholeBin) refuse();
    }
    if (item) {
      // One line an item: two would be two different answers for the same count.
      if (itemsSeen.has(item.id)) refuse();
      itemsSeen.add(item.id);
      const held = house.countAt(item.id, location.id).quantity;
      if (count !== held) changes.push({ item, from: held, to: count });
    } else if (count > 0) {
      changes.push({ draft, from: 0, to: count });
    }
  }
  for (const picture of pictures ?? []) offer(picture?.filename, house.item(picture?.item));

  // Everything is checked; from here it is all made together, as one action.
  const rows = [];
  const lines = [];
  const outcome = { changed: 0, added: 0, emptied: 0, unusedPictures: unused };
  changes.forEach(({ item, draft, from, to }, index) => {
    if (item) {
      if (to < from) lines.push(...pull(house, item.id, location.id, from - to));
      else lines.push(line(item.id, location.id, to - from));
      outcome[from === 0 ? 'added' : to === 0 ? 'emptied' : 'changed'] += 1;
    } else {
      // A moment apart, so new things keep the order of the list.
      const row = newItemRow(draft, stamp(now + index));
      rows.push(row);
      lines.push(line(row.id, location.id, to, draft.expiresOn));
      outcome.added += 1;
    }
  });
  for (const { item, filename } of giving) rows.push(editedRow(item.row, { ...item.row.data, photo: filename }, now));
  const context = { device, now };
  return { rows, events: [...settlingUnder(house, lines, context), ...eventsFor('shelf', lines, context)], outcome };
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
  const atSpot = new Map();
  for (const step of steps) {
    if (!house.item(step.item) || !house.location(step.location)) throw new Refusal('Too late to undo that. Scan the shelf to change it.');
    // Where the numbers do not add up, taking a change back would also have to settle the
    // shortfall, and that is for someone standing at the shelf.
    if (house.needsCount(step.location)) throw new Refusal("That shelf needs a count first. Scan it and count what's there.");
    const key = `${step.item}|${step.location}|${step.expires_on ?? ''}`;
    const spotKey = `${step.item}|${step.location}`;
    if (!held.has(key)) {
      const batch = house.countAt(step.item, step.location).batches.find((each) => each.expiresOn === (step.expires_on ?? null));
      held.set(key, batch?.quantity ?? 0);
    }
    if (!atSpot.has(spotKey)) atSpot.set(spotKey, house.countAt(step.item, step.location).quantity);
    // What the action added has to still be there to be taken away again.
    if (held.get(key) + step.delta < 0) throw new Refusal("Can't undo that: some of what it added is already gone from there.");
    held.set(key, held.get(key) + step.delta);
    // And what it took has to fit back in: others may have added there since.
    atSpot.set(spotKey, atSpot.get(spotKey) + step.delta);
    if (atSpot.get(spotKey) > MAX_QUANTITY) throw new Refusal("That number isn't allowed.");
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
