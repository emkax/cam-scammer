import type { PrintSettings, ScannedPage } from '../imaging/types';

const DB_NAME = 'camprint-studio-db';
const DB_VERSION = 1;
const STORE_PAGES = 'pages';
const PRINT_SETTINGS_KEY = 'camprint-print-settings-v1';

let memoryPages: ScannedPage[] = [];

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PAGES)) {
        db.createObjectStore(STORE_PAGES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function loadPages(): Promise<ScannedPage[]> {
  try {
    const db = await openDatabase();
    return await new Promise<ScannedPage[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const store = tx.objectStore(STORE_PAGES);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as ScannedPage[]) || [];
        list.sort((a, b) => a.order - b.order);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [...memoryPages].sort((a, b) => a.order - b.order);
  }
}

export async function saveAllPages(pages: ScannedPage[]): Promise<void> {
  memoryPages = [...pages];
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readwrite');
      const store = tx.objectStore(STORE_PAGES);
      store.clear();
      for (const page of pages) {
        store.put(page);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful in-memory fallback already updated
  }
}

export async function clearAllPages(): Promise<void> {
  memoryPages = [];
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readwrite');
      tx.objectStore(STORE_PAGES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export function loadPrintSettings(fallback: PrintSettings): PrintSettings {
  try {
    const raw = localStorage.getItem(PRINT_SETTINGS_KEY);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

export function savePrintSettings(settings: PrintSettings): void {
  try {
    localStorage.setItem(PRINT_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
