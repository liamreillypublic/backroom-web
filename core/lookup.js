// What an online product list says a barcode is. Like a scan, it only ever fills the add form
// for the person to check: nothing here is stored.
//
// Two public lists are asked: Open Food Facts (food and drink), then UPCitemdb's free door
// (everything else). The second is only asked when the first does not know the barcode, so
// it goes to as few places as it takes. Only the barcode number is ever sent: no name, no
// house, nothing about the person, no cookies, and not the page's address.
//
// How an answer becomes a name, details and a category is the iPhone's own rule
// (ProductLookup.swift), to the letter, so the form is filled the same on both. One thing
// differs: the iPhone tells each list which app is asking. A web page cannot set that; the
// browser says who it is.

/** How long one list gets to answer, in thousandths of a second. The form is usable the whole time. */
export const TIMEOUT = 6000;
/** The longest name the form is filled with. */
export const LONGEST_NAME = 60;
/** A shop title is never cut at a dash or colon to fewer characters than this. */
export const SHORTEST_NAME = 12;

// What the iPhone counts as a space. Spelled out, because a browser's own idea of a space is
// not quite the same one.
const SPACE = '[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const SPACES = new RegExp(`${SPACE}+`, 'g');

/** Text with single spaces and none at the ends. Anything that is not text is no text. */
const tidy = (text) => (typeof text === 'string' ? text : '').split(SPACES).filter(Boolean).join(' ');

const counter = typeof Intl === 'object' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** A text as the characters a person would count: an accented letter or a picture is one, as on the iPhone. */
const letters = (text) => (counter ? Array.from(counter.segment(text), (part) => part.segment) : Array.from(text));

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The digits to ask about, or null when this is not a product barcode (8, 12, 13 or 14 digits). */
export function askable(raw) {
  const digits = String(raw ?? '').replace(SPACES, '');
  return [8, 12, 13, 14].includes(digits.length) && /^[0-9]+$/.test(digits) ? digits : null;
}

// ---- what is asked ----

const request = (url) => ({ url, method: 'GET', headers: { Accept: 'application/json' } });

/** The question for Open Food Facts: { url, method, headers }. */
export function foodFactsRequest(barcode) {
  // That list keeps every code as 13 digits, so a 12-digit one gains its leading 0.
  const code = String(barcode).length === 12 ? `0${barcode}` : String(barcode);
  // Only what the form uses: the reply for a product is otherwise very large.
  return request(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}?fields=product_name,generic_name,brands,quantity`);
}

/** The question for UPCitemdb: { url, method, headers }. */
export function upcRequest(barcode) {
  // The free door: no key, a hundred lookups a day.
  return request(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(String(barcode))}`);
}

// ---- how an answer is read ----

/** A list's answer as it sent it, or null when it did not answer properly. */
function answerOf(status, body) {
  if (status !== 200) return null;
  try {
    const answer = JSON.parse(body);
    return isRecord(answer) ? answer : null;
  } catch {
    return null;
  }
}

/**
 * What Open Food Facts said, as { name, details, category, source }. Null when the list does
 * not know the barcode, has no name for it, or did not answer properly. `body` is the text
 * of the reply.
 */
export function readFoodFacts(status, body) {
  const answer = answerOf(status, body);
  // The list says 1 for "found". (The iPhone's reader takes a plain "true" for 1 as well.)
  if (!answer || !(answer.status === 1 || answer.status === true) || !isRecord(answer.product)) return null;
  const { product } = answer;
  const name = [product.product_name, product.generic_name].map(tidy).find(Boolean) ?? '';
  if (!name) return null;
  // "Ferrero,Nutella": the first brand is the maker.
  const maker = typeof product.brands === 'string' ? product.brands.split(',').find(Boolean) : '';
  const details = [tidy(maker), tidy(product.quantity)].filter(Boolean).join(', ');
  return { name: shortName(name), details, category: 'Food & pantry', source: 'Open Food Facts' };
}

/**
 * What UPCitemdb said, as { name, details, category, source }. Null when the list does not
 * know the barcode, has no title for it, or did not answer properly. `body` is the text of
 * the reply.
 */
export function readUPC(status, body) {
  const items = answerOf(status, body)?.items;
  if (!Array.isArray(items) || items.length === 0 || !items.every(isRecord)) return null;
  const [item] = items;
  const name = shortName(tidy(item.title));
  if (!name) return null;
  // How big it is: the size when it has one, or its weight.
  const size = [item.size, item.weight].map(tidy).find(Boolean) ?? '';
  const details = [tidy(item.brand), size].filter(Boolean).join(', ');
  return { name, details, category: categoryFor(tidy(item.category)), source: 'UPCitemdb' };
}

// The product list's categories read like "Home & Garden > Household Supplies > Laundry
// Supplies". The first word group below that appears in one decides, so the more exact ones
// come first.
const CATEGORY_WORDS = [
  [['seasonal', 'holiday'], 'Seasonal & holiday'],
  [['kitchen'], 'Kitchen'],
  [['cleaning', 'laundry', 'household paper'], 'Cleaning'],
  [['linens', 'bedding'], 'Bedding & linens'],
  // Not plain "garden": "Home & Garden" is the top of half the list.
  [['lawn', 'gardening', 'outdoor living'], 'Outdoor & garden'],
  [['food', 'beverage'], 'Food & pantry'],
  [['baby', 'toddler'], 'Baby & kids'],
  [['pet supplies', 'animals'], 'Pet supplies'],
  [['sporting', 'camping'], 'Sports & camping'],
  [['vehicle'], 'Automotive'],
  [['hardware', 'tools'], 'Tools & hardware'],
  [['electronics'], 'Electronics & cables'],
  [['office'], 'Paper & office'],
  [['toys', 'games'], 'Toys & games'],
  [['media', 'books'], 'Books & media'],
  [['health', 'beauty', 'personal care'], 'Health & beauty'],
  [['apparel', 'clothing'], 'Clothing'],
  [['furniture', 'decor'], 'Decor & furniture'],
];

/** The app's own category for one of the product list's, or "Other". */
export function categoryFor(listed) {
  const text = String(listed ?? '').toLowerCase();
  return CATEGORY_WORDS.find(([words]) => words.some((word) => text.includes(word)))?.[1] ?? 'Other';
}

/**
 * A long shop title cut to something a person would call the thing: at most LONGEST_NAME
 * characters, ending on a whole word.
 */
export function shortName(title) {
  // Shop titles run on: "Duracell Coppertop AAA Batteries - 4pk Alkaline Battery: 1.5V…".
  // The name is the part before the first dash, bar or colon that stands between words,
  // unless that would leave next to nothing ("NEW - Sharpie Permanent Markers").
  let text = tidy(title);
  const breaks = [' - ', ' | ', ': ', ' – ', ' — '].map((mark) => text.indexOf(mark)).filter((index) => index >= 0);
  if (breaks.length > 0) {
    const first = Math.min(...breaks);
    if (letters(text.slice(0, first)).length >= SHORTEST_NAME) text = text.slice(0, first);
  }
  const words = text.split(SPACES).filter(Boolean);
  let name = '';
  for (const word of words) {
    const next = name ? `${name} ${word}` : word;
    if (letters(next).length > LONGEST_NAME) break;
    name = next;
  }
  // One very long word: better a cut word than no name at all.
  if (!name && words.length > 0) name = letters(words[0]).slice(0, LONGEST_NAME).join('');
  // Nothing left dangling: the name ends on a letter, a number or a closing bracket.
  const kept = letters(name);
  while (kept.length > 0 && !(/^[\p{Alphabetic}\p{N}]/u.test(kept[kept.length - 1]) || kept[kept.length - 1] === ')')) kept.pop();
  return kept.join('');
}

// ---- asking ----

/**
 * Sends one question and gives back the reply's status and text. Throws when the list could
 * not be asked: no signal, too slow, or the form has moved on. Nothing is kept or passed
 * along: no cookies, no cached copy, no address of the page that asked.
 */
async function send(question, fetch, signal) {
  if (signal?.aborted) throw new Error('The form has moved on.');
  const stop = new AbortController();
  const giveUp = () => stop.abort();
  const tooLong = setTimeout(giveUp, TIMEOUT);
  signal?.addEventListener('abort', giveUp, { once: true });
  try {
    const reply = await fetch(question.url, {
      method: question.method, headers: { ...question.headers }, signal: stop.signal,
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    return { status: reply.status, body: await reply.text() };
  } finally {
    clearTimeout(tooLong);
    signal?.removeEventListener('abort', giveUp);
  }
}

/** 200 and 404 are a list saying what it has. Anything else (busy, over the limit) is no answer. */
const isPlainAnswer = (status) => status === 200 || status === 404;

/**
 * Asks Open Food Facts, then UPCitemdb when the first does not know it. Never throws.
 *
 *   { kind: 'found', product: { name, details, category, source } }
 *   { kind: 'unknown' }       every list was asked and none knows this barcode
 *   { kind: 'unreachable' }   a list could not be asked (no signal, busy, over its limit,
 *                             stopped), and no list knew it
 *
 * `fetch` is the browser's own unless a test hands in a made-up one. `signal` stops the
 * asking when the form moves on: no list is asked after it fires. `lists` names the lists to
 * ask, in order: a page in a browser can only read the answers of a list that lets pages
 * (Open Food Facts does; UPCitemdb's free door only lets its own site), and a list whose
 * answer cannot be read is not sent the barcode at all.
 */
export async function productForBarcode(barcode, { fetch = globalThis.fetch, signal, lists = ['foodFacts', 'upc'] } = {}) {
  const code = askable(barcode);
  if (!code) return { kind: 'unknown' };
  // True once any list could not be asked, or did not give a straight yes or no.
  let missedOne = false;
  // One list at a time, and the second only if the first does not know it: the barcode
  // goes to as few places as it takes.
  const known = { foodFacts: [foodFactsRequest, readFoodFacts], upc: [upcRequest, readUPC] };
  for (const [ask, read] of lists.map((name) => known[name]).filter(Boolean)) {
    const question = ask(code);
    try {
      const { status, body } = await send(question, fetch, signal);
      const product = read(status, body);
      if (product) return { kind: 'found', product };
      missedOne = missedOne || !isPlainAnswer(status);
    } catch {
      missedOne = true;
    }
  }
  return missedOne ? { kind: 'unreachable' } : { kind: 'unknown' };
}

/**
 * What the add form is filled with for a barcode: { name, details, category, source }, or
 * null when nothing was found. Never throws. To tell "no list knows it" from "could not
 * ask", use productForBarcode.
 */
export async function lookUp(barcode, options) {
  const answer = await productForBarcode(barcode, options);
  return answer.kind === 'found' ? answer.product : null;
}

/**
 * A finder that answers from a fixed list, keyed by barcode digits. For the demo and the
 * tests; it never touches the network. What it gives back is called like productForBarcode
 * and answers the same way. `delay` is how long it pretends to look, in thousandths of a second.
 */
export function fixtureProductFinder(answers, { otherwise = { kind: 'unknown' }, delay = 0 } = {}) {
  return async (barcode) => {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const code = askable(barcode);
    return (code === null ? null : answers[code]) ?? otherwise;
  };
}
