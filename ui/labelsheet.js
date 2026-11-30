// Draws a sheet of labels: US Letter pages, each label its QR code with the area over the shelf
// letter and number beside it, and a dashed line showing where to cut. The layout (where each
// label sits, how big its code and words are) comes from core/labels.js, which is the iPhone's.
import { labelSheet } from '../core/labels.js';
import { qrMatrix } from '../core/qr.js';

const SPACE = 'http://www.w3.org/2000/svg';
// The iPhone prints in the system's rounded face; a phone that has none falls back to its own plain one.
const FACE = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, Roboto, "Segoe UI", sans-serif';

function shape(tag, attributes) {
  const node = document.createElementNS(SPACE, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

let pen = null;
function widthOf(text, size, weight) {
  pen ??= document.createElement('canvas').getContext('2d');
  pen.font = `${weight} ${size}px ${FACE}`;
  return pen.measureText(text).width;
}

/** As large as its box allows, shrunk until it really fits, never below a size a person can read. */
function fittedSize(line, how) {
  let size = line.fontSize;
  for (let tries = 0; tries < how.shrinkTries; tries += 1) {
    const width = widthOf(line.text, size, line.fontWeight);
    if (width <= line.maxWidth || size <= line.minFontSize) break;
    size = Math.max(line.minFontSize, Math.min(size * line.maxWidth / width, size - how.shrinkStep));
  }
  return size;
}

/** The dark squares of a code as one path, with sharp edges, inside its square with the white border. */
function codePath(text, square) {
  const matrix = qrMatrix(text, square.level);
  const module = square.size / (matrix.length + square.quietZone * 2);
  const left = square.x + square.quietZone * module;
  const top = square.y + square.quietZone * module;
  let path = '';
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x += 1; continue; }
      let run = 1;
      while (x + run < row.length && row[x + run]) run += 1;
      path += `M${(left + x * module).toFixed(3)} ${(top + y * module).toFixed(3)}h${(run * module).toFixed(3)}v${module.toFixed(3)}h${(-run * module).toFixed(3)}z`;
      x += run;
    }
  });
  return shape('path', { d: path, fill: '#000', 'shape-rendering': 'crispEdges' });
}

/** One SVG for each page of labels for these locations, in the order given. */
export function labelPages(locations, size) {
  const sheet = labelSheet(locations, { size });
  return sheet.pages.map((labels, index) => {
    const page = shape('svg', { xmlns: SPACE, viewBox: `0 0 ${sheet.pageWidth} ${sheet.pageHeight}`, role: 'img', 'aria-label': `Sheet ${index + 1} of ${sheet.pages.length} of labels` });
    page.append(shape('rect', { x: 0, y: 0, width: sheet.pageWidth, height: sheet.pageHeight, fill: '#fff' }));
    for (const label of labels) {
      const gray = Math.round(label.cut.gray * 255);
      page.append(
        shape('rect', {
          x: label.cut.x, y: label.cut.y, width: label.cut.width, height: label.cut.height, fill: 'none',
          stroke: `rgb(${gray},${gray},${gray})`, 'stroke-width': label.cut.lineWidth, 'stroke-dasharray': label.cut.dash.join(' '),
        }),
        codePath(label.code, label.qr));
      for (const line of label.lines) {
        if (!line.text) continue;
        const words = shape('text', {
          x: line.x, y: line.y + line.height / 2, 'dominant-baseline': 'central', fill: '#000',
          'font-family': FACE, 'font-weight': line.fontWeight, 'font-size': fittedSize(line, sheet.text).toFixed(2),
        });
        words.textContent = line.text;
        page.append(words);
      }
    }
    return page;
  });
}

/** A code for another phone's camera, as a picture that fills its box. */
export function codePicture(text) {
  const matrix = qrMatrix(text);
  const size = matrix.length + 8;
  const picture = shape('svg', { xmlns: SPACE, viewBox: `0 0 ${size} ${size}`, role: 'img' });
  picture.append(shape('rect', { x: 0, y: 0, width: size, height: size, fill: '#fff' }), codePath(text, { x: 0, y: 0, size, quietZone: 4, level: undefined }));
  return picture;
}
