// The AI scan: what Backroom asks Claude, and how it reads the answer.
//
// With the owner's own Anthropic API key, a photo can be read for them: one item (its name,
// details, category and unit), a whole bin described in general, or a whole shelf (what is on
// it, how many of each, and where each thing is in the photo). A photo can also be matched to
// something the house already has ("is it this item?", take by photo).
//
// This is the iPhone's code written out again (BackroomCore's AIScan and Photos folders), so
// both ask Claude exactly the same thing and read the reply exactly the same way. Every word
// sent is the iPhone's, and so is every number: change either there first, then here.
// The request follows Anthropic's Messages API as the iPhone's code has it (API version
// 2026-10-21). It is plain fetch on purpose: the page runs only its own scripts.
//
// A scan only ever fills a form or a list for the person to check. Nothing here changes the
// house, touches the screen, or handles a picture: it works out the numbers for whoever does.
//
// The key is handed in for each call and goes in one header. It is never kept, never written
// down, and never put in any words for the person.

import { MAX_QUANTITY, WHOLE_BIN_UNIT, nameKey, readLabel } from './house.js';

// ---- names and numbers, all the iPhone's ----

export const ENDPOINT = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
/** Lets Opus hand a declined request to another model inside the same call. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Which Claude model reads the photo. */
export const MODELS = Object.freeze({ opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5' });
/** What each is called in Settings. */
export const MODEL_NAMES = Object.freeze({ 'claude-opus-5-5': 'Opus 5.5 (best)', 'claude-haiku-5-5': 'Haiku 5.5 (cheapest)' });
/** The two, in the order Settings offers them: [{ id, name }]. */
export const MODEL_CHOICES = Object.freeze(Object.values(MODELS).map((id) => Object.freeze({ id, name: MODEL_NAMES[id] })));
/** The one used until the owner picks. */
export const DEFAULT_MODEL = MODELS.opus;
/** Opus can hand a declined request to another model inside the same call. Haiku cannot. */
export const usesFallback = (model) => model === MODELS.opus;

/** The reply is a few short fields. This is a ceiling on a runaway reply, not a target. */
export const MAX_TOKENS = 4096;
/** A full shelf is a long list, each thing with where it is, and the limit covers the model's thinking too. */
export const SHELF_MAX_TOKENS = 16000;
/** How many items already in Backroom a scan of one thing is told about. */
export const MAX_KNOWN = 40;
/** How many things at the location the shelf scan is told about. */
export const MAX_SHELF_HERE = 50;
/** How many things in all the shelf scan is told about: what is here first, then the rest of the house. */
export const MAX_SHELF_KNOWN = 60;
/** The whole call gets this long (in thousandths of a second), then the typed form takes over. */
export const TIMEOUT_MS = 30_000;
/** A whole shelf is more to read than one thing, so it gets longer before the app gives up. */
export const SHELF_TIMEOUT_MS = 90_000;
/** When the service is busy, the one second try waits this long first. */
export const RETRY_DELAY_MS = 1500;

export const CATEGORIES = Object.freeze([
  'Kitchen', 'Food & pantry', 'Cleaning', 'Tools & hardware', 'Electronics & cables',
  'Seasonal & holiday', 'Clothing', 'Bedding & linens', 'Outdoor & garden', 'Sports & camping',
  'Automotive', 'Paper & office', 'Toys & games', 'Books & media', 'Health & beauty',
  'Baby & kids', 'Pet supplies', 'Decor & furniture', 'Keepsakes', 'Other',
]);
/** The fields of the add form a scan can fill, and can say it was unsure about. */
export const SCAN_FIELDS = Object.freeze(['name', 'unit', 'category', 'details', 'expiry']);

// ---- when a scan fails ----

const WORDS = {
  noKey: 'No Claude API key yet. Add one in Settings and photos get read for you.',
  offline: "No internet, so the photo couldn't be read.",
  timedOut: 'Reading the photo took too long.',
  badKey: "Claude didn't accept the API key. Check it in Settings.",
  noCredit: 'Your Claude account is out of credit or over its spending limit.',
  notAllowed: "This API key isn't allowed to do this. Check the key in the Claude Console.",
  modelUnavailable: "This key can't use the chosen model. Pick the other one in Settings.",
  tooBig: 'The photo was too big to send. Try again from a little further back.',
  busy: 'Claude is busy right now. Try again in a moment.',
  refusedRequest: 'Claude did not accept the request: ',
  declined: "Claude wouldn't read this photo.",
  cutOff: 'The answer got cut off.',
  couldNotTell: "Couldn't tell what this is from the photo.",
  unreadable: "The answer didn't make sense.",
};
/** Every way a scan can fail. Each ends the same way on screen: the typed form, with the photo kept. */
export const SCAN_FAILURES = Object.freeze(Object.keys(WORDS));

/**
 * A scan that failed. `message` is the reason in words a person can act on; `code` is which
 * of SCAN_FAILURES it was. For 'refusedRequest', `detail` is what the service itself said.
 * `forPerson` is true: the screens show the message of an error marked that way.
 */
export class ScanError extends Error {
  constructor(code, detail = '') {
    if (!Object.hasOwn(WORDS, code)) throw new TypeError(`Not a way a scan fails: ${code}`);
    super(code === 'refusedRequest' ? WORDS[code] + firstCharacters(String(detail), 110) : WORDS[code]);
    this.name = 'ScanError';
    this.code = code;
    this.forPerson = true;
    if (code === 'refusedRequest') this.detail = String(detail);
  }

  /** Only a busy service is worth asking again. */
  get isWorthRetrying() {
    return this.code === 'busy';
  }
}

// ---- small tools ----

/** Spaces and line ends taken off both ends, by the iPhone's own idea of a space. */
const EDGES = /^[\p{Z}\t-\r\u0085]+|[\p{Z}\t-\r\u0085]+$/gu;
const tidy = (text) => (typeof text === 'string' ? text : '').replace(EDGES, '');
/** One lowercase word, the way the form's own examples read: "jars", "rolls". */
const oneWord = (text) => tidy(text).toLowerCase().split(' ').filter(Boolean)[0] ?? 'each';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A list in which every entry is an object, or null. One stray entry and none of it is trusted. */
const objects = (value) => (Array.isArray(value) && value.every(isObject) ? value : null);
/** A whole number, as the iPhone takes one from a reply: 6 and 6.0 are, 6.5 and "6" are not. */
function whole(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  return typeof value === 'number' && Number.isInteger(value) && value >= -(2 ** 63) && value < 2 ** 63 ? value : null;
}

let characters;
/** The first `count` characters as a person counts them: a letter with its accent, or an emoji, is one. */
function firstCharacters(text, count) {
  if (text.length <= count) return text;
  characters ??= typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  if (!characters) return Array.from(text).slice(0, count).join('');
  let seen = 0;
  for (const { index } of characters.segment(text)) {
    if (seen === count) return text.slice(0, index);
    seen += 1;
  }
  return text;
}

const two = (number) => String(number).padStart(2, '0');

/**
 * A day as `2026-11-28`: the phone's own calendar day, or the day in `timeZone` when one is
 * named. A day already written that way is given back as it is.
 */
export function dayText(date = new Date(), timeZone) {
  if (typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date)) return date;
  // Only a real time is taken: other text is not guessed at, since a browser will make a date of almost anything.
  const when = date instanceof Date ? date : new Date(typeof date === 'number' ? date : NaN);
  if (Number.isNaN(when.getTime())) throw new TypeError('That is not a day.');
  if (!timeZone) return `${String(when.getFullYear()).padStart(4, '0')}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
  const parts = {};
  const format = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' });
  for (const part of format.formatToParts(when)) parts[part.type] = part.value;
  return `${parts.year.padStart(4, '0')}-${two(parts.month)}-${two(parts.day)}`;
}

// ---- the photo, as it is sent ----

/** Base64 text on its own: a canvas hands a picture over with "data:image/jpeg;base64," in front. */
const bare = (text) => text.replace(/^data:[^,]*,/, '');

/** The photo's bytes, whether it was handed over as bytes or as base64 text. Null when it is neither. */
function bytesOf(jpeg) {
  if (jpeg instanceof Uint8Array) return jpeg;
  if (jpeg instanceof ArrayBuffer) return new Uint8Array(jpeg);
  if (ArrayBuffer.isView(jpeg)) return new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  if (typeof jpeg !== 'string') return null;
  try {
    const binary = atob(bare(jpeg));
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    return bytes;
  } catch {
    return null;
  }
}

/** A photo as base64 text. Text is taken to be base64 already. */
export function base64(jpeg) {
  if (typeof jpeg === 'string') return bare(jpeg);
  const bytes = bytesOf(jpeg);
  if (!bytes) throw new TypeError('The photo has to be its bytes, or its base64 text.');
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * The width and height in pixels a JPEG says it has, as stored. Null when it is not a JPEG
 * that says. The shelf scan's answer is in pixels of the photo that was sent, so the request
 * tells Claude this size and the reply is read against it.
 */
export function jpegSize(jpeg) {
  const bytes = bytesOf(jpeg);
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xFF) return null;
    const marker = bytes[at + 1];
    if (marker === 0xFF) { at += 1; continue; }
    // Marks with nothing after them.
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { at += 2; continue; }
    // The picture itself begins, or the file ends, before any size was given.
    if (marker === 0xD9 || marker === 0xDA) return null;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return null;
    const saysSize = marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
    if (saysSize) {
      if (at + 9 > bytes.length) return null;
      const height = (bytes[at + 5] << 8) | bytes[at + 6];
      const width = (bytes[at + 7] << 8) | bytes[at + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    at += 2 + length;
  }
  return null;
}

// ---- what is sent ----

const ITEM_INSTRUCTIONS = `\
You help a household keep track of what is stored where. Someone is standing at a shelf with a phone, \
about to put something away. It can be anything kept in a house: food, tools, clothes, shoes, bedding, \
toys, cables, decorations, paperwork. They took one photo of it, and your reply fills in a form that \
they will read and correct before anything is saved. An honest reading helps them more than a confident guess: \
when you could not see or work out a field, give your best reading and list that field under "unsure", \
so the form can point them at it.

The fields:
- name: what a person in the house would call it, short and specific, like "Mason jars, quart" or \
"AA batteries". Leave the brand out unless the brand is how people name the thing. For clothes, shoes \
and bedding, say the kind of thing and its main colour, like "Hoodie, navy" or "Rain boots, yellow".
- unit: one lowercase word for what a person counts when taking it off the shelf. A case of 12 jars \
is counted in "jars", a pack of batteries in "batteries", shoes, socks and gloves in "pairs", a single \
thing in "each". Do not give a count: the person counts what they put away themselves.
- category: the closest one from the list, or "Other" when none fits.
- details: brand, size, colour, model and other useful text you can read on the thing or its \
packaging, in one or two short lines. For clothes and shoes: the size on the tag, who it is for \
(men's, women's, kids'), the brand and the material. For tools and electronics: the brand and model. \
Empty when there is nothing to add.
- expires_on and expiry_source: for food, drink, medicine, batteries and anything else that goes off.
  - When a best-before, use-by or expiry date is printed and readable, give it as YYYY-MM-DD and set \
expiry_source to "printed". When only a month and year are printed, use the last day of that month.
  - When it goes off but no date is readable, estimate a date from what the thing is and today's \
date, assuming it is unopened and was bought recently. Set expiry_source to "estimated" and say in \
the note how long this kind of thing usually keeps.
  - When it does not go off, leave expires_on empty and set expiry_source to "none".
- unsure: the fields you were not confident about. Empty when you are confident in all of them.
- note: one short plain sentence for the person saying what to check and why. Empty when there is \
nothing to check.
- same_as: the message lists what is already stored in this house. When the photo shows the same \
product as one of them, give its number; otherwise 0. The same kind of thing in a different size or \
flavour is a different product.

If the photo shows several different things, describe the main one at the front and say so in the \
note. If you cannot tell what it is at all, leave name empty.`;

/** For a whole bin, cabinet or drawer: one entry that says what it holds in general. */
const BIN_INSTRUCTIONS = `\
You help a household keep track of what is stored where. Someone is standing at an open bin, cabinet, \
drawer or shelf with a phone. They do not want to list and count every single thing in it. They took one \
photo of the whole bin, and want one entry that says what it holds in general, so that searching later \
finds the right bin. Your reply fills in a form that they will read and correct before anything is saved. \
An honest reading helps them more than a confident guess: when you could not see or work out a field, \
give your best reading and list that field under "unsure", so the form can point them at it.

The fields:
- name: what a person in the house would call what is in there, in general: short, plural, and the way \
they would say it out loud, like "Mugs", "Hockey gear", "Christmas lights", "Phone chargers and cables" \
or "Winter hats and gloves". When it is a real mix with no one theme, name the two or three main kinds, \
like "Tape, glue and scissors".
- details: what you can see in it, as one short line a person could search: the kinds of things, with \
rough numbers where that is easy to see, like "About 14 mugs, mostly white, 2 travel mugs" or \
"Helmet, 2 sticks, skates, gloves, shin pads, about 10 pucks". Name things by the words someone would \
type when looking for them. Say "about" for any number you did not count exactly. Things can be hidden \
under other things: describe only what the photo shows.
- category: the closest one from the list, or "Other" when none fits.
- unit: always "set". The bin is described, not counted.
- expires_on: always empty, and expiry_source always "none".
- unsure: the fields you were not confident about. Empty when you are confident in all of them.
- note: one short plain sentence for the person saying what to check and why, such as things that \
looked hidden or hard to make out. Empty when there is nothing to check.
- same_as: always 0.

If you cannot tell what is in it at all, leave name empty.`;

const SHELF_INSTRUCTIONS = `\
You help a household keep track of what is stored where. Someone is standing at one storage location \
in their house (a shelf, a bin, a drawer or a cabinet) with a phone. They took one photo of everything \
on it, and they want the app's list for this location brought up to date: what is there now, and how \
many of each. The message lists what the app currently says is at this location, with its counts, and \
then other things that are kept elsewhere in the house. Your reply becomes a list of changes that they \
will read and correct before anything is saved. An honest reading helps them more than a confident guess.

Give one entry in "things" for each different kind of thing you can see at the location:
- same_as: when it is one of the numbered things in the message, that number; otherwise 0. The same \
kind of thing in a different size or flavour is a different thing.
- name: what a person in the house would call it, short and specific, like "Hot dog buns" or \
"AA batteries". Leave the brand out unless the brand is how people name the thing. For a numbered \
thing, give its name as listed.
- unit: one lowercase word for what a person counts when taking it off the shelf, like "buns", "cans", \
"rolls" or "pairs", or "each" for single things. For a numbered thing, use the unit shown in brackets.
- count: how many of it you can see, counted in that unit. A numbered thing is always counted in the \
unit shown in brackets, even when that unit is a pack, a box or "each": if the app counts it in packs, \
count packs. For a thing that is not numbered, count the things themselves, not their packaging: a \
see-through or opened pack of 8 buns with 6 left in it is 6, and a sealed pack counts as the number \
printed on it when you can read one.
- count_is: "exact" when you could see and count every one. "rough" when you could not: a pile, a \
closed box with no number on it, things stacked behind each other, or anything partly out of the photo.
- category: the closest one from the list, or "Other" when none fits.
- details: brand, size, colour and other useful text you can read, in one short line. Empty when \
there is nothing to add.
- where: where it is in the photo, so the app can cut out a picture of it to show beside its name. \
Give a box drawn closely around one of it: the one whole pack, can, bottle or thing that is easiest \
to see, not the whole row or pile. Only when they cannot be told apart, draw it around the group. \
The four numbers are in pixels of the photo, whose size is given in the message: x1 is the box's \
left edge and x2 its right edge, counted across from the photo's left edge; y1 is its top edge and \
y2 its bottom edge, counted down from its top edge. When you cannot place it, give all four 0, and \
the thing simply gets no picture.

Leave out anything you cannot see. A numbered thing that is not in the photo is simply not in your \
reply, which tells the person it was not seen. Do not guess at what you cannot see, and do not list \
the shelf, the bin or the room itself.

could_see says how much of the location the photo shows:
- "all": everything at the location is in view, and you could look at each thing. An empty location \
seen clearly is "all" with no things.
- "partly": some of it is hidden. Closed boxes or bins, things behind or under other things, part of \
the shelf out of the photo, or a photo too dark or blurred in places. There may be things you did not list.
- "none": you cannot make out a storage location, or what is on it. Leave "things" empty.

note: one short plain sentence for the person saying what to check and why, such as what was hidden or \
which count was hard. Empty when there is nothing to check.`;

/** A closed object in which every property must be given: all the API's reply shapes allow. */
const closed = (properties) => ({
  type: 'object', properties, required: Object.keys(properties).sort(), additionalProperties: false,
});

/** The shape of a reply about one item or one whole bin. The API holds the model to it. */
const ITEM_SCHEMA = closed({
  name: { type: 'string' },
  unit: { type: 'string' },
  category: { type: 'string', enum: CATEGORIES },
  details: { type: 'string' },
  expires_on: { type: 'string', description: 'YYYY-MM-DD, or empty when there is no date' },
  expiry_source: { type: 'string', enum: ['printed', 'estimated', 'none'] },
  unsure: { type: 'array', items: { type: 'string', enum: SCAN_FIELDS } },
  note: { type: 'string' },
  same_as: { type: 'integer', description: 'Number of the matching item in the list, or 0' },
});

/**
 * The shape of a reply about a shelf: a list of things (each with where it is in the photo),
 * how much could be seen, and a note. The request is written with its keys in ABC order and
 * the reply follows it, so the names are chosen for their order: "where" comes after
 * everything else about a thing, and the edges read left, right, top, bottom.
 */
const SHELF_SCHEMA = closed({
  things: {
    type: 'array',
    items: closed({
      same_as: { type: 'integer', description: 'Number of the matching thing in the message, or 0' },
      name: { type: 'string' },
      unit: { type: 'string' },
      count: { type: 'integer', description: 'How many can be seen, at least 1' },
      count_is: { type: 'string', enum: ['exact', 'rough'] },
      category: { type: 'string', enum: CATEGORIES },
      details: { type: 'string' },
      where: {
        description: 'A box around one of it, in pixels of the photo; all 0 when it cannot be placed',
        ...closed({
          x1: { type: 'integer', description: "Left edge, in pixels from the photo's left" },
          x2: { type: 'integer', description: "Right edge, in pixels from the photo's left" },
          y1: { type: 'integer', description: "Top edge, in pixels from the photo's top" },
          y2: { type: 'integer', description: "Bottom edge, in pixels from the photo's top" },
        }),
      },
    }),
  },
  could_see: { type: 'string', enum: ['all', 'partly', 'none'] },
  note: { type: 'string' },
});

/** The same thing with every object's keys in ABC order, which is how the iPhone writes its request. */
function inKeyOrder(value) {
  if (Array.isArray(value)) return value.map(inKeyOrder);
  if (!isObject(value)) return value;
  const ordered = {};
  for (const key of Object.keys(value).sort()) ordered[key] = inKeyOrder(value[key]);
  return ordered;
}

/** A photo as the API takes it. */
const imageBlock = (jpeg) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64(jpeg) } });

/** The body every scan sends: one user message, low effort, and a reply held to `schema`. */
function encoded({ model, system, schema, content, maxTokens = MAX_TOKENS }) {
  if (!Object.values(MODELS).includes(model)) throw new TypeError(`Not one of the models Backroom uses: ${model}`);
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content }],
    // Thinking is always on for these models; effort is the only control, and this is a quick reading job.
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
  };
  if (usesFallback(model)) body.fallbacks = 'default';
  return inKeyOrder(body);
}

/** One numbered line of a list: "3. Mason jars, quart (jars): 6 - Ball, wide mouth". */
function listLine(number, item, count = null) {
  const details = firstCharacters(String(item.details ?? '').replaceAll('\n', ' '), 80);
  return `${number}. ${item.name} (${item.unit})${count === null ? '' : `: ${count}`}${details ? ` - ${details}` : ''}`;
}

function itemMessage({ hasPhoto, today, known, kind }) {
  const lines = [`Today is ${dayText(today)}.`];
  // A whole bin is its own entry whatever else the house holds, so no list goes with it.
  if (kind !== 'item') return lines.join('\n');
  if (!hasPhoto) lines.push('This is a connection test with no photo. Fill the form for one unopened can of baked beans.');
  lines.push('');
  if (known.length === 0) {
    lines.push('Nothing is in Backroom yet.');
  } else {
    lines.push('Already in Backroom:');
    known.slice(0, MAX_KNOWN).forEach((item, index) => lines.push(listLine(index + 1, item)));
  }
  return lines.join('\n');
}

function scanBody({ model, jpeg = null, today = new Date(), known = [], kind = 'item' }) {
  const hasPhoto = jpeg !== null && jpeg !== undefined;
  const content = hasPhoto ? [imageBlock(jpeg)] : [];
  content.push({ type: 'text', text: itemMessage({ hasPhoto, today, known, kind }) });
  return encoded({ model, system: kind === 'wholeBin' ? BIN_INSTRUCTIONS : ITEM_INSTRUCTIONS, schema: ITEM_SCHEMA, content });
}

const needsPhoto = (jpeg) => {
  if (jpeg === null || jpeg === undefined) throw new TypeError('A scan needs its photo.');
  return jpeg;
};

/**
 * The request for a scan of one item: the photo, today's date, and what is already in
 * Backroom so the reply can say "this is more of that" (`knownItems` in looking.js).
 *
 * Each request here is the body to send, exactly as the iPhone writes it: `JSON.stringify`
 * of it is the iPhone's request, letter for letter.
 *
 * @param model one of MODELS
 * @param jpeg the shrunk photo: its bytes (Uint8Array or ArrayBuffer) or its base64 text
 * @param today a Date, or a day written "2026-11-28"; the phone's own day when left out
 * @param known items as { id, name, unit, details }; the first MAX_KNOWN are listed
 */
export function itemRequest({ model, jpeg, today, known = [] }) {
  return scanBody({ model, jpeg: needsPhoto(jpeg), today, known, kind: 'item' });
}

/** The request for a whole bin, cabinet or drawer described in general. Nothing else in the house goes with it. */
export function wholeBinRequest({ model, jpeg, today }) {
  return scanBody({ model, jpeg: needsPhoto(jpeg), today, kind: 'wholeBin' });
}

/**
 * The request that matches a photo to something the house already has. It is the scan of one
 * item and nothing else: take by photo hands it what there is to take as what is known
 * (`takeCandidates` in looking.js), and the answer is settled there too (`itemsSeen`).
 */
export const matchRequest = itemRequest;

/** The "Test key" request: no photo, but the same reply shape, so it also proves the request is accepted. */
export function keyTestRequest({ model, today }) {
  return scanBody({ model, today, kind: 'item' });
}

/**
 * What is actually put in a shelf scan's message: everything here up to the limit, then as
 * much of the rest of the house as still fits. The reply's numbers count along these two
 * lists in order, so the reply is read against exactly this.
 */
export function shelfListed(here = [], elsewhere = []) {
  const listedHere = here.slice(0, MAX_SHELF_HERE);
  return { here: listedHere, elsewhere: elsewhere.slice(0, Math.max(0, MAX_SHELF_KNOWN - listedHere.length)) };
}

function shelfMessage({ today, photo, here, elsewhere }) {
  const lines = [`Today is ${dayText(today)}.`];
  // Where each thing is comes back in pixels of this photo.
  if (photo) lines.push(`The photo is ${photo.width} pixels wide and ${photo.height} pixels tall.`);
  lines.push('');
  if (here.length === 0) {
    lines.push('The app says there is nothing at this location yet.');
  } else {
    lines.push('The app says this location holds:');
    here.forEach((known, index) => lines.push(listLine(index + 1, known.item, known.count)));
  }
  if (elsewhere.length > 0) {
    lines.push('');
    lines.push('Kept elsewhere in the house:');
    elsewhere.forEach((item, index) => lines.push(listLine(here.length + index + 1, item)));
  }
  return lines.join('\n');
}

/**
 * The request for a shelf scan: one photo of a whole location, asking what is on it and how
 * many of each. `shelfKnown` in looking.js gives the two lists to hand it.
 *
 * @param here what the app says is at the location, as { item: { id, name, unit, details }, count }
 * @param elsewhere other items in the app, so a thing seen here can be said to be one of them
 */
export function shelfRequest({ model, jpeg, today = new Date(), here = [], elsewhere = [] }) {
  const listed = shelfListed(here, elsewhere);
  const text = shelfMessage({ today, photo: jpegSize(needsPhoto(jpeg)), ...listed });
  return encoded({
    model, system: SHELF_INSTRUCTIONS, schema: SHELF_SCHEMA,
    content: [imageBlock(jpeg), { type: 'text', text }], maxTokens: SHELF_MAX_TOKENS,
  });
}

// ---- reading what comes back ----

/** The reply as an object, whether it was handed over as text or already read. Null when it is not one. */
function parsed(body) {
  if (typeof body !== 'string') return isObject(body) ? body : null;
  try {
    const value = JSON.parse(body);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

const accepted = (status) => status >= 200 && status < 300;

function failure(status, error) {
  const details = isObject(error?.details) ? error.details : null;
  if (status === 401) return new ScanError('badKey');
  if (status === 402) return new ScanError('noCredit');
  if (status === 403) return new ScanError('notAllowed');
  if (status === 404) return new ScanError('modelUnavailable');
  if (status === 413) return new ScanError('tooBig');
  // A monthly spending cap looks like a rate limit, but waiting does not clear it.
  if (status === 429) return new ScanError(details?.error_code === 'enforced_spend_limit_reached' ? 'noCredit' : 'busy');
  if (status === 408 || status === 409 || (status >= 500 && status <= 599)) return new ScanError('busy');
  return new ScanError('refusedRequest', typeof error?.message === 'string' ? error.message : `error ${status}`);
}

/** The failure a reply that was not accepted stands for. */
const refusal = (status, object) => failure(status, isObject(object?.error) ? object.error : null);

function usageIn(object) {
  const usage = isObject(object.usage) ? object.usage : {};
  let input = whole(usage.input_tokens) ?? 0;
  let output = whole(usage.output_tokens) ?? 0;
  // With a fallback, the top-level figures cover only the attempt that answered; the list has them all.
  const attempts = (objects(usage.iterations) ?? []).filter((each) => whole(each.input_tokens) !== null);
  if (attempts.length > 0) {
    input = attempts.reduce((sum, each) => sum + (whole(each.input_tokens) ?? 0), 0);
    output = attempts.reduce((sum, each) => sum + (whole(each.output_tokens) ?? 0), 0);
  }
  return { model: typeof object.model === 'string' ? object.model : '', inputTokens: input, outputTokens: output };
}

/**
 * What every reply goes through before its answer is read: the status, the stop reason, and
 * finding the one block of text that holds the answer. Gives that answer's fields.
 */
function answer(status, body) {
  const object = parsed(body);
  if (!accepted(status)) throw refusal(status, object);
  if (!object) throw new ScanError('unreadable');

  // The stop reason comes first: a declined or cut-off reply can still carry part of an answer.
  if (object.stop_reason === 'refusal') throw new ScanError('declined');
  if (object.stop_reason === 'max_tokens') throw new ScanError('cutOff');

  // The reply can open with thinking or fallback blocks, so the answer is found by type, not position.
  const text = (objects(object.content) ?? []).find((block) => block.type === 'text')?.text;
  const fields = typeof text === 'string' ? parsed(text) : null;
  if (!fields) throw new ScanError('unreadable');
  return { fields, usage: usageIn(object) };
}

/** A real calendar day written YYYY-MM-DD, given back written that way, or null. */
function day(text) {
  const parts = (typeof text === 'string' ? text : '').split('-');
  if (parts.length !== 3) return null;
  const [year, month, date] = parts.map((part) => (/^[+-]?[0-9]+$/.test(part) ? Number(part) : NaN));
  if (!(year >= 2000 && year <= 2200) || !Number.isInteger(month) || !Number.isInteger(date)) return null;
  // 2027-13-40 rolls over into a later date; only a day that reads back the same is real.
  const real = new Date(Date.UTC(year, month - 1, date));
  if (real.getUTCFullYear() !== year || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== date) return null;
  return `${year}-${two(month)}-${two(date)}`;
}

function draftFrom(name, fields, known) {
  const cleanName = tidy(name);
  if (!cleanName) throw new ScanError('couldNotTell');

  const said = Array.isArray(fields.unsure) && fields.unsure.every((each) => typeof each === 'string') ? fields.unsure : [];
  const unsure = new Set(said.filter((each) => SCAN_FIELDS.includes(each)));

  let category = tidy(fields.category);
  if (!CATEGORIES.includes(category)) {
    category = 'Other';
    unsure.add('category');
  }

  let expiresOn = null;
  let expiryIsEstimate = false;
  if (fields.expiry_source === 'printed') {
    expiresOn = day(fields.expires_on);
    if (expiresOn === null) unsure.add('expiry');
  } else if (fields.expiry_source === 'estimated') {
    expiresOn = day(fields.expires_on);
    expiryIsEstimate = expiresOn !== null;
    // A guessed date is always one to check, whatever the model thought of its own guess.
    unsure.add('expiry');
  }

  const number = whole(fields.same_as);
  const sameAs = number !== null && number >= 1 && number <= known.length && number <= MAX_KNOWN ? known[number - 1].id : null;

  return {
    name: cleanName, unit: oneWord(fields.unit), category, details: tidy(fields.details),
    expiresOn, expiryIsEstimate, unsure: SCAN_FIELDS.filter((each) => unsure.has(each)),
    note: tidy(fields.note), sameAs,
  };
}

/**
 * Reads the reply to a scan of one item or one whole bin: a draft, or a ScanError saying why
 * there is none. The API holds the model to the draft's shape, but every field is still
 * checked against the app's own rules.
 *
 * @param status the HTTP status
 * @param body the reply, as its text or already read from it
 * @param known the same list the request was given
 * @param kind 'item' or 'wholeBin'
 * @returns {{ draft: { name, unit, category, details, expiresOn, expiryIsEstimate, unsure, note, sameAs }, usage }}
 *   `expiresOn` is a day "2027-03-31" or null. `unsure` lists the fields to check, from
 *   SCAN_FIELDS. `sameAs` is the id of the known item the photo looks like more of, or null.
 *   There is no count: how many went on the shelf is always entered by the person.
 */
export function readItem({ status = 200, body, known = [], kind = 'item' }) {
  const { fields, usage } = answer(status, body);
  if (typeof fields.name !== 'string') throw new ScanError('unreadable');

  const draft = draftFrom(fields.name, fields, known);
  if (kind === 'wholeBin') {
    // Whatever came back, a whole bin is one set: described, not counted, dated or matched.
    draft.unit = WHOLE_BIN_UNIT;
    draft.expiresOn = null;
    draft.expiryIsEstimate = false;
    draft.sameAs = null;
    draft.unsure = draft.unsure.filter((each) => each !== 'unit' && each !== 'expiry');
  }
  return { draft, usage };
}

/**
 * The checks of `readItem` without reading a draft: for the key test, where being accepted
 * is the whole point and what the model made of a made-up item is not. Gives what it used.
 */
export function checkReply({ status = 200, body }) {
  const object = parsed(body);
  if (!accepted(status)) throw refusal(status, object);
  if (!object || !Array.isArray(object.content)) throw new ScanError('unreadable');
  if (object.stop_reason === 'refusal') throw new ScanError('declined');
  if (object.stop_reason === 'max_tokens') throw new ScanError('cutOff');
  return usageIn(object);
}

// ---- reading a shelf ----

/** A box narrower or shorter than one part in this many of the photo is a sliver, not a picture. */
const SMALLEST_PART = 50;

/**
 * Where one thing is in a photo, from the pixels a scan gives: a box with each edge as a
 * fraction of the upright photo's width (left, right) or height (top, bottom), measured from
 * the top left corner. Null when the numbers do not make a box worth cutting out: outside the
 * photo, inside out, or a sliver. A box that cannot be trusted is no box, and the thing
 * simply gets no picture.
 *
 * @param where { x1, y1, x2, y2 }: left, top, right and bottom edges in pixels, as in a reply
 * @param size { width, height } of the photo those pixels are of
 */
export function photoBox(where, size) {
  const left = whole(where?.x1);
  const top = whole(where?.y1);
  const right = whole(where?.x2);
  const bottom = whole(where?.y2);
  const width = whole(size?.width);
  const height = whole(size?.height);
  if ([left, top, right, bottom, width, height].includes(null)) return null;
  const within = (value, full) => value >= 0 && value <= full;
  if (!(width > 0 && height > 0) || !within(left, width) || !within(right, width) || !within(top, height) || !within(bottom, height)) return null;
  // In whole numbers, so a box exactly at the limit is not lost to rounding.
  if ((right - left) * SMALLEST_PART < width || (bottom - top) * SMALLEST_PART < height) return null;
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
}

const sameBox = (one, other) => one.left === other.left && one.top === other.top && one.right === other.right && one.bottom === other.bottom;
/** True when a box covers nearly the whole photo: the photo of the shelf, not of one thing on it. */
const isNearlyWholePhoto = (box) => box.right - box.left >= 0.9 && box.bottom - box.top >= 0.9;

/** The four numbers a thing's "where" holds, or null when they are not all there as numbers. */
function edgesFrom(where) {
  if (!isObject(where)) return null;
  const edges = { x1: whole(where.x1), y1: whole(where.y1), x2: whole(where.x2), y2: whole(where.y2) };
  return Object.values(edges).includes(null) ? null : edges;
}

/** A hair past an edge is still that edge: this much of the photo's size is let through. */
const slack = (full) => Math.max(2, Math.trunc(full / 50));

/** True when a number is well outside the photo, which no honest box in its pixels can be. */
function isOffScale(edges, photo) {
  if (!edges) return false;
  const outside = (value, full) => value < -slack(full) || value > full + slack(full);
  return outside(edges.x1, photo.width) || outside(edges.x2, photo.width) || outside(edges.y1, photo.height) || outside(edges.y2, photo.height);
}

/** Where the thing is in the photo, or null when the reply gives no box that can be trusted. */
function placed(edges, photo) {
  if (!edges || isOffScale(edges, photo)) return null;
  const inside = (value, full) => Math.min(Math.max(value, 0), full);
  return photoBox({
    x1: inside(edges.x1, photo.width), y1: inside(edges.y1, photo.height),
    x2: inside(edges.x2, photo.width), y2: inside(edges.y2, photo.height),
  }, photo);
}

/** One thing from the reply, or null when it does not say something was seen. */
function sightingFrom(thing, listed, photo) {
  const count = whole(thing.count);
  if (count === null || count < 1) return null;
  const capped = Math.min(count, MAX_QUANTITY);
  // A count that had to be cut down is not an exact count.
  const isRough = thing.count_is !== 'exact' || capped !== count;

  let category = tidy(thing.category);
  if (!CATEGORIES.includes(category)) category = 'Other';
  const details = tidy(thing.details);
  const box = photo ? placed(edgesFrom(thing.where), photo) : null;

  const name = tidy(thing.name);
  // A match takes the app's own name and unit: it is that item.
  const number = whole(thing.same_as);
  if (number !== null && number >= 1 && number <= listed.length) {
    let known = listed[number - 1];
    // A number that is off by one would move this count to the neighbouring thing. When the
    // name given is exactly another listed thing's name, the name is the better witness.
    const key = nameKey(name);
    if (key && nameKey(known.name) !== key) known = listed.find((each) => nameKey(each.name) === key) ?? known;
    return { match: known.id, name: known.name, unit: known.unit, category, details, count: capped, isRough, box };
  }

  if (!name) return null;
  // "set" is how the app marks a whole-bin entry, which is never counted. A counted thing must not wear it.
  const unit = oneWord(thing.unit);
  return { match: null, name, unit: unit === WHOLE_BIN_UNIT ? 'sets' : unit, category, details, count: capped, isRough, box };
}

const isSameThing = (one, other) =>
  (one.match !== null || other.match !== null ? one.match === other.match : nameKey(one.name) === nameKey(other.name));

/**
 * Reads the reply to a shelf scan: the things seen and how many of each. Nothing the model
 * says is trusted: a count has to be a real count, a match has to be one of the things it
 * was told about, and a photo it could not read is a failure, never an empty shelf.
 *
 * @param here what the request was given as being at the location
 * @param elsewhere what the request was given as kept elsewhere
 * @param photo { width, height } of the photo that was sent (see `jpegSize`). Where each
 *   thing is comes back in its pixels; without the size no thing gets a box.
 * @returns {{ scan: { sightings, note, somethingHidden, mayHaveMissedThings }, usage }} Each
 *   sighting is { match, name, unit, category, details, count, isRough, box }: `match` is the
 *   id of the listed item it is, or null; `count` is at least 1; `box` is where the clearest
 *   one of it is (see `photoBox`), or null. `somethingHidden` is true unless the scan clearly
 *   saw it all, and `mayHaveMissedThings` when that or a rough count says not all was seen.
 */
export function readShelf({ status = 200, body, here = [], elsewhere = [], photo = null }) {
  const { fields, usage } = answer(status, body);
  const things = objects(fields.things);
  if (!things) throw new ScanError('unreadable');

  // A photo that could not be read must never pass for an empty shelf: that would offer to
  // take everything off the record.
  if (fields.could_see === 'none') throw new ScanError('couldNotTell');

  // One number well outside the photo means the reply is on some other scale. Then the
  // boxes that happen to fit are wrong too, with nothing to show it, so none is used.
  const frame = photo && !things.some((thing) => isOffScale(edgesFrom(thing.where), photo)) ? photo : null;

  // The numbers in the reply count along what is here, then along what is elsewhere: the
  // same cut of both lists that the request made.
  const cut = shelfListed(here, elsewhere);
  const listed = [...cut.here.map((known) => known.item), ...cut.elsewhere];
  const sightings = [];
  for (const thing of things) {
    const seen = sightingFrom(thing, listed, frame);
    if (!seen) continue;
    // The same thing twice (two piles of it) is one sighting, with the counts added.
    const already = sightings.find((other) => isSameThing(other, seen));
    if (already) {
      const total = already.count + seen.count;
      already.isRough = already.isRough || seen.isRough || total > MAX_QUANTITY;
      already.count = Math.min(total, MAX_QUANTITY);
      // Its picture comes from the first place it could be seen.
      already.box = already.box ?? seen.box;
    } else {
      sightings.push(seen);
    }
  }

  // A box is one thing's picture. The same box for two things is a picture of neither, and
  // the whole photo is the shelf, not a thing on it (unless that thing is all there is).
  const boxes = sightings.map((each) => each.box).filter(Boolean);
  for (const each of sightings) {
    if (!each.box) continue;
    const isShared = boxes.filter((box) => sameBox(box, each.box)).length > 1;
    if (isShared || (sightings.length > 1 && isNearlyWholePhoto(each.box))) each.box = null;
  }

  // Only a clear "all" counts as having seen everything.
  const scan = { sightings, note: tidy(fields.note), somethingHidden: fields.could_see !== 'all' };
  scan.mayHaveMissedThings = mayHaveMissedThings(scan);
  return { scan, usage };
}

/**
 * True when a thing that was not seen may well still be there: the scan said part of the
 * location was hidden, or any of its counts is rough. A rough count means things were piled,
 * stacked or partly out of view, so not everything was seen, whatever else the reply says.
 * The list then keeps what was not seen unless the person says it is gone.
 *
 * A scan read here already carries the answer; this works it out for one made some other way.
 */
export function mayHaveMissedThings(scan) {
  return Boolean(scan.somethingHidden) || (scan.sightings ?? []).some((each) => each.isRough);
}

// ---- sending ----

const isBusy = (status) => [408, 409, 429].includes(status) || (status >= 500 && status <= 599);

/** The key as pasted, with the spaces round it taken off, or the failure that says there is none. */
function usableKey(key) {
  const usable = tidy(key);
  if (!usable) throw new ScanError('noKey');
  // A key is plain letters, digits and marks. Anything else cannot go in a header, and is not a key.
  if (!/^[\x20-\x7E]+$/.test(usable)) throw new ScanError('badKey');
  return usable;
}

/** What to throw when the person stops a scan: the reason their signal gave, or a plain AbortError. */
const stoppedBy = (signal) => (signal.reason instanceof Error ? signal.reason : new DOMException('This was stopped.', 'AbortError'));

/** What went wrong on the way, in the scan's own terms. What was thrown is not passed on. */
function onTheWay(error) {
  if (error instanceof ScanError || error?.name === 'AbortError') return error;
  if (error?.name === 'TimeoutError') return new ScanError('timedOut');
  // A page is told only that the call did not get through, not why.
  if (error instanceof TypeError) return new ScanError('offline');
  return new ScanError('unreadable');
}

const pause = (length, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, length);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(stoppedBy(signal));
  }, { once: true });
});

/**
 * Sends one request to Claude and gives back what it said: { status, body }, the body as the
 * text that arrived, ready for `readItem`, `readShelf` or `checkReply`.
 *
 * A busy service is asked once more after a short wait, and the whole of it is given up at
 * the time limit. Anything that goes wrong is thrown as a ScanError whose message is for the
 * person. The one exception: when `signal` stops it, what is thrown is that signal's own
 * reason (an AbortError), since the person stopping a scan is not the scan failing.
 *
 * @param key the owner's API key, used for this call and not kept
 * @param body a request from one of the makers above
 * @param fetch what makes the call; a test hands in its own
 * @param signal stops the call, when the person gives up on it
 * @param timeoutMs how long the whole of it may take. A shelf scan gets SHELF_TIMEOUT_MS.
 */
export async function send({
  key, body, fetch = globalThis.fetch, signal, timeoutMs = TIMEOUT_MS, retryDelayMs = RETRY_DELAY_MS,
} = {}) {
  const usable = usableKey(key);
  if (signal?.aborted) throw stoppedBy(signal);

  const headers = {
    'content-type': 'application/json',
    'x-api-key': usable,
    'anthropic-version': API_VERSION,
    // A call made straight from a page has to say that it means to be.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (usesFallback(body?.model)) headers['anthropic-beta'] = FALLBACK_BETA;
  const text = JSON.stringify(body);

  // Nothing is cached or kept, and nothing rides along: no cookies, no word of which page asked.
  const under = new AbortController();
  const attempt = async () => {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST', headers, body: text, signal: under.signal,
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      });
      return { status: response.status, body: await response.text() };
    } catch (error) {
      throw onTheWay(error);
    }
  };

  let timer;
  let whenStopped;
  const tooLong = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new ScanError('timedOut')), timeoutMs);
  });
  const stopped = new Promise((resolve, reject) => {
    whenStopped = () => reject(stoppedBy(signal));
    signal?.addEventListener('abort', whenStopped, { once: true });
  });
  // One request, tried once more if the service is busy, all inside the limit.
  const work = (async () => {
    const first = await attempt();
    if (!isBusy(first.status)) return first;
    await pause(retryDelayMs, under.signal);
    return attempt();
  })();

  let reply;
  try {
    reply = await Promise.race([work, tooLong, stopped]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', whenStopped);
    // Whatever is still under way is dropped.
    under.abort();
  }

  if (!accepted(reply.status)) {
    const error = refusal(reply.status, parsed(reply.body));
    // The service's own complaint is passed on. Should it ever say the key back, the key is taken out.
    if (error.code === 'refusedRequest' && error.detail.includes(usable)) {
      throw new ScanError('refusedRequest', error.detail.split(usable).join('(the key)'));
    }
    throw error;
  }
  return reply;
}

// ---- the scans, start to finish ----

/**
 * Scans one item, or one whole bin: sends the photo and gives back { draft, usage }
 * (see `readItem`). Take by photo is this too, told what there is to take as what is known.
 *
 * @param jpeg the shrunk photo: its bytes, or its base64 text
 * @param kind 'item', or 'wholeBin' for a bin described in general
 * @param known items already in Backroom, as { id, name, unit, details }. Not sent for a whole bin.
 * @param sending anything else is for `send`: fetch, signal, timeoutMs, retryDelayMs
 */
export async function scanItem({ key, model, jpeg, known = [], kind = 'item', today, ...sending }) {
  const listed = known.slice(0, MAX_KNOWN);
  const body = kind === 'wholeBin' ? wholeBinRequest({ model, jpeg, today }) : itemRequest({ model, jpeg, today, known: listed });
  const reply = await send({ key, body, ...sending });
  return readItem({ ...reply, known: listed, kind });
}

/**
 * Scans a whole location: "what is on this shelf, and how many of each?" Gives back
 * { scan, usage } (see `readShelf`). Hand it the `here` and `elsewhere` that `shelfKnown`
 * in looking.js gives; its `shelfLines` then makes the list from the scan.
 */
export async function scanShelf({ key, model, jpeg, here = [], elsewhere = [], today, timeoutMs = SHELF_TIMEOUT_MS, ...sending }) {
  // The reply's numbers count along what was listed, so it is read against the very same cut.
  const listed = shelfListed(here, elsewhere);
  const reply = await send({ key, body: shelfRequest({ model, jpeg, today, ...listed }), timeoutMs, ...sending });
  // Where each thing is comes back in pixels of the photo that was sent.
  return readShelf({ ...reply, ...listed, photo: jpegSize(jpeg) });
}

/** Proves the key and the request are accepted, without a photo. Costs a fraction of a scan. Gives what it used. */
export async function testKey({ key, model, today, ...sending }) {
  return checkReply(await send({ key, body: keyTestRequest({ model, today }), ...sending }));
}

// ---- what a scan cost ----

/** List prices in dollars per million tokens, in and out, as the iPhone has them (checked 3 Nov 2026). */
const PRICES = {
  [MODELS.opus]: [4, 20],
  [MODELS.haiku]: [0.10, 0.50],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
};

/** What a scan cost, from the { model, inputTokens, outputTokens } a reply gives. An estimate; the bill is on the Claude Console. */
export function dollars(usage) {
  // An unknown model is priced like Opus 5.5 rather than as free.
  const [input, output] = Object.hasOwn(PRICES, usage.model) ? PRICES[usage.model] : [4, 20];
  return (usage.inputTokens * input + usage.outputTokens * output) / 1_000_000;
}

/** Two places after the point, the way the iPhone writes money: exactly half way goes to the even cent. */
function twoPlaces(amount) {
  // Only an odd number of eighths (1.125, 1.375) is held exactly half way between two cents.
  const eighths = amount * 8;
  if (!Number.isInteger(eighths) || eighths % 2 === 0) return amount.toFixed(2);
  const below = Math.floor(amount * 100);
  return ((below % 2 === 0 ? below : below + 1) / 100).toFixed(2);
}

/** "about 2 cents", "about $1.24". */
export function priceText(amount) {
  if (amount <= 0) return '$0.00';
  if (amount < 0.005) return 'under 1 cent';
  if (amount < 0.995) {
    const cents = Math.round(amount * 100);
    return `about ${cents} cent${cents === 1 ? '' : 's'}`;
  }
  return `about $${twoPlaces(amount)}`;
}

/**
 * A month, like "2026-11". A time that cannot be read counts as now: keeping count is never
 * the reason a scan that was paid for is lost.
 */
function monthOf(date, timeZone) {
  try {
    return dayText(date, timeZone).slice(0, 7);
  } catch {
    return dayText(new Date()).slice(0, 7);
  }
}

/**
 * How many scans each month, and their tokens, so Settings can show the month's estimate:
 * { months: { "2026-11": { scans, byModel: { model: { input, output } } } } }. Counts and
 * model names only, and safe to save as it is.
 */
export const newTally = () => ({ months: {} });

/**
 * The tally with one more scan in the month of `date`: `usage` is the { model, inputTokens,
 * outputTokens } a scan gave. The tally handed in is left as it was, and may be nothing yet.
 */
export function addUsage(tally, usage, date = new Date(), timeZone) {
  const key = monthOf(date, timeZone);
  const part = (value) => (isObject(value) ? value : {});
  const count = (value) => Math.max(0, whole(value) ?? 0);
  const months = part(tally?.months);
  const month = part(months[key]);
  const byModel = part(month.byModel);
  const model = typeof usage?.model === 'string' ? usage.model : '';
  const tokens = part(byModel[model]);
  const more = {
    input: count(tokens.input) + count(usage?.inputTokens),
    output: count(tokens.output) + count(usage?.outputTokens),
  };
  return { months: { ...months, [key]: { scans: count(month.scans) + 1, byModel: { ...byModel, [model]: more } } } };
}

/** How many scans were made in the month of `date`. */
export const scansInMonth = (tally, date = new Date(), timeZone) =>
  Math.max(0, whole(tally?.months?.[monthOf(date, timeZone)]?.scans) ?? 0);

/** What the scans in the month of `date` cost, as an estimate. */
export function dollarsInMonth(tally, date = new Date(), timeZone) {
  const byModel = tally?.months?.[monthOf(date, timeZone)]?.byModel;
  const count = (value) => Math.max(0, whole(value) ?? 0);
  return Object.entries(isObject(byModel) ? byModel : {}).reduce((sum, [model, tokens]) =>
    sum + dollars({ model, inputTokens: count(tokens?.input), outputTokens: count(tokens?.output) }), 0);
}

/** What Settings says about the month: "3 scans this month, about 4 cents". */
export function usageLine(tally, date = new Date(), timeZone) {
  const scans = scansInMonth(tally, date, timeZone);
  if (scans <= 0) return 'No scans this month';
  return `${scans} scan${scans === 1 ? '' : 's'} this month, ${priceText(dollarsInMonth(tally, date, timeZone))}`;
}

// ---- photos: the sizes and the sums. Drawing them is done elsewhere. ----

/** A photo is sent and kept as a JPEG no longer than this many pixels on its long edge. */
export const PHOTO_LONG_EDGE = 1568;
export const PHOTO_QUALITY = 0.8;
/** Each thing cut out of a shelf photo comes out no longer than this on its long edge. */
export const CROP_LONG_EDGE = 1024;
export const CROP_QUALITY = 0.8;
/** How much of a box's own width and height is added on each side when it is cut out. */
export const CROP_ROOM = 0.08;
/** No piece is narrower or shorter than this much of the photo's short edge. */
export const CROP_SMALLEST = 0.12;
/** Pieces are cut from the photo at up to this size on its long edge: sharp, without holding a huge photo. */
export const CROP_WORKING_EDGE = 4032;

/**
 * The size a picture comes out when its long edge may be at most `longEdge` pixels. A smaller
 * picture keeps its size. Give it the size of the picture upright, the way a person sees it:
 * what is sent is always upright, and carries none of what the camera recorded about the shot.
 */
export function shrunkSize(width, height, longEdge = PHOTO_LONG_EDGE) {
  const long = Math.max(width, height);
  if (!(long > longEdge) || !(longEdge > 0)) return { width, height };
  const scale = longEdge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The piece of a picture to cut out for a box (see `photoBox`), as { x, y, width, height }
 * in the picture's own pixels, counted from the top left: the box with a little room around
 * it, never a speck, never outside the picture, always whole pixels.
 *
 * `size` is the { width, height } of the picture being cut: the upright photo as the camera
 * gave it (at most CROP_WORKING_EDGE on its long edge), which is sharper than the small copy
 * that was sent. A box is a fraction of the photo, so it reads the same against either. The
 * piece is then made no longer than CROP_LONG_EDGE (`shrunkSize`) and kept as a JPEG at
 * CROP_QUALITY. The width and height can also be given as two numbers.
 */
export function cropRect(box, size, tall) {
  const { width, height } = isObject(size) ? size : { width: size, height: tall };
  // A scan's box is close, not exact: a little room keeps the edges of the thing in.
  const span = (from, to, full) => {
    const pad = (to - from) * full * CROP_ROOM;
    let low = from * full - pad;
    let high = to * full + pad;
    const least = Math.min(width, height) * CROP_SMALLEST;
    if (high - low < least) {
      const middle = (low + high) / 2;
      low = middle - least / 2;
      high = middle + least / 2;
    }
    return [Math.max(0, Math.floor(low)), Math.min(full, Math.ceil(high))];
  };
  const [left, right] = span(box.left, box.right, width);
  const [top, bottom] = span(box.top, box.bottom, height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The piece to cut for one thing, straight from the pixels a reply gave for it: `where` is
 * its { x1, y1, x2, y2 } in the photo that was `sent`, and `full` is the size of the picture
 * being cut (the same photo, bigger). Null when the numbers make no box that can be trusted.
 *
 * A hair past an edge is taken as that edge, as `readShelf` takes it. But `readShelf` also
 * looks across the whole reply (one number far outside the photo, or two things given the
 * same box, and none is used), so for a shelf scan cut from each sighting's own `box`.
 */
export function cropRectFromPixels(where, sent, full = sent) {
  const box = sent ? placed(edgesFrom(where), sent) : null;
  return box ? cropRect(box, full) : null;
}

/** The kinds of barcode read out of a photo, by the names a browser's own barcode reader uses. */
export const BARCODE_KINDS = Object.freeze(['ean_8', 'ean_13', 'upc_e', 'code_128']);

/**
 * The product barcode among what was read out of a photo: the first that is not empty and
 * not a Backroom label. Null when there is none. The AI is never asked to read one.
 */
export function productBarcode(read) {
  return (read ?? []).find((text) => typeof text === 'string' && text !== '' && readLabel(text) === null) ?? null;
}

// What a scan is told about the house (what is already in Backroom, what there is to take,
// what the app says is on a shelf), which item a photo shows, and the list a shelf scan puts
// in front of the person are all worked out from the house, in looking.js.
