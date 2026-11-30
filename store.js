// What the web app keeps on the phone: one small database with a few named things in it
// (the house as last synced, this phone's place in it, small copies of item pictures).
// If the browser will not give it a database (some private windows), it keeps things in
// memory for the visit and says nothing was saved.

const NAME = 'backroom';
let memory = null;

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, work) {
  if (memory) return work(null);
  try {
    const database = await open();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('kept', mode);
      const request = work(transaction.objectStore('kept'));
      transaction.oncomplete = () => { database.close(); resolve(request?.result); };
      transaction.onerror = () => { database.close(); reject(transaction.error); };
    });
  } catch {
    memory = new Map();
    return work(null);
  }
}

/** True when things are being kept only for this visit. */
export const isTemporary = () => memory !== null;

export const load = (key) => run('readonly', (kept) => (kept ? kept.get(key) : memory.get(key)));
export const save = (key, value) => run('readwrite', (kept) => (kept ? kept.put(value, key) : void memory.set(key, value)));
export const forget = (key) => run('readwrite', (kept) => (kept ? kept.delete(key) : void memory.delete(key)));
