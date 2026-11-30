// Settings: the house, the Claude key for AI scans, barcodes, the phones in the house, labels.
import * as store from '../store.js';
import * as sync from '../core/sync.js';
import { app, el, house, me, plural, header, render, keep, syncNow, openSheet, confirmSheet, wordsFor } from './kit.js';

/** The day this version was put online. */
const VERSION = '30 Nov 2026';

// ---------- small choices kept on this phone ----------

export async function loadSettings() {
  const kept = await store.load('prefs').catch(() => null);
  if (kept && typeof kept === 'object') app.prefs = { ...app.prefs, ...kept };
  const key = await store.load('claude-key').catch(() => null);
  app.keyEnding = typeof key === 'string' && key ? key.slice(-4) : null;
}

export function setPref(name, value) {
  app.prefs = { ...app.prefs, [name]: value };
  return keep('prefs', app.prefs);
}

// ---------- the Claude key ----------
//
// The key is typed in by the person, kept only in this browser's own storage on this phone,
// and sent only to Anthropic with a scan. It is never put in the house's data, so it never
// syncs, and it is never shown again once saved: only its last four characters are.

let demoKey = null;

/** The saved key, read at the moment it is needed. Null when there is none. */
export async function readKey() {
  if (app.isDemo) return demoKey;
  const key = await store.load('claude-key').catch(() => null);
  return typeof key === 'string' && key ? key : null;
}

async function saveKey(text) {
  const key = String(text ?? '').trim();
  if (!key) return false;
  if (app.isDemo) demoKey = key; else await store.save('claude-key', key);
  app.keyEnding = key.slice(-4);
  return true;
}

/** Takes the key off this phone. False when it could not be: it is then still here, and still said to be. */
async function removeKey() {
  if (app.isDemo) { demoKey = null; app.keyEnding = null; return true; }
  try {
    await store.forget('claude-key');
  } catch {
    return false;
  }
  app.keyEnding = null;
  return true;
}

/** What the AI part of the app adds to the key section once it is loaded: test, model, usage. */
export const keyExtras = [];

function keySection() {
  const problem = el('p', { class: 'problem', id: 'key-problem', role: 'alert' });
  const footer = el('p', { class: 'small', text: "The key stays in this browser on this phone and goes only to Anthropic. When you tap Scan with AI, the photo goes to Anthropic with the names and details of items already in Backroom (for a shelf scan, also how many the app says are on that shelf), so it can spot more of the same. Nothing goes to Anthropic at any other time. Anyone who can unlock this phone and open this page could use the key, so set a monthly spending limit on it in the Anthropic console." });
  if (app.keyEnding) {
    return el('section', { class: 'card', id: 'ai-section' },
      el('h2', { text: 'AI scan' }),
      el('p', { id: 'key-status', text: `Claude API key: ends in ${app.keyEnding}` }),
      keyExtras.map((extra) => extra()),
      el('button', {
        class: 'danger', id: 'key-remove', text: 'Remove key',
        onclick: async () => {
          const sure = await confirmSheet('Remove the key from this phone?', 'The AI scan stops working until you paste a key again. Typing items in still works.', 'Remove key');
          if (!sure) return;
          if (!(await removeKey())) {
            const said = document.getElementById('key-remove-problem');
            if (said) said.textContent = "The key couldn't be removed just now. It is still on this phone. Try again.";
            return;
          }
          render();
        },
      }),
      el('p', { class: 'problem', id: 'key-remove-problem', role: 'alert' }),
      footer);
  }
  // What is pasted is shown as dots, and the keyboard is told not to learn it. It is a plain
  // box on purpose, not a "password" one: a browser may offer to save a password to an
  // account, and this key is to stay on this phone.
  const box = el('input', { id: 'key-field', class: 'secret', type: 'text', placeholder: 'Paste your Claude API key', 'aria-label': 'Claude API key', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-lpignore': 'true', 'data-1p-ignore': 'true', maxlength: 300 });
  const saveButton = el('button', {
    id: 'key-save', text: 'Save key',
    onclick: async () => {
      const text = box.value;
      // Whatever happens, the pasted key does not stay on screen.
      box.value = '';
      if (!text.trim()) return;
      try {
        await saveKey(text);
        render();
      } catch {
        problem.textContent = "That couldn't be saved. Try again.";
      }
    },
  });
  return el('section', { class: 'card', id: 'ai-section' },
    el('h2', { text: 'AI scan' }),
    el('p', { class: 'small', id: 'key-status', text: 'No key yet' }),
    box, saveButton, problem, footer);
}

// ---------- barcodes ----------

function barcodeSection() {
  const box = el('input', { id: 'lookup-toggle', type: 'checkbox', checked: app.prefs.looksUpBarcodes !== false });
  box.addEventListener('change', () => setPref('looksUpBarcodes', box.checked));
  return el('section', { class: 'card', id: 'barcode-section' },
    el('h2', { text: 'Barcodes' }),
    el('label', { class: 'switch', for: 'lookup-toggle' }, box, el('span', { text: 'Look up barcodes online' })),
    el('p', { class: 'small', text: "When you scan the barcode of something Backroom hasn't seen, it asks a public product list (Open Food Facts) what it is, and fills in the name for you to check. Only the barcode number is sent. Turn this off and nothing is. The iPhone app also asks a second list that a web page is not allowed to read, so it knows a few more things that aren't food." }));
}

// ---------- the phones in the house ----------

/** Draws a code for another phone to scan. Set by the part of the app that can draw one. */
export const codePicture = { draw: null };

function inviteSheet() {
  const body = el('div', { id: 'invite-body' }, el('p', { class: 'note', text: 'Making a code…' }));
  openSheet('Add a phone', (close) => [body, el('button', { class: 'big', id: 'invite-done', text: 'Done', onclick: close })], { id: 'invite' });
  async function make() {
    body.replaceChildren(el('p', { class: 'note', text: 'Making a code…' }));
    try {
      const { code } = await app.api.invite(me(), app.state.identity.secret);
      const text = `BRJOIN1:${code}`;
      body.replaceChildren(...[
        codePicture.draw && el('div', { class: 'code-picture', id: 'invite-code', role: 'img', 'aria-label': 'Code for the other phone to scan' }, codePicture.draw(text)),
        el('p', { text: 'On the other phone: open Backroom, Settings, Join a house, and scan this. On an Android, open the Backroom page and scan it there.' }),
        el('p', { class: 'strong', text: 'It works once, and for 10 minutes.' }),
        el('p', { class: 'small', text: 'No camera? Type this in instead:' }),
        el('p', { class: 'code-text', id: 'invite-text', text: code }),
        el('p', { class: 'small', text: 'Anyone who gets this code in the next 10 minutes can join the house, so only show it to the phone you mean.' }),
      ].filter(Boolean));
    } catch (error) {
      body.replaceChildren(
        el('p', { class: 'problem', role: 'alert', text: wordsFor(error, "Couldn't make a code just now.") }),
        el('button', { id: 'invite-retry', text: 'Try again', onclick: make }));
    }
  }
  make();
}

function familySection() {
  const list = el('div', { id: 'phones' }, el('p', { class: 'note', text: 'Looking…' }));
  const problem = el('p', { class: 'problem', id: 'family-problem', role: 'alert' });
  async function load() {
    try {
      const found = await app.api.devicesOf(me(), app.state.identity.secret);
      list.replaceChildren(...found.map((phone) => el('div', { class: 'row phone', dataset: { phone: phone.name } },
        el('span', { class: 'grow', text: phone.name }),
        phone.isThisPhone
          ? el('span', { class: 'small', text: 'This phone' })
          : typeof app.api.removeDevice === 'function' && el('button', {
            class: 'danger', dataset: { remove: phone.name }, text: 'Remove',
            onclick: async () => {
              const sure = await confirmSheet(`Remove ${phone.name} from the house?`, 'It stops syncing at once. What is on it stays on it.', 'Remove');
              if (!sure) return;
              try {
                await app.api.removeDevice(me(), app.state.identity.secret, phone.id);
                load();
              } catch (error) {
                problem.textContent = wordsFor(error, "That phone couldn't be removed just now.");
              }
            },
          }))));
    } catch {
      // With no signal the list is simply not there; the line under the title says why.
      list.replaceChildren(el('p', { class: 'note', text: "Couldn't look just now." }));
    }
  }
  if (typeof app.api.devicesOf === 'function') load();
  return el('section', { class: 'card', id: 'family-section' },
    el('h2', { text: 'Family' }),
    list, problem,
    typeof app.api.invite === 'function' && el('button', { id: 'family-add', text: 'Add a phone', onclick: inviteSheet }),
    el('p', { class: 'small', text: 'Every phone in the house sees the same places, items and counts, and each keeps working with no signal. A phone you remove stops syncing at once; what is on it stays on it.' }));
}

/** More sections other parts of the app add to Settings (labels). */
export const settingsExtras = [];

export function settingsScreen(current) {
  const waiting = app.state.unsentEvents.length + app.state.unsentRows.length + app.state.scans.length;
  const pictures = Object.keys(app.photosToSend).length;
  return [
    header('Settings'),
    el('main', {},
      el('section', { class: 'card' },
        el('h2', { text: 'In this house' }),
        el('p', { id: 'house-size', text: `${plural(current.areas.length, 'area')} · ${plural(current.locations.length, 'location')} · ${plural(current.items.length, 'item')}` }),
        el('p', { class: 'small', text: `House: ${app.state.identity.houseName ?? 'Home'} · This phone: ${app.state.identity.name}` }),
        waiting > 0 && el('p', { class: 'small', id: 'waiting', text: `${plural(waiting, 'change')} made here ${waiting === 1 ? 'is' : 'are'} waiting to go up.` }),
        pictures > 0 && el('p', { class: 'small', id: 'pictures-waiting', text: `${plural(pictures, 'picture')} taken here ${pictures === 1 ? 'is' : 'are'} waiting to go up.` }),
        el('button', { id: 'sync-now', text: 'Sync now', onclick: syncNow }),
        store.isTemporary() && el('p', { class: 'problem', text: 'This browser is not letting Backroom keep anything, so it will ask you to join again next time.' })),
      keySection(),
      barcodeSection(),
      familySection(),
      settingsExtras.map((extra) => extra(current)),
      el('section', { class: 'card' },
        el('h2', { text: 'If the numbers here ever look wrong' }),
        el('p', { class: 'small', text: "Forget the house on this phone, then join again with a new code. It fetches everything fresh. Changes that have not synced yet are lost, and this phone's old name stays in the list above until it is removed." }),
        el('button', {
          class: 'danger', id: 'leave', text: 'Forget the house on this phone',
          onclick: async () => {
            const lost = waiting + pictures;
            const sure = await confirmSheet('Forget the house on this phone?',
              lost > 0 ? `${plural(lost, 'change')} made here ${lost === 1 ? 'has' : 'have'} not synced and will be lost.` : 'It can join again with a new code.',
              'Forget the house');
            if (!sure) return;
            app.state = sync.newState();
            app.thumbs.clear();
            app.photosToSend = {};
            app.cantSave = false;
            if (!app.isDemo) {
              for (const name of ['state', 'thumbs', 'photos-to-send']) await store.forget(name).catch(() => {});
            }
            app.tab = 'home';
            app.stack = [];
            render();
          },
        })),
      el('p', { class: 'note', text: 'The Claude key and the choices above stay on this phone when the house is forgotten. Remove the key above if this phone is being given away.' }),
      // Which version this phone has: changed by hand at each publish, so "does she have the new one?" has an answer.
      el('p', { class: 'note', id: 'web-version', text: `Backroom for the web, version of ${VERSION}.` })),
  ];
}

export { house };
