// For the tests, and for trying the screens out with nobody's real house ("?demo").
// It never touches the network.
//
// A stand-in for the server that lives in memory and keeps to the same rules as the real one
// (and as the iPhone's own stand-in): the newest edit of a row wins, a stock change is kept
// once however often it is sent, every stored change gets the next number, a phone gets
// others' changes after the number it gives, and a phone that lost an edit is handed the winner.
import { CloudRefusal } from './sync.js';

const randomUUID = () => globalThis.crypto.randomUUID();

export class FakeCloud {
  houses = new Map();      // house id -> { name, rows: Map, events: Map }
  devices = new Map();     // device id -> { house, secret, name, removed }
  invites = new Map();     // code -> house id
  photos = new Map();      // house id / picture name -> { thumb, image }
  seq = 0;
  calls = 0;
  eventsReceived = 0;
  offline = false;
  /** Lets one phone in, then loses the signal: the next call fails. */
  offlineAfterJoin = false;
  loseNextReply = false;
  log = [];                // what each sync call carried, for tests about order and size

  #member(device, secret) {
    const known = this.devices.get(device);
    if (!known || known.secret !== secret || known.removed) throw new CloudRefusal('notAllowed');
    return known;
  }

  /** Test only: the web app never makes a house, it joins one made on an iPhone. */
  createHouse(device, secret, name, houseName = 'Home') {
    const house = randomUUID();
    this.houses.set(house, { name: houseName, rows: new Map(), events: new Map() });
    this.devices.set(device, { house, secret, name, removed: false });
    return { house, houseName };
  }

  makeInvite(device, secret) {
    const known = this.#member(device, secret);
    const code = (randomUUID() + randomUUID()).replaceAll('-', '');
    this.invites.set(code, known.house);
    return code;
  }

  async join(invite, device, secret, name) {
    if (this.offline) throw new CloudRefusal('offline');
    const house = this.invites.get(invite);
    this.invites.delete(invite);
    if (!house || this.devices.has(device) || !/^[0-9a-f]{64}$/.test(secret)) throw new CloudRefusal('inviteNotValid');
    this.devices.set(device, { house, secret, name, removed: false });
    if (this.offlineAfterJoin) {
      this.offlineAfterJoin = false;
      this.offline = true;
    }
    return { house, houseName: this.houses.get(house).name };
  }

  async devicesOf(device, secret) {
    if (this.offline) throw new CloudRefusal('offline');
    const known = this.#member(device, secret);
    return [...this.devices.entries()]
      .filter(([, each]) => each.house === known.house && !each.removed)
      .map(([id, each]) => ({ id, name: each.name, isThisPhone: id === device }));
  }

  remove(target) { this.devices.get(target).removed = true; }

  // ---- what the page itself calls, shaped like the real cloud's answers ----

  async invite(device, secret) {
    if (this.offline) throw new CloudRefusal('offline');
    return { code: this.makeInvite(device, secret), expiresAt: new Date(Date.now() + 600_000).toISOString() };
  }

  async removeDevice(device, secret, target) {
    if (this.offline) throw new CloudRefusal('offline');
    const known = this.#member(device, secret);
    const other = this.devices.get(String(target).toLowerCase());
    // As the real one: a phone that is not in this house (or is already out) is simply not matched.
    if (!other || other.house !== known.house || other.removed) throw new CloudRefusal('notAllowed');
    other.removed = true;
  }

  async putPhoto(device, secret, name, thumb, image) {
    if (this.offline) throw new CloudRefusal('offline');
    const known = this.#member(device, secret);
    this.photos.set(`${known.house}/${String(name).toLowerCase()}`, { thumb, image });
  }

  async photo(device, secret, name, full = false) {
    if (this.offline) throw new CloudRefusal('offline');
    const known = this.#member(device, secret);
    const kept = this.photos.get(`${known.house}/${String(name).toLowerCase()}`);
    return kept ? `data:image/jpeg;base64,${full ? kept.image : kept.thumb}` : null;
  }

  async sync(device, secret, since, rows, events) {
    if (this.offline) throw new CloudRefusal('offline');
    const known = this.#member(device, secret);
    if (rows.length + events.length > 500) throw new CloudRefusal('tooMuch');
    if (events.some((event) => JSON.stringify(event).length > 2048)) throw new CloudRefusal('badRequest');
    this.calls += 1;
    this.eventsReceived += events.length;
    this.log.push({ device, rows: rows.length, events: events.length });
    const house = this.houses.get(known.house);
    const lost = [];
    for (const row of rows) {
      const key = `${row.kind}/${row.id.toLowerCase()}`;
      const held = house.rows.get(key);
      if (held && Date.parse(row.updated_at) <= Date.parse(held.row.updated_at)) {
        if (held.from !== device) lost.push(held.row);
        continue;
      }
      house.rows.set(key, { row: structuredClone(row), seq: ++this.seq, from: device });
    }
    for (const event of events) {
      const key = event.id.toLowerCase();
      if (!house.events.has(key)) house.events.set(key, { event: structuredClone(event), seq: ++this.seq, from: device });
    }
    if (this.loseNextReply) {
      this.loseNextReply = false;
      throw new CloudRefusal('timedOut');
    }
    // One small page of what is new, in order, so paging is always exercised.
    const fresh = [
      ...[...house.rows.values()].map((each) => ({ ...each, isRow: true })),
      ...[...house.events.values()].map((each) => ({ ...each, isRow: false })),
    ].filter((each) => each.seq > since).sort((left, right) => left.seq - right.seq);
    const page = fresh.slice(0, 3);
    return {
      seq: page.at(-1)?.seq ?? since,
      more: fresh.length > page.length,
      rows: [...page.filter((each) => each.isRow && each.from !== device).map((each) => structuredClone(each.row)), ...lost],
      events: page.filter((each) => !each.isRow && each.from !== device).map((each) => structuredClone(each.event)),
    };
  }
}
