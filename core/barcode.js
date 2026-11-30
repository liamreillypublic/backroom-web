// One form for a product's barcode number, however it got in.
//
// A camera reads a US barcode (UPC-A) as 13 digits with a 0 in front; the packaging shows 12
// and that is what a person types. Both are kept and compared as the 12-digit form, so the
// same product is recognised either way. This is the iPhone's own rule (Barcode.swift), to the
// letter: a barcode cleaned here and one cleaned there come out the same.

// What the iPhone counts as a space. Spelled out, because a browser's own idea of a space is
// not quite the same one.
const SPACE = '\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const SPACES = new RegExp(`[${SPACE}]`, 'g');
// At the two ends the iPhone also drops the space that has no width, which pasted text can carry.
const ENDS = new RegExp(`^[${SPACE}\\u200b]+|[${SPACE}\\u200b]+$`, 'g');

/**
 * The number without spaces, a 13-digit code starting with 0 shortened to 12.
 * Null for nothing. Anything that is not all digits is kept as typed, with the ends trimmed.
 */
export function canonical(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).replace(ENDS, '');
  if (!trimmed) return null;
  const compact = trimmed.replace(SPACES, '');
  if (!/^[0-9]+$/.test(compact)) return trimmed;
  return compact.length === 13 && compact.startsWith('0') ? compact.slice(1) : compact;
}

/**
 * The item in the house with this barcode, however either was entered, or null.
 * If two items carry the same code, the one made first is the answer, as on the iPhone.
 * A whole bin is never the answer: it is a bin of things, not a product.
 */
export function findByBarcode(house, code) {
  const wanted = canonical(code);
  if (wanted === null) return null;
  const made = (item) => Date.parse(item.row?.data?.created_at) || 0;
  const [first] = house.items
    .filter((item) => canonical(item.barcode) === wanted)
    .sort((left, right) => made(left) - made(right));
  return first && !first.isWholeBin ? first : null;
}
