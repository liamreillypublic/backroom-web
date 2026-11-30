// The sheet of labels: which locations go on it, where each label sits on the paper, what is
// written on each and where, and noting labels as printed.
//
// This is the iPhone app's label sheet, number for number: Labels/LabelSheet.swift (the slots
// on the page), Labels/LabelCode.swift (the text in the code), Backroom/Labels/
// LabelSheetRenderer.swift (what is drawn on one label), and the printing parts of
// Places.swift and PrintLabelsView.swift (which labels, and marking them printed). A label
// printed from either opens the same location on both, because the code holds only the
// location's permanent id.
//
// Nothing is drawn here. `labelSheet` describes the sheet in points (72 to the inch),
// measured from each page's top left, for whoever draws it. The code's picture comes from
// qr.js: qrMatrix(label.code).

import { labelText, readLabel, sameId } from './house.js';
import { allLocations } from './places.js';

export { labelText, readLabel };

/** US Letter, in points. */
export const PAGE = Object.freeze({ width: 612, height: 792 });

/**
 * The two label sizes. Both fit US Letter with room for cut lines, and line up with common
 * sticker sheets as well as plain paper.
 *   small: 1 × 2⅝ in, 30 to a sheet: the everyday size.
 *   large: 2 × 4 in, 10 to a sheet: for labels read from across a room.
 */
export const LABEL_SIZES = Object.freeze({
  small: Object.freeze({ name: 'small', columns: 3, rows: 10, perSheet: 30, width: 189, height: 72, leftMargin: 13.5, topMargin: 36, columnGap: 9 }),
  large: Object.freeze({ name: 'large', columns: 2, rows: 5, perSheet: 10, width: 288, height: 144, leftMargin: 11.25, topMargin: 36, columnGap: 13.5 }),
});

/** The level of error correction the iPhone prints its codes with. */
const CODE_LEVEL = 'M';
/** The white border round a code, in modules. It is inside the square the code is drawn in. */
const QUIET_ZONE = 4;
/** The space between a label's edge, its code and its text. */
const PADDING = 6;

function sizeNamed(size) {
  const found = typeof size === 'string' && Object.hasOwn(LABEL_SIZES, size) ? LABEL_SIZES[size] : null;
  if (!found) throw new TypeError(`no label size called ${size}`);
  return found;
}

/**
 * A slot for each of `count` labels, filling each page left to right, top to bottom:
 * [{ page (0 is the first), x, y, width, height }].
 */
export function slots(count, size = 'small') {
  const label = sizeNamed(size);
  if (!(count > 0)) return [];
  return Array.from({ length: count }, (_, index) => {
    const onPage = index % label.perSheet;
    const column = onPage % label.columns;
    const row = Math.floor(onPage / label.columns);
    return {
      page: Math.floor(index / label.perSheet),
      x: label.leftMargin + column * (label.width + label.columnGap),
      y: label.topMargin + row * label.height,
      width: label.width,
      height: label.height,
    };
  });
}

/** How many sheets `count` labels take. */
export function pageCount(count, size = 'small') {
  const label = sizeNamed(size);
  return count > 0 ? Math.floor((count + label.perSheet - 1) / label.perSheet) : 0;
}

/** One line of a label's name: as large as its box allows, never below a size a person can read. */
function line(text, x, y, width, height, weight) {
  return {
    text, x, y, width, height,
    weight, fontWeight: weight === 'heavy' ? 800 : 700,
    fontSize: height * 0.9, minFontSize: 5, maxWidth: width - 1,
  };
}

/** One label in its slot, exactly as LabelSheetRenderer.draw lays it out. */
function label(location, slot) {
  const { x, y, width, height } = slot;
  // The code: a square as tall as the label allows.
  const side = height - PADDING * 2;
  const code = { x: x + PADDING, y: y + PADDING, size: side, quietZone: QUIET_ZONE, level: CODE_LEVEL };
  // The name a person reads, in capitals: area on top, shelf letter and number larger underneath.
  const textLeft = code.x + side + PADDING;
  const textWidth = x + width - PADDING - textLeft;
  const area = location.isLoose ? '' : String(location.areaName ?? '').toUpperCase();
  const spot = `${location.shelfLetter ?? ''}${location.number}`.toUpperCase();
  let lines;
  if (area === '') {
    // No area to name: the letters and number are the whole name, as big as they fit.
    lines = [line(spot, textLeft, code.y, textWidth, side, 'heavy')];
  } else {
    const areaHeight = side * 0.36;
    lines = [
      line(area, textLeft, code.y, textWidth, areaHeight, 'bold'),
      line(spot, textLeft, code.y + areaHeight, textWidth, side * 0.64, 'heavy'),
    ];
  }
  return {
    location: location.id,
    address: location.address,
    page: slot.page, x, y, width, height,
    cut: { x: x + 0.25, y: y + 0.25, width: width - 0.5, height: height - 0.5, lineWidth: 0.5, dash: [3, 3], gray: 0.6 },
    code: labelText(location.id),
    qr: code,
    area,
    spot,
    lines,
  };
}

/**
 * The sheet for these locations (as the house gives them), in the order given, one label each.
 * `size` is 'small' (the default) or 'large'. Everything is in points from the page's top left.
 *
 * → {
 *   size, pageWidth: 612, pageHeight: 792, columns, rows, perSheet, labelWidth, labelHeight,
 *   count, pageCount,
 *   text: how every line of text is set (see below),
 *   pages: [[label, ...], ...]      one list of labels for each page
 * }
 *
 * Each label is {
 *   location, address,              whose label it is
 *   page, x, y, width, height,      the label's rectangle
 *   cut: { x, y, width, height, lineWidth, dash, gray },
 *                                   where to cut: a dashed line just inside the edge (gray 0.6 is 60% white)
 *   code,                           the text inside the QR code: "BR1:" and the id as 32 capital hex digits
 *   qr: { x, y, size, quietZone, level },
 *                                   the square the code is drawn in, sharp-edged. The square holds the code AND
 *                                   its white border of `quietZone` (4) modules on every side, so a code of
 *                                   n modules is drawn at size / (n + 8) points a module, as on the iPhone.
 *   area, spot,                     the two things it reads, in capitals: "GARAGE" and "B4". A bin with no
 *                                   location has no area ("") and reads only "BB12".
 *   lines: [{ text, x, y, width, height, weight, fontWeight, fontSize, minFontSize, maxWidth }]
 *                                   each line of text and the box it sits in: the area (bold, 36% of the
 *                                   code's height) over the spot (heavy, 64%), or the spot alone at full height.
 * }
 *
 * How a line is set (`text`): black, the system's rounded face, starting at the box's left
 * edge and centred on its height. It starts at `fontSize` (90% of the box's height) and is
 * shrunk until it is no wider than `maxWidth` (the box less one point), never below
 * `minFontSize`: up to `shrinkTries` times, each to the smaller of (size × maxWidth ÷ its
 * width) and (size − `shrinkStep`).
 */
export function labelSheet(locations, { size = 'small' } = {}) {
  const shape = sizeNamed(size);
  const list = [...(locations ?? [])];
  const pages = [];
  slots(list.length, size).forEach((slot, index) => {
    if (!pages[slot.page]) pages[slot.page] = [];
    pages[slot.page].push(label(list[index], slot));
  });
  return {
    size: shape.name,
    pageWidth: PAGE.width,
    pageHeight: PAGE.height,
    columns: shape.columns,
    rows: shape.rows,
    perSheet: shape.perSheet,
    labelWidth: shape.width,
    labelHeight: shape.height,
    count: list.length,
    pageCount: pageCount(list.length, size),
    text: { design: 'rounded', gray: 0, align: 'left', baseline: 'middle', shrinkStep: 0.5, shrinkTries: 12 },
    pages,
  };
}

/**
 * The locations a choice covers, in the order they go on the sheet (area A to Z, shelf
 * letter, number). The choices are the iPhone's:
 *   'notPrintedYet'    locations whose label has never been printed (what the print screen opens on)
 *   'needsReprint'     locations whose printed label now shows an out-of-date address
 *   { area: id }       all of one area
 *   { shelf: id }      one shelf
 *   { location: id }   just one label, for one that tore or fell off
 *   'everything'
 * and one more, for asking both questions at once:
 *   'needsLabel'       never printed, or needs a reprint
 * A choice can also be given as { kind: 'needsReprint' } or { kind: 'area', id }.
 */
export function toPrint(house, asked = 'notPrintedYet') {
  let choice = asked;
  if (asked !== null && typeof asked === 'object' && typeof asked.kind === 'string') {
    choice = ['area', 'shelf', 'location'].includes(asked.kind) ? { [asked.kind]: asked.id ?? asked[asked.kind] ?? null } : asked.kind;
  }
  const all = allLocations(house);
  if (choice === 'notPrintedYet') return all.filter((location) => !location.labelPrintedAt);
  if (choice === 'needsReprint') return all.filter((location) => location.needsReprint);
  if (choice === 'needsLabel') return all.filter((location) => !location.labelPrintedAt || location.needsReprint);
  if (choice === 'everything') return all;
  if (choice !== null && typeof choice === 'object') {
    if (choice.area !== undefined) return all.filter((location) => location.areaId === sameId(choice.area));
    if (choice.shelf !== undefined) return all.filter((location) => location.shelfId === sameId(choice.shelf));
    if (choice.location !== undefined) return all.filter((location) => location.id === sameId(choice.location));
  }
  throw new TypeError('no such choice of labels to print');
}

/**
 * Notes that these labels have been printed with their current addresses: each location's
 * row gets `label_printed_at` (now) and `needs_reprint: false`, and nothing else about it
 * changes. `locations` are locations or their ids; one that is no longer in the house is
 * passed over. The iPhone does this only once a print finishes or the PDF has been shared.
 * → { rows, events: [] }
 */
export function markPrinted(house, { locations, now }) {
  const time = now instanceof Date ? now.getTime() : now;
  if (typeof time !== 'number' || !Number.isFinite(time)) throw new TypeError('`now` has to be a time in milliseconds');
  const printedAt = new Date(time).toISOString();
  const byId = new Map(house.locations.map((location) => [location.id, location]));
  const seen = new Set();
  const rows = [];
  for (const each of locations ?? []) {
    const location = byId.get(sameId(each !== null && typeof each === 'object' ? each.id : each));
    if (!location || seen.has(location.id)) continue;
    seen.add(location.id);
    // Stamped later than the copy it was made from, so it is the newest edit of the place.
    const held = Date.parse(location.row.updated_at);
    // At least two thousandths later than the copy it was made from: the iPhone compares edit times rounded to the thousandth, and one thousandth can round to a tie, which it would ignore.
    const at = Number.isFinite(held) ? Math.max(time, held + 2) : time;
    rows.push({
      kind: 'location',
      id: location.row.id,
      data: { ...location.row.data, label_printed_at: printedAt, needs_reprint: false },
      updated_at: new Date(at).toISOString(),
      deleted: false,
    });
  }
  return { rows, events: [] };
}

/** What the print screen says there is to print: "31 labels, 2 sheets", or "Nothing to print". */
export function printSummary(count, size = 'small') {
  if (!(count > 0)) return 'Nothing to print';
  const sheets = pageCount(count, size);
  return `${count} label${count === 1 ? '' : 's'}, ${sheets} sheet${sheets === 1 ? '' : 's'}`;
}

/**
 * What the iPhone says after a rename, a shelf move or a renumber, when printed labels now
 * show an old name. Null when none do.
 */
export function staleNotice(house) {
  const count = house.locations.filter((location) => location.needsReprint).length;
  if (count === 0) return null;
  return `${count} label${count === 1 ? ' now has' : 's now have'} an out-of-date name. The old labels still scan, so there is no rush.`;
}
