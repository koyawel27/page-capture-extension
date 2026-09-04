// In-memory IndexedDB subset for guide-store unit tests (test-only).
//
// Implements just enough of the real API — faithfully — for the operations
// guide-store.js performs: open/upgrade with version policy, readwrite/
// readonly transactions over named stores, get/put/delete/getAll/clear,
// one non-unique index with getAll(key), atomic commit, and abort with
// rollback. This is NOT a substitute for the real-browser E2E proof (the
// real-IDB smoke scenario is mandatory); it exists so CAS conflicts, patch
// ownership, and delete cascades are deterministically unit-testable, with
// per-key put counts available as work-count instrumentation.

const microtask = () => new Promise((resolve) => queueMicrotask(resolve));

class MemoryRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
    this.readyState = 'pending';
  }
  _complete() {
    this.readyState = 'done';
    this.onsuccess?.({ target: this });
  }
  _fail() {
    this.readyState = 'done';
    this.onerror?.({ target: this });
  }
}

class MemoryObjectStore {
  constructor(txn, meta) {
    this._txn = txn;
    this._meta = meta; // { name, keyPath, indexes: Map<string, keyPath> }
  }
  get records() {
    return this._txn._database._data.get(this._meta.name).records;
  }
  get(key) {
    return this._txn._enqueue(() => this.records.get(key));
  }
  getAll(key = undefined) {
    return this._txn._enqueue(() => {
      const values = [...this.records.values()];
      return key === undefined ? values : values.filter((value) => value[this._meta.keyPath] === key);
    });
  }
  put(value) {
    return this._txn._enqueue(() => {
      const store = this._txn._database._data.get(this._meta.name);
      const key = value[store.meta.keyPath];
      store.putCounts.set(key, (store.putCounts.get(key) ?? 0) + 1);
      store.records.set(key, value);
      return key;
    });
  }
  delete(key) {
    return this._txn._enqueue(() => {
      this.records.delete(key);
      return undefined;
    });
  }
  clear() {
    return this._txn._enqueue(() => {
      this.records.clear();
      return undefined;
    });
  }
  index(name) {
    const keyPath = this._meta.indexes.get(name);
    if (!keyPath) throw new Error(`no index ${name}`);
    const store = this;
    return {
      getAll(key) {
        return store._txn._enqueue(() =>
          [...store.records.values()].filter((value) => value[keyPath] === key));
      },
    };
  }
}

class MemoryTransaction {
  constructor(database, storeNames, mode) {
    this.mode = mode;
    this.error = null;
    this.oncomplete = null;
    this.onabort = null;
    this.onerror = null;
    this._database = database;
    this._finished = false;
    this._pending = 0;
    // Rollback snapshot of the involved stores taken at transaction start.
    // The store layer never mutates records in place (it puts fresh objects),
    // so a shallow per-store Map copy is a sufficient rollback.
    this._snapshot = new Map(storeNames.map((name) => [name, new Map(database._data.get(name).records)]));
    this._objectStores = new Map(storeNames.map((name) => [name, new MemoryObjectStore(this, database._data.get(name).meta)]));
    this._scheduleFinish();
  }
  objectStore(name) {
    const store = this._objectStores.get(name);
    if (!store) throw new Error(`store ${name} is not part of this transaction`);
    return store;
  }
  abort() {
    if (this._finished) return;
    this._finished = true;
    for (const [name, records] of this._snapshot) {
      this._database._data.get(name).records = new Map(records);
    }
    queueMicrotask(() => this.onabort?.({ target: this }));
  }
  _enqueue(perform) {
    if (this._finished) throw new Error('transaction already finished');
    const request = new MemoryRequest();
    this._pending += 1;
    queueMicrotask(async () => {
      try {
        request.result = await perform();
        await microtask();
        request._complete();
      } catch (error) {
        request.error = error;
        this.error = this.error ?? error;
        request._fail();
      } finally {
        this._pending -= 1;
        this._scheduleFinish();
      }
    });
    return request;
  }
  _scheduleFinish() {
    if (this._finished) return;
    setTimeout(() => {
      if (this._finished || this._pending > 0) return;
      this._finished = true;
      if (this.error) this.onabort?.({ target: this });
      else this.oncomplete?.({ target: this });
    }, 0);
  }
}

class MemoryDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    // name -> { meta: {name, keyPath, indexes}, records: Map, putCounts: Map }
    this._data = new Map();
  }
  get objectStoreNames() {
    const names = [...this._data.keys()];
    return { length: names.length, contains: (name) => names.includes(name), item: (index) => names[index] ?? null };
  }
  close() { /* the fake keeps state; tests use isolated factories */ }
  transaction(storeNames, mode) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    for (const name of names) {
      if (!this._data.has(name)) throw new Error(`no such object store ${name}`);
    }
    return new MemoryTransaction(this, names, mode);
  }
  createObjectStore(name, { keyPath } = {}) {
    this._data.set(name, { meta: { name, keyPath, indexes: new Map() }, records: new Map(), putCounts: new Map() });
    const store = this._data.get(name);
    return {
      createIndex(indexName, indexKeyPath) {
        store.meta.indexes.set(indexName, indexKeyPath);
      },
    };
  }
}

/**
 * Create an isolated in-memory IDBFactory. Each returned factory behaves like
 * a fresh browser profile: databases, versions, and upgrade history are its own.
 */
export function createMemoryIndexedDB() {
  const databases = new Map(); // name -> { version, database }
  return {
    open(name, version) {
      const request = new MemoryRequest();
      queueMicrotask(async () => {
        const existing = databases.get(name);
        if (existing && version !== undefined && version < existing.version) {
          request.error = new DOMException('The requested version is lower than the existing version', 'VersionError');
          request._fail();
          return;
        }
        let database = existing?.database ?? null;
        if (!database) {
          database = new MemoryDatabase(name, version ?? 1);
          request.result = database;
          request.onupgradeneeded?.({ oldVersion: existing?.version ?? 0, target: { result: database, transaction: { abort() {} } } });
          await microtask();
        } else if (version !== undefined && existing.version < version) {
          // Upgrade of an existing database reuses the same store contents.
          request.result = database;
          request.onupgradeneeded?.({ oldVersion: existing.version, target: { result: database, transaction: { abort() {} } } });
          await microtask();
        }
        databases.set(name, { version: version ?? existing?.version ?? 1, database });
        request.result = database;
        request._complete();
      });
      return request;
    },
    deleteDatabase() {
      const request = new MemoryRequest();
      queueMicrotask(() => request._complete());
      return request;
    },
  };
}
