// Taking a picture with the phone's camera, and making it the sizes Backroom keeps.
//
// A picture is always drawn afresh onto a canvas before it goes anywhere, so nothing the
// camera wrote into the file (where it was taken, which phone, when) ever leaves this phone.

import { el, openSheet, app, rememberThumb, keepForSure, me } from './kit.js';
import * as photos from '../core/photos.js';

/** The size a photo is sent to Claude at: the same as the iPhone (PhotoShrinker). */
export const AI_PHOTO = { edge: 1568, quality: 0.8 };

/**
 * Asks the phone for a photo: its camera, or a picture already on it. Must be called from a
 * tap. Resolves with the picture ready to draw ({ bitmap, width, height }), or null when the
 * person backed out or the file was not a picture.
 */
export function takePhoto() {
  // The demo house has no camera to point: it draws a stand-in picture instead.
  if (app.isDemo) return demoPhoto();
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener('cancel', () => finish(null));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      try {
        // Turned the right way up for real: phones store a photo sideways with a note saying how to turn it.
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        finish({ bitmap, width: bitmap.width, height: bitmap.height });
      } catch {
        finish(null);
      }
    });
    document.body.append(input);
    input.click();
  });
}

/** A drawn picture of a shelf with three things on it, for trying the screens out with no camera. */
async function demoPhoto() {
  const canvas = el('canvas', { width: 1200, height: 900 });
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#d9d2c5';
  pen.fillRect(0, 0, 1200, 900);
  pen.fillStyle = '#8a6f4d';
  pen.fillRect(0, 640, 1200, 40);
  const things = [['#c0392b', 120, 330, 260, 310], ['#2e86c1', 470, 280, 240, 360], ['#27ae60', 820, 400, 250, 240]];
  for (const [colour, x, y, width, height] of things) {
    pen.fillStyle = colour;
    pen.fillRect(x, y, width, height);
  }
  pen.fillStyle = '#333';
  pen.font = '48px sans-serif';
  pen.fillText('Demo photo', 40, 80);
  const bitmap = await createImageBitmap(canvas);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

/**
 * The picture (or the part of it inside `crop`: { x, y, width, height } in its own pixels)
 * as base64 JPEG text, its long edge at most `longEdge`.
 */
export function jpeg(photo, longEdge, quality, crop = null) {
  const from = crop ?? { x: 0, y: 0, width: photo.width, height: photo.height };
  const size = photos.fit(from.width, from.height, longEdge);
  const canvas = el('canvas', { width: size.width, height: size.height });
  const pen = canvas.getContext('2d');
  // A white sheet behind it, so a picture with see-through parts does not turn black.
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, size.width, size.height);
  pen.drawImage(photo.bitmap, from.x, from.y, from.width, from.height, 0, 0, size.width, size.height);
  return { text: canvas.toDataURL('image/jpeg', quality).split(',')[1] ?? '', width: size.width, height: size.height };
}

/**
 * Keeps a picture as an item's photo: makes its small copy and the copy for the cloud, queues
 * them to go up at the next sync, and returns the name to put on the item. Null when the
 * picture could not be made small enough to send.
 */
export async function keepAsItemPhoto(photo, crop = null) {
  const thumb = jpeg(photo, photos.THUMB.edge, photos.THUMB.quality, crop).text;
  const image = await photos.cloudCopy(async (edge, quality) => jpeg(photo, edge, quality, crop).text);
  if (!thumb || !image) return null;
  const name = photos.photoName();
  app.photosToSend[name] = { thumb, image };
  // Not kept on the phone, it would be named by an item and then lost when the page closes.
  if (!(await keepForSure('photos-to-send', app.photosToSend))) {
    delete app.photosToSend[name];
    return null;
  }
  rememberThumb(name, `data:image/jpeg;base64,${thumb}`);
  return name;
}

/** The picture itself, for looking at big: from this phone if it was taken here, else from the cloud. Null if neither has it. */
export async function fullPhoto(name) {
  if (!photos.isPhotoName(name)) return null;
  const waiting = app.photosToSend[name];
  if (waiting) return `data:image/jpeg;base64,${waiting.image}`;
  if (typeof app.api.photo !== 'function') return null;
  try {
    return await app.api.photo(me(), app.state.identity.secret, name, true);
  } catch {
    return null;
  }
}

/** Shows an item's picture big. `actions` are extra buttons under it: [id, words, run]. */
export function zoomPhoto(title, name, actions = []) {
  const frame = el('div', { class: 'zoom' }, el('p', { class: 'note', text: 'Fetching the picture…' }));
  openSheet(title, (close) => [
    frame,
    actions.map(([id, words, run]) => el('button', { class: 'big quiet', id, text: words, onclick: () => { close(); run(); } })),
    el('button', { class: 'plain', id: 'zoom-close', text: 'Close', onclick: close }),
  ], { id: 'zoom' });
  fullPhoto(name).then((address) => {
    frame.replaceChildren(address
      ? el('img', { src: address, alt: title })
      : el('p', { class: 'note', text: "The picture isn't in the cloud yet. It arrives after the phone that took it next syncs." }));
  });
}

/** A data address for a base64 JPEG, to show it on the page. */
export const shown = (text) => `data:image/jpeg;base64,${text}`;
