// What the web app keeps on the phone: one small database with a few named things in it
// (the house as last synced and this phone's place in it; small copies of item pictures).
//
// Saving the house has to be trusted: a change is only ever sent to the cloud after it is
// safely kept here, because the cloud never hands a phone its own changes back. So a save
// that fails says so (it rejects), and the screens stop taking changes.
//
// Only when the browser will not open a database at all, before anything was ever read from
// one (some private windows), is everything kept in memory for the visit, and the app says so.

const NAME = 'backroom';
let memory = null;
let opened = false;

function open() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(NAME, 1);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => request.result.createObjectStore('kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
  });
}

async function run(mode, work) {
  if (memory) return work(null);
  let database;
  try {
    database = await open();
    opened = true;
  } catch (error) {
    // Never opened in this visit: nothing was read from it, so nothing can be lost by doing without.
    if (opened) throw error;
    memory = new Map();
    return work(null);
  }
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('kept', mode);
    const request = work(transaction.objectStore('kept'));
    const fail = () => { database.close(); reject(transaction.error ?? new Error('not saved')); };
    transaction.oncomplete = () => { database.close(); resolve(request?.result); };
    transaction.onerror = fail;
    transaction.onabort = fail;
  });
}

/** True when things are being kept only for this visit. */
export const isTemporary = () => memory !== null;

export const load = (key) => run('readonly', (kept) => (kept ? kept.get(key) : memory.get(key)));
export const save = (key, value) => run('readwrite', (kept) => (kept ? kept.put(value, key) : void memory.set(key, value)));
export const forget = (key) => run('readwrite', (kept) => (kept ? kept.delete(key) : void memory.delete(key)));
