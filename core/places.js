// Making and changing the places things are kept in: areas, shelves, locations, and bins
// with no location.
//
// This is the iPhone app's Places (BackroomCore/Places/Places.swift and QuickSetup.swift,
// with Naming/ and the park, unpark and bin-name parts of Inventory.swift), rule for rule and
// word for word, so a place made or changed here is the place the iPhone would have made.
//
// Like the stock actions, each one looks at the house as it stands and returns the rows it
// makes ({ rows, events: [] }, with the ids of what it made beside them); the caller keeps
// them and sends them at the next sync. Nothing here changes anything by itself. Everything
// is checked before anything is made, so a refusal makes nothing, and a refusal carries the
// iPhone's own words (`message`) and which rule it was (`code`).
//
// None of this changes stock, so none of it needs a scan. The two that the iPhone does ask a
// scan for (putting a bin on a shelf, and taking it off) are offered by the screens only
// after the scans, as every stock action is.
//
// Rows are written as the iPhone's CloudCodec writes them:
//   area      { name }
//   shelf     { area, letter, nickname? }
//   location  { shelf, number, needs_reprint, purpose?, nickname?, label_printed_at?, first_scanned_at?, parked_at? }
// A field that has nothing to say is left out, not set to null. An edit copies the row's
// data, changes only its own fields, and is stamped later than the copy it was made from.

import { LOOSE_AREA, nameKey, sameId } from './house.js';
import { Refusal } from './actions.js';

export const MAX_AREA_NAME_LENGTH = 20;
export const DEFAULT_LOCATION_COUNT = 7;
export const MAX_LOCATIONS_PER_CALL = 99;
/** The highest location number a shelf may use. Four digits is what fits on a label. */
export const MAX_LOCATION_NUMBER = 9_999;
/** The letters a bin with no location gets unless others are asked for: BB1, BB2 ... */
export const LOOSE_LETTERS = 'BB';
/** How many bins can be made in one go. Bins come by the stack, so this is more than a shelf's 99. */
export const MAX_LOOSE_BINS_PER_CALL = 300;
// The same six under the names the iPhone's Places gives them, which the screens ask for.
export {
  MAX_AREA_NAME_LENGTH as maxAreaNameLength, DEFAULT_LOCATION_COUNT as defaultLocationCount,
  MAX_LOCATIONS_PER_CALL as maxLocationsPerCall, MAX_LOCATION_NUMBER as maxLocationNumber,
  LOOSE_LETTERS as looseLetters, MAX_LOOSE_BINS_PER_CALL as maxLooseBinsPerCall,
};

/** What a location can be, in the order they are offered. `id` is what a row's `purpose` holds. */
export const PURPOSES = Object.freeze([
  { id: 'shelfSpot', label: 'Shelf spot' },
  { id: 'bin', label: 'Bin' },
  { id: 'drawer', label: 'Drawer' },
  { id: 'cabinet', label: 'Cabinet' },
  { id: 'floorOrWall', label: 'Floor or wall' },
  { id: 'other', label: 'Other' },
].map(Object.freeze));

/** "Shelf spot" for "shelfSpot". Null for a location nobody has said anything about (the iPhone shows "New"). */
export const purposeLabel = (purpose) => PURPOSES.find((each) => each.id === purpose)?.label ?? null;

/** Every refusal, in the words the iPhone uses. The last few are for things only the web can meet. */
export const WORDS = Object.freeze({
  nameEmpty: 'Give it a name.',
  nameTooLong: `That name is too long. Keep it to ${MAX_AREA_NAME_LENGTH} characters so it fits on a label.`,
  nameTaken: "There's already an area with that name.",
  badCount: "That number isn't allowed.",
  numberTaken: 'That number is already used on this shelf.',
  notEmpty: 'Take everything off it first.',
  badLetter: "A shelf's letter has to be letters only, like A or AB.",
  letterTaken: 'That area already has a shelf with that letter.',
  cannotPark: 'A bin goes on a shelf or a spot that has an address, not on another loose bin.',
  locked: 'Scan the label again.',
  // The iPhone is handed the thing itself, so these cannot happen there. Here a page can be
  // looking at something another phone has just deleted.
  areaGone: 'That area is not in the house any more.',
  shelfGone: 'That shelf is not in the house any more.',
  locationGone: 'That location is not in the house any more.',
  badPurpose: "That isn't one of the things a location can be.",
  purposeFirst: 'Say what it is first.',
  notABin: 'Only a bin with no location is named this way.',
  badSetup: "That setup line can't be read.",
});

function refuse(code) {
  const refusal = new Refusal(WORDS[code]);
  refusal.code = code;
  throw refusal;
}

// ---- Names and letters (Naming/NameRules.swift, ShelfLetters.swift, Address.swift) ----

// What the iPhone counts as white space, and as the blanks trimmed from a typed box.
const WHITE = '\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const BLANK = '\\u0009\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000';
const WHITE_RUN = new RegExp(`[${WHITE}]+`, 'u');
const WHITE_ENDS = new RegExp(`^[${WHITE}]+|[${WHITE}]+$`, 'gu');
const BLANK_ENDS = new RegExp(`^[${BLANK}]+|[${BLANK}]+$`, 'gu');

/** The characters of a text as a person counts them: a flag or a family is one, however it is stored. */
function characters(text) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

/** A name as it is stored: outer spaces trimmed, runs of spaces inside made one. Capitals are kept as typed. */
export const tidyName = (text) => String(text ?? '').split(WHITE_RUN).filter(Boolean).join(' ');

/** A nickname or a letter as typed, trimmed. Null when nothing is left. */
function blankToNull(text) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text).replace(WHITE_ENDS, '');
  return cleaned === '' ? null : cleaned;
}

/** A whole number as given or as typed into a box ("12", " 12 "). NaN for anything else. */
function whole(value) {
  if (typeof value === 'string') {
    const text = value.replace(BLANK_ENDS, '');
    return /^[+-]?[0-9]+$/.test(text) ? Number(text) : NaN;
  }
  return Number.isInteger(value) ? value : NaN;
}

const within = (value, least, most) => value >= least && value <= most;

/** The shelf name at a position: A, B ... Z, then AA, AB ... ZZ, then AAA. 0 is "A". */
export function shelfLetterAt(index) {
  if (!Number.isInteger(index) || index < 0) throw new RangeError('shelf index cannot be negative');
  let remaining = index + 1;
  let name = '';
  while (remaining > 0) {
    name = String.fromCharCode(65 + ((remaining - 1) % 26)) + name;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return name;
}

/** The position of a shelf name, ignoring capitals. Null unless it is one to six plain letters. */
export function shelfLetterIndex(letter) {
  const text = String(letter ?? '');
  if (text === '' || characters(text).length > 6) return null;
  let value = 0;
  for (const each of text.toUpperCase()) {
    const code = each.codePointAt(0);
    if (code < 65 || code > 90) return null;
    value = value * 26 + (code - 64);
  }
  return value - 1;
}

/**
 * One past the highest name in use. A gap lower down is not refilled. Give the letters in
 * use, or the house and an area (its id, or { area: id }) for the letter that area's next
 * shelf would get.
 */
export function nextShelfLetter(used, area) {
  const letters = Array.isArray(used) || used === null || used === undefined
    ? used ?? []
    : shelvesIn(used, area !== null && typeof area === 'object' && 'area' in area ? area.area : area).map((shelf) => shelf.letter);
  const taken = letters.map(shelfLetterIndex).filter((index) => index !== null);
  return taken.length === 0 ? shelfLetterAt(0) : shelfLetterAt(Math.max(...taken) + 1);
}

/** Whether an area of this name is the one for bins with no location. Capitals, accents and spacing do not matter. */
export const isLooseArea = (name) => nameKey(name) === nameKey(LOOSE_AREA);

/** How an address reads: "Upstairs A1", or only "BB12" for a bin with no location. */
export function displayAddress({ area, shelf, number }) {
  return isLooseArea(area) ? `${shelf}${number}` : `${area} ${shelf}${number}`;
}

const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
/** A name with its capitals and accents taken off, for putting names in order. */
const plain = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/**
 * The order addresses go in everywhere: area name A to Z ignoring capitals and accents, then
 * shelf letter (Z before AA), then number as a number. For sorting { area, shelf, number }.
 */
export function compareAddresses(left, right) {
  const areas = byText(plain(left.area), plain(right.area));
  if (areas !== 0) return areas;
  const leftShelf = shelfLetterIndex(left.shelf) ?? Infinity;
  const rightShelf = shelfLetterIndex(right.shelf) ?? Infinity;
  if (leftShelf !== rightShelf) return leftShelf < rightShelf ? -1 : 1;
  if (left.number !== right.number) return left.number < right.number ? -1 : 1;
  // Same place for a person; keep the order total for names that differ only in capitals.
  return byText(left.area, right.area) || byText(left.shelf, right.shelf);
}

const addressOf = (location) => ({ area: location.areaName, shelf: location.shelfLetter, number: location.number });
const inAddressOrder = (left, right) => compareAddresses(addressOf(left), addressOf(right));

// ---- Reading, in the iPhone's order ----

/** Every location: area name A to Z, then shelf letter, then number. The order a sheet of labels is in. */
export const allLocations = (house) => [...house.locations].sort(inAddressOrder);

/** Areas A to Z, ignoring capitals and accents. */
export const areasInOrder = (house) =>
  [...house.areas].sort((left, right) => byText(plain(left.name), plain(right.name)) || byText(left.name, right.name));

/** The area with this name (the name, or { name }), or null. Capitals, accents, spacing and curly quote marks do not matter. */
export function findArea(house, name) {
  const wanted = nameKey(name !== null && typeof name === 'object' ? name.name : name);
  return house.areas.find((area) => nameKey(area.name) === wanted) ?? null;
}

const idOf = (thing) => sameId(thing !== null && typeof thing === 'object' ? thing.id : thing);

/** An area's shelves by letter: A, B ... Z, AA. */
export function shelvesIn(house, area) {
  const position = (shelf) => shelfLetterIndex(shelf.letter) ?? Infinity;
  return house.shelves.filter((shelf) => shelf.areaId === idOf(area)).sort((left, right) => {
    const [a, b] = [position(left), position(right)];
    return a === b ? 0 : a < b ? -1 : 1;
  });
}

/** A shelf's locations by number. */
export const locationsOn = (house, shelf) =>
  house.locations.filter((location) => location.shelfId === idOf(shelf)).sort((left, right) => left.number - right.number);

/** The bins with no place of their own that are sitting at a location, by address. */
export const binsParkedAt = (house, location) =>
  house.locations.filter((bin) => bin.parkedAt === idOf(location)).sort(inAddressOrder);

// ---- A scratch copy of the places, so several steps can be done in a row ----

const stamp = (time) => new Date(time).toISOString();
const newId = () => globalThis.crypto.randomUUID();

/** `fresh` marks something whose row was written in this action: it is still one row, however much more is done to it. */
function begin(house, now) {
  const time = now instanceof Date ? now.getTime() : now;
  if (typeof time !== 'number' || !Number.isFinite(time)) throw new TypeError('`now` has to be a time in milliseconds');
  return {
    house,
    now: time,
    rows: [],
    areas: house.areas.map((area) => ({ id: area.id, name: area.name, row: area.row, fresh: false })),
    shelves: house.shelves.map((shelf) => ({ id: shelf.id, areaId: shelf.areaId, letter: shelf.letter, row: shelf.row, fresh: false })),
    locations: house.locations.map((location) => ({ id: location.id, shelfId: location.shelfId, number: location.number, row: location.row, fresh: false })),
  };
}

const finish = (work, more = {}) => ({ rows: work.rows, events: [], ...more });

function insert(work, kind, data) {
  const row = { kind, id: newId(), data, updated_at: stamp(work.now), deleted: false };
  work.rows.push(row);
  return row;
}

/** Later than the copy it was made from, whatever this phone's clock says, so it is the newest edit. */
function after(work, row, least) {
  const held = Date.parse(row.updated_at);
  return stamp(Number.isFinite(held) ? Math.max(work.now, held + least) : work.now);
}

/** Changes only the fields `change` touches. Everything else the row said is kept. */
function edit(work, thing, change) {
  const data = { ...thing.row.data };
  change(data);
  if (thing.fresh) {
    thing.row.data = data;
    return;
  }
  // At least two thousandths later than the copy it was made from: the iPhone compares edit times rounded to the thousandth, and one thousandth can round to a tie, which it would ignore.
  thing.row = { kind: thing.row.kind, id: thing.row.id, data, updated_at: after(work, thing.row, 2), deleted: false };
  thing.fresh = true;
  work.rows.push(thing.row);
}

/** As the iPhone sends a delete: nothing but that it is gone, stamped two thousandths after its last edit. */
function erase(work, list, thing) {
  work.rows.push({ kind: thing.row.kind, id: thing.row.id, data: {}, updated_at: after(work, thing.row, 2), deleted: true });
  list.splice(list.indexOf(thing), 1);
}

const areaIn = (work, area) => work.areas.find((each) => each.id === idOf(area)) ?? refuse('areaGone');
const shelfIn = (work, shelf) => work.shelves.find((each) => each.id === idOf(shelf)) ?? refuse('shelfGone');
const locationIn = (work, location, gone = 'locationGone') => work.locations.find((each) => each.id === idOf(location)) ?? refuse(gone);
const findAreaIn = (work, name) => work.areas.find((area) => nameKey(area.name) === nameKey(name));
const shelvesOf = (work, area) => work.shelves.filter((shelf) => shelf.areaId === area.id);
const locationsOf = (work, shelf) => work.locations.filter((location) => location.shelfId === shelf.id);
const looseShelf = (work, shelf) => isLooseArea(work.areas.find((area) => area.id === shelf.areaId)?.name);
const looseLocation = (work, location) => looseShelf(work, work.shelves.find((shelf) => shelf.id === location.shelfId));
const printed = (location) => Boolean(location.row.data?.label_printed_at);
const purposeOf = (location) => (PURPOSES.some((each) => each.id === location.row.data?.purpose) ? location.row.data.purpose : null);

// ---- The steps, as Places.swift has them ----

/** The cleaned-up name, or a refusal. `current` is the area being renamed, which may keep its own name. */
function validName(work, raw, current) {
  const name = tidyName(raw);
  if (name === '') refuse('nameEmpty');
  if (characters(name).length > MAX_AREA_NAME_LENGTH) refuse('nameTooLong');
  const other = findAreaIn(work, name);
  if (other && other.id !== current?.id) refuse('nameTaken');
  return name;
}

function checkCount(count) {
  const number = whole(count);
  if (!within(number, 1, MAX_LOCATIONS_PER_CALL)) refuse('badCount');
  return number;
}

function newArea(work, name) {
  const row = insert(work, 'area', { name });
  const area = { id: sameId(row.id), name, row, fresh: true };
  work.areas.push(area);
  return area;
}

const makeAreaIn = (work, name) => newArea(work, validName(work, name, null));

function newShelf(work, area, letter, nickname) {
  const data = { area: area.id, letter };
  if (nickname !== null) data.nickname = nickname;
  const row = insert(work, 'shelf', data);
  const shelf = { id: sameId(row.id), areaId: area.id, letter, row, fresh: true };
  work.shelves.push(shelf);
  return shelf;
}

function insertLocations(work, shelf, first, last) {
  // A place among the bins with no location is a bin: there is nothing to ask at its first scan.
  const isLooseBin = looseShelf(work, shelf);
  const made = [];
  for (let number = first; number <= last; number++) {
    const data = { shelf: shelf.id, number, needs_reprint: false };
    if (isLooseBin) data.purpose = 'bin';
    const row = insert(work, 'location', data);
    const location = { id: sameId(row.id), shelfId: shelf.id, number, row, fresh: true };
    work.locations.push(location);
    made.push(location);
  }
  return made;
}

function addShelfIn(work, area, count, nickname, letter) {
  const locationCount = checkCount(count);
  const used = shelvesOf(work, area).map((shelf) => shelf.letter);
  const asked = blankToNull(letter)?.toUpperCase();
  let chosen;
  if (asked) {
    if (shelfLetterIndex(asked) === null) refuse('badLetter');
    if (used.includes(asked)) refuse('letterTaken');
    chosen = asked;
  } else {
    chosen = nextShelfLetter(used);
  }
  const shelf = newShelf(work, area, chosen, blankToNull(nickname));
  return { shelf, locations: insertLocations(work, shelf, 1, locationCount) };
}

function addLocationsIn(work, shelf, count) {
  const more = checkCount(count);
  const first = Math.max(0, ...locationsOf(work, shelf).map((location) => location.number)) + 1;
  if (first + more - 1 > MAX_LOCATION_NUMBER) refuse('badCount');
  return insertLocations(work, shelf, first, first + more - 1);
}

function setPurposeIn(work, location, purpose, nickname) {
  if (!PURPOSES.some((each) => each.id === purpose)) refuse('badPurpose');
  edit(work, location, (data) => {
    data.purpose = purpose;
    if (nickname === undefined) return;
    const cleaned = blankToNull(nickname);
    if (cleaned === null) delete data.nickname; else data.nickname = cleaned;
  });
}

/** A label that was never printed has nothing to reprint. */
function flagForReprint(work, locations) {
  for (const location of locations) {
    if (printed(location)) edit(work, location, (data) => { data.needs_reprint = true; });
  }
}

/** The letters in capitals, the usual ones when none are given, or a refusal when they are not letters. */
function looseLetter(letters) {
  const asked = blankToNull(letters)?.toUpperCase() ?? LOOSE_LETTERS;
  if (shelfLetterIndex(asked) === null) refuse('badLetter');
  return asked;
}

function nextLooseNumberIn(work, letter) {
  const numbers = work.areas
    .filter((area) => isLooseArea(area.name))
    .flatMap((area) => shelvesOf(work, area))
    .filter((shelf) => shelf.letter.toUpperCase() === letter)
    .flatMap((shelf) => locationsOf(work, shelf))
    .map((location) => location.number);
  return Math.max(0, ...numbers) + 1;
}

const ids = (things) => things.map((thing) => thing.id);
/** How many locations a new shelf gets: what was asked, under either name, or the usual seven when nothing was. */
const howMany = (count, locationCount) => (count !== undefined ? count : locationCount !== undefined ? locationCount : DEFAULT_LOCATION_COUNT);

// ---- Making ----

/** Makes an area. → { rows, events, area } */
export function makeArea(house, { name, now }) {
  const work = begin(house, now);
  const area = makeAreaIn(work, name);
  return finish(work, { area: area.id });
}

/**
 * A new area with its first shelf, in one step, as the iPhone's "Add an area" does: the area,
 * shelf A, and `count` locations on it. → { rows, events, area, shelf, letter, locations }
 */
export function addArea(house, { name, count, locationCount, now }) {
  const work = begin(house, now);
  const area = makeAreaIn(work, name);
  const made = addShelfIn(work, area, howMany(count, locationCount), null, null);
  return finish(work, { area: area.id, shelf: made.shelf.id, letter: made.shelf.letter, locations: ids(made.locations) });
}

/**
 * Adds a shelf with locations 1 to `count` (7 when it is left out; `locationCount`, the
 * iPhone's name for it, is taken too). It takes the next letter in its area, or `letter` when
 * one is given (so a letter can be skipped, or a gap filled).
 * → { rows, events, shelf, letter, locations }
 */
export function addShelf(house, { area, count, locationCount, nickname = null, letter = null, now }) {
  const work = begin(house, now);
  const made = addShelfIn(work, areaIn(work, area), howMany(count, locationCount), nickname, letter);
  return finish(work, { shelf: made.shelf.id, letter: made.shelf.letter, locations: ids(made.locations) });
}

/** Adds `count` more locations, carrying on from the shelf's highest number. → { rows, events, locations } */
export function addLocations(house, { shelf, count, now }) {
  const work = begin(house, now);
  return finish(work, { locations: ids(addLocationsIn(work, shelfIn(work, shelf), count)) });
}

/**
 * Makes `count` more bins that are kept nowhere in particular, named by `letters` and the next
 * free numbers: BB1, BB2 ... Each is a location like any other (its own label, the same scan
 * rule), only with no area in its address, and it is a bin from the start.
 *
 * They live in the area named "Loose bins", made the first time it is needed, on a "shelf"
 * whose letter is `letters`. Other letters make another set beside the first.
 * → { rows, events, locations }
 */
export function addLooseBins(house, { count, letters = LOOSE_LETTERS, now }) {
  const work = begin(house, now);
  const number = whole(count);
  if (!within(number, 1, MAX_LOOSE_BINS_PER_CALL)) refuse('badCount');
  const letter = looseLetter(letters);
  const area = findAreaIn(work, LOOSE_AREA);
  const shelf = area && shelvesOf(work, area).find((each) => each.letter.toUpperCase() === letter);
  const first = nextLooseNumberIn(work, letter);
  if (first + number - 1 > MAX_LOCATION_NUMBER) refuse('badCount');

  // Everything is checked; from here it is all made together.
  const home = area ?? newArea(work, LOOSE_AREA);
  const set = shelf || newShelf(work, home, letter, null);
  return finish(work, { locations: ids(insertLocations(work, set, first, first + number - 1)) });
}

/**
 * The number the next bin with these letters would get: 1 when there are none yet. It is one
 * past the highest in every list of such bins, not only the first: two phones that each made
 * bins before syncing leave two lists, and a new bin must not twin a number in either.
 */
export function nextLooseNumber(house, letters = LOOSE_LETTERS) {
  const asked = letters !== null && typeof letters === 'object' ? letters.letters : letters;
  return nextLooseNumberIn(begin(house, 0), looseLetter(asked));
}

/**
 * What the "Bins with no location" sheet says as the letters and the number are typed:
 * { ok: true, prefix, first, last, count, words: "Makes BB13 to BB22." } or
 * { ok: false, words: why not }.
 */
export function looseBinsPlan(house, { letters, count }) {
  const typed = String(letters ?? '').replace(BLANK_ENDS, '').toUpperCase();
  const prefix = typed === '' ? LOOSE_LETTERS : typed;
  let first;
  try {
    first = nextLooseNumber(house, letters ?? '');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, words: 'Use letters only, up to six, like BB.' };
  }
  const number = whole(count);
  if (!within(number, 1, MAX_LOOSE_BINS_PER_CALL)) return { ok: false, words: `Type how many, from 1 to ${MAX_LOOSE_BINS_PER_CALL}.` };
  const last = first + number - 1;
  if (last > MAX_LOCATION_NUMBER) return { ok: false, words: `That goes past ${prefix}${MAX_LOCATION_NUMBER}, the highest a label can show.` };
  const words = first === last ? `Makes ${prefix}${first}.` : `Makes ${prefix}${first} to ${prefix}${last}.`;
  return { ok: true, prefix, first, last, count: number, words };
}

// ---- Quick setup (Places/QuickSetup.swift) ----

const KINDS = new Map([
  ['shelf', 'shelfSpot'], ['bin', 'bin'], ['drawer', 'drawer'], ['cabinet', 'cabinet'], ['floor', 'floorOrWall'], ['other', 'other'],
]);

/** One shelf from text like `5`, `A2` or `Z5:shelf`. Null if it cannot be read. */
function plannedShelf(text) {
  const parts = text.split(':').map((part) => part.replace(BLANK_ENDS, ''));
  if (parts.length > 2) return null;
  let purpose = null;
  if (parts.length === 2) {
    purpose = KINDS.get(parts[1].toLowerCase()) ?? null;
    if (purpose === null) return null;
  }
  const typed = characters(parts[0]);
  let lead = 0;
  while (lead < typed.length && /^\p{Alphabetic}/u.test(typed[lead])) lead += 1;
  const letters = typed.slice(0, lead).join('').toUpperCase();
  const capitals = characters(letters);
  if (capitals.length > 2 || !capitals.every((each) => /^[A-Z]$/.test(each))) return null;
  const digits = typed.slice(capitals.length).join('');
  if (!/^[+-]?[0-9]+$/.test(digits)) return null;
  const count = Number(digits);
  if (!within(count, 1, MAX_LOCATIONS_PER_CALL)) return null;
  return { letter: letters === '' ? null : letters, count, purpose };
}

/**
 * Reads one short line of setup, such as `Pantry=5,8;Garage=7`: an area called Pantry with a
 * shelf of 5 locations and a shelf of 8, and a Garage with one shelf of 7. A shelf can also
 * name its letter and what its locations are: `Coffee Bar=A2:cabinet,D1:drawer,Z5:shelf`. The
 * kinds are shelf, bin, drawer, cabinet, floor and other.
 *
 * → [{ area, shelves: [{ letter | null, count, purpose | null }] }], or null if any part of it
 * cannot be read; nothing is guessed.
 */
export function parseQuickSetup(text) {
  const plans = [];
  for (const part of String(text ?? '').split(';')) {
    const cut = part.indexOf('=');
    if (cut < 0) return null;
    const area = tidyName(part.slice(0, cut));
    if (area === '') return null;
    const shelves = [];
    for (const piece of part.slice(cut + 1).split(',')) {
      const shelf = plannedShelf(piece);
      if (!shelf) return null;
      // The same letter twice in one area would be two shelves with one name.
      if (shelf.letter !== null && shelves.some((other) => other.letter === shelf.letter)) return null;
      shelves.push(shelf);
    }
    plans.push({ area, shelves });
  }
  return plans.length === 0 ? null : plans;
}

/**
 * Makes each planned area with its shelves. It only ever adds: an area that is already there
 * is skipped whole and left exactly as it is. Every name is checked before anything is made,
 * so a bad one makes nothing. Give the plans (from parseQuickSetup, or
 * [{ area, counts: [5, 8] }]) or the line itself as `text`.
 * → { rows, events, areas } with the ids of the areas that were made
 */
export function quickSetup(house, { plans, text, now }) {
  const work = begin(house, now);
  const asked = plans ?? parseQuickSetup(text);
  if (!Array.isArray(asked)) refuse('badSetup');
  const wanted = asked
    .map((plan) => ({
      area: plan.area,
      shelves: Array.isArray(plan.shelves)
        ? plan.shelves.map((shelf) => ({ letter: shelf.letter ?? null, count: shelf.count, purpose: shelf.purpose ?? null }))
        : (plan.counts ?? []).map((count) => ({ letter: null, count, purpose: null })),
    }))
    .filter((plan) => !findAreaIn(work, plan.area));
  for (const plan of wanted) {
    const name = tidyName(plan.area);
    if (name === '') refuse('nameEmpty');
    if (characters(name).length > MAX_AREA_NAME_LENGTH) refuse('nameTooLong');
  }
  const made = [];
  for (const plan of wanted) {
    // Two plans for one new area: the first made it, so the second is skipped like any existing area.
    if (findAreaIn(work, plan.area)) continue;
    const area = makeAreaIn(work, plan.area);
    // Shelves with a letter of their own go in first, so the plain ones fill the letters left over.
    const lettered = plan.shelves.filter((shelf) => shelf.letter !== null);
    const unlettered = plan.shelves.filter((shelf) => shelf.letter === null);
    for (const planned of [...lettered, ...unlettered]) {
      const { locations } = addShelfIn(work, area, planned.count, null, planned.letter);
      if (planned.purpose !== null) {
        for (const location of locations) setPurposeIn(work, location, planned.purpose, null);
      }
    }
    made.push(area.id);
  }
  return finish(work, { areas: made });
}

/** A "Make labels" line that adds to a shelf there is, rather than making a new shelf. */
const isMoreLine = (line) => line.shelf !== undefined && line.shelf !== null;

/**
 * Makes a list of shelves in one go, as the iPhone's "Make labels" does. Each line is
 * { area: 'name', letter?, count } (a new shelf, in an area found by name or made) or
 * { shelf: id, count } (more locations on a shelf there is).
 *
 * The lines are made in order. If one is refused, the ones before it are kept, and that one
 * and the rest are not made: `linesMade` says how many were, and `problem` holds the words
 * (null when every line was made). It does not throw for a refused line, so what was made is
 * not lost. → { rows, events, linesMade, problem, locations }
 */
export function makeAll(house, { lines, now }) {
  const work = begin(house, now);
  const locations = [];
  let linesMade = 0;
  let problem = null;
  for (const line of lines ?? []) {
    try {
      if (isMoreLine(line)) {
        locations.push(...addLocationsIn(work, shelfIn(work, line.shelf), line.count ?? 1));
      } else {
        const area = findAreaIn(work, line.area) ?? makeAreaIn(work, line.area);
        locations.push(...addShelfIn(work, area, line.count ?? DEFAULT_LOCATION_COUNT, null, line.letter ?? null).locations);
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      problem = error.message;
      break;
    }
    linesMade += 1;
  }
  return finish(work, { linesMade, problem, locations: ids(locations) });
}

/** Every shelf letter an area has, or will have once the lines already listed are made. */
function lettersInUse(house, lines, areaName) {
  const key = nameKey(areaName);
  const area = findArea(house, areaName);
  const letters = area ? house.shelves.filter((shelf) => shelf.areaId === area.id).map((shelf) => shelf.letter) : [];
  for (const line of lines) {
    if (isMoreLine(line) || nameKey(line.area) !== key) continue;
    letters.push(line.letter ?? nextShelfLetter(letters));
  }
  return letters;
}

/**
 * One more new-shelf line for the "Make labels" list, checked as the iPhone checks it when
 * "Add a shelf" is tapped: the area has a name that fits a label, and the letter (when one is
 * typed) is letters only and not one the area has or an earlier line (`lines`) will give it.
 * → the line, { area, letter | null, count }, to add to the list; or a refusal.
 */
export function planShelf(house, lines, { area, letter, count = DEFAULT_LOCATION_COUNT }) {
  const name = blankToNull(area) ?? '';
  if (name === '') refuse('nameEmpty');
  if (characters(name).length > MAX_AREA_NAME_LENGTH) refuse('nameTooLong');
  const asked = (blankToNull(letter) ?? '').toUpperCase();
  if (asked !== '') {
    if (shelfLetterIndex(asked) === null) refuse('badLetter');
    if (lettersInUse(house, lines ?? [], name).includes(asked)) refuse('letterTaken');
  }
  return { area: name, letter: asked === '' ? null : asked, count: checkCount(count) };
}

/**
 * What the "Make labels" list says for each line, counting the lines before it:
 * "Pantry shelf C, 1 to 8" for a new shelf, "Pantry shelf A, 6 to 7" for more on one there is.
 */
export function describeLabelPlan(house, lines) {
  const lettersByArea = new Map();
  const topByShelf = new Map();
  return (lines ?? []).map((line) => {
    if (isMoreLine(line)) {
      const shelf = house.shelves.find((each) => each.id === idOf(line.shelf));
      const top = topByShelf.get(idOf(line.shelf)) ?? Math.max(0, ...locationsOn(house, line.shelf).map((location) => location.number));
      topByShelf.set(idOf(line.shelf), top + line.count);
      return `${shelf?.areaName ?? '?'} shelf ${shelf?.letter ?? '?'}, ${top + 1} to ${top + line.count}`;
    }
    const existing = findArea(house, line.area);
    const key = nameKey(line.area);
    const letters = lettersByArea.get(key) ?? (existing ? house.shelves.filter((shelf) => shelf.areaId === existing.id).map((shelf) => shelf.letter) : []);
    const letter = line.letter ?? nextShelfLetter(letters);
    letters.push(letter);
    lettersByArea.set(key, letters);
    return `${existing?.name ?? line.area} shelf ${letter}, 1 to ${line.count}`;
  });
}

// ---- Changing things later ----

/**
 * Renames an area. Every address under it changes; printed labels are flagged for reprint.
 * Its own name with other capitals is allowed; the very same name changes nothing.
 */
export function renameArea(house, { area, name, now }) {
  const work = begin(house, now);
  const renamed = areaIn(work, area);
  const newName = validName(work, name, renamed);
  if (newName === renamed.name) return finish(work);
  edit(work, renamed, (data) => { data.name = newName; });
  renamed.name = newName;
  flagForReprint(work, shelvesOf(work, renamed).flatMap((shelf) => locationsOf(work, shelf)));
  return finish(work);
}

/** Sets or clears a shelf's nickname ("Workbench"). The letter stays its name. */
export function setShelfNickname(house, { shelf, nickname, now }) {
  const work = begin(house, now);
  const cleaned = blankToNull(nickname);
  edit(work, shelfIn(work, shelf), (data) => {
    if (cleaned === null) delete data.nickname; else data.nickname = cleaned;
  });
  return finish(work);
}

/**
 * Moves a shelf, with everything on it, to another area, where it takes the next free letter.
 * Printed labels on it are flagged for reprint. Moving a shelf to the area it is already in
 * does nothing. → { rows, events, letter }
 */
export function moveShelf(house, { shelf, area, now }) {
  const work = begin(house, now);
  const moving = shelfIn(work, shelf);
  const target = areaIn(work, area);
  if (moving.areaId === target.id) return finish(work, { letter: moving.letter });
  const letter = nextShelfLetter(shelvesOf(work, target).map((each) => each.letter));
  edit(work, moving, (data) => {
    data.area = target.id;
    data.letter = letter;
  });
  moving.areaId = target.id;
  moving.letter = letter;
  flagForReprint(work, locationsOf(work, moving));
  return finish(work, { letter });
}

/** Gives a location another free number on its shelf. A printed label is flagged for reprint. */
export function renumber(house, { location, number, now }) {
  const work = begin(house, now);
  const moving = locationIn(work, location);
  const wanted = whole(number);
  if (!within(wanted, 1, MAX_LOCATION_NUMBER)) refuse('badCount');
  if (wanted === moving.number) return finish(work);
  if (work.locations.some((other) => other.shelfId === moving.shelfId && other.number === wanted && other.id !== moving.id)) refuse('numberTaken');
  edit(work, moving, (data) => { data.number = wanted; });
  moving.number = wanted;
  flagForReprint(work, [moving]);
  return finish(work);
}

/**
 * Sets what a location is, and its nickname with it, as the iPhone's "What is it?" does: a
 * blank nickname (or null) clears it. Leave `nickname` out altogether to keep the one it has.
 * `purpose` is one of PURPOSES' ids.
 */
export function setPurpose(house, { location, purpose, nickname, now }) {
  const work = begin(house, now);
  setPurposeIn(work, locationIn(work, location), purpose, nickname);
  return finish(work);
}

/**
 * Sets or clears a location's nickname and keeps what it is. A location nobody has said
 * anything about has to be told what it is first, as on the iPhone, where the nickname is
 * typed on the same sheet; a bin with no location is a bin.
 */
export function setLocationNickname(house, { location, nickname, now }) {
  const work = begin(house, now);
  const named = locationIn(work, location);
  const purpose = purposeOf(named) ?? (looseLocation(work, named) ? 'bin' : refuse('purposeFirst'));
  setPurposeIn(work, named, purpose, nickname ?? null);
  return finish(work);
}

// ---- Removing ----

/** Deletes a location that has nothing stored on it. Its printed label stops working. */
export function removeLocation(house, { location, now }) {
  const work = begin(house, now);
  const gone = locationIn(work, location);
  if (house.stockAt(gone.id).some((line) => line.quantity > 0)) refuse('notEmpty');
  erase(work, work.locations, gone);
  return finish(work);
}

/** Deletes a shelf that has no locations left. */
export function removeShelf(house, { shelf, now }) {
  const work = begin(house, now);
  const gone = shelfIn(work, shelf);
  if (locationsOf(work, gone).length > 0) refuse('notEmpty');
  erase(work, work.shelves, gone);
  return finish(work);
}

/** Deletes an area that has no shelves left. */
export function removeArea(house, { area, now }) {
  const work = begin(house, now);
  const gone = areaIn(work, area);
  if (shelvesOf(work, gone).length > 0) refuse('notEmpty');
  erase(work, work.areas, gone);
  return finish(work);
}

// The same three under the iPhone's word for it.
export { removeLocation as deleteLocation, removeShelf as deleteShelf, removeArea as deleteArea };

// ---- Where a bin with no place is sitting, and its name ----

/**
 * Says where a bin with no place of its own is sitting: `bin` is the bin, `at` the location
 * it is on. Nothing in the bin moves; the bin does. It is not a stock change, so no count or
 * history line moves: only the bin's own row says where it is.
 *
 * On the iPhone this takes both scans (the bin's, then the shelf's), like a move. The screens
 * ask for those before calling this.
 */
export function park(house, { bin, at, now }) {
  const work = begin(house, now);
  const sitting = locationIn(work, bin, 'locked');
  const host = locationIn(work, at, 'locked');
  // Only a bin with no place of its own goes somewhere, and only somewhere that has an address.
  if (!looseLocation(work, sitting) || looseLocation(work, host) || sitting.id === host.id) refuse('cannotPark');
  edit(work, sitting, (data) => { data.parked_at = host.id; });
  return finish(work);
}

/** The bin is not on a shelf any more. Needs only the bin: it is in your hands. Off twice is not an error. */
export function unpark(house, { bin, now }) {
  const work = begin(house, now);
  const sitting = locationIn(work, bin, 'locked');
  if (!sitting.row.data?.parked_at) return finish(work);
  edit(work, sitting, (data) => { delete data.parked_at; });
  return finish(work);
}

/**
 * A name of its own for a bin with no place: "Xmas lights", "Hockey gear", "Under the stairs".
 * Empty for no name. What the bin is stays as it was; one nobody has said anything about is a bin.
 */
export function nameBin(house, { location, name, now }) {
  const work = begin(house, now);
  const bin = locationIn(work, location);
  if (!looseLocation(work, bin)) refuse('notABin');
  setPurposeIn(work, bin, purposeOf(bin) ?? 'bin', name ?? null);
  return finish(work);
}
