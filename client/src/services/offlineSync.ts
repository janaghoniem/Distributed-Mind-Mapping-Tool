// Lightweight IndexedDB-backed offline queue for operations
const DB_NAME = 'mindmap-offline-db';
const STORE_NAME = 'ops';
const DB_VERSION = 1;

type QueuedRecord = {
  id?: number;
  op: { event: string; payload: any };
  timestamp: number;
};

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result as IDBDatabase);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOperation(op: { event: string; payload: any }): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.add({ op, timestamp: Date.now() } as QueuedRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getQueuedOperations(): Promise<Array<{ event: string; payload: any }>> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const result = (req.result as QueuedRecord[]).map(r => r.op);
      resolve(result);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getQueuedRecords(): Promise<QueuedRecord[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as QueuedRecord[]);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRecord(id: number): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getQueueLength(): Promise<number> {
  const recs = await getQueuedRecords();
  return recs.length;
}

export async function clearQueue(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * Flush the queued operations in order. `sendFn` must return a Promise that resolves
 * when the server ACKs the operation. If sending any op fails, flushing stops to
 * preserve ordering.
 */
export async function flushQueue(sendFn: (event: string, payload: any) => Promise<any>): Promise<void> {
  const records = await getQueuedRecords();
  // send each record and delete it only after successful ack
  for (const record of records) {
    try {
      await sendFn(record.op.event, record.op.payload);
      if (record.id !== undefined) {
        await deleteRecord(record.id);
      }
    } catch (err) {
      console.warn('Failed to send queued op, stopping flush:', err);
      return; // stop on first failure to preserve ordering
    }
  }
}

export default { enqueueOperation, getQueuedOperations, clearQueue, flushQueue };
