// The Places tab: every area, shelf and location in the house, making and changing them, and
// printing their labels.
import {
  app, el, house, header, plural, purposeWords, openLocation, render, run, did, openSheet, sheet, chooser, confirmSheet, wordsFor,
} from './kit.js';
import { rules } from './rules.js';
import { askPurpose } from './location.js';
import { settingsExtras, setPref } from './settings.js';
import { labelPages } from './labelsheet.js';
import { Refusal } from '../core/actions.js';

const says = (problem, error) => { problem.textContent = wordsFor(error, "That didn't save. Try again."); };

// ---------- making places ----------

function stepper(id, start, least, most, words) {
  let count = start;
  const label = el('span', { class: 'grow strong', id: `${id}-words`, text: words(count) });
  const change = (by) => { count = Math.min(most, Math.max(least, count + by)); label.textContent = words(count); };
  return {
    node: el('div', { class: 'row' }, label,
      el('button', { class: 'round', id: `${id}-minus`, 'aria-label': 'Fewer', text: '−', onclick: () => change(-1) }),
      el('button', { class: 'round', id: `${id}-plus`, 'aria-label': 'More', text: '+', onclick: () => change(1) })),
    read: () => count,
  };
}

const countWords = (count) => `${count} location${count === 1 ? '' : 's'}`;

function addArea() {
  const name = el('input', { id: 'area-name', placeholder: 'Area, like Garage or Closet', 'aria-label': 'Area name', maxlength: 60 });
  const count = stepper('area-count', rules.places.defaultLocationCount, 1, 99, countWords);
  sheet('Add an area', () => [
    name,
    el('p', { class: 'small', text: "It gets a shelf A to start with. Shelves don't have to be shelves: a rail, a row of bins or a wall works the same." }),
    el('label', { text: 'Locations on shelf A' }), count.node,
    el('p', { class: 'small', text: 'One for each spot or bin you want a label for. You can add more later with the + beside the shelf.' }),
  ], () => run(rules.places.addArea, { name: name.value, count: count.read() }), { confirmWords: 'Add' });
}

function addShelf(area) {
  const next = rules.places.nextShelfLetter(house(), { area: area.id });
  const letter = el('input', { id: 'shelf-letter', placeholder: `Shelf ${next}`, 'aria-label': 'Letter', autocapitalize: 'characters', maxlength: 6 });
  const count = stepper('shelf-count', rules.places.defaultLocationCount, 1, 99, countWords);
  sheet(`Add a shelf to ${area.name}`, () => [
    el('label', { for: 'shelf-letter', text: 'Letter' }), letter,
    el('p', { class: 'small', text: `Leave it empty for shelf ${next}, or type the letter you want, like J.` }),
    el('label', { text: 'Locations on the new shelf' }), count.node,
    el('p', { class: 'small', text: 'One for each spot or bin you want a label for. You can add more later with the + beside the shelf.' }),
  ], () => run(rules.places.addShelf, { area: area.id, locationCount: count.read(), letter: letter.value.trim() || null }), { confirmWords: 'Add' });
}

function addLooseBins() {
  const letters = el('input', { id: 'bins-letters', placeholder: rules.places.looseLetters, 'aria-label': 'Letters on the label', autocapitalize: 'characters', maxlength: 6 });
  const count = el('input', { id: 'bins-count', inputmode: 'numeric', pattern: '[0-9]*', placeholder: 'How many', 'aria-label': 'How many bins', maxlength: 3 });
  const preview = el('p', { class: 'small', id: 'bins-preview' });
  const plan = () => rules.places.looseBinsPlan(house(), { letters: letters.value, count: count.value });
  const paint = () => { preview.textContent = plan().words; };
  letters.addEventListener('input', paint);
  count.addEventListener('input', () => { count.value = count.value.replace(/\D/g, ''); paint(); });
  sheet('Bins with no location', () => {
    paint();
    return [
      el('label', { for: 'bins-letters', text: 'Letters on the label' }), letters,
      el('p', { class: 'small', text: "Each bin's label reads these letters and its number, like BB1. Use other letters for another set of bins." }),
      el('label', { for: 'bins-count', text: 'How many bins' }), count, preview,
      el('p', { class: 'small', text: "These bins aren't kept in one place, so there's no area or shelf in their name. Print their labels, stick one on each bin, and scan it like any other label." }),
    ];
  }, () => {
    const made = plan();
    if (!made.ok) throw new Refusal(made.words);
    return run(rules.places.addLooseBins, { count: made.count, letters: letters.value });
  }, { confirmWords: 'Add' });
}

// ---------- changing places ----------

/** After a change that puts old names on printed labels: say so, and offer to print the new ones. */
async function noteStaleLabels() {
  const words = rules.labels.staleNotice(house());
  if (!words) return;
  if (await confirmSheet('Labels out of date', words, 'Reprint', { danger: false })) printLabels({ kind: 'needsReprint' });
}

function textSheet({ title, label, value, placeholder, note, save, after = null, numeric = false }) {
  const box = el('input', { id: 'edit-text', value, placeholder, 'aria-label': label, maxlength: 60, ...(numeric ? { inputmode: 'numeric', pattern: '[0-9]*' } : {}) });
  sheet(title, () => [el('label', { for: 'edit-text', text: label }), box, note && el('p', { class: 'small', text: note })], () => save(box.value), { after });
}

function areaMenu(area) {
  chooser(area.name, null, [
    ['area-rename', 'Rename', () => textSheet({
      title: 'Rename area', label: 'Area name', value: area.name, placeholder: 'Area name', note: 'Every address in this area changes to the new name.',
      save: (name) => run(rules.places.renameArea, { area: area.id, name }), after: noteStaleLabels,
    })],
    ['area-delete', 'Delete', () => remove(`Delete ${area.name}?`, house().shelves.some((shelf) => shelf.areaId === area.id), rules.places.deleteArea, { area: area.id }), { danger: true }],
  ], { id: 'area-menu' });
}

function shelfMenu(shelf) {
  chooser(`Shelf ${shelf.letter} in ${shelf.areaName}`, null, [
    ['shelf-print', 'Print this shelf', () => printLabels({ kind: 'shelf', id: shelf.id })],
    ['shelf-nickname', 'Nickname', () => textSheet({
      title: 'Shelf nickname', label: `Nickname for shelf ${shelf.letter}`, value: shelf.nickname ?? '', placeholder: 'Nickname, like Workbench',
      note: 'Shown beside the letter. Leave it empty for no nickname.', save: (nickname) => run(rules.places.setShelfNickname, { shelf: shelf.id, nickname }),
    })],
    ['shelf-move', 'Move to another area', () => moveShelf(shelf)],
    ['shelf-delete', 'Delete', () => remove(`Delete shelf ${shelf.letter} in ${shelf.areaName}?`, house().locations.some((location) => location.shelfId === shelf.id), rules.places.deleteShelf, { shelf: shelf.id }), { danger: true }],
  ], { id: 'shelf-menu' });
}

function moveShelf(shelf) {
  const others = house().areas.filter((area) => area.id !== shelf.areaId);
  const problem = el('p', { class: 'problem', id: 'move-shelf-problem', role: 'alert' });
  openSheet('Move shelf', (close) => [
    others.length === 0
      ? el('p', { class: 'note', text: 'No other area. Make another area first, with Make labels.' })
      : [el('p', { class: 'strong', text: `Move shelf ${shelf.letter} to` }),
        others.map((area) => el('button', {
          class: 'big quiet', dataset: { area: area.name }, text: area.name,
          onclick: async () => {
            try {
              const made = run(rules.places.moveShelf, { shelf: shelf.id, area: area.id });
              close();
              await did(made);
              noteStaleLabels();
            } catch (error) { says(problem, error); }
          },
        })),
        el('p', { class: 'small', text: 'Everything on it stays on it. It takes the next free letter in the new area.' })],
    problem,
    el('button', { class: 'plain', id: 'move-shelf-cancel', text: 'Cancel', onclick: close }),
  ], { id: 'move-shelf' });
}

function locationMenu(location) {
  chooser(location.address, null, [
    ['place-open', 'Open', () => openLocation(location, false)],
    ['place-print', 'Print label', () => printLabels({ kind: 'location', id: location.id })],
    ['place-kind', 'What it is', () => askPurpose(location)],
    ['place-number', 'Number', () => textSheet({
      title: 'Change number', label: `New number for ${location.address}`, value: String(location.number), placeholder: 'Number', numeric: true,
      note: "Pick a number that isn't used on this shelf.",
      save: (text) => {
        if (!/^\d+$/.test(text.trim())) throw new Refusal("That number isn't allowed.");
        return run(rules.places.renumber, { location: location.id, number: Number(text.trim()) });
      },
      after: noteStaleLabels,
    })],
    ['place-delete', 'Delete', () => remove(`Delete ${location.address}?`, house().stockAt(location.id).length > 0, rules.places.deleteLocation, { location: location.id }), { danger: true }],
  ], { id: 'place-menu' });
}

async function remove(title, hasThings, rule, input) {
  if (hasThings) { app.notice = 'Take everything off it first.'; render(); return; }
  if (!(await confirmSheet(title, 'Printed labels for it will stop working.', 'Delete'))) return;
  try {
    await did(run(rule, input));
  } catch (error) {
    app.notice = wordsFor(error, "That didn't save. Try again.");
    render();
  }
}

// ---------- making labels for several shelves at once ----------

function makeLabels() {
  /** What to make: { area, letter } for a new shelf, or { shelf } for more spots on one, each with a count. */
  const lines = [];
  const listed = el('div', { id: 'make-lines' });
  const problem = el('p', { class: 'problem', id: 'make-problem', role: 'alert' });
  const areaName = el('input', { id: 'make-area', placeholder: 'Area, like Upstairs', 'aria-label': 'Area', list: 'make-areas', maxlength: 60 });
  const areas = el('datalist', { id: 'make-areas' }, house().areas.filter((area) => !rules.places.isLooseArea(area.name)).map((area) => el('option', { value: area.name })));
  const letter = el('input', { id: 'make-letter', placeholder: 'Shelf letter (empty for the next one)', 'aria-label': 'Shelf letter', autocapitalize: 'characters', maxlength: 6 });
  const newCount = stepper('make-count', rules.places.defaultLocationCount, 1, rules.places.maxLocationsPerCall, (count) => `Locations on it: ${count}`);
  const shelves = house().shelves.filter((shelf) => !rules.places.isLooseArea(shelf.areaName));
  const moreShelf = el('select', { id: 'make-more-shelf', 'aria-label': 'Shelf' }, el('option', { value: '', text: 'Choose' }), shelves.map((shelf) => el('option', { value: shelf.id, text: `${shelf.areaName} shelf ${shelf.letter}` })));
  const moreCount = stepper('make-more-count', 1, 1, rules.places.maxLocationsPerCall, (count) => `How many more: ${count}`);
  const makeButton = el('button', { class: 'big', id: 'make-go', text: 'Make and print', disabled: true });

  const paint = () => {
    const described = rules.places.describeLabelPlan(house(), lines);
    const total = lines.reduce((sum, line) => sum + line.count, 0);
    listed.replaceChildren(...(lines.length === 0 ? [] : [
      el('h2', { text: 'Labels to make' }),
      ...described.map((words, index) => el('div', { class: 'row' }, el('span', { class: 'grow', text: words }),
        el('button', { class: 'mini', 'aria-label': `Remove ${words}`, text: '✕', onclick: () => { lines.splice(index, 1); paint(); } }))),
      el('p', { class: 'small', text: `${total} label${total === 1 ? '' : 's'}` }),
    ]));
    makeButton.disabled = lines.length === 0;
  };

  const { close } = openSheet('Make labels', (shut) => [
    listed,
    el('h2', { text: 'Add a shelf' }), areaName, areas, letter, newCount.node,
    el('button', {
      id: 'make-add-shelf', text: 'Add a shelf',
      onclick: () => {
        problem.textContent = '';
        try {
          lines.push(rules.places.planShelf(house(), lines, { area: areaName.value, letter: letter.value, count: newCount.read() }));
          letter.value = '';
          paint();
        } catch (error) { says(problem, error); }
      },
    }),
    el('p', { class: 'small', text: 'The shelf gets the next letter in its area unless you give it one. Its locations are numbered from 1.' }),
    shelves.length > 0 && [
      el('h2', { text: 'More locations on a shelf you have' }), moreShelf, moreCount.node,
      el('button', { id: 'make-add-more', text: 'Add more locations', onclick: () => { if (moreShelf.value) { lines.push({ shelf: moreShelf.value, count: moreCount.read() }); paint(); } } }),
    ],
    problem, makeButton,
    el('button', { class: 'plain', id: 'make-cancel', text: 'Cancel', onclick: shut }),
  ], { id: 'make-labels' });

  makeButton.addEventListener('click', async () => {
    if (makeButton.disabled) return;
    makeButton.disabled = true;
    try {
      // Made in order. If one line is refused, the ones before it are kept, as on the iPhone.
      const made = run(rules.places.makeAll, { lines });
      if (made.linesMade > 0) await did(made);
      lines.splice(0, made.linesMade);
      if (made.problem) {
        paint();
        problem.textContent = made.problem;
        return;
      }
      close();
      printLabels({ kind: 'notPrintedYet' });
    } catch (error) {
      paint();
      says(problem, error);
    }
  });
  paint();
}

// ---------- printing labels ----------

export function printLabels(startWith = { kind: 'notPrintedYet' }) {
  let choice = startWith;
  let size = app.prefs.labelSize === 'large' ? 'large' : 'small';
  const key = (each) => `${each.kind}:${each.id ?? ''}`;
  const choices = [
    startWith.kind === 'location' && [startWith, 'Just this label'],
    startWith.kind === 'shelf' && [startWith, 'Just this shelf'],
    [{ kind: 'notPrintedYet' }, 'Not printed yet'],
    [{ kind: 'needsReprint' }, 'Needs a reprint'],
    ...house().areas.map((area) => [{ kind: 'area', id: area.id }, `All of ${area.name}`]),
    [{ kind: 'everything' }, 'Everything'],
  ].filter(Boolean);
  const which = el('select', { id: 'print-which', 'aria-label': 'Which labels' }, choices.map(([each, words]) => el('option', { value: key(each), text: words, selected: key(each) === key(choice) })));
  const sizes = el('select', { id: 'print-size', 'aria-label': 'Size' },
    el('option', { value: 'small', text: 'Small', selected: size === 'small' }), el('option', { value: 'large', text: 'Large', selected: size === 'large' }));
  const sizeNote = el('p', { class: 'small', id: 'print-size-note' });
  const summary = el('p', { class: 'strong', id: 'print-summary' });
  const preview = el('div', { id: 'print-preview' });
  const problem = el('p', { class: 'problem', id: 'print-problem', role: 'alert' });
  const go = el('button', { class: 'big', id: 'print-go', text: 'Print' });
  let locations = [];
  let pages = [];

  const paint = () => {
    locations = rules.labels.toPrint(house(), choice);
    pages = locations.length > 0 ? labelPages(locations, size) : [];
    sizeNote.textContent = size === 'small' ? 'Small is 1 × 2⅝ in, 30 to a sheet.' : 'Large is 2 × 4 in, 10 to a sheet, for labels read from across a room.';
    summary.textContent = locations.length === 0 ? 'Nothing to print' : `${locations.length} label${locations.length === 1 ? '' : 's'}, ${pages.length} sheet${pages.length === 1 ? '' : 's'}`;
    go.disabled = locations.length === 0;
    preview.replaceChildren(...(pages.length === 0 ? [] : [
      el('h2', { text: 'The sheet' }),
      el('div', { class: 'sheet-preview' }, pages[0].cloneNode(true)),
      el('p', { class: 'small', text: `Plain letter paper. Cut along the dashed lines and tape them on.${pages.length > 1 ? ` Showing the first of ${pages.length} sheets.` : ''}` }),
    ]));
  };
  which.addEventListener('change', () => { choice = choices.map(([each]) => each).find((each) => key(each) === which.value) ?? choice; paint(); });
  sizes.addEventListener('change', () => { size = sizes.value; setPref('labelSize', size); paint(); });

  const { close } = openSheet('Print labels', (shut) => [
    el('label', { for: 'print-which', text: 'Which labels' }), which,
    el('label', { for: 'print-size', text: 'Size' }), sizes, sizeNote,
    summary, go, problem,
    el('p', { class: 'small', text: "Printing uses this phone's own print screen. To print from a computer instead, open this page there." }),
    preview,
    el('button', { class: 'plain', id: 'print-done', text: 'Done', onclick: shut }),
  ], { id: 'print' });

  go.addEventListener('click', async () => {
    if (go.disabled || pages.length === 0) return;
    const printed = locations.map((location) => location.id);
    // Only the sheets are printed: they are put where the print styles show nothing else.
    const area = document.getElementById('print-area') ?? document.body.appendChild(el('div', { id: 'print-area' }));
    area.replaceChildren(...pages.map((page) => page.cloneNode(true)));
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => { if (!finished) { finished = true; window.removeEventListener('afterprint', finish); resolve(); } };
      window.addEventListener('afterprint', finish);
      window.print();
      // Some browsers come straight back while the print screen is still up; others never say.
      setTimeout(finish, 60_000);
    });
    // The page cannot tell whether paper came out, so it asks. The sheets stay where the
    // printer can see them until it has been answered: some phones say printing is over while
    // their print screen is still up, and choosing a printer there draws the page again.
    const did_print = await confirmSheet('Did the labels print?', `${printed.length} label${printed.length === 1 ? '' : 's'} will be marked as printed.`, 'Yes, they printed', { danger: false });
    area.replaceChildren();
    if (!did_print) return;
    try {
      await did(run(rules.labels.markPrinted, { locations: printed }));
      close();
    } catch (error) {
      problem.textContent = wordsFor(error, "Couldn't note those as printed. They will show as not printed.");
    }
  });
  paint();
}

// ---------- the tab ----------

export function placesScreen(current) {
  const unprinted = rules.labels.toPrint(current, { kind: 'notPrintedYet' }).length;
  const mini = (id, words, label, onclick) => el('button', { class: 'mini', id, 'aria-label': label, text: words, onclick });
  return [
    header('Places', { action: el('button', { class: 'plain', id: 'places-make', text: 'Make labels', onclick: makeLabels }) }),
    el('main', {},
      app.notice && el('p', { class: 'card problem', id: 'places-problem', role: 'alert', text: app.notice }),
      current.areas.length === 0 && el('section', { class: 'card', id: 'no-places' },
        el('h2', { text: 'No places yet' }),
        el('p', { text: 'Name your shelves and Backroom makes a location for every spot on them.' })),
      unprinted > 0 && el('section', { class: 'card' },
        el('button', { class: 'big', id: 'places-print-new', text: `Print ${unprinted} new label${unprinted === 1 ? '' : 's'}`, onclick: () => printLabels({ kind: 'notPrintedYet' }) })),
      current.areas.map((area) => {
        const isLoose = rules.places.isLooseArea(area.name);
        const shelves = current.shelves.filter((shelf) => shelf.areaId === area.id);
        return el('section', { class: 'card area', dataset: { area: area.name } },
          el('div', { class: 'area-head' },
            el('h2', {}, area.name, isLoose && el('span', { class: 'small', text: '  Bins with no location' })),
            mini(null, '+', isLoose ? 'Add bins with no location' : `Add a shelf to ${area.name}`, () => (isLoose ? addLooseBins() : addShelf(area))),
            mini(null, '⋯', `${area.name} options`, () => areaMenu(area))),
          shelves.map((shelf) => [
            el('div', { class: 'shelf-head', dataset: { shelf: `${area.name} ${shelf.letter}` } },
              el('span', { class: 'strong' }, isLoose ? `${shelf.letter} bins` : `Shelf ${shelf.letter}`, shelf.nickname && el('span', { class: 'small', text: `  ${shelf.nickname}` })),
              mini(null, '+', `Add a location to shelf ${shelf.letter}`, async () => {
                try { await did(run(rules.places.addLocations, { shelf: shelf.id, count: 1 })); } catch (error) { app.notice = wordsFor(error, "That didn't save. Try again."); render(); }
              }),
              mini(null, '⋯', `Shelf ${shelf.letter} options`, () => shelfMenu(shelf))),
            current.locations.filter((location) => location.shelfId === shelf.id).map((location) => {
              const things = current.stockAt(location.id).length;
              const host = current.parkedAt(location.id);
              return el('div', { class: 'row' },
                el('button', { class: location.purpose ? 'row place grow' : 'row place grow faded-new', dataset: { address: location.address }, onclick: () => openLocation(location, false) },
                  el('span', { class: 'address', text: location.address }),
                  el('span', { class: 'grow small', text: [purposeWords(location.purpose), location.nickname, host && `on ${host.address}`, current.needsCount(location.id) && 'needs a count'].filter(Boolean).join(' · ') }),
                  things > 0 && el('span', { class: 'count', text: plural(things, 'item') })),
                mini(null, '⋯', `${location.address} options`, () => locationMenu(location)));
            }),
          ]));
      }),
      el('section', { class: 'card' },
        el('button', { id: 'places-add-area', text: 'Add an area', onclick: addArea }),
        el('p', { class: 'small', text: 'An area is a room or zone, like Garage or Closet. Use + beside an area to add a shelf, and + beside a shelf to add one more location.' })),
      el('section', { class: 'card' },
        el('button', { id: 'places-add-bins', text: 'Add bins with no location', onclick: addLooseBins }),
        el('p', { class: 'small', text: "For bins that aren't kept in one place. Their labels read just letters and a number, like BB1, BB2, BB190." })),
      el('section', { class: 'card' },
        el('button', { id: 'places-print', text: 'Print labels', onclick: () => printLabels({ kind: 'notPrintedYet' }) }))),
  ];
}

// Settings has the label choices too, as on the iPhone.
settingsExtras.push((current) => {
  const reprint = rules.labels.toPrint(current, { kind: 'needsReprint' }).length;
  const size = el('select', { id: 'settings-label-size', 'aria-label': 'Label size' },
    el('option', { value: 'small', text: 'Small, 30 a sheet', selected: app.prefs.labelSize !== 'large' }),
    el('option', { value: 'large', text: 'Large, 10 a sheet', selected: app.prefs.labelSize === 'large' }));
  size.addEventListener('change', () => setPref('labelSize', size.value));
  return el('section', { class: 'card', id: 'labels-section' },
    el('h2', { text: 'Labels' }),
    el('label', { for: 'settings-label-size', text: 'Label size' }), size,
    el('button', { id: 'settings-reprint', text: `Print labels that need a reprint (${reprint})`, disabled: reprint === 0, onclick: () => printLabels({ kind: 'needsReprint' }) }),
    el('button', { id: 'settings-print-all', text: 'Print every label', onclick: () => printLabels({ kind: 'everything' }) }));
});

