import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { createUser } from '../src/auth.js';
import { createAI } from '../src/ai.js';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const run=n=>({runs:n,batRuns:n,extra:0,kind:n===4?'four':n===6?'six':'runs',legal:true,wicket:false});
async function fixture(t,opts={}){
  const app=createApp({dbPath:':memory:',simulate:false,ai:createAI({key:''}),...opts});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(()=>app.close());
  const root='http://127.0.0.1:'+app.server.address().port;
  const req=async(path,{method='GET',data,token}={})=>{
    const r=await fetch(root+path,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:data?JSON.stringify(data):undefined});
    return {status:r.status,data:await r.json()};
  };
  return {app,req,root};
}
async function signup(req,email='fan@example.com',name='Fan'){
  const r=await req('/api/auth/signup',{method:'POST',data:{email,password:'secure123',name,role:'admin'}});
  assert.equal(r.status,201);assert.equal(r.data.user.role,'fan');return r.data.token;
}
function connect(root,since){
  const socket=new WebSocket(root.replace('http:','ws:')+'/ws?matchId=demo&since='+since);
  const events=[],waiters=[];
  socket.addEventListener('message',e=>{events.push(JSON.parse(e.data));for(const f of waiters.slice())f()});
  const waitFor=predicate=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{const i=waiters.indexOf(check);if(i>=0)waiters.splice(i,1);reject(new Error('WebSocket timeout'))},4000);
    function check(){const v=events.find(predicate);if(v){clearTimeout(timer);const i=waiters.indexOf(check);if(i>=0)waiters.splice(i,1);resolve(v)}}
    waiters.push(check);check();
  });
  return {socket,events,waitFor};
}
test('HTTP contract, secure auth, roles, scoreboard, locking, unique predictions and scoring',async t=>{
  const {app,req}=await fixture(t);
  assert.deepEqual((await req('/api/health')).data,{status:'ok'});
  const token=await signup(req);
  assert.equal((await req('/api/auth/login',{method:'POST',data:{email:'fan@example.com',password:'bad'}})).status,401);
  const login=await req('/api/auth/login',{method:'POST',data:{email:'fan@example.com',password:'secure123'}});
  assert.equal(login.status,200);assert.ok(login.data.token);
  assert.equal((await req('/api/matches')).data.matches[0].id,'demo');
  const p={innings:1,over:1,bucket:'6-10'};
  const predict=(data)=>req('/api/matches/demo/predictions',{method:'POST',token,data});
  assert.equal((await predict(p)).status,201);assert.equal((await predict(p)).status,409);
  assert.equal((await req('/api/matches/demo/simulate',{method:'POST',token})).status,403);
  assert.equal((await req('/api/matches/demo/simulate',{method:'POST'})).status,401);
  const other=await signup(req,'other@example.com','Other fan');
  app.tick(run(1));
  assert.equal((await req('/api/matches/demo/predictions',{method:'POST',token:other,data:p})).status,409);
  for(let i=0;i<5;i++)app.tick(run(1));
  const score=(await req('/api/matches/demo')).data.match.score;
  assert.deepEqual(score,{runs:6,wickets:0,overs:'1.0',legalBalls:6,runRate:6,extras:0,team:'BLU'});
  assert.equal((await req('/api/matches/demo/leaderboard')).data.leaderboard[0].points,10);
  assert.deepEqual((await req('/api/matches/demo/balls?since=3')).data.balls.map(b=>b.seq),[4,5,6]);
  createUser(app.db,{email:'admin@example.com',password:'admin12345',name:'Admin'},'admin');
  const admin=(await req('/api/auth/login',{method:'POST',data:{email:'admin@example.com',password:'admin12345'}})).data.token;
  assert.equal((await req('/api/matches/demo/simulate',{method:'POST',token:admin})).status,200);
  assert.equal(app.match().seq,7);
});
test('50-client fanout under one second; ordered missed replay before live ball',async t=>{
  const {app,root}=await fixture(t);
  const clients=Array.from({length:50},()=>connect(root,0));
  t.after(()=>clients.forEach(c=>c.socket.close()));
  await Promise.all(clients.map(c=>c.waitFor(e=>e.type==='ready')));
  const started=performance.now();app.tick(run(4));
  const events=await Promise.all(clients.map(c=>c.waitFor(e=>e.type==='ball')));
  const elapsed=performance.now()-started;
  assert.ok(elapsed<1000,'fanout took '+elapsed+'ms');
  assert.ok(events.every(e=>e.seq===1&&e.runs===4));
  clients[0].socket.close();app.tick(run(1));app.tick(run(0));app.tick(run(6));
  const reconnect=connect(root,1);t.after(()=>reconnect.socket.close());
  await reconnect.waitFor(e=>e.type==='ready');
  app.tick(run(1));await reconnect.waitFor(e=>e.type==='ball'&&e.seq===5);
  assert.deepEqual(reconnect.events.filter(e=>e.type==='ball').map(e=>e.seq),[2,3,4,5]);
  console.log('50-client local fanout:',elapsed.toFixed(1),'ms');
});
test('chat broadcasts, blocks abuse with 422 and rate limits at 5/10 seconds',async t=>{
  const {req,root}=await fixture(t);const token=await signup(req);
  const client=connect(root,0);t.after(()=>client.socket.close());await client.waitFor(e=>e.type==='ready');
  const chat=text=>req('/api/matches/demo/chat',{method:'POST',token,data:{text}});
  const ok=await chat('Go Blazers!');assert.equal(ok.status,201);
  assert.equal((await client.waitFor(e=>e.type==='chat')).message.text,'Go Blazers!');
  assert.equal((await chat('You are an idiot')).status,422);
  for(let i=0;i<3;i++)assert.equal((await chat('Good ball '+i)).status,201);
  assert.equal((await chat('Another message')).status,429);
});
test('AI Q&A is database-grounded and unsupported requests refuse',async t=>{
  const {req,app}=await fixture(t);app.tick(run(4));
  const ask=question=>req('/api/matches/demo/ask',{method:'POST',data:{question}});
  assert.match((await ask('Who is the top scorer?')).data.answer,/Arjun Rao.*4 runs/);
  assert.match((await ask('What is the run rate?')).data.answer,/24\.00/);
  assert.match((await ask('What will the weather be tomorrow?')).data.answer,/only answer/i);
});
test('ball broadcast happens before slow AI commentary resolves',async t=>{
  let release;const ai={...createAI({key:''}),enabled:true,commentary:()=>new Promise(r=>{release=r})};
  const {app,root,req}=await fixture(t,{ai});
  const client=connect(root,0);t.after(()=>client.socket.close());await client.waitFor(e=>e.type==='ready');
  app.tick(run(4));const b=await client.waitFor(e=>e.type==='ball');assert.equal(b.commentarySource,'pending');
  release({text:'Four grounded runs.',source:'ai'});
  await client.waitFor(e=>e.type==='commentary');
  assert.equal((await req('/api/matches/demo/balls?since=0')).data.balls[0].commentarySource,'ai');
});
test('SQLite persistence survives process restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'krikbuzz-test-'));const path=join(dir,'test.sqlite');
  const app=createApp({dbPath:path,simulate:false,ai:createAI({key:''})});
  app.tick(run(6));await app.close();
  const next=createApp({dbPath:path,simulate:false,ai:createAI({key:''})});
  assert.equal(next.match().seq,1);assert.equal(next.match().score.runs,6);
  next.tick(run(1));assert.equal(next.match().seq,2);await next.close();rmSync(dir,{recursive:true,force:true});
});
test('static frontend and PWA assets are served with valid status',async t=>{
  const {root}=await fixture(t);
  const document=await fetch(root+'/');assert.equal(document.status,200);assert.match(await document.text(),/Ask the match/);
  for(const path of ['/app.js','/styles.css','/manifest.webmanifest','/sw.js','/icon-192.png','/icon-512.png']){
    const r=await fetch(root+path);assert.equal(r.status,200,path);assert.ok((await r.arrayBuffer()).byteLength>0);
  }
});
test('provider integration respects constrained responses and moderation',async t=>{
  const http=await import('node:http');
  const mock=http.createServer(async(req,res)=>{
    let parts=[];for await(const c of req)parts.push(c);
    const payload=JSON.parse(Buffer.concat(parts).toString());
    assert.equal(req.headers.authorization,'Bearer test-key');
    const prompt=payload.messages[0].content;
    const output=prompt.includes('commentator')?'2':prompt.includes('Moderate')?'BLOCK':prompt.includes('fact ID')?'top':'2,1,0';
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:output}}]}));
  });
  await new Promise(r=>mock.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>mock.close(r)));
  const ai=createAI({key:'test-key',base:'http://127.0.0.1:'+mock.address().port,model:'mock'});
  const {app,root,req}=await fixture(t,{ai});
  const socket=connect(root,0);t.after(()=>socket.socket.close());await socket.waitFor(e=>e.type==='ready');
  app.tick(run(4));await socket.waitFor(e=>e.type==='commentary');
  const ball=(await req('/api/matches/demo/balls?since=0')).data.balls[0];
  assert.equal(ball.commentarySource,'ai');assert.match(ball.commentary,/4\/0/);
  const answer=(await req('/api/matches/demo/ask',{method:'POST',data:{question:'Who is the top scorer?'}})).data;
  assert.equal(answer.source,'ai');assert.match(answer.answer,/Arjun Rao.*4 runs/);
  const unrelated=(await req('/api/matches/demo/ask',{method:'POST',data:{question:'How many planets are there?'}})).data;
  assert.match(unrelated.answer,/only answer/i);
  const token=await signup(req);assert.equal((await req('/api/matches/demo/chat',{method:'POST',token,data:{text:'Mock AI classified this message as abusive'}})).status,422);
});
