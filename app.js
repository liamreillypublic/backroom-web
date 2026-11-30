// Backroom for any phone with a browser (made for Android): where it starts.
//
// It is one more phone in the house. It joins with a code from a phone that is in, keeps the
// whole house on this phone, and counts exactly as the iPhone app does (see core/). The
// screens are in ui/; what they share is in ui/kit.js.

import { CLOUD } from './config.js';
import * as store from './store.js';
import * as sync from './core/sync.js';
import {
  app, el, icon, house, today, top, setRender, render, paintSyncLine, save, stopSaving, syncNow, syncSoon,
  openTab, popTo, isBusy, scan, closeStaleUnlock, pushedHeader,
} from './ui/kit.js';
import { pushed } from './ui/screens.js';
import { homeScreen, expiredScreen } from './ui/home.js';
import { locationScreen } from './ui/location.js';
import { addScreen } from './ui/add.js';
import { placesScreen } from './ui/places.js';
import { settingsScreen, loadSettings, codePicture } from './ui/settings.js';
import { codePicture as drawCode } from './ui/labelsheet.js';
import { demo as claudeStandIn } from './ui/ai.js';
// An item's page and the scan-then-count screens put themselves on the list of screens.
import './ui/item.js';

// "Add a phone" shows its code as a picture the other phone's camera can read.
codePicture.draw = drawCode;

/** The same five places as the bar along the bottom of the iPhone app. */
const TABS = [
  ['home', 'Home', ['M3 11l9-8 9 8', 'M5 10v10h14V10'], homeScreen],
  ['add', 'Add', ['M12 5v14', 'M5 12h14'], addScreen],
  ['places', 'Places', ['M4 4h16v16H4z', 'M4 12h16', 'M12 4v16'], placesScreen],
  ['expired', 'Expired', ['M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z', 'M12 7v5l3 2'], expiredScreen],
  ['settings', 'Settings', ['M4 7h10', 'M18 7h2', 'M16 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M4 17h2', 'M10 17h10', 'M8 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4z'], settingsScreen],
];

pushed.location = locationScreen;

function tabBar(current) {
  const gone = current.expiring(today(), 0).filter((line) => line.expired).length;
  return el('nav', { class: 'tabs', id: 'tabs', 'aria-label': 'Backroom' },
    TABS.map(([name, words, paths]) => el('button', {
      id: `tab-${name}`, 'aria-current': app.stack.length === 0 && app.tab === name ? 'page' : null,
      onclick: () => openTab(name),
    },
      icon(paths),
      el('span', {}, words, name === 'expired' && gone > 0 && el('span', { class: 'dot', text: ` ${gone}` })))));
}

function draw() {
  const root = document.getElementById('app');
  document.body.classList.remove('has-tabs');
  if (app.isSecondCopy) return void root.replaceChildren(...secondCopyScreen());
  if (!sync.isIn(app.state) || app.state.wasRemoved) return void root.replaceChildren(...joinScreen());
  const current = house();
  const onTop = top();
  const gone = () => [pushedHeader('Gone'), el('main', {}, el('p', { class: 'note', text: 'That is not in the house any more.' }))];
  const [head, main] = onTop
    ? (pushed[onTop.kind] ?? gone)(current, onTop) ?? gone()
    : (TABS.find(([name]) => name === app.tab) ?? TABS[0])[3](current);
  if (app.cantSave) {
    main.prepend(el('p', {
      class: 'card stop problem', id: 'cant-save', role: 'alert',
      text: "This phone isn't saving what Backroom needs to keep, so nothing can be changed here right now. Free up some space on the phone, then close Backroom and open it again.",
    }));
  }
  document.body.classList.add('has-tabs');
  root.replaceChildren(head, el('p', { id: 'sync-line', class: 'sync', 'aria-live': 'polite' }), main, tabBar(current));
  paintSyncLine();
}

// ----- another copy is open -----

function secondCopyScreen() {
  return [
    el('header', {}, el('span', {}), el('h1', { text: 'Backroom' }), el('span', {})),
    el('main', {}, el('section', { class: 'card', id: 'second-copy' },
      el('h2', { text: 'Backroom is already open on this phone' }),
      el('p', { text: 'It is open in another tab, or as the app on the home screen. Use that one and close this.' }),
      el('p', { class: 'small', text: 'Two at once could lose track of the changes made on this phone.' }),
      el('button', { class: 'big', id: 'second-retry', text: 'I closed the other one', onclick: () => location.reload() }))),
  ];
}

// ----- join -----

function joinScreen() {
  const code = el('textarea', { id: 'join-code', rows: 3, placeholder: 'Or type the code here', 'aria-label': 'The code', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
  const name = el('input', { id: 'join-name', value: app.state.identity?.name ?? 'Android phone', placeholder: "Name, like Mom's phone", maxlength: 60 });
  const problem = el('p', { class: 'problem', id: 'join-problem', role: 'alert' });
  const button = el('button', { class: 'big', id: 'join-go', text: 'Join' });
  async function join(text) {
    if (button.disabled) return;
    problem.textContent = '';
    button.disabled = true;
    button.textContent = 'Joining…';
    const fresh = sync.newState();
    let failure = null;
    try {
      await sync.join(fresh, app.api, { invite: text, name: name.value });
    } catch (error) {
      failure = error;
    }
    // Let in by the server, even if fetching the house then failed: the code is used and the
    // house has this phone, so the phone has to remember it is in. The next sync fills it.
    if (sync.isIn(fresh)) {
      app.state = fresh;
      app.thumbs.clear();
      app.photosToSend = {};
      app.cantSave = false;
      try { await save(); } catch { stopSaving(); return; }
      app.tab = 'home';
      app.stack = [];
      render();
      if (failure) syncSoon(3000);
      return;
    }
    problem.textContent = failure?.message ?? "That didn't work. Try again.";
    button.disabled = false;
    button.textContent = 'Join';
  }
  button.addEventListener('click', () => join(code.value));
  return [
    el('header', {}, el('span', {}), el('h1', { text: 'Backroom' }), el('span', {})),
    el('main', {},
      store.isTemporary() && el('p', { class: 'card banner', id: 'cant-keep', text: 'This browser is not letting Backroom keep anything on this phone (a private window does that), so it would ask you to join again every time. Open it in an ordinary Chrome window instead.' }),
      app.state.wasRemoved && el('p', { class: 'card banner', id: 'removed', text: "This phone was removed from the house. What's on it is still here, but it no longer syncs, and anything changed here since then did not reach the house. To use Backroom again, join with a new code." }),
      el('section', { class: 'card' },
        el('h2', { text: 'Join a house' }),
        el('p', { text: 'On a phone that is already in the house: Settings, Add a phone. Then scan the code it shows.' }),
        el('button', {
          class: 'big', id: 'join-scan', text: 'Scan the code',
          onclick: async () => {
            const scanned = await scan('Scan the code');
            if (scanned) { code.value = scanned; join(scanned); }
          },
        }),
        code,
        el('label', { for: 'join-name', text: "This phone's name" }), name,
        button, problem,
        el('p', { class: 'note', text: 'A code works once, and for 10 minutes.' }))),
  ];
}

// ---------- start ----------

/** Only one copy of Backroom runs on a phone at a time. Resolves true when this is the one. */
function claimThePhone() {
  return new Promise((resolve) => {
    if (!navigator.locks?.request) return resolve(true);
    navigator.locks.request('backroom-web', { ifAvailable: true }, (lock) => {
      resolve(Boolean(lock));
      // Held for as long as this page lives.
      return lock ? new Promise(() => {}) : undefined;
    }).catch(() => resolve(true));
  });
}

async function start() {
  setRender(draw);
  app.isDemo = new URLSearchParams(location.search).has('demo');
  if (app.isDemo) {
    const { demoCloud, demoAI } = await import('./demo.js');
    app.api = demoCloud();
    claudeStandIn.ask = demoAI();
    document.body.classList.add('demo');
  } else {
    // Two copies (a tab and the installed app) each saving their own idea of the house would
    // lose track of this phone's own changes for good, so the second one stands aside.
    app.isSecondCopy = !(await claimThePhone());
    app.api = sync.cloudApi(CLOUD);
    if (!app.isSecondCopy) {
      app.state = sync.restore(await store.load('state'));
      const kept = await store.load('thumbs').catch(() => null);
      for (const [name, address] of Object.entries(kept ?? {})) app.thumbs.set(name, address);
      const waiting = await store.load('photos-to-send').catch(() => null);
      if (waiting && typeof waiting === 'object') app.photosToSend = waiting;
      await loadSettings();
      if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
      // Ask the browser to keep what is saved here for good, so the phone stays in the house and
      // is never asked to join again just because the phone ran short of space.
      navigator.storage?.persist?.().catch(() => {});
    }
  }
  // A page opened afresh starts on a tab, whatever the browser remembers of an earlier visit.
  if (history.state?.backroom) history.replaceState(null, '');
  render();
  if (sync.isIn(app.state)) syncNow();

  // The phone's Back button closes the screen on top, instead of leaving Backroom.
  window.addEventListener('popstate', (event) => popTo(typeof event.state?.backroom === 'number' ? event.state.backroom : 0));
  // Show what arrived once the person has finished typing.
  document.addEventListener('focusout', () => setTimeout(() => { if (app.stale && !isBusy()) render(); }, 150));
  // It catches up whenever the page comes back to the front, and every minute while it is in front.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      app.hiddenAt = Date.now();
      return;
    }
    closeStaleUnlock();
    syncNow();
  });
  setInterval(() => { if (!document.hidden) syncNow(); }, 60_000);
}

start().catch(() => {
  document.getElementById('app').replaceChildren(el('main', {},
    el('section', { class: 'card stop' },
      el('h2', { text: "Backroom couldn't open" }),
      el('p', { text: 'Close it and open it again. If it keeps happening, the phone may be out of space, or it needs signal once to fetch its newest files.' }))));
});
