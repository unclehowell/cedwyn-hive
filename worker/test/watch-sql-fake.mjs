function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export function fakeWatchStorage() {
  const meta = new Map();
  const batons = new Map();
  const changes = new Map();
  const added = new Map();
  const rates = new Map();

  const db = {
    transactionSync(callback) { return callback(); },
    sql: {
      exec(statement, ...args) {
        const sql = statement.replace(/\s+/g, " ").trim();
        const upper = sql.toUpperCase();
        if (upper.startsWith("CREATE TABLE")) return { toArray: () => [] };

        if (upper.startsWith("SELECT V FROM WATCH_META WHERE K = ?")) {
          return { toArray: () => meta.has(args[0]) ? [{ v: meta.get(args[0]) }] : [] };
        }
        if (upper.startsWith("INSERT INTO WATCH_META")) {
          meta.set(args[0], args[1]);
          return { toArray: () => [] };
        }

        if (upper.startsWith("SELECT BODY FROM WATCH_BATONS WHERE BRANCH = ?")) {
          return { toArray: () => batons.has(args[0]) ? [{ body: batons.get(args[0]) }] : [] };
        }
        if (upper.startsWith("INSERT INTO WATCH_BATONS")) {
          batons.set(args[0], args[1]);
          return { toArray: () => [] };
        }
        if (upper.startsWith("SELECT BRANCH, BODY FROM WATCH_BATONS")) {
          return { toArray: () => [...batons.entries()].map(([branch, body]) => ({ branch, body })) };
        }

        if (upper.startsWith("SELECT N FROM WATCH_CHANGES ORDER BY N ASC")) {
          return { toArray: () => [...changes.keys()].sort((a, b) => a - b).map((n) => ({ n })) };
        }
        if (upper.startsWith("SELECT BODY FROM WATCH_CHANGES ORDER BY N ASC")) {
          return { toArray: () => [...changes.keys()].sort((a, b) => a - b).map((n) => ({ body: changes.get(n) })) };
        }
        if (upper.startsWith("INSERT INTO WATCH_CHANGES")) {
          changes.set(args[0], args[1]);
          return { toArray: () => [] };
        }
        if (upper.startsWith("DELETE FROM WATCH_CHANGES WHERE N = ?")) {
          changes.delete(args[0]);
          return { toArray: () => [] };
        }

        if (upper.startsWith("SELECT BODY FROM WATCH_ADDED WHERE URL = ?")) {
          return { toArray: () => added.has(args[0]) ? [{ body: added.get(args[0]) }] : [] };
        }
        if (upper.startsWith("SELECT URL FROM WATCH_ADDED")) {
          return { toArray: () => [...added.keys()].map((url) => ({ url })) };
        }
        if (upper.startsWith("SELECT BODY FROM WATCH_ADDED")) {
          return { toArray: () => [...added.values()].map((body) => ({ body })) };
        }
        if (upper.startsWith("INSERT INTO WATCH_ADDED")) {
          added.set(args[0], args[1]);
          return { toArray: () => [] };
        }

        if (upper.startsWith("SELECT AT FROM WATCH_RATES WHERE K = ?")) {
          return { toArray: () => rates.has(args[0]) ? [{ at: rates.get(args[0]) }] : [] };
        }
        if (upper.startsWith("INSERT INTO WATCH_RATES")) {
          rates.set(args[0], args[1]);
          return { toArray: () => [] };
        }

        throw new Error("Unexpected SQL: " + statement + " :: " + JSON.stringify(args) + " :: " + parseJson);
      }
    }
  };
  return db;
}
