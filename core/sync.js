// Joining a house and keeping in step with it.
//
// The web app is one more phone in the house. It joins with a one-time code from a phone that
// is already in, and from then on proves itself with its own id and secret. It keeps the whole
// house on the phone it runs on, so finding and looking work with no signal; a sync sends what
// changed here and takes in what changed elsewhere.
//
// This talks to the same `backroom_…` functions the iPhone app does, with the same bodies.

import { buildHouse, sameId } from './house.js';

const WORDS = {
  notAllowed: "This phone isn't part of the house any more.",
  inviteNotValid: 'That code has been used or has run out. Ask for a new one.',
  tooMuch: 'The cloud is full for this house.',
  badRequest: 'The cloud did not accept that.',
  offline: 'No internet. It will catch up when there is.',
  timedOut: 'The cloud took too long. It will try again.',
  server: 'The cloud could not be reached. It will try again.',
};

/** The cloud said no, or could not be asked. `code` says which; `message` is for the person. */
export class CloudRefusal extends Error {
  constructor(code) {
    super(WORDS[code] ?? WORDS.server);
    this.name = 'CloudRefusal';
    this.code = WORDS[code] ? code : 'server';
  }
}

/** Rows or stock changes in one call. The last rows and the first changes share a call, and the server takes at most 500. */
const BATCH = 240;
/** How long one call to the cloud gets, as on the iPhone. */
const TIMEOUT = 20_000;
const JOIN_MARK = 'BRJOIN1:';

/** What is kept on the phone. Everything here can be written out as JSON and read back. */
export function newState() {
  return {
    /** This phone in the house: { house, houseName, device, secret, name }. */
    identity: null,
    /** Every row known, by "kind/id": the newest edit of each. */
    rows: {},
    /** Every stock event known, by id: this phone's and everyone else's. */
    events: {},
    /** Rows and events made here that the cloud has not got yet. */
    unsentRows: [],
    unsentEvents: [],
    /** First scans of labels made here that the cloud has not been told about: { location, at, purpose }. */
    scans: [],
    /** The last change number seen from the server. */
    cursor: 0,
    lastSyncedAt: null,
    /** Why the last sync did not finish, in plain words. Null when it did. */
    problem: null,
    /** True once the server has said this phone is not part of the house. What is on it stays. */
    wasRemoved: false,
  };
}

/** Reads what was saved by any build: a part that is missing is left at its start value. */
export function restore(saved) {
  const state = newState();
  if (!saved || typeof saved !== 'object') return state;
  for (const key of Object.keys(state)) {
    const fits = Array.isArray(state[key]) ? Array.isArray(saved[key]) : typeof saved[key] === typeof state[key] && !Array.isArray(saved[key]);
    if (saved[key] !== undefined && saved[key] !== null && fits) state[key] = saved[key];
  }
  if (saved.identity?.device && saved.identity?.secret && saved.identity?.house) state.identity = saved.identity;
  if (typeof saved.lastSyncedAt === 'string') state.lastSyncedAt = saved.lastSyncedAt;
  if (typeof saved.problem === 'string') state.problem = saved.problem;
  return state;
}

export const isIn = (state) => Boolean(state.identity?.device && state.identity?.secret && state.identity?.house);

/** The house as it stands on this phone. */
export const houseOf = (state) => buildHouse(Object.values(state.rows), Object.values(state.events), state.scans);

/**
 * The code as the server knows it, from what was scanned or typed: 64 hex digits, with the
 * QR's mark, spaces and capitals dropped. Null when it is not a code at all, so nothing that
 * is not one is ever sent anywhere.
 */
export function cleanInvite(text) {
  let code = String(text ?? '').replace(/\s+/g, '');
  if (code.toUpperCase().startsWith(JOIN_MARK)) code = code.slice(JOIN_MARK.length);
  code = code.toLowerCase();
  return /^[0-9a-f]{64}$/.test(code) ? code : null;
}

const rowKey = (row) => `${row.kind}/${sameId(row.id)}`;

function takeIn(state, rows, events) {
  const waiting = new Set(state.unsentRows);
  for (const row of rows ?? []) {
    if (!row?.kind || !row?.id) continue;
    const held = state.rows[rowKey(row)];
    // The server has the last word: what it hands back has already won there. The one
    // exception is a row made here that is still waiting to go up, which only a newer one beats.
    if (!held || !waiting.has(rowKey(row)) || Date.parse(row.updated_at) >= Date.parse(held.updated_at)) {
      state.rows[rowKey(row)] = row;
    }
  }
  for (const event of events ?? []) {
    if (event?.id && !state.events[sameId(event.id)]) state.events[sameId(event.id)] = event;
  }
}

/** Keeps what an action made, to be sent at the next sync. */
export function keep(state, made) {
  for (const row of made?.rows ?? []) {
    state.rows[rowKey(row)] = row;
    if (!state.unsentRows.includes(rowKey(row))) state.unsentRows.push(rowKey(row));
  }
  for (const event of made?.events ?? []) {
    state.events[sameId(event.id)] = event;
    state.unsentEvents.push(sameId(event.id));
  }
  for (const scan of made?.scans ?? []) state.scans.push(scan);
}

/**
 * Takes back off the phone what an action made, when it could not be saved there. A change
 * that is not safely kept on the phone must never be sent: the server does not hand a phone
 * its own changes back, so the phone would forget it had made it.
 */
export function drop(state, made) {
  for (const row of made?.rows ?? []) {
    delete state.rows[rowKey(row)];
    state.unsentRows = state.unsentRows.filter((key) => key !== rowKey(row));
  }
  for (const event of made?.events ?? []) {
    delete state.events[sameId(event.id)];
    state.unsentEvents = state.unsentEvents.filter((id) => id !== sameId(event.id));
  }
  for (const scan of made?.scans ?? []) {
    const index = state.scans.indexOf(scan);
    if (index >= 0) state.scans.splice(index, 1);
  }
}

/**
 * The rows for the first scans waiting to go up, one for each place, written from the newest
 * copy of that place: [{ key, scans, from, row }]. `from` is the copy it was written from, and
 * `row` is null when the place needs nothing (it has since been scanned elsewhere, or is gone).
 */
function scanRows(state, now, scans) {
  const byPlace = new Map();
  for (const scan of scans) {
    const key = `location/${sameId(scan.location)}`;
    if (!byPlace.has(key)) byPlace.set(key, []);
    byPlace.get(key).push(scan);
  }
  const made = [];
  for (const [key, noted] of byPlace) {
    const held = state.rows[key];
    if (!held || held.deleted) { made.push({ key, scans: noted, from: held ?? null, row: null }); continue; }
    const data = { ...held.data };
    let changed = false;
    for (const scan of noted) {
      if (!data.first_scanned_at) { data.first_scanned_at = scan.at; changed = true; }
      if (!data.purpose && scan.purpose) { data.purpose = scan.purpose; changed = true; }
    }
    if (!changed) { made.push({ key, scans: noted, from: held, row: null }); continue; }
    // At least two thousandths later than the copy it was made from, so it is the newest edit
    // of the place: the iPhone compares edit times rounded to the thousandth, and one
    // thousandth can round to a tie, which it would ignore.
    const at = Math.max(now, Date.parse(held.updated_at) + 2);
    made.push({ key, scans: noted, from: held, row: { kind: 'location', id: held.id, data, updated_at: new Date(at).toISOString(), deleted: false } });
  }
  return made;
}

function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buffer);
  return [...buffer].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Joins the house a code is for, as a new phone with its own id and secret. The phone then
 * holds that house and nothing else. Nothing kept here is touched until the server has let
 * it in; if fetching the house then fails, the phone is in and the next sync fills it.
 */
export async function join(state, api, { invite, name }) {
  const code = cleanInvite(invite);
  if (!code) throw new CloudRefusal('inviteNotValid');
  const device = globalThis.crypto.randomUUID();
  const secret = randomHex(32);
  const deviceName = String(name ?? '').trim() || 'A phone';
  const house = await api.join(code, device, secret, deviceName);
  Object.assign(state, newState(), {
    identity: { house: house.house, houseName: house.houseName ?? 'Home', device, secret, name: deviceName },
  });
  return sync(state, api);
}

/** Sends what changed here and takes in what changed elsewhere. */
export async function sync(state, api) {
  if (!isIn(state)) throw new CloudRefusal('notAllowed');
  const { device, secret } = state.identity;
  const rows = state.unsentRows.map((key) => state.rows[key]).filter(Boolean);
  const events = state.unsentEvents.map((id) => state.events[id]).filter(Boolean);
  const chunk = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, index) => list.slice(index * BATCH, (index + 1) * BATCH));
  const rowBatches = chunk(rows);
  const eventBatches = chunk(events);
  let sentRows = 0, sentEvents = 0, received = 0;
  try {
    let cursor = state.cursor;
    let more = true;
    while (rowBatches.length > 0 || eventBatches.length > 0 || more) {
      const someRows = rowBatches.shift() ?? [];
      // Rows first: a stock change goes only once the last rows are on their way, so an item
      // is always in the cloud before a change that speaks of it.
      const someEvents = rowBatches.length === 0 ? (eventBatches.shift() ?? []) : [];
      const reply = await api.sync(device, secret, cursor, someRows, someEvents);
      // The server has these now. A stock change is kept once there, so a retry is harmless,
      // but there is no need to send it again. A row that was changed again here while this
      // call was in the air is not the one the server has: it stays waiting to go up.
      const goneRows = new Set(someRows.filter((row) => state.rows[rowKey(row)] === row).map(rowKey));
      const goneEvents = new Set(someEvents.map((event) => sameId(event.id)));
      state.unsentRows = state.unsentRows.filter((key) => !goneRows.has(key));
      state.unsentEvents = state.unsentEvents.filter((id) => !goneEvents.has(id));
      sentRows += someRows.length;
      sentEvents += someEvents.length;
      received += (reply.rows?.length ?? 0) + (reply.events?.length ?? 0);
      takeIn(state, reply.rows, reply.events);
      cursor = reply.seq;
      state.cursor = cursor;
      more = Boolean(reply.more);
    }
    // First scans of labels go last: by now this phone has the newest copy of every place,
    // so the row it writes keeps whatever the iPhone changed about the place meanwhile.
    if (state.scans.length > 0) {
      // Only the scans noted so far: one noted while this call is in the air waits for the next sync.
      const made = scanRows(state, Date.now(), [...state.scans]);
      const rows = made.map((each) => each.row).filter(Boolean);
      let reply = null;
      if (rows.length > 0) reply = await api.sync(device, secret, state.cursor, rows, []);
      const written = new Set();
      for (const each of made) {
        // A place edited here while its scan was in the air keeps that edit: the scan is
        // written again, on top of it, at the next sync.
        if (each.row && state.rows[each.key] !== each.from) continue;
        if (each.row) state.rows[each.key] = each.row;
        for (const scan of each.scans) written.add(scan);
      }
      if (reply) {
        takeIn(state, reply.rows, reply.events);
        state.cursor = reply.seq;
        sentRows += rows.length;
        received += (reply.rows?.length ?? 0) + (reply.events?.length ?? 0);
      }
      state.scans = state.scans.filter((scan) => !written.has(scan));
    }
    state.lastSyncedAt = new Date().toISOString();
    state.problem = null;
    state.wasRemoved = false;
    return { sentRows, sentEvents, received };
  } catch (error) {
    const refusal = error instanceof CloudRefusal ? error : new CloudRefusal('server');
    state.problem = refusal.message;
    // The server refusing this phone means it was removed from the house.
    if (refusal.code === 'notAllowed') state.wasRemoved = true;
    throw refusal;
  }
}

/**
 * Backroom's section of the Supabase project, called over HTTPS. Every call is one POST to a
 * `backroom_…` function. The project's public key identifies the project and opens nothing
 * by itself; the phone's own id and secret go in the body, never in the address or a header.
 */
export function cloudApi({ baseUrl, publicKey, fetch = globalThis.fetch }) {
  async function call(name, body) {
    let response;
    try {
      response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: publicKey, Authorization: `Bearer ${publicKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        // Nothing about this is cached or sent with cookies. A call that hangs is given up on.
        cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch (error) {
      throw new CloudRefusal(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timedOut' : 'offline');
    }
    let answer = null;
    try { answer = await response.json(); } catch { answer = null; }
    if (!response.ok) {
      const code = {
        'backroom: not allowed': 'notAllowed', 'backroom: invite not valid': 'inviteNotValid',
        'backroom: too much': 'tooMuch', 'backroom: bad request': 'badRequest',
      }[answer?.message] ?? 'server';
      throw new CloudRefusal(code);
    }
    if (!answer || typeof answer !== 'object') throw new CloudRefusal('server');
    return answer;
  }
  return {
    async join(invite, device, secret, name) {
      const reply = await call('backroom_join', { p_invite: invite, p_device: device, p_secret: secret, p_device_name: name });
      if (!reply.house) throw new CloudRefusal('server');
      return { house: reply.house, houseName: reply.house_name ?? 'Home' };
    },
    async sync(device, secret, since, rows, events) {
      const reply = await call('backroom_sync', { p_device: device, p_secret: secret, p_since: since, p_records: rows, p_events: events });
      if (typeof reply.seq !== 'number') throw new CloudRefusal('server');
      return { seq: reply.seq, more: Boolean(reply.more), rows: reply.records ?? [], events: reply.events ?? [] };
    },
    async devicesOf(device, secret) {
      const reply = await call('backroom_devices', { p_device: device, p_secret: secret });
      return (reply.devices ?? []).map((each) => ({ id: each.id, name: each.name ?? 'A phone', isThisPhone: Boolean(each.is_me) }));
    },
    /** A one-time code for another phone to join this phone's house with. It works once, for ten minutes. */
    async invite(device, secret) {
      const reply = await call('backroom_make_invite', { p_device: String(device).toLowerCase(), p_secret: secret });
      if (typeof reply.invite !== 'string' || !reply.invite) throw new CloudRefusal('server');
      return { code: reply.invite, expiresAt: typeof reply.expires_at === 'string' ? reply.expires_at : null };
    },
    /** Takes a phone out of the house. It is refused from then on, and is told so at its next sync. */
    async removeDevice(device, secret, target) {
      await call('backroom_remove_device', { p_device: String(device).toLowerCase(), p_secret: secret, p_target: String(target).toLowerCase() });
    },
    /** Sends a picture: its name, a small copy for lists and the picture, each as base64 text. */
    async putPhoto(device, secret, name, thumb, image) {
      await call('backroom_photo_put', { p_device: String(device).toLowerCase(), p_secret: secret, p_name: name, p_thumb: thumb, p_image: image });
    },
    /** A picture's small copy (or its medium one) as a data address a page can show. Null when the cloud has none. */
    async photo(device, secret, name, full = false) {
      const reply = await call('backroom_photo_get', { p_device: device, p_secret: secret, p_name: name, p_full: full });
      if (reply.missing || typeof reply.data !== 'string') return null;
      return `data:image/jpeg;base64,${reply.data.replace(/\s+/g, '')}`;
    },
  };
}
