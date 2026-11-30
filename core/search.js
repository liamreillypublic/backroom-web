// Find. Looking only: a search never changes anything and never unlocks anything.
//
// Every typed word has to match something. A word can match an item (its name, details,
// category, unit or barcode) or a place the item is at, so "jars upstairs" finds the jars and
// shows only the upstairs locations. Matching is forgiving on purpose: a person searching a
// shelf in a hurry types "jar" for jars, "batteries" for a battery, half a word, or a word
// with a slip in it.
//
// This is the iPhone's own search (Search.swift and Matcher.swift), to the letter: the same
// words find the same things, in the same order, on both.

import { sameId } from './house.js';

// ---- how one typed word is compared with one word of an item or a location ----

/** A whole word, counting singular and plural as the same word. */
export const WHOLE_WORD = 4;
/** The word starts with what was typed. */
export const STARTS_WITH = 3;
/** What was typed is inside the word. */
export const INSIDE = 2;
/** One slip away: a letter missing, extra, wrong, or two swapped. */
export const ONE_SLIP = 1;

// A slip is only forgiven in a word this long; in a shorter one it is likely a different word.
const SHORTEST_FOR_SLIPS = 5;
const SHORTEST_FOR_INSIDE = 3;

// What the iPhone counts as a space. Spelled out, because a browser's own idea of a space is
// not quite the same one.
const SPACE = '[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const BREAKS = new RegExp(`(?:${SPACE}|\\p{P})+`, 'u');

const counter = typeof Intl === 'object' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** A word as the letters a person would count: an accented letter or a picture is one, as on the iPhone. */
function letters(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return text.split('');
  return counter ? Array.from(counter.segment(text), (part) => part.segment) : Array.from(text);
}

/** Text with capitals and accents taken out of the comparison. */
const plain = (text) => String(text ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC');
/** The same, and the wide letters and digits some keyboards type are the ordinary ones. */
const fold = (text) => plain(String(text ?? '').replace(/[＀-￯]+/g, (wide) => wide.normalize('NFKC')));

/** Text as searchable words: lower case, no accents, split at spaces and punctuation. */
export function words(text) {
  return fold(text).split(BREAKS).filter(Boolean);
}

/** The best quality with which a typed word matches any of these words. 0 means no match. */
export function best(typed, among) {
  let found = 0;
  for (const word of among) {
    found = Math.max(found, quality(typed, word));
    if (found === WHOLE_WORD) break;
  }
  return found;
}

/** How well one typed word matches one word: WHOLE_WORD, STARTS_WITH, INSIDE, ONE_SLIP, or 0 for not at all. */
export function quality(typed, word) {
  if (typed === word || singular(typed) === singular(word)) return WHOLE_WORD;
  if (word.startsWith(typed)) return STARTS_WITH;
  const typedLength = letters(typed).length;
  if (typedLength >= SHORTEST_FOR_INSIDE && word.includes(typed)) return INSIDE;
  if (typedLength < SHORTEST_FOR_SLIPS) return 0;
  if (withinOneSlip(typed, word)) return ONE_SLIP;
  // Still typing: compare with the start of the word, one letter shorter or longer allowed.
  const wordLetters = letters(word);
  for (const length of [typedLength, typedLength + 1]) {
    if (wordLetters.length > length && withinOneSlip(typed, wordLetters.slice(0, length).join(''))) return ONE_SLIP;
  }
  return 0;
}

/** A plural as its singular: jars → jar, boxes → box, batteries → battery. "glass" stays "glass". */
export function singular(word) {
  const length = letters(word).length;
  if (length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (length > 3 && word.endsWith('es')) {
    const stem = word.slice(0, -2);
    if (['s', 'x', 'z', 'ch', 'sh'].some((hiss) => stem.endsWith(hiss))) return stem;
  }
  if (length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** True when the two differ by at most one slip: one letter missing, extra or wrong, or two neighbours swapped. */
export function withinOneSlip(left, right) {
  const a = letters(left);
  const b = letters(right);
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  if (start === a.length && start === b.length) return true;
  const restA = a.slice(start);
  const restB = b.slice(start);
  const same = (one, other) => one.length === other.length && one.every((letter, index) => letter === other[index]);
  if (a.length === b.length) {
    // One wrong letter, or two neighbours swapped.
    if (same(restA.slice(1), restB.slice(1))) return true;
    return restA.length >= 2 && restA[0] === restB[1] && restA[1] === restB[0] && same(restA.slice(2), restB.slice(2));
  }
  // One letter missing from the shorter one.
  return a.length < b.length ? same(restA, restB.slice(1)) : same(restA.slice(1), restB);
}

// ---- places ----

const PURPOSES = new Map([
  ['shelfSpot', 'Shelf spot'], ['bin', 'Bin'], ['drawer', 'Drawer'],
  ['cabinet', 'Cabinet'], ['floorOrWall', 'Floor or wall'], ['other', 'Other'],
]);

/** What a location is, in words ("Shelf spot", "Bin"…), or null when nobody has said yet. */
export const purposeLabel = (purpose) => PURPOSES.get(purpose) ?? null;

const inOrder = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/** Where a shelf's letters come in the run A, B … Z, AA, AB …. Anything else comes last. */
function shelfPlace(letter) {
  const text = String(letter ?? '');
  const count = letters(text).length;
  const capitals = text.toUpperCase();
  if (count < 1 || count > 6 || !/^[A-Z]+$/.test(capitals)) return Infinity;
  let place = 0;
  for (const each of capitals) place = place * 26 + (each.charCodeAt(0) - 64);
  return place - 1;
}

/** The iPhone's address order: area A to Z ignoring capitals and accents, then shelf letter, then number as a number. */
function byAddress(left, right) {
  return inOrder(plain(left.areaName), plain(right.areaName))
    || inOrder(shelfPlace(left.shelfLetter), shelfPlace(right.shelfLetter))
    || inOrder(left.number, right.number)
    // The same place for a person; this only keeps the order fixed for names that differ in capitals.
    || inOrder(left.areaName, right.areaName)
    || inOrder(left.shelfLetter, right.shelfLetter);
}

/**
 * Where an item last was: the last place its stock changed. What was there before changes
 * were kept is not something that happened, and a place that is gone is not somewhere to
 * send anyone.
 */
function lastAddress(house, itemId) {
  for (let index = house.events.length - 1; index >= 0; index -= 1) {
    const event = house.events[index];
    if (event.kind === 'baseline') continue;
    const order = [];
    const net = new Map();
    for (const line of event.lines ?? []) {
      if (sameId(line.item) !== sameId(itemId)) continue;
      const place = sameId(line.location);
      if (!net.has(place)) { net.set(place, 0); order.push(place); }
      net.set(place, net.get(place) + Number(line.delta));
    }
    for (const place of order.reverse()) {
      const location = house.location(place);
      if (location && net.get(place) !== 0) return location.address;
    }
  }
  return null;
}

// ---- find ----

/** A-to-Z as a person reads it, capitals not counting. */
const byName = new Intl.Collator(undefined, { sensitivity: 'accent' });

/**
 * What a search finds in the house. A blank search finds nothing.
 *
 *   items      best match first; equally good ones by name. Each is
 *              { id, item, total, places, lastAddress }:
 *                total        how many there are everywhere, whatever the search narrowed to
 *                places       the locations holding some, in address order; if the search named a
 *                             place ("jars upstairs"), only the locations that match it. Each is the
 *                             house's own line ({ location, quantity, batches }) with the location's
 *                             `locationId` and `address` beside them
 *                lastAddress  where it last was; only set when there are none left
 *   locations  the house's locations found by address, nickname, shelf nickname or what they
 *              are, in address order
 */
export function search(house, query) {
  const typed = words(query);
  if (typed.length === 0) return { items: [], locations: [] };

  const shelfNames = new Map((house.shelves ?? []).map((shelf) => [shelf.id, shelf.nickname]));
  const known = new Map();
  /** What a location can be found by: its address, its nickname, its shelf's nickname, what it is. */
  const wordsOf = (location) => {
    if (!known.has(location.id)) {
      known.set(location.id, words([
        location.address, location.nickname ?? '', shelfNames.get(location.shelfId) ?? '', purposeLabel(location.purpose) ?? '',
      ].join(' ')));
    }
    return known.get(location.id);
  };
  const matchesAll = (wanted, location) => wanted.every((word) => best(word, wordsOf(location)) > 0);

  /** The item as a hit with its score, or null if some typed word matches nothing about it. */
  const scored = (item) => {
    const nameWords = words(item.name);
    const otherWords = words([item.details, item.category, item.unit, item.barcode ?? ''].join(' '));
    let score = 0;
    const placeWords = [];
    for (const word of typed) {
      const inName = best(word, nameWords);
      const elsewhere = best(word, otherWords);
      if (inName > 0) score += inName * 10;         // a match in the name always outranks one in the details
      else if (elsewhere > 0) score += elsewhere;
      else placeWords.push(word);                   // not about the item, so it has to be about where it is
    }

    const places = house.places(item.id)
      .map((place) => ({ locationId: place.location.id, address: place.location.address, ...place }))
      .sort((left, right) => byAddress(left.location, right.location));
    // Words about a place keep only the locations that match every one of them.
    const shown = placeWords.length === 0 ? places : places.filter((place) => matchesAll(placeWords, place.location));
    if (placeWords.length > 0) {
      if (shown.length === 0) return null;
      score += placeWords.length;
    }

    const total = places.reduce((sum, place) => sum + place.quantity, 0);
    const hit = { id: item.id, item, total, places: shown, lastAddress: total === 0 ? lastAddress(house, item.id) : null };
    return { hit, score };
  };

  const items = house.items
    .map(scored)
    .filter(Boolean)
    .sort((left, right) => right.score - left.score || byName.compare(left.hit.item.name, right.hit.item.name))
    .map((found) => found.hit);

  const locations = house.locations
    .filter((location) => matchesAll(typed, location))
    .sort(byAddress);

  return { items, locations };
}
