// Usage: node scripts/live-check.mjs https://YOUR-HOST
// Read-only remote verification; no admin or user credentials are needed.
import assert from 'node:assert/strict';
const base=(process.argv[2]||'http://localhost:3000').replace(/\/$/,'');
const wsBase=base.replace(/^http/,'ws');
const json=async path=>{
  const r=await fetch(base+path,{signal:AbortSignal.timeout(10000)});
  assert.ok(r.ok,`${path}: HTTP ${r.status}`);return r.json();
};
function client(since){
  const ws=new WebSocket(wsBase+'/ws?matchId=demo&since='+since),events=[],waiters=[];
  ws.addEventListener('message',e=>{events.push({...JSON.parse(e.data),receivedAt:Date.now()});for(const fn of waiters.slice())fn()});
  const waitFor=(predicate,timeout=15000)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{const i=waiters.indexOf(check);if(i>=0)waiters.splice(i,1);reject(new Error('Timed out waiting for a message'))},timeout);
    function check(){const msg=events.find(predicate);if(msg){clearTimeout(timer);const i=waiters.indexOf(check);if(i>=0)waiters.splice(i,1);resolve(msg)}}
    waiters.push(check);check()
  });
  return {ws,events,waitFor};
}
const clients=[];
try{
  assert.deepEqual(await json('/api/health'),{status:'ok'});
  const {match}=await json('/api/matches/demo');
  for(let i=0;i<50;i++)clients.push(client(match.seq));
  await Promise.all(clients.map(c=>c.waitFor(e=>e.type==='ready')));
  const target=(await json('/api/matches/demo')).match.seq+1;
  const fanout=await Promise.all(clients.map(c=>c.waitFor(e=>e.type==='ball'&&e.seq===target)));
  const spread=Math.max(...fanout.map(e=>e.receivedAt))-Math.min(...fanout.map(e=>e.receivedAt));
  assert.ok(spread<=1000,'Fan-out arrival spread exceeded 1 second: '+spread+'ms');
  const delays=fanout.map(e=>e.receivedAt-e.timestamp);
  console.log('50-client fanout arrival spread:',spread,'ms; max timestamp delay:',Math.max(...delays),'ms (requires synchronized clocks)');
  clients[0].ws.close();
  await new Promise(r=>setTimeout(r,6500));
  const current=(await json('/api/matches/demo')).match.seq;
  const reconnect=client(target);clients.push(reconnect);
  await reconnect.waitFor(e=>e.type==='ready');
  const replay=reconnect.events.filter(x=>x.type==='ball').map(x=>x.seq);
  assert.ok(replay.length>=current-target);
  for(let i=0;i<replay.length;i++)assert.equal(replay[i],target+i+1);
  console.log('Reconnect replay verified:',replay.length,'consecutive missed balls');
  console.log('PASS: public health, live fanout, ordered replay');
}finally{for(const c of clients)c.ws.close()}
