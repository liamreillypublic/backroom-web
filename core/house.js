// The house as the web app sees it.
//
// It is built from exactly what the iPhone app sends to the cloud: rows (areas, shelves,
// locations, items) and stock events (which batches went up or down, and by how much).
// Nothing here talks to the network or the screen; it only works out what is where.
//
// The rule that makes every phone agree: for an item at a location, the count is what all
// the events for it add up to, in whatever order they arrived, and never less than none.
// When they add up to less than none (two people each took the last one), it shows none
// and the location "needs a count".

export const LOOSE_AREA = 'Loose bins';
/** What a whole bin is "counted" in. There is always one: it is described, not counted. */
export const WHOLE_BIN_UNIT = 'set';
export const MAX_QUANTITY = 999999;
const LABEL_PREFIX = 'BR1:';

/** Ids are compared without regard to capitals: the iPhone writes them in capitals, the server in small letters. */
export const sameId = (text) => String(text ?? '').toLowerCase();

/** What two names are compared by: capitals, accents, spacing and curly quote marks do not matter. */
export function nameKey(text) {
  return String(text ?? '')
    .split(/\s+/).filter(Boolean).join(' ')
    .replace(/[’‘ʼ′]/g, "'")
    .replace(/[“”]/g, '"')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** The text inside a label's QR code: the mark and the location's id as 32 hex digits. */
export function labelText(locationId) {
  return LABEL_PREFIX + sameId(locationId).replaceAll('-', '').toUpperCase();
}

/** The location id a scanned (or pasted) code is for, or null when it is not a Backroom label. */
export function readLabel(scanned) {
  const text = String(scanned ?? '').trim().toUpperCase();
  if (!text.startsWith(LABEL_PREFIX)) return null;
  const hex = text.slice(LABEL_PREFIX.length).replaceAll('-', '');
  if (!/^[0-9A-F]{32}$/.test(hex)) return null;
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-').toLowerCase();
}

/**
 * A typed address: words for the area, then the shelf's letters and the place's number run
 * together ("pantry a2"). Letters and a number alone ("bb12") mean a bin with no location.
 * Null unless the whole address is there.
 */
export function parseAddress(text) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const last = words.at(-1);
  if (!last) return null;
  const match = /^([A-Za-z]{1,6})([0-9]{1,6})$/.exec(last);
  if (!match || Number(match[2]) < 1) return null;
  return { area: words.slice(0, -1).join(' '), shelf: match[1].toUpperCase(), number: Number(match[2]) };
}

const byDay = (left, right) => {
  // Soonest date first; the batch with no date last.
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : 1;
};

/**
 * Builds the house from rows and stock events. The newest edit of a row wins, an event
 * counts once however often it is given, and neither list has to be in any order.
 *
 * `scans` are first scans of labels made on this phone that the cloud has not been told
 * about yet ({ location, at, purpose }). They show at once; the row itself is written at the
 * next sync, from the newest copy of the place.
 */
/** Shelf letters in the iPhone's order: A to Z, then AA, AB ... A longer name always comes after a shorter one. */
const byLetter = (left, right) => {
  const [one, other] = [String(left).toUpperCase(), String(right).toUpperCase()];
  return one.length - other.length || (one < other ? -1 : one > other ? 1 : 0);
};

export function buildHouse(rows, events, scans = []) {
  // ---- rows: the newest edit of each, and nothing that has been deleted ----
  const newest = new Map();
  for (const row of rows ?? []) {
    const key = `${row.kind}/${sameId(row.id)}`;
    const held = newest.get(key);
    if (!held || Date.parse(row.updated_at) > Date.parse(held.updated_at)) newest.set(key, row);
  }
  for (const scan of scans ?? []) {
    const key = `location/${sameId(scan.location)}`;
    const row = newest.get(key);
    if (!row || row.deleted) continue;
    const data = { ...row.data };
    if (!data.first_scanned_at) data.first_scanned_at = scan.at;
    if (!data.purpose && scan.purpose) data.purpose = scan.purpose;
    newest.set(key, { ...row, data });
  }
  const live = (kind) => [...newest.values()].filter((row) => row.kind === kind && !row.deleted);
  const areaById = new Map(live('area').map((row) => [sameId(row.id), { id: sameId(row.id), name: row.data?.name ?? '', row }]));
  const shelfById = new Map();
  for (const row of live('shelf')) {
    const area = areaById.get(sameId(row.data?.area));
    if (area) {
      shelfById.set(sameId(row.id), {
        id: sameId(row.id), area, areaId: area.id, areaName: area.name,
        letter: String(row.data?.letter ?? ''), nickname: row.data?.nickname ?? null, row,
      });
    }
  }
  const locationById = new Map();
  for (const row of live('location')) {
    const shelf = shelfById.get(sameId(row.data?.shelf));
    if (!shelf) continue;
    const isLoose = nameKey(shelf.area.name) === nameKey(LOOSE_AREA);
    const number = Number(row.data?.number ?? 0);
    locationById.set(sameId(row.id), {
      id: sameId(row.id),
      address: isLoose ? `${shelf.letter}${number}` : `${shelf.area.name} ${shelf.letter}${number}`,
      areaName: shelf.area.name, areaId: shelf.area.id, shelfId: shelf.id, shelfLetter: shelf.letter, number, isLoose,
      purpose: row.data?.purpose ?? null,
      nickname: row.data?.nickname ?? null,
      firstScannedAt: row.data?.first_scanned_at ?? null,
      labelPrintedAt: row.data?.label_printed_at ?? null,
      needsReprint: row.data?.needs_reprint === true,
      parkedAt: row.data?.parked_at ? sameId(row.data.parked_at) : null,
      row,
    });
  }
  const itemById = new Map();
  for (const row of live('item')) {
    itemById.set(sameId(row.id), {
      id: sameId(row.id),
      name: row.data?.name ?? '', unit: row.data?.unit ?? 'each', category: row.data?.category ?? 'Other',
      details: row.data?.details ?? '', barcode: row.data?.barcode ?? null, photo: row.data?.photo ?? null,
      // Exactly "set", as the iPhone marks one. "Set" or "sets" is a counted thing, there and here.
      isWholeBin: row.data?.unit === WHOLE_BIN_UNIT,
      row,
    });
  }
  const placeOrder = (left, right) =>
    nameKey(left.areaName).localeCompare(nameKey(right.areaName))
    || byLetter(left.shelfLetter, right.shelfLetter) || left.number - right.number;
  const locations = [...locationById.values()].sort(placeOrder);
  const areas = [...areaById.values()].sort((left, right) => nameKey(left.name).localeCompare(nameKey(right.name)));

  // ---- stock: every event once, in time order ----
  const seen = new Map();
  for (const event of events ?? []) if (event?.id && !seen.has(sameId(event.id))) seen.set(sameId(event.id), event);
  const ordered = [...seen.values()].sort((left, right) =>
    Date.parse(left.at) - Date.parse(right.at) || sameId(left.id).localeCompare(sameId(right.id)));

  const spotKey = (itemId, locationId) => `${sameId(itemId)}|${sameId(locationId)}`;
  /** For each item at each location: what its events add up to, and its batches by expiry day. */
  const spots = new Map();
  const spotFor = (itemId, locationId) => {
    const key = spotKey(itemId, locationId);
    if (!spots.has(key)) spots.set(key, { item: sameId(itemId), location: sameId(locationId), sum: 0, batches: new Map() });
    return spots.get(key);
  };
  const add = (spot, quantity, day) => spot.batches.set(day, (spot.batches.get(day) ?? 0) + quantity);
  /** Takes from the named batch first, then the others, soonest first. What the spot cannot give is not taken. */
  const take = (spot, quantity, day) => {
    let left = quantity;
    const days = [day, ...[...spot.batches.keys()].filter((other) => other !== day).sort(byDay)];
    for (const from of days) {
      if (left <= 0) break;
      const held = spot.batches.get(from) ?? 0;
      const part = Math.min(left, held);
      if (part > 0) {
        if (part === held) spot.batches.delete(from); else spot.batches.set(from, held - part);
        left -= part;
      }
    }
  };
  for (const event of ordered) {
    for (const line of event.lines ?? []) {
      const delta = Number(line.delta);
      if (!Number.isInteger(delta) || delta === 0) continue;
      const spot = spotFor(line.item, line.location);
      const day = line.expires_on ?? null;
      spot.sum += delta;
      if (delta > 0) add(spot, delta, day); else take(spot, -delta, day);
    }
  }
  // Whatever order the changes came in, the count is what they add up to, and never less than none.
  for (const spot of spots.values()) {
    const wanted = Math.max(0, spot.sum);
    const held = [...spot.batches.values()].reduce((total, quantity) => total + quantity, 0);
    if (held > wanted) take(spot, held - wanted, null);
    else if (held < wanted) add(spot, wanted - held, null);
  }

  const lineFor = (spot) => {
    const batches = [...spot.batches.entries()]
      .filter(([, quantity]) => quantity > 0)
      .map(([expiresOn, quantity]) => ({ expiresOn, quantity }))
      .sort((left, right) => byDay(left.expiresOn, right.expiresOn));
    return { quantity: batches.reduce((total, batch) => total + batch.quantity, 0), batches };
  };

  const shelves = [...shelfById.values()].sort((left, right) =>
    nameKey(left.areaName).localeCompare(nameKey(right.areaName)) || byLetter(left.letter, right.letter));

  const byName = (left, right) => nameKey(left.name).localeCompare(nameKey(right.name));
  const time = (text) => Date.parse(text) || 0;
  /** An item as a scan is told about it. */
  const known = (item) => ({ id: item.id, name: item.name, unit: item.unit, details: item.details });
  /**
   * What the iPhone's history calls one line, from the kind of change it was part of. A move is
   * "out" where it left and "in" where it arrived; a shelf scan's line is a count put right,
   * more of something that had none there, or something new.
   */
  const historyKind = (line) => {
    switch (line.event) {
      case 'add': return line.isFirst ? 'add' : 'addMore';
      case 'take': return 'take';
      case 'discard': return 'discard';
      case 'move': return line.delta < 0 ? 'moveOut' : 'moveIn';
      case 'undo': return 'undo';
      case 'shelf': return line.isFirst ? 'add' : (line.was === 0 && line.delta > 0 ? 'addMore' : 'fixCount');
      default: return 'fixCount';
    }
  };
  /**
   * The history, worked out from the stock events, oldest first: one line for each item at each
   * place an action touched, with how its count there changed and what it then was. `only`
   * keeps it to one item. A big action is several events; it is still one line for each place.
   */
  const historyLines = (only = null) => {
    const items = new Map();
    const actions = new Map();
    const lines = [];
    for (const event of ordered) {
      const spotsTouched = [];
      const net = new Map();
      for (const change of event.lines ?? []) {
        const delta = Number(change.delta);
        const itemId = sameId(change.item);
        if ((only && itemId !== only) || !Number.isInteger(delta) || delta === 0) continue;
        const place = sameId(change.location);
        const key = `${itemId}|${place}`;
        if (!net.has(key)) { net.set(key, 0); spotsTouched.push([itemId, place, key]); }
        net.set(key, net.get(key) + delta);
      }
      const group = sameId(event.group ?? event.id);
      for (const [itemId, place, key] of spotsTouched) {
        if (!items.has(itemId)) items.set(itemId, { sums: new Map(), first: group });
        const state = items.get(itemId);
        const before = state.sums.get(place) ?? 0;
        state.sums.set(place, before + net.get(key));
        // What was there before changes were kept, and a shortfall written off, are not things that happened.
        if (event.kind === 'baseline' || event.kind === 'settle') continue;
        const action = `${group}|${itemId}`;
        if (!actions.has(action)) actions.set(action, new Map());
        const touched = actions.get(action);
        if (!touched.has(place)) {
          const line = {
            event: event.kind, at: event.at, device: event.device, group, itemId, place, touched,
            delta: 0, countAfter: 0, was: Math.max(0, before), isFirst: group === state.first,
          };
          touched.set(place, line);
          lines.push(line);
        }
        const line = touched.get(place);
        line.delta += net.get(key);
        line.countAfter = Math.max(0, state.sums.get(place));
      }
    }
    return lines;
  };
  /**
   * A line of history as a screen is handed it, named as the iPhone names its own (kind, date,
   * itemName, unit, address, otherAddress, delta, countAfter), with the item and the places
   * themselves beside the words. Null when there is nothing to say: the count did not change
   * (a date did), or the item or the place is not in the house any more.
   */
  const shownLine = (line) => {
    const item = itemById.get(line.itemId);
    const location = locationById.get(line.place);
    if (!item || !location || line.delta === 0) return null;
    const other = locationById.get([...line.touched.keys()].find((place) => place !== line.place)) ?? null;
    return {
      kind: historyKind(line), event: line.event, at: line.at, date: line.at, device: line.device, group: line.group,
      item, itemName: item.name, unit: item.unit, location, address: location.address,
      other, otherAddress: other?.address ?? null, delta: line.delta, countAfter: line.countAfter,
    };
  };
  /** Every item, the one used or edited most recently first. A take or an add counts as using it. */
  const usedLastFirst = () => {
    const lastUse = new Map();
    for (const event of ordered) {
      if (event.kind === 'baseline') continue;
      for (const line of event.lines ?? []) lastUse.set(sameId(line.item), time(event.at));
    }
    const when = (item) => Math.max(time(item.row.updated_at), lastUse.get(item.id) ?? 0);
    return [...itemById.values()].sort(byName).sort((left, right) => when(right) - when(left));
  };

  const house = {
    areas, shelves, locations,
    items: [...itemById.values()].sort((left, right) => nameKey(left.name).localeCompare(nameKey(right.name))),
    events: ordered,
    location: (locationId) => locationById.get(sameId(locationId)) ?? null,
    item: (itemId) => itemById.get(sameId(itemId)) ?? null,

    /** What is at a location: one line for each item there is some of, by name. */
    stockAt(locationId) {
      const lines = [];
      for (const spot of spots.values()) {
        const item = itemById.get(spot.item);
        if (spot.location !== sameId(locationId) || !item) continue;
        const line = lineFor(spot);
        if (line.quantity > 0) lines.push({ item, ...line });
      }
      return lines.sort((left, right) => nameKey(left.item.name).localeCompare(nameKey(right.item.name)));
    },
    /** How many of an item are at a location, with its batches. */
    countAt(itemId, locationId) {
      const spot = spots.get(spotKey(itemId, locationId));
      return spot ? lineFor(spot) : { quantity: 0, batches: [] };
    },
    /** Every place an item is, in address order. */
    places(itemId) {
      const places = [];
      for (const spot of spots.values()) {
        const location = locationById.get(spot.location);
        if (spot.item !== sameId(itemId) || !location) continue;
        const line = lineFor(spot);
        if (line.quantity > 0) places.push({ location, ...line });
      }
      return places.sort((left, right) => placeOrder(left.location, right.location));
    },
    total: (itemId) => house.places(itemId).reduce((total, place) => total + place.quantity, 0),

    /** How far short the events are for an item at a location: 0 when they add up to none or more. */
    shortBy(itemId, locationId) {
      const spot = spots.get(spotKey(itemId, locationId));
      return spot && itemById.has(spot.item) ? Math.max(0, -spot.sum) : 0;
    },
    /** The items at a location whose events add up to less than none, with how far short each is. */
    shortAt(locationId) {
      return [...spots.values()]
        .filter((spot) => spot.location === sameId(locationId) && spot.sum < 0 && itemById.has(spot.item))
        .map((spot) => ({ item: itemById.get(spot.item), by: -spot.sum }));
    },
    needsCount: (locationId) => house.shortAt(locationId).length > 0,

    findByLabel: (scanned) => house.location(readLabel(scanned)),
    /** Every location a typed address names. More than one only if two areas share a name. */
    findByAddress(text) {
      const typed = parseAddress(text);
      if (!typed) return [];
      const area = nameKey(typed.area === '' ? LOOSE_AREA : typed.area);
      return locations.filter((location) =>
        nameKey(location.areaName) === area && location.shelfLetter.toUpperCase() === typed.shelf && location.number === typed.number);
    },
    /** For a bin with no place of its own: the location it is sitting at, if anyone has said. */
    parkedAt: (locationId) => locationById.get(locationById.get(sameId(locationId))?.parkedAt) ?? null,
    binsAt: (locationId) => locations.filter((location) => location.parkedAt === sameId(locationId)),

    /** Items whose name, details, category or barcode hold what was typed, each with where it is. */
    search(query) {
      const wanted = nameKey(query);
      if (!wanted) return [];
      return house.items
        .filter((item) => [item.name, item.details, item.category, item.barcode].some((text) => nameKey(text).includes(wanted)))
        .map((item) => ({ item, places: house.places(item.id) }));
    },

    /**
     * Dated batches that have gone off, or will within `days` days of `today` ("YYYY-MM-DD"),
     * soonest first, each with where it is. The day something expires is its last good day.
     * A whole bin is described, not counted, so it has no date to go off.
     */
    expiring(today, days = 7) {
      const [year, month, date] = String(today).split('-').map(Number);
      const until = new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
      const lines = [];
      for (const spot of spots.values()) {
        const item = itemById.get(spot.item);
        const location = locationById.get(spot.location);
        if (!item || !location || item.isWholeBin) continue;
        for (const batch of lineFor(spot).batches) {
          if (batch.expiresOn && batch.expiresOn <= until) {
            lines.push({ item, location, expiresOn: batch.expiresOn, quantity: batch.quantity, expired: batch.expiresOn < today });
          }
        }
      }
      return lines.sort((left, right) =>
        byDay(left.expiresOn, right.expiresOn) || placeOrder(left.location, right.location)
        || nameKey(left.item.name).localeCompare(nameKey(right.item.name)));
    },

    /** The newest stock changes: one line for each item at each place a change touched. */
    history(limit = 20) {
      const lines = [];
      for (const event of [...ordered].reverse()) {
        if (event.kind === 'baseline') continue;
        const order = [];
        const net = new Map();
        for (const line of event.lines ?? []) {
          const key = spotKey(line.item, line.location);
          if (!net.has(key)) { net.set(key, 0); order.push([sameId(line.item), sameId(line.location), key]); }
          net.set(key, net.get(key) + Number(line.delta));
        }
        for (const [itemId, locationId, key] of order) {
          const item = itemById.get(itemId);
          const location = locationById.get(locationId);
          if (!item || !location || net.get(key) === 0) continue;
          lines.push({ kind: event.kind, at: event.at, device: event.device, group: sameId(event.group ?? event.id), item, location, delta: net.get(key) });
          if (lines.length >= limit) return lines;
        }
      }
      return lines;
    },

    // ---- one item's page ----

    /**
     * Everything that has happened to one item, newest first, as its page on the iPhone lists
     * it: one line for each place an action touched, with the count there afterwards.
     *
     * `kind` is the iPhone's word for the line: add (the first there ever was of it), addMore,
     * take, discard, moveOut, moveIn, fixCount or undo. `event` is the kind of the change it
     * came from, `address` where, `otherAddress` the other end of a move, `delta` how the count
     * changed, `countAfter` what it then was and `date` when. What was there before changes were
     * kept, a shortfall written off and a changed date are not lines: none of them changed a
     * count that showed.
     */
    historyOf(itemId, limit = 50) {
      const wanted = sameId(itemId);
      if (!itemById.has(wanted) || !(limit > 0)) return [];
      const shown = [];
      // Newest action first, and within one action the place touched last first (a move reads in, then out).
      for (const line of historyLines(wanted).reverse()) {
        const entry = shownLine(line);
        if (entry) shown.push(entry);
        if (shown.length >= limit) break;
      }
      return shown;
    },
    /** Where an item was last added, taken or moved: says where something with none left used to be. */
    lastAddress: (itemId) => house.historyOf(itemId, 1)[0]?.address ?? null,
    /**
     * What has been added at a location since a moment (an ISO time, or milliseconds), newest
     * first, as lines of history. This is the running list while several things are put on one
     * location after one scan.
     */
    addedAt(locationId, since) {
      const place = sameId(locationId);
      const from = typeof since === 'number' ? since : time(since);
      return historyLines().reverse()
        .filter((line) => line.place === place && time(line.at) >= from)
        .map(shownLine)
        .filter((entry) => entry && (entry.kind === 'add' || entry.kind === 'addMore'));
    },
    /** Other things of the same category that there are some of, by name: "More in ..." on an item's page. */
    othersLike(itemId, limit = 6) {
      const item = itemById.get(sameId(itemId));
      if (!item || !(limit > 0)) return [];
      return house.items
        .filter((other) => other.id !== item.id && other.category === item.category && house.total(other.id) > 0)
        .slice(0, limit);
    },
    /**
     * The counted item a name is already in the house as: capitals and spacing do not matter.
     * The oldest, when two share the name. A whole bin's entry is never the answer: counted
     * things are never "more of" it.
     */
    itemNamed(name) {
      const key = nameKey(name);
      if (!key) return null;
      const made = (item) => time(item.row.data?.created_at) || time(item.row.updated_at);
      return [...itemById.values()]
        .filter((item) => !item.isWholeBin && nameKey(item.name) === key)
        .sort((left, right) => made(left) - made(right))[0] ?? null;
    },

    // ---- a whole bin ----

    /** The entries for a whole bin ("Mugs", "Hockey gear") that are at a location, by name. */
    wholeBinsAt: (locationId) => house.stockAt(locationId).map((line) => line.item).filter((item) => item.isWholeBin),
    /**
     * The whole-bin entries already at a location that one about to be recorded as `name` might
     * be the same bin as. Empty when one there already has that name (it is simply brought up
     * to date) or when there are none.
     */
    wholeBinsToAskAbout(locationId, name) {
      const here = house.wholeBinsAt(locationId);
      return here.some((item) => nameKey(item.name) === nameKey(name)) ? [] : here;
    },

    // ---- a shelf scan ----

    /**
     * What a shelf scan of a location is told: the counted things the house says are there, by
     * name, with how many; and every other item, most recently used first. Whole-bin entries
     * are in neither list: they are described, not counted.
     */
    shelfKnown(locationId) {
      const lines = house.stockAt(locationId).filter((line) => !line.item.isWholeBin);
      const here = new Set(lines.map((line) => line.item.id));
      return {
        here: lines.map((line) => ({ item: known(line.item), count: line.quantity })),
        elsewhere: usedLastFirst().filter((item) => !here.has(item.id) && !item.isWholeBin).map(known),
      };
    },
    /**
     * The list a shelf scan puts in front of the person: what the photo showed against what
     * the house has at the location. Looking only.
     *
     * `scan.sightings` are { match, name, unit, category, details, count, isRough, box }.
     * In the order seen: things already here (kind "counted", with how many there `was`),
     * things the house knows that had none here ("arrived") and things that are new ("new",
     * with the `draft` it would be made from). Then, by name, what is here that the photo did
     * not show ("notSeen"). Whole-bin entries are left out of all of it. `wantsPicture` is true
     * when the shelf photo should give the thing its picture: it was seen, the scan said
     * where, and it has none yet.
     */
    shelfLines(locationId, scan) {
      if (!locationById.has(sameId(locationId))) return [];
      const here = house.stockAt(locationId).filter((line) => !line.item.isWholeBin);
      const wasHere = new Map(here.map((line) => [line.item.id, line.quantity]));
      // Two sightings of one item (matched once, named once) are one line.
      const seen = [];
      for (const sighting of scan?.sightings ?? []) {
        if (!(sighting.count >= 1)) continue;
        const matched = sighting.match ? itemById.get(sameId(sighting.match)) : null;
        const item = matched && !matched.isWholeBin ? matched : house.itemNamed(sighting.name);
        const same = seen.find((other) => (item
          ? other.item?.id === item.id
          : !other.item && nameKey(other.sighting.name) === nameKey(sighting.name)));
        if (same) {
          same.sighting.count = Math.min(same.sighting.count + sighting.count, MAX_QUANTITY);
          same.sighting.isRough = same.sighting.isRough || Boolean(sighting.isRough);
          // Its picture comes from the first place it could be seen.
          same.sighting.box = same.sighting.box ?? sighting.box ?? null;
        } else {
          seen.push({ item: item ?? null, sighting: { ...sighting, isRough: Boolean(sighting.isRough), box: sighting.box ?? null } });
        }
      }
      const lines = seen.map(({ item, sighting }) => {
        if (!item) {
          const unit = sighting.unit ?? 'each';
          const draft = { name: sighting.name, unit, category: sighting.category ?? 'Other', details: sighting.details ?? '' };
          return {
            id: globalThis.crypto.randomUUID(), kind: 'new', was: 0, item: null, draft, name: sighting.name, unit,
            seen: sighting.count, isRough: sighting.isRough, box: sighting.box, wantsPicture: Boolean(sighting.box),
          };
        }
        const was = wasHere.get(item.id) ?? 0;
        return {
          id: item.id, kind: was > 0 ? 'counted' : 'arrived', was, item, draft: null, name: item.name, unit: item.unit,
          seen: sighting.count, isRough: sighting.isRough, box: sighting.box, wantsPicture: Boolean(sighting.box) && !item.photo,
        };
      });
      const seenIds = new Set(seen.map((each) => each.item?.id).filter(Boolean));
      for (const line of here) {
        if (seenIds.has(line.item.id)) continue;
        lines.push({
          id: line.item.id, kind: 'notSeen', was: line.quantity, item: line.item, draft: null, name: line.item.name,
          unit: line.item.unit, seen: 0, isRough: false, box: null, wantsPicture: false,
        });
      }
      return lines;
    },
  };
  return house;
}
