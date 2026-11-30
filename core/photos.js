// Pictures of items: how they are named, how big they may be, and how they go up to the cloud.
// The same numbers as the iPhone (PhotoStore, PhotoShrinker, SyncEngine.syncPhotos), so a
// picture taken on either phone looks and travels the same.
//
// Nothing here touches an image itself: the page shrinks pictures on a canvas with these
// numbers, which also drops everything the camera wrote into the file (place, phone, time).

/** The small copy shown in lists. */
export const THUMB = { edge: 240, quality: 0.7 };
/** The copy the cloud keeps: the first of these that is small enough. */
export const CLOUD_LADDER = [{ edge: 1024, quality: 0.7 }, { edge: 800, quality: 0.6 }, { edge: 640, quality: 0.5 }];
/** The most base64 text the server takes for one picture. */
export const CLOUD_LIMIT = 700_000;

const NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i;

/** A new picture's name, as the iPhone makes one: an id in capitals, then ".jpg". */
export function photoName() {
  return `${globalThis.crypto.randomUUID().toUpperCase()}.jpg`;
}

/** Only a name of that kind is ever sent, kept or asked for. */
export const isPhotoName = (name) => typeof name === 'string' && NAME.test(name);

/** The size a picture is drawn at so its long edge is at most `longEdge`. Never bigger than it is. */
export function fit(width, height, longEdge) {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The copy of a picture for the cloud. `encode(edge, quality)` gives the picture as base64
 * JPEG text at that size; the first one small enough is the copy. Null when none is.
 */
export async function cloudCopy(encode) {
  for (const { edge, quality } of CLOUD_LADDER) {
    const text = await encode(edge, quality);
    if (typeof text === 'string' && text.length > 0 && text.length <= CLOUD_LIMIT) return text;
  }
  return null;
}

/**
 * Sends pictures that are waiting to go up, a few at a time. `waiting` is name -> { thumb,
 * image } (base64 text); each one sent is taken out of it. With no signal nothing is lost and
 * nothing is thrown: what is left goes next time. A picture the server will never take is
 * dropped, so it cannot hold up the others.
 */
export async function sendPhotos(identity, api, waiting, limit = 6) {
  let sent = 0;
  for (const name of Object.keys(waiting)) {
    if (!isPhotoName(name)) { delete waiting[name]; continue; }
    if (sent >= limit) break;
    try {
      await api.putPhoto(identity.device, identity.secret, name, waiting[name].thumb, waiting[name].image);
    } catch (error) {
      if (error?.code === 'badRequest' || error?.code === 'tooMuch') { delete waiting[name]; continue; }
      break;
    }
    delete waiting[name];
    sent += 1;
  }
  return { sent, left: Object.keys(waiting).length };
}
