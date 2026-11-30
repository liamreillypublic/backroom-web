// QR codes, made from the standard (ISO/IEC 18004) with nothing borrowed.
//
// The web app needs two: the code on a location's label ("BR1:" and 32 capital hex digits),
// and the code another phone scans to join the house ("BRJOIN1:" and 64 hex digits). The
// iPhone makes its codes with the system's generator at error-correction level M; these are
// made at the same level and read back as the same text.
//
//   qrMatrix(text, level = 'M')  →  rows of true (dark) and false (light), top row first,
//                                   with no white border round them
//
// Whoever draws one leaves a white border four modules wide on every side, as the iPhone does.
//
// A text of only digits, capital letters, spaces and $%*+-./: is written the short way the
// standard has for those (which is why a label's text is capitals: its code comes out as
// version 2, 25 modules a side). Any other text is written as its UTF-8 bytes. The code is
// the smallest version, 1 to 40, that holds the text, with the mask the standard's own
// scoring likes best.

/** The level the iPhone prints with (QRImage.swift: correctionLevel "M"). */
export const QR_LEVEL = 'M';

const LEVELS = ['L', 'M', 'Q', 'H'];
/** The two bits that name each level in a code's format bits. */
const LEVEL_BITS = { L: 1, M: 0, Q: 3, H: 2 };

// From the standard's table of error correction: for each version (1 to 40, first to last),
// how many check codewords each block has, and how many blocks there are.
const CHECK_PER_BLOCK = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const BLOCKS = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};

/** The 45 characters the short way of writing can hold, in the standard's order. */
const SHORT_SET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const SHORT_ONLY = /^[0-9A-Z $%*+\-./:]+$/;

function pushBits(bits, value, length) {
  for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1);
}

/** The text as the bits of one segment: the short way when every character allows it, else its UTF-8 bytes. */
function segmentOf(text) {
  const bits = [];
  if (SHORT_ONLY.test(text)) {
    for (let index = 0; index + 1 < text.length; index += 2) {
      pushBits(bits, SHORT_SET.indexOf(text[index]) * 45 + SHORT_SET.indexOf(text[index + 1]), 11);
    }
    if (text.length % 2 === 1) pushBits(bits, SHORT_SET.indexOf(text[text.length - 1]), 6);
    return { mode: 'alphanumeric', indicator: 0b0010, count: text.length, bits };
  }
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) pushBits(bits, byte, 8);
  return { mode: 'byte', indicator: 0b0100, count: bytes.length, bits };
}

/** How many bits say how long the text is. It grows with the version. */
function countBits(mode, version) {
  if (mode === 'alphanumeric') return version <= 9 ? 9 : version <= 26 ? 11 : 13;
  return version <= 9 ? 8 : 16;
}

/** The modules left for data and check codewords once the fixed patterns are taken out. */
function dataModules(version) {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const squares = Math.floor(version / 7) + 2;
    modules -= (25 * squares - 10) * squares - 55;
    if (version >= 7) modules -= 36;
  }
  return modules;
}

const totalCodewords = (version) => Math.floor(dataModules(version) / 8);
const dataCodewords = (version, level) => totalCodewords(version) - CHECK_PER_BLOCK[level][version - 1] * BLOCKS[level][version - 1];

function smallestVersion(segment, level) {
  for (let version = 1; version <= 40; version++) {
    if (4 + countBits(segment.mode, version) + segment.bits.length <= dataCodewords(version, level) * 8) return version;
  }
  throw new RangeError('That is too long to fit in a QR code.');
}

/** The data codewords: what kind of text, how long, the text, then padding to fill the code. */
function dataBytes(segment, version, level) {
  const capacity = dataCodewords(version, level) * 8;
  const bits = [];
  pushBits(bits, segment.indicator, 4);
  pushBits(bits, segment.count, countBits(segment.mode, version));
  for (const bit of segment.bits) bits.push(bit);
  for (let end = Math.min(4, capacity - bits.length); end > 0; end--) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const bytes = [];
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0;
    for (let bit = 0; bit < 8; bit++) byte = (byte << 1) | bits[index + bit];
    bytes.push(byte);
  }
  for (let pad = 0xec; bytes.length < capacity / 8; pad ^= 0xec ^ 0x11) bytes.push(pad);
  return bytes;
}

// ---- Reed-Solomon check codewords, over the standard's field of 256 (x^8 + x^4 + x^3 + x^2 + 1) ----

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power++) {
  EXP[power] = value;
  EXP[power + 255] = value;
  LOG[value] = power;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
const times = (left, right) => (left === 0 || right === 0 ? 0 : EXP[LOG[left] + LOG[right]]);

const generators = new Map();
/** The polynomial check codewords are the remainder by: (x - 1)(x - 2)(x - 4) ..., highest power first. */
function generator(degree) {
  if (!generators.has(degree)) {
    let poly = [1];
    for (let root = 0; root < degree; root++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let index = 0; index < poly.length; index++) {
        next[index] ^= poly[index];
        next[index + 1] ^= times(poly[index], EXP[root]);
      }
      poly = next;
    }
    generators.set(degree, poly);
  }
  return generators.get(degree);
}

function checkBytes(data, degree) {
  const poly = generator(degree);
  const rest = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    if (factor !== 0) {
      for (let index = 0; index < degree; index++) rest[index] ^= times(poly[index + 1], factor);
    }
  }
  return rest;
}

/** Splits the data into its blocks, gives each its check codewords, and deals them out in turn. */
function allCodewords(data, version, level) {
  const blocks = BLOCKS[level][version - 1];
  const checkLength = CHECK_PER_BLOCK[level][version - 1];
  const total = totalCodewords(version);
  const shortBlocks = blocks - (total % blocks);
  const shortData = Math.floor(total / blocks) - checkLength;
  const parts = [];
  let from = 0;
  for (let block = 0; block < blocks; block++) {
    const length = shortData + (block < shortBlocks ? 0 : 1);
    const part = data.slice(from, from + length);
    from += length;
    parts.push({ data: part, check: checkBytes(part, checkLength) });
  }
  const dealt = [];
  for (let index = 0; index <= shortData; index++) {
    for (const part of parts) if (index < part.data.length) dealt.push(part.data[index]);
  }
  for (let index = 0; index < checkLength; index++) {
    for (const part of parts) dealt.push(part.check[index]);
  }
  return dealt;
}

// ---- The picture ----

/** Where the small squares that keep a big code straight are centred, along either edge. */
function squareCentres(version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const centres = [6];
  for (let at = 17 + 4 * version - 7; centres.length < count; at -= step) centres.splice(1, 0, at);
  return centres;
}

/** The eight patterns a code can be flipped by, so it never looks like its own corner squares. x is across, y is down. */
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The standard's score for how hard a masked code is to read. Lower is better. */
function penalty(modules) {
  const size = modules.length;
  let score = 0;
  let dark = 0;
  for (let a = 0; a < size; a++) {
    // Along row a, then down column a: runs of five or more alike, and anything shaped like a corner square.
    for (const along of [true, false]) {
      let run = 0;
      let last = null;
      let lastEleven = 0;
      for (let b = 0; b < size; b++) {
        const module = along ? modules[a][b] : modules[b][a];
        if (module === last) {
          run += 1;
          if (run === 5) score += 3; else if (run > 5) score += 1;
        } else {
          run = 1;
          last = module;
        }
        lastEleven = ((lastEleven << 1) & 0x7ff) | (module ? 1 : 0);
        // Dark, light, three dark, light, dark, with four light on one side or the other.
        if (b >= 10 && (lastEleven === 0x5d0 || lastEleven === 0x05d)) score += 40;
        if (along && module) dark += 1;
      }
    }
  }
  // Blocks of four alike.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const module = modules[y][x];
      if (module === modules[y][x + 1] && module === modules[y + 1][x] && module === modules[y + 1][x + 1]) score += 3;
    }
  }
  // How far from half dark, in steps of five in a hundred.
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

function draw(codewords, version, level) {
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  /** True where a module belongs to a fixed pattern and never holds data. */
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    modules[y][x] = dark;
    fixed[y][x] = true;
  };

  // The two timing lines.
  for (let index = 0; index < size; index++) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  // The three corner squares, each with its light gap.
  for (const [centreX, centreY] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = centreX + dx;
        const y = centreY + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }
  // The small squares, everywhere but on the corner squares.
  const centres = squareCentres(version);
  const last = centres.length - 1;
  centres.forEach((centreY, row) => {
    centres.forEach((centreX, column) => {
      if ((row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0)) return;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) set(centreX + dx, centreY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    });
  });

  /** The format bits (level and mask, with their own check), written twice. */
  const drawFormat = (mask) => {
    const data = (LEVEL_BITS[level] << 3) | mask;
    let rest = data;
    for (let step = 0; step < 10; step++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((data << 10) | rest) ^ 0x5412;
    const bit = (index) => ((bits >>> index) & 1) === 1;
    for (let index = 0; index <= 5; index++) set(8, index, bit(index));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let index = 9; index < 15; index++) set(14 - index, 8, bit(index));
    for (let index = 0; index < 8; index++) set(size - 1 - index, 8, bit(index));
    for (let index = 8; index < 15; index++) set(8, size - 15 + index, bit(index));
    set(8, size - 8, true);   // always dark
  };
  drawFormat(0);

  // From version 7 up: the version number with its own check, written twice.
  if (version >= 7) {
    let rest = version;
    for (let step = 0; step < 12; step++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let index = 0; index < 18; index++) {
      const dark = ((bits >>> index) & 1) === 1;
      const a = size - 11 + (index % 3);
      const b = Math.floor(index / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // The codewords, in two-module columns from the right, snaking up and down round the fixed patterns.
  const totalBits = codewords.length * 8;
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (let side = 0; side < 2; side++) {
        const x = right - side;
        if (fixed[y][x] || index >= totalBits) continue;
        modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
  }

  const flip = (mask) => {
    const pattern = MASKS[mask];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!fixed[y][x] && pattern(x, y)) modules[y][x] = !modules[y][x];
      }
    }
  };
  // Try all eight masks and keep the one that scores best (the first of them, when two tie).
  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    drawFormat(mask);
    const score = penalty(modules);
    if (score < least) {
      least = score;
      best = mask;
    }
    flip(mask);
  }
  flip(best);
  drawFormat(best);
  return { size, mask: best, modules };
}

/**
 * A QR code for `text`, with what it turned out to be:
 * { text, level, version (1 to 40), size (modules a side: 17 + 4 × version),
 *   mode ('alphanumeric' or 'byte'), mask (0 to 7), modules (as qrMatrix gives them) }.
 * A RangeError if the text is too long for any code, or the level is not L, M, Q or H.
 */
export function qrCode(text, level = QR_LEVEL) {
  const wanted = String(level).toUpperCase();
  if (!LEVELS.includes(wanted)) throw new RangeError(`There is no QR level called ${level}.`);
  const message = String(text ?? '');
  const segment = segmentOf(message);
  const version = smallestVersion(segment, wanted);
  const codewords = allCodewords(dataBytes(segment, version, wanted), version, wanted);
  const { size, mask, modules } = draw(codewords, version, wanted);
  return { text: message, level: wanted, version, size, mode: segment.mode, mask, modules };
}

/**
 * The QR code for `text` as rows of booleans, top row first: true is a dark module. There is
 * no white border in it; leave one four modules wide when drawing. `level` is how much damage
 * it survives: L, M (the iPhone's, and the default), Q or H.
 */
export function qrMatrix(text, level = QR_LEVEL) {
  return qrCode(text, level).modules;
}
