import Database from 'better-sqlite3';
const db = new Database('./data-dev/app.db');
await db.backup('./data-dev/app.db.qa-backup');
db.close();
const snap = new Database('./data-dev/app.db.qa-backup', { readonly: true });
console.log('weeks rows:', snap.prepare('select count(*) c from weeks').get().c);
console.log('answers rows:', snap.prepare('select count(*) c from answers').get().c);
snap.close();
