// A made-up house in a stand-in cloud, for trying the screens out ("?demo" on the address).
// Nothing here reaches the real cloud, and nothing is saved when the page closes.
import { FakeCloud } from './core/fake-cloud.js';

export const DEMO_CODE = '0123456789abcdef'.repeat(4);

export function demoCloud() {
  const cloud = new FakeCloud();
  const id = () => globalThis.crypto.randomUUID();
  const device = id();
  const secret = 'ab'.repeat(32);
  const { house } = cloud.createHouse(device, secret, 'The iPhone', 'Demo house');
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const row = (kind, data) => ({ kind, id: id(), data, updated_at: at, deleted: false });
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  const pantry = row('area', { name: 'Pantry' });
  const pantryA = row('shelf', { area: pantry.id, letter: 'A' });
  const garage = row('area', { name: 'Garage' });
  const garageB = row('shelf', { area: garage.id, letter: 'B', nickname: 'Workbench' });
  const loose = row('area', { name: 'Loose bins' });
  const looseBB = row('shelf', { area: loose.id, letter: 'BB' });
  const place = (shelf, number, purpose, more = {}) =>
    row('location', { shelf: shelf.id, number, needs_reprint: false, ...(purpose ? { purpose, first_scanned_at: at } : {}), ...more });
  const a1 = place(pantryA, 1, 'shelfSpot');
  const a2 = place(pantryA, 2, 'shelfSpot');
  const a3 = place(pantryA, 3, null);
  const b4 = place(garageB, 4, 'shelfSpot');
  const bb1 = place(looseBB, 1, 'bin', { nickname: 'Hockey gear', parked_at: b4.id });
  const bb2 = place(looseBB, 2, 'bin');
  const thing = (name, unit, category, details = '') => row('item', { name, unit, category, details, created_at: at });
  const beans = thing('Canned beans', 'cans', 'Food & pantry', "Bush's, 16 oz");
  const jars = thing('Mason jars, quart', 'jars', 'Kitchen', 'Ball, wide mouth');
  const tape = thing('Duct tape', 'rolls', 'Tools & hardware', 'Silver, 2 inch');
  const gear = thing('Hockey gear', 'set', 'Sports & camping', 'Helmet, 2 sticks, skates, gloves');
  const event = (kind, lines) => {
    const eventId = id();
    return { id: eventId, group: eventId, at, kind, device, lines };
  };
  cloud.sync(device, secret, 0,
    [pantry, pantryA, garage, garageB, loose, looseBB, a1, a2, a3, b4, bb1, bb2, beans, jars, tape, gear],
    [event('baseline', [
      { item: beans.id, location: a1.id, delta: 2, expires_on: day(3) },
      { item: beans.id, location: a1.id, delta: 10, expires_on: day(60) },
      { item: jars.id, location: a1.id, delta: 6 },
      { item: jars.id, location: a2.id, delta: 4 },
      { item: tape.id, location: b4.id, delta: 3 },
      { item: gear.id, location: bb1.id, delta: 1 },
    ])]);
  cloud.invites.set(DEMO_CODE, house);
  return cloud;
}
