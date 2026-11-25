import Database from 'better-sqlite3';
const sql = process.argv[2];
if (!sql) { console.error('usage: node q.mjs "SELECT ..."'); process.exit(2); }
const db = new Database('./data-dev/app.db', { readonly: true, fileMustExist: true });
db.pragma('busy_timeout = 5000');
try {
  const stmt = db.prepare(sql);
  const rows = stmt.reader ? stmt.all() : [{ changes: stmt.run().changes }];
  console.log(JSON.stringify(rows, null, 2));
} catch (e) {
  console.error('SQL ERROR:', e.message);
  process.exit(1);
} finally { db.close(); }
