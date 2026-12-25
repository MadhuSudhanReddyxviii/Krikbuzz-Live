import http from 'node:http';
import { readFileSync,statSync,mkdirSync,chownSync } from 'node:fs';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { dirname,resolve,extname } from 'node:path';
import { openDb,transaction } from './db.js';
import { initialState,advance,publicState,scorePrediction,BUCKETS,MAX_OVERS,MATCH_ID } from './cricket.js';
import { createUser,issueToken,authenticate,verifyPassword,publicUser } from './auth.js';
import { createAI,commentaryOptions } from './ai.js';
import { upgrade } from './ws.js';

const PUBLIC=fileURLToPath(new URL('../public/',import.meta.url));
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.ico':'image/x-icon'};
const err=(status,message)=>Object.assign(new Error(message),{status});
const validString=(v,min,max)=>typeof v==='string'&&v.trim().length>=min&&v.trim().length<=max;
const integer=(v,min=0)=>Number.isSafeInteger(v)&&v>=min;
function json(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
}
async function body(req){
  let bytes=0,parts=[];
  for await(const chunk of req){bytes+=chunk.length;if(bytes>16384)throw err(413,'Request too large');parts.push(chunk);}
  try {const b=JSON.parse(Buffer.concat(parts).toString()||'{}');if(!b||typeof b!=='object'||Array.isArray(b))throw new Error();return b;}catch{throw err(400,'Invalid JSON body');}
}
function parseSince(value){
  if(value===null||value==='')return 0;
  const n=Number(value);if(!integer(n))throw err(400,'since must be a non-negative integer');return n;
}
export function createApp(options={}){
  const db=openDb(options.dbPath??process.env.DB_PATH??'./data/krikbuzz.sqlite');
  const ai=options.ai??createAI();
  db.prepare('INSERT OR IGNORE INTO matches(id,state) VALUES(?,?)').run(MATCH_ID,JSON.stringify(initialState()));
  const adminEmail=process.env.ADMIN_EMAIL,adminPassword=process.env.ADMIN_PASSWORD;
  if(adminEmail&&adminPassword&&adminPassword.length>=8&&!db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail.toLowerCase()))createUser(db,{email:adminEmail,password:adminPassword,name:'Match Admin'},'admin');
  const peers=new Set(),rate=new Map(),authRate=new Map(),jobs=new Set();
  let stopped=false;
  function state(){return JSON.parse(db.prepare('SELECT state FROM matches WHERE id=?').get(MATCH_ID).state);}
  function match(){return {...publicState(state()),aiEnabled:ai.enabled,connectedFans:peers.size};}
  function balls(since=0){return db.prepare('SELECT event FROM balls WHERE match_id=? AND seq>? ORDER BY seq').all(MATCH_ID,since).map(r=>JSON.parse(r.event));}
  function latest(limit=30){return db.prepare('SELECT event FROM balls WHERE match_id=? ORDER BY seq DESC LIMIT ?').all(MATCH_ID,limit).reverse().map(r=>JSON.parse(r.event));}
  function broadcast(event){
    const serialized=JSON.stringify(event);
    for(const peer of peers)if(!peer.socket.destroyed)peer.send(serialized);
  }
  function leaderboard(){
    return db.prepare(`SELECT u.id AS userId,u.name,COALESCE(SUM(p.points),0) AS points,
      COUNT(p.id) AS predictions,SUM(CASE WHEN p.points=10 THEN 1 ELSE 0 END) AS correct
      FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=?
      GROUP BY u.id,u.name ORDER BY points DESC,correct DESC,u.name ASC LIMIT 100`).all(MATCH_ID)
      .map((r,index)=>({...r,rank:index+1}));
  }
  function later(promise){
    jobs.add(promise);
    promise.catch(e=>console.error('Background operation:',e.message)).finally(()=>jobs.delete(promise));
  }
  function tick(outcome){
    const prev=state();
    const {state:next,event,settledOver}=advance(prev,outcome);
    // Make an accurate fallback available immediately. The provider never delays a ball.
    event.commentary=commentaryOptions(event)[0];
    event.commentarySource=ai.enabled?'pending':'fallback';
    const stored={...event};delete stored.match;
    transaction(db,()=>{
      db.prepare('INSERT INTO balls VALUES(?,?,?,?,?,?)').run(MATCH_ID,event.seq,event.cycle,event.innings,event.over,JSON.stringify(stored));
      db.prepare('UPDATE matches SET state=? WHERE id=?').run(JSON.stringify(next),MATCH_ID);
      if(settledOver){
        const p=db.prepare('SELECT id,bucket FROM predictions WHERE match_id=? AND cycle=? AND innings=? AND over_no=? AND points IS NULL').all(MATCH_ID,settledOver.cycle,settledOver.innings,settledOver.over);
        const update=db.prepare('UPDATE predictions SET points=?,actual_bucket=? WHERE id=?');
        for(const row of p)update.run(scorePrediction(row.bucket,settledOver.bucket),settledOver.bucket,row.id);
      }
    });
    broadcast(event);
    if(settledOver)broadcast({type:'leaderboard',leaderboard:leaderboard(),settledOver});
    if(ai.enabled)later(ai.commentary(stored).then(result=>{
      if(stopped)return;
      const updated={...stored,commentary:result.text,commentarySource:result.source};
      db.prepare('UPDATE balls SET event=? WHERE match_id=? AND seq=?').run(JSON.stringify(updated),MATCH_ID,stored.seq);
      broadcast({type:'commentary',seq:stored.seq,commentary:result.text,commentarySource:result.source});
    }));
    if(event.inningsComplete)later(ai.summary(next.inningsStats.at(-1)).then(result=>{
      if(stopped)return;
      const current=state();
      if(current.cycle===event.cycle){
        current.summaries=[...current.summaries.filter(x=>x.innings!==event.innings),{innings:event.innings,...result}];
        db.prepare('UPDATE matches SET state=? WHERE id=?').run(JSON.stringify(current),MATCH_ID);
        broadcast({type:'summary',cycle:event.cycle,innings:event.innings,...result});
      }
    }));
    return event;
  }
  function requireUser(req){const u=authenticate(db,req.headers.authorization);if(!u)throw err(401,'Sign in to continue');return u;}
  function limit(map,key,max,window){
    const now=Date.now(),entries=(map.get(key)||[]).filter(t=>now-t<window);
    if(entries.length>=max)return false;
    entries.push(now);map.set(key,entries);return true;
  }
  function predictionTarget(s,innings,over){
    const desired=publicState(s).nextPrediction;
    // The next unstarted over is always the UI target. More distant future
    // overs in this match can also be pre-entered, but started ones cannot.
    if(desired.innings===innings&&desired.over===over)return desired;
    if(s.status==='complete')return null;
    if(innings<s.innings)return null;
    if(innings>s.innings)return {cycle:s.cycle,innings,over};
    const i=s.inningsStats.at(-1),currentOver=Math.floor(i.legalBalls/6)+1;
    if(i.complete||over<currentOver||(over===currentOver&&i.overDeliveries>0))return null;
    return {cycle:s.cycle,innings,over};
  }
  const server=http.createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://localhost'),path=url.pathname,method=req.method;
      if(path==='/api/health'&&method==='GET')return json(res,200,{status:'ok'});
      if(path==='/api/auth/signup'&&method==='POST'){
        if(!limit(authRate,req.socket.remoteAddress+':signup',30,60000))throw err(429,'Too many signups; retry shortly');
        const b=await body(req);
        if(!validString(b.email,3,254)||!/^\S+@\S+\.\S+$/.test(b.email.trim())||!validString(b.password,8,128)||!validString(b.name,1,40))throw err(400,'Provide a valid email, name and password (8–128 characters)');
        if(db.prepare('SELECT id FROM users WHERE email=?').get(b.email.trim().toLowerCase()))throw err(409,'Email is already registered');
        const u=createUser(db,b,'fan');return json(res,201,issueToken(db,u));
      }
      if(path==='/api/auth/login'&&method==='POST'){
        if(!limit(authRate,req.socket.remoteAddress+':login',30,60000))throw err(429,'Too many attempts; retry shortly');
        const b=await body(req);
        if(!validString(b.email,3,254)||!validString(b.password,1,128))throw err(400,'Invalid credentials');
        const u=db.prepare('SELECT * FROM users WHERE email=?').get(b.email.trim().toLowerCase());
        if(!u||!verifyPassword(b.password,u.password_hash))throw err(401,'Invalid email or password');
        return json(res,200,issueToken(db,u));
      }
      if(path==='/api/auth/logout'&&method==='POST'){
        requireUser(req);const {hashToken}=await import('./auth.js');
        db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(req.headers.authorization.slice(7)));
        return json(res,200,{ok:true});
      }
      if(path==='/api/auth/me'&&method==='GET')return json(res,200,{user:publicUser(requireUser(req))});
      if(path==='/api/matches'&&method==='GET')return json(res,200,{matches:[match()]});
      const route=path.match(/^\/api\/matches\/([^/]+)(?:\/([^/]+))?$/);
      if(route){
        const [,id,action]=route;
        if(id!==MATCH_ID)throw err(404,'Match not found');
        if(!action&&method==='GET')return json(res,200,{match:match(),balls:latest()});
        if(action==='balls'&&method==='GET')return json(res,200,{balls:balls(parseSince(url.searchParams.get('since')))});
        if(action==='leaderboard'&&method==='GET')return json(res,200,{leaderboard:leaderboard()});
        if(action==='predictions'&&method==='GET'){
          const u=requireUser(req);
          return json(res,200,{predictions:db.prepare('SELECT cycle,innings,over_no AS over,bucket,points,actual_bucket AS actualBucket FROM predictions WHERE match_id=? AND user_id=? ORDER BY id DESC LIMIT 100').all(id,u.id)});
        }
        if(action==='predictions'&&method==='POST'){
          const u=requireUser(req),b=await body(req);
          if(!integer(b.innings,1)||b.innings>2||!integer(b.over,1)||b.over>MAX_OVERS||!BUCKETS.includes(b.bucket))throw err(400,'Use innings 1 or 2, over 1–5 and bucket 0-5, 6-10 or 11+');
          // Explicit transaction serializes prediction locking with ball insertion.
          const prediction=transaction(db,()=>{
            const target=predictionTarget(state(),b.innings,b.over);
            if(!target)throw err(409,'Prediction locked: that over has already started');
            if(b.cycle!==undefined&&b.cycle!==target.cycle)throw err(409,'Demo match has advanced; refresh your prediction');
            if(db.prepare('SELECT id FROM predictions WHERE match_id=? AND cycle=? AND innings=? AND over_no=? AND user_id=?').get(id,target.cycle,b.innings,b.over,u.id))throw err(409,'You already predicted this over');
            db.prepare('INSERT INTO predictions(match_id,cycle,innings,over_no,user_id,bucket,created_at) VALUES(?,?,?,?,?,?,?)').run(id,target.cycle,b.innings,b.over,u.id,b.bucket,Date.now());
            return {...target,bucket:b.bucket,points:null};
          });
          broadcast({type:'leaderboard',leaderboard:leaderboard()});
          return json(res,201,{prediction});
        }
        if(action==='chat'&&method==='GET'){
          const messages=db.prepare('SELECT c.id,c.text,c.created_at AS timestamp,u.name,u.id AS userId FROM chat c JOIN users u ON c.user_id=u.id WHERE c.match_id=? ORDER BY c.id DESC LIMIT 100').all(id).reverse();
          return json(res,200,{messages});
        }
        if(action==='chat'&&method==='POST'){
          const u=requireUser(req),b=await body(req);
          if(!validString(b.text,1,280))throw err(400,'Message must contain 1–280 characters');
          if(!limit(rate,id+':'+u.id,5,10000))throw err(429,'Slow down: maximum 5 messages per 10 seconds');
          const decision=await ai.moderate(b.text.trim());
          if(!decision.allowed)throw err(422,'Message blocked by moderation');
          const at=Date.now(),text=b.text.trim();
          const inserted=db.prepare('INSERT INTO chat(match_id,user_id,text,created_at) VALUES(?,?,?,?)').run(id,u.id,text,at);
          const message={id:Number(inserted.lastInsertRowid),name:u.name,userId:u.id,text,timestamp:at};
          broadcast({type:'chat',message});return json(res,201,{message,moderation:decision.source});
        }
        if(action==='ask'&&method==='POST'){
          const b=await body(req);
          if(!validString(b.question,1,400))throw err(400,'Question must contain 1–400 characters');
          if(!limit(rate,'ask:'+req.socket.remoteAddress,30,60000))throw err(429,'Too many questions; try again shortly');
          // The LLM receives only an immutable snapshot of the stored facts, never a DB connection.
          const snapshot=match(),recent=latest(10).filter(x=>x.cycle===snapshot.cycle);
          return json(res,200,await ai.ask(b.question,snapshot,recent));
        }
        if(action==='simulate'&&method==='POST'){
          const u=requireUser(req);if(u.role!=='admin')throw err(403,'Admin role required');
          return json(res,200,{ball:tick()});
        }
      }
      if(path.startsWith('/api/'))throw err(404,'Endpoint not found');
      if(method!=='GET'&&method!=='HEAD')throw err(405,'Method not allowed');
      const file=resolve(PUBLIC,path==='/'?'index.html':'.'+decodeURIComponent(path));
      if(!file.startsWith(resolve(PUBLIC)+'/')||!statSync(file,{throwIfNoEntry:false})?.isFile())throw err(404,'Not found');
      const headers={'Content-Type':mime[extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer','Cache-Control':file.endsWith('index.html')?'no-cache':'public, max-age=300',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"};
      res.writeHead(200,headers);res.end(method==='HEAD'?undefined:readFileSync(file));
    }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:'Server error'});else res.end();if(!e.status)console.error(e);}
  });
  server.on('upgrade',(req,socket,head)=>{
    try{
      const url=new URL(req.url,'http://localhost');
      if(url.pathname!=='/ws'||url.searchParams.get('matchId')!==MATCH_ID){socket.end('HTTP/1.1 404 Not Found\r\n\r\n');return;}
      const since=parseSince(url.searchParams.get('since'));
      const peer=upgrade(req,socket,head);if(!peer)return;
      // JavaScript runs this synchronous replay to completion before a timer can
      // emit a new ball. Only then register the socket for live events.
      for(const row of db.prepare('SELECT event FROM balls WHERE match_id=? AND seq>? ORDER BY seq').iterate(MATCH_ID,since)){
        if(socket.destroyed)break;
        peer.send(row.event);
      }
      if(socket.destroyed)return;
      peers.add(peer);socket.on('close',()=>peers.delete(peer));
      peer.send({type:'ready',match:match(),leaderboard:leaderboard()});
    }catch{socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');}
  });
  const interval=options.interval??Number(process.env.BALL_INTERVAL_MS||3000);
  const timer=options.simulate===false?null:setInterval(()=>{try{tick();}catch(e){console.error('Simulator:',e.message);}},Math.max(100,Math.min(3000,interval||3000)));
  const cleanup=setInterval(()=>{const now=Date.now();for(const map of [rate,authRate])for(const [key,times] of map)if(now-times.at(-1)>60000)map.delete(key);db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now);},60000);
  cleanup.unref();
  return {server,db,tick,match,async close(){
    stopped=true;clearInterval(timer);clearInterval(cleanup);
    for(const p of peers)p.socket.destroy();
    await new Promise(r=>server.listening?server.close(r):r());db.close();
  }};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  // Container volume may be mounted as root. Prepare only the DB directory and
  // known SQLite files, then drop privileges before listening or opening the DB.
  if(process.env.DROP_ROOT==='1'&&process.getuid?.()===0){
    const path=resolve(process.env.DB_PATH||'./data/krikbuzz.sqlite'),dir=dirname(path);
    mkdirSync(dir,{recursive:true});chownSync(dir,1000,1000);
    for(const file of [path,path+'-wal',path+'-shm'])if(statSync(file,{throwIfNoEntry:false}))chownSync(file,1000,1000);
    process.setgid(1000);process.setuid(1000);
  }
  const app=createApp();const port=Number(process.env.PORT||3000);
  app.server.listen(port,'0.0.0.0',()=>console.log('Krikbuzz Live listening on port '+port+' | AI '+(process.env.AI_API_KEY?'configured':'fallback mode')));
  process.on('SIGTERM',()=>app.close().then(()=>process.exit(0)));
  process.on('SIGINT',()=>app.close().then(()=>process.exit(0)));
}
