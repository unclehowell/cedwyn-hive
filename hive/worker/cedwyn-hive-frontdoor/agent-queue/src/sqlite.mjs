export function sqliteStore(storage){
 return {
  prepare(text){return {bind(...values){return {
   first:()=>storage.sql.exec(text,...values).toArray()[0]??null,
   all:()=>({results:storage.sql.exec(text,...values).toArray()}),
   run(){storage.sql.exec(text,...values).toArray();return {meta:{changes:Number(storage.sql.exec('SELECT changes() AS n').toArray()[0].n)}};}
  };}};},
  batch(statements){return storage.transactionSync(()=>statements.map(s=>s.run()));}
 };
}
export function migrate(storage, migrations){
 storage.transactionSync(()=>{
  storage.sql.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY)');
  const installed=new Set(storage.sql.exec('SELECT version FROM schema_migrations').toArray().map(r=>Number(r.version)));
  for(let version=1;version<=migrations.length;version++)if(!installed.has(version)){
   storage.sql.exec(migrations[version-1]);
   storage.sql.exec('INSERT INTO schema_migrations(version) VALUES (?)',version);
  }
 });
}
