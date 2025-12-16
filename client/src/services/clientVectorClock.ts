// Simple client-side vector clock stored in localStorage per userId
const STORAGE_KEY = 'mindmap:vectorClock';

function readStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function writeStore(store) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn('Failed to write vector clock store', e);
  }
}

export function increment(userId) {
  const store = readStore();
  store[userId] = (store[userId] || 0) + 1;
  writeStore(store);
  return { ...store };
}

export function getClock(userId) {
  const store = readStore();
  return { ...store, [userId]: store[userId] || 0 };
}

export default { increment, getClock };
