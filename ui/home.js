// Home (find something, scan a label, the last change, what happened lately) and Expired.
import { app, el, house, me, today, header, thumb, undoRow, whereBox, openLocation, push, batchWords, daysLeft, purposeWords, plural } from './kit.js';
import { rules } from './rules.js';
import { openHere } from './location.js';

export function placeLine(current, item, place) {
  const host = current.parkedAt(place.location.id);
  return el('button', {
    class: 'row place', dataset: { address: place.location.address },
    // One item at one place: scan that place's label, then say how many, as on the iPhone.
    // A whole bin's entry is described, not counted: its place just opens, for looking.
    onclick: () => (item.isWholeBin ? openLocation(place.location, false) : push({ kind: 'count', item: item.id, location: place.location.id })),
  },
    el('span', { class: 'address', text: place.location.address }),
    el('span', { class: 'grow small', text: [place.location.nickname, host && `on ${host.address}`].filter(Boolean).join(' · ') }),
    el('span', { class: 'count', text: item.isWholeBin ? '1 set' : `${place.quantity} ${item.unit}` }));
}

function searchResults(current) {
  if (!app.query.trim()) return [];
  const found = rules.search(current, app.query);
  if (found.items.length === 0 && found.locations.length === 0) return [el('p', { class: 'note', id: 'no-hits', text: 'Nothing matches.' })];
  return [
    ...found.items.slice(0, 30).map((hit) =>
      el('section', { class: 'card hit', dataset: { item: hit.item.name } },
        el('button', { class: 'row', dataset: { open: hit.item.name }, 'aria-label': `${hit.item.name}, ${hit.total} ${hit.item.unit}, details`, onclick: () => push({ kind: 'item', id: hit.item.id }) },
          thumb(hit.item),
          el('div', { class: 'grow' }, el('p', { class: 'strong', text: hit.item.name }), hit.item.details && el('p', { class: 'small', text: hit.item.details })),
          el('span', { class: 'count', text: hit.item.isWholeBin ? '' : `${hit.total} ${hit.item.unit}` })),
        hit.places.map((place) => placeLine(current, hit.item, place)),
        hit.total === 0 && el('p', { class: 'note', text: hit.lastAddress ? `0, none left · last in ${hit.lastAddress}` : '0, none left' }))),
    found.locations.length > 0 && el('section', { class: 'card', id: 'found-locations' },
      el('h2', { text: 'Locations' }),
      found.locations.slice(0, 30).map((location) => {
        const things = current.stockAt(location.id).length;
        return el('button', { class: 'row place', dataset: { address: location.address }, onclick: () => openLocation(location, false) },
          el('span', { class: 'address', text: location.address }),
          el('span', { class: 'grow small', text: [purposeWords(location.purpose), location.nickname].filter(Boolean).join(' · ') }),
          things > 0 && el('span', { class: 'count', text: plural(things, 'item') }));
      })),
  ].filter(Boolean);
}

function recentWords(line) {
  const what = { add: 'added', take: 'taken', discard: 'thrown out', fix: 'count fixed', shelf: 'shelf scan', move: 'moved', undo: 'undone', settle: 'count settled', redate: 'date changed' }[line.kind] ?? '';
  const who = line.device && String(line.device).toLowerCase() !== String(me()).toLowerCase() ? 'another phone' : '';
  return [what, who].filter(Boolean).join(', ');
}

export function recentLine(line, { withItem = true } = {}) {
  return el('div', { class: 'row recent' },
    el('span', { class: line.delta < 0 ? 'delta down' : 'delta up', 'aria-label': `${line.delta < 0 ? 'down' : 'up'} ${Math.abs(line.delta)}`, text: `${line.delta > 0 ? '+' : '−'}${Math.abs(line.delta)}` }),
    el('div', { class: 'grow' }, withItem && el('p', { class: 'strong', text: line.item.name }),
      el('p', { class: withItem ? 'small' : '', text: [line.location.address, recentWords(line)].filter(Boolean).join(' · ') })));
}

/** Extra big buttons other parts of the app put on Home (like Take by photo). */
export const homeExtras = [];

export function homeScreen(current) {
  const results = el('div', { id: 'results' }, searchResults(current));
  const rest = el('div', { id: 'home-rest', hidden: Boolean(app.query.trim()) });
  const search = el('input', { id: 'search', type: 'search', value: app.query, placeholder: 'Find something…', 'aria-label': 'Find something', autocapitalize: 'off', autocomplete: 'off', maxlength: 80 });
  search.addEventListener('input', () => {
    app.query = search.value;
    results.replaceChildren(...searchResults(house()));
    rest.hidden = Boolean(app.query.trim());
  });
  const recent = current.history(8);
  rest.append(...[
    el('section', { class: 'card' }, whereBox({
      scanWords: 'SCAN A LABEL', placeholder: 'Or type an address, like pantry a1', goWords: 'Open', ids: 'home',
      onFound: (location) => openHere(location),
    })),
    ...homeExtras.map((extra) => extra(current)),
    undoRow(current),
    el('section', { class: 'card' },
      el('h2', { text: 'Recent' }),
      recent.length === 0 && el('p', { class: 'note', text: 'Nothing yet. Scan a label to add your first item.' }),
      recent.map((line) => recentLine(line)),
      recent.length > 0 && el('p', { class: 'small', text: 'These are changes, not counts: −3 means three were taken.' })),
  ].filter(Boolean));
  return [
    header(app.state.identity?.houseName ?? 'Backroom'),
    el('main', {}, el('section', { class: 'card' }, search), results, rest),
  ];
}

export function expiredScreen(current) {
  const lines = current.expiring(today(), 7);
  const gone = lines.filter((line) => line.expired);
  const soon = lines.filter((line) => !line.expired);
  const row = (line) => el('button', {
    class: 'row place', dataset: { item: line.item.name },
    'aria-label': `${line.item.name}: ${line.quantity} ${line.item.unit}, ${line.location.address}, ${batchWords(line.expiresOn)}`,
    onclick: () => push({ kind: 'count', item: line.item.id, location: line.location.id, day: line.expiresOn }),
  },
    thumb(line.item),
    el('div', { class: 'grow' },
      el('p', { class: 'strong', text: line.item.name }),
      el('p', { class: 'small', text: `${line.quantity} ${line.item.unit} · ${line.location.address}` })),
    el('span', { class: daysLeft(line.expiresOn) < 0 ? 'small expired' : 'small', text: batchWords(line.expiresOn) }));
  return [
    header('Expired'),
    el('main', {},
      el('p', { class: 'note', text: 'Anything with an expiry date shows up here when its day passes, and a week before.' }),
      el('section', { class: 'card', id: 'expired-list' },
        el('h2', { text: 'Expired' }),
        gone.length === 0 ? el('p', { class: 'note', id: 'nothing-expired', text: 'Nothing has expired.' }) : gone.map(row)),
      el('section', { class: 'card', id: 'soon-list' },
        el('h2', { text: 'Use soon' }),
        soon.length === 0 ? el('p', { class: 'note', text: 'Nothing is about to.' }) : soon.map(row))),
  ];
}
