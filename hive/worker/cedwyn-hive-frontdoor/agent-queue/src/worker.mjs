import { DurableObject } from 'cloudflare:workers';
import {createServer,run,Fault} from './index.mjs';
import {sqliteStore,migrate} from './sqlite.mjs';
import schema1 from '../migrations/0001.sql';
import schema2 from '../migrations/0002.sql';
import schema3 from '../migrations/0003.sql';
function unpack(x){
 if(!x||!Array.isArray(x.repos)||!Array.isArray(x.scopes))throw new Fault(-32003,'Invalid private caller');
 return {...x,scopes:new Set(x.scopes),peers:new Set(x.peers),acceptFrom:new Set(x.acceptFrom)};
}
// Locked partition (1 Jan 2027, 0.5.0): core seats and owner-seed names cannot be written to the
// enrollment store, and only owner-added records are accepted. No credential proof is stored.
const LOCKED_AGENT_KEYS=new Set(['muse','myco','poke','instinct','pally','buffy','owner']);
const enrollmentAgentKey=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
export class EstateQueueState extends DurableObject {
 constructor(ctx,env){
  super(ctx,env);
  this.store=sqliteStore(ctx.storage);
  ctx.blockConcurrencyWhile(()=>{migrate(ctx.storage,[schema1,schema2,schema3]);return Promise.resolve();});
 }
 async recordEnrollment(rec){
  const db=this.store;
  const at=new Date().toISOString();
  const agent=String(rec?.agent||'').trim().slice(0,60);
  if(!agent||LOCKED_AGENT_KEYS.has(enrollmentAgentKey(agent)))throw new Error('Locked partition: this agent name cannot be written to the enrollment store.');
  const provider=String(rec?.provider||'owner').slice(0,20).toLowerCase();
  const source=String(rec?.source||'owner').slice(0,20).toLowerCase();
  if(provider!=='owner'||source!=='owner')throw new Error('Locked partition: only owner-added records are accepted; provider credentials are never stored.');
  const proof=String(rec?.proof||'').slice(0,160);
  const note=String(rec?.note||'').slice(0,160);
  const existing=db.prepare('SELECT enrolled_at FROM hive_enrollments WHERE agent=?').bind(agent).all().results[0];
  const enrolled_at=existing?.enrolled_at||at;
  db.prepare('INSERT INTO hive_enrollments(agent,provider,proof,note,source,enrolled_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(agent) DO UPDATE SET provider=excluded.provider,proof=excluded.proof,note=excluded.note,source=excluded.source,updated_at=excluded.updated_at').bind(agent,provider,proof,note,source,enrolled_at,at).run();
  return {agent,provider,proof,note,source,enrolled_at,updated_at:at};
 }
 async listEnrollments(limit){
  const n=Math.max(1,Math.min(200,Number(limit)||200));
  const rows=this.store.prepare('SELECT agent,provider,proof,note,source,enrolled_at,updated_at FROM hive_enrollments ORDER BY enrolled_at ASC, agent ASC LIMIT ?').bind(n).all().results||[];
  return rows.filter(r=>r&&r.agent&&!LOCKED_AGENT_KEYS.has(enrollmentAgentKey(r.agent)));
 }
 async perform(name,args,identity){
  try{return {ok:true,result:await run(name,args,unpack(identity),{...this.env,STORE:this.store})};}
  catch(e){return {ok:false,error:e instanceof Fault?{code:e.code,message:e.message}:{code:-32004,message:'Operation could not be completed; check state before retrying.'}};}
 }
}
export default createServer(async (name,args,who,env)=>{
 const ns=env.COORD_STATE;
 if(!ns||typeof ns.getByName!=='function')throw new Fault(-32004,'Coordination storage unavailable');
 const stub=ns.getByName('estate-hive-coordination-v1');
 let v;try{v=await stub.perform(name,args,{...who,scopes:[...who.scopes],peers:[...who.peers],acceptFrom:[...who.acceptFrom]});}catch{
  throw new Fault(-32004,'Coordination storage unavailable');
 }
 if(v?.ok===true)return v.result;
 throw new Fault(v?.error?.code??-32004,v?.error?.message??'Coordination storage unavailable');
});
