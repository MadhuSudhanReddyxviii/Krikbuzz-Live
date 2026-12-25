'use strict';
const $=id=>document.getElementById(id);
let match=null,ballHistory=[],lastSeq=0,ws=null,retry=0,reconnectTimer=null,network='connecting',disposed=false;
let filter='all',feedLimit=30,scoreInnings=0,selectedBucket=null,selectedTarget='',authMode='login';
let user=null,token=null,leaderboard=[],messages=[],myPredictions=[];
const CACHE_KEY='krikbuzz.snapshot.v1';
function readStorage(store,key){try{return JSON.parse(store.getItem(key)||'null')}catch{return null}}
function writeStorage(store,key,value){try{store.setItem(key,JSON.stringify(value))}catch{}}
function el(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x}
function empty(text){return el('div','empty',text)}
function setText(id,text){$(id).textContent=text}
function showToast(text){const t=$('toast');t.textContent=text;t.hidden=false;clearTimeout(showToast.timer);showToast.timer=setTimeout(()=>{t.hidden=true},2800)}
function notice(id,text,isError=false){const x=$(id);x.textContent=text;x.classList.toggle('error',isError)}
async function api(path,options={}){
  const headers={...options.headers};
  if(options.body!==undefined)headers['Content-Type']='application/json';
  if(token)headers.Authorization='Bearer '+token;
  let r;
  try{r=await fetch(path,{...options,headers,body:options.body===undefined?undefined:JSON.stringify(options.body)})}
  catch{throw new Error('Network unavailable. Check your connection and retry.')}
  let data;try{data=await r.json()}catch{throw new Error('The server sent an invalid response.')}
  if(!r.ok)throw Object.assign(new Error(data.error||'Request failed'),{status:r.status});
  return data;
}
function stateNetwork(state){
  network=state;const x=$('networkState');
  x.replaceChildren(el('i'),document.createTextNode(state==='live'?'Live sync':state==='offline'?'Offline':'Connecting'));
  x.classList.toggle('offline',state==='offline');
  if(state!=='live')setText('latencyLabel',state==='offline'?'Showing saved score':'Reconnecting…');
  renderPrediction();
}
function cacheSnapshot(){if(match)writeStorage(localStorage,CACHE_KEY,{match,ballHistory:ballHistory.slice(-60),lastSeq})}
function mergeBalls(balls){
  const map=new Map(ballHistory.map(b=>[b.seq,b]));
  for(const b of balls){const old=map.get(b.seq);map.set(b.seq,{...old,...b})}
  ballHistory=[...map.values()].sort((a,b)=>a.seq-b.seq).slice(-300);
}
function symbol(b){return b.kind==='wicket'?'W':b.kind==='wide'?'Wd':b.kind==='no-ball'?'Nb':String(b.runs)}
function scoreOvers(b){return Math.floor(b/6)+'.'+b%6}
function renderMatch(){
  if(!match)return;
  $('scoreboard').setAttribute('aria-busy','false');
  setText('matchTitle',match.title);
  setText('cycleLabel','Match #'+match.cycle);
  setText('inningsLabel','INNINGS '+match.innings);
  for(let n=1;n<=2;n++){
    const i=match.inningsStats[n-1];
    setText('team'+n+'Score',i?i.runs+'/'+i.wickets:'—');
    setText('team'+n+'Overs',i?scoreOvers(i.legalBalls)+' overs':'Yet to bat');
  }
  setText('runRate',Number(match.score.runRate).toFixed(2));
  setText('target',match.target??'—');
  const i=match.inningsStats.at(-1);
  const text=match.result||(i.complete?'Innings complete · next innings starting soon':match.innings===2
    ?match.teams[1].short+' need '+Math.max(0,match.target-i.runs)+' runs from '+Math.max(0,match.maxOvers*6-i.legalBalls)+' balls'
    :match.teams[0].short+' are batting');
  setText('matchStatus',text);
  setText('seqLabel','#'+lastSeq);
  setText('aiBadge',match.aiEnabled?'AI configured':'Factual fallback');
  const row=$('recentBalls');row.replaceChildren();
  for(const b of i.recent)row.append(el('span','ball '+b.kind,b.label));
  if(!i.recent.length)row.append(el('span','muted','Waiting for the first delivery…'));
  renderScorecard();renderPrediction();renderFeed();
}
function renderFeed(){
  const row=$('feed'),items=ballHistory.filter(b=>filter==='all'||(filter==='boundary'&&(b.kind==='four'||b.kind==='six'))||(filter==='wicket'&&b.kind==='wicket')).slice(-feedLimit).reverse();
  row.replaceChildren();
  if(!items.length){row.append(empty(filter==='all'?'Waiting for the first ball…':'No matching deliveries yet.'));return;}
  for(const b of items){
    const item=el('div','feed-row');
    item.append(el('span','over',b.over-1+'.'+b.ball),el('span','ball '+b.kind,symbol(b)));
    const detail=el('div');
    const title=b.kind==='wicket'?'WICKET':b.kind==='six'?'SIX!':b.kind==='four'?'FOUR!':b.kind==='wide'?'Wide':b.kind==='no-ball'?'No ball':b.runs===0?'Dot ball':b.runs+' '+(b.runs===1?'run':'runs');
    detail.append(el('strong','',title),el('p','',b.commentary||b.bowler+' to '+b.batter),
      el('span','feed-score','Match '+b.cycle+' · Inn '+b.innings+' · '+b.team+' '+b.score.runs+'/'+b.score.wickets+' · #'+b.seq+(b.commentarySource==='ai'?' · AI':''))
    );
    item.append(detail);row.append(item);
  }
  $('loadOlder').disabled=network==='offline'||feedLimit>=300||(ballHistory[0]?.seq===1&&feedLimit>=ballHistory.length);
}
function renderScorecard(){
  if(!match)return;
  const n=scoreInnings||match.innings;
  for(const b of document.querySelectorAll('[data-innings]')){const active=Number(b.dataset.innings)===n;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))}
  const i=match.inningsStats[n-1],row=$('scorecardBody');row.replaceChildren();
  if(!i){const tr=el('tr');const td=el('td','','Yet to bat');td.colSpan=6;tr.append(td);row.append(tr)}
  else {
    for(const [idx,b] of i.batters.entries()){
      if(!b.balls&&!b.runs&&!b.out&&idx!==i.striker&&idx!==i.nonStriker)continue;
      const tr=el('tr'),name=el('td','',b.name);
      if(b.out)name.append(el('span','out','out'));else if(idx===i.striker&&!i.complete)name.append(el('span','lime',' *'));
      tr.append(name,...[b.runs,b.balls,b.fours,b.sixes,b.balls?(b.runs*100/b.balls).toFixed(1):'—'].map(v=>el('td','',String(v))));row.append(tr);
    }
  }
  const highlight=$('inningsHighlights'),summary=match.summaries?.find(x=>x.innings===n);
  highlight.hidden=!summary;highlight.replaceChildren();
  if(summary){highlight.append(el('h3','',summary.source==='ai'?'AI innings highlights':'Innings highlights'));const list=el('ul');for(const h of summary.highlights)list.append(el('li','',h));highlight.append(list)}
}
function targetKey(t){return t?t.cycle+':'+t.innings+':'+t.over:''}
function renderPrediction(){
  const t=match?.nextPrediction,key=targetKey(t);
  if(selectedTarget!==key){selectedTarget=key;selectedBucket=null}
  const existing=myPredictions.find(p=>targetKey(p)===key);
  if(t)setText('predictionTarget','Match '+t.cycle+' · Innings '+t.innings+' · Over '+t.over+' — locks at first delivery');
  for(const b of document.querySelectorAll('[data-bucket]')){
    const active=b.dataset.bucket===(existing?.bucket||selectedBucket);
    b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));b.disabled=!t||network!=='live'||Boolean(existing);
  }
  const btn=$('predictButton');btn.disabled=!t||!selectedBucket||Boolean(existing)||network!=='live';
  btn.textContent=existing?'Prediction saved ✓':user?'Confirm prediction →':'Sign in to predict →';
  if(existing)notice('predictionNotice','Locked in: '+existing.bucket+' runs. Points settle when the over ends.');
  else if(network!=='live')notice('predictionNotice','Connect to the live feed to make a prediction.');
  else if(!user)notice('predictionNotice','Sign in to save a prediction.');
  else if(selectedBucket)notice('predictionNotice','10 points for exact bucket, 3 for an adjacent bucket.');
  else notice('predictionNotice','Select the runs you expect in the next over.');
}
function renderLeaderboard(){
  const root=$('leaderboard');root.replaceChildren();
  if(!leaderboard.length){root.append(empty('No predictions yet. Be the first!'));return}
  for(const p of leaderboard.slice(0,10)){
    const row=el('div','leader-row');row.append(el('span','rank',String(p.rank).padStart(2,'0')),
      el('span','avatar',p.name.charAt(0).toUpperCase()),el('span','name',p.name+(p.userId===user?.id?' (you)':'')),el('span','points',p.points+' pts'));root.append(row)
  }
}
function renderMyPredictions(){
  const root=$('myPredictions');root.replaceChildren();
  if(!user){root.append(empty('Sign in to view your predictions.'));return}
  if(!myPredictions.length){root.append(empty('No predictions yet.'));return}
  for(const p of myPredictions.slice(0,12))root.append(el('div','prediction-item','Match '+p.cycle+' · In '+p.innings+' · Over '+p.over+' · '+p.bucket+' runs · '+(p.points===null?'pending':p.points+' pts')));
}
function renderChat(){
  const root=$('messages');root.replaceChildren();
  if(!messages.length){root.append(empty('Be the first to start the conversation.'));return}
  for(const m of messages.slice(-100)){
    const row=el('div','chat-message'),head=el('div');
    head.append(el('strong','',m.name+(m.userId===user?.id?' (you)':'')),el('time','',new Date(m.timestamp).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})));
    row.append(head,el('p','',m.text));root.append(row)
  }
  root.scrollTop=root.scrollHeight;
}
function setSession(session){
  user=session?.user||null;token=session?.token||null;
  writeStorage(sessionStorage,'krikbuzz.session',session||null);
  setText('authButton',user?'Sign out':'Sign in');
  $('authButton').title=user?'Signed in as '+user.name:'Sign in';
  if(!user)myPredictions=[];
  renderPrediction();renderMyPredictions();renderLeaderboard();renderChat();
}
async function refreshMyPredictions(){
  if(!token)return;
  try{myPredictions=(await api('/api/matches/demo/predictions')).predictions;renderMyPredictions();renderPrediction()}
  catch(e){if(e.status===401)setSession(null)}
}
async function refreshChat(){
  try{messages=(await api('/api/matches/demo/chat')).messages;renderChat()}catch{}
}
function connect(){
  if(disposed||ws?.readyState===WebSocket.OPEN||ws?.readyState===WebSocket.CONNECTING)return;
  clearTimeout(reconnectTimer);
  stateNetwork('connecting');
  const protocol=location.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(protocol+'//'+location.host+'/ws?matchId=demo&since='+lastSeq);
  ws=socket;
  socket.onmessage=e=>{
    let event;try{event=JSON.parse(e.data)}catch{return}
    if(event.type==='ball'){
      if(event.seq<=lastSeq)return;
      if(event.seq!==lastSeq+1){socket.close();return}
      lastSeq=event.seq;mergeBalls([event]);
      // Replay messages are compact; the ready message supplies the authoritative current score.
      if(event.match){match={...event.match,aiEnabled:match?.aiEnabled};renderMatch();cacheSnapshot()}
      else {renderFeed();setText('seqLabel','#'+lastSeq)}
      if(network==='live')setText('latencyLabel','Received in '+Math.max(0,Date.now()-event.timestamp)+' ms');
    }else if(event.type==='ready'){
      match=event.match;lastSeq=match.seq;leaderboard=event.leaderboard;retry=0;
      stateNetwork('live');renderMatch();renderLeaderboard();cacheSnapshot();refreshChat();refreshMyPredictions();
    }else if(event.type==='commentary'){
      const ball=ballHistory.find(b=>b.seq===event.seq);
      if(ball){ball.commentary=event.commentary;ball.commentarySource=event.commentarySource;renderFeed();cacheSnapshot()}
    }else if(event.type==='chat'){
      if(!messages.some(m=>m.id===event.message.id)){messages.push(event.message);renderChat()}
    }else if(event.type==='leaderboard'){
      leaderboard=event.leaderboard;renderLeaderboard();refreshMyPredictions()
    }else if(event.type==='summary'&&match?.cycle===event.cycle){
      match.summaries=[...(match.summaries||[]).filter(s=>s.innings!==event.innings),event];renderScorecard();cacheSnapshot()
    }
  };
  socket.onerror=()=>socket.close();
  socket.onclose=()=>{if(ws!==socket||disposed)return;ws=null;stateNetwork('offline');retry++;reconnectTimer=setTimeout(connect,Math.min(8000,750*2**Math.min(retry,4)))};
}
function openAuth(mode='login'){
  authMode=mode;
  $('authTitle').textContent=mode==='signup'?'Join the fan zone':'Welcome back';
  $('nameField').hidden=mode!=='signup';$('name').required=mode==='signup';
  $('password').autocomplete=mode==='signup'?'new-password':'current-password';
  $('authSubmit').textContent=mode==='signup'?'Create account':'Sign in';
  $('switchAuth').textContent=mode==='signup'?'Already a fan? Sign in':'New fan? Create account';notice('authError','');
  if(!$('authDialog').open)$('authDialog').showModal();
}
$('authButton').addEventListener('click',async()=>{
  if(!user)return openAuth();
  try{await api('/api/auth/logout',{method:'POST'})}catch{}
  setSession(null);showToast('Signed out.')
});
$('switchAuth').addEventListener('click',()=>openAuth(authMode==='login'?'signup':'login'));
$('closeAuth').addEventListener('click',()=>$('authDialog').close());
$('authForm').addEventListener('submit',async e=>{
  e.preventDefault();const btn=$('authSubmit');btn.disabled=true;notice('authError','Signing in…');
  try{
    const payload={email:$('email').value,password:$('password').value};
    if(authMode==='signup')payload.name=$('name').value;
    const result=await api('/api/auth/'+authMode,{method:'POST',body:payload});
    setSession(result);$('authDialog').close();$('authForm').reset();showToast('Welcome, '+result.user.name);await refreshMyPredictions()
  }catch(e){notice('authError',e.message,true)}finally{btn.disabled=false}
});
for(const b of document.querySelectorAll('[data-filter]'))b.addEventListener('click',()=>{
  filter=b.dataset.filter;for(const x of document.querySelectorAll('[data-filter]')){x.classList.toggle('active',x===b);x.setAttribute('aria-pressed',String(x===b))}renderFeed()
});
for(const b of document.querySelectorAll('[data-innings]'))b.addEventListener('click',()=>{scoreInnings=Number(b.dataset.innings);renderScorecard()});
for(const b of document.querySelectorAll('[data-bucket]'))b.addEventListener('click',()=>{selectedBucket=b.dataset.bucket;renderPrediction()});
$('predictButton').addEventListener('click',async()=>{
  if(!user)return openAuth();
  if(!match?.nextPrediction||!selectedBucket)return;
  const t={...match.nextPrediction},bucket=selectedBucket,btn=$('predictButton');btn.disabled=true;
  try{
    const result=await api('/api/matches/demo/predictions',{method:'POST',body:{...t,bucket}});
    myPredictions.unshift(result.prediction);renderMyPredictions();renderPrediction();showToast('Prediction locked in!')
  }catch(e){notice('predictionNotice',e.message,true);btn.disabled=false}
});
$('chatForm').addEventListener('submit',async e=>{
  e.preventDefault();if(!user)return openAuth();
  const text=$('chatText').value.trim();if(!text)return;
  const btn=e.target.querySelector('button');btn.disabled=true;notice('chatNotice','Checking message…');
  try{
    const {message}=await api('/api/matches/demo/chat',{method:'POST',body:{text}});
    if(!messages.some(m=>m.id===message.id)){messages.push(message);renderChat()}
    $('chatText').value='';notice('chatNotice','Message sent. Keep it friendly.')
  }catch(e){notice('chatNotice',e.message,true)}finally{btn.disabled=false}
});
async function ask(question){
  if(!question.trim())return;
  const answer=$('answer'),btn=$('askForm').querySelector('button[type=submit]');btn.disabled=true;
  answer.textContent='Checking stored match data…';
  try{
    const result=await api('/api/matches/demo/ask',{method:'POST',body:{question}});
    answer.textContent=result.answer;answer.append(el('small','',result.source==='ai'?'AI-selected · verified database fact':'Grounded in stored match data'));
  }catch(e){answer.textContent=e.message}finally{btn.disabled=false}
}
$('askForm').addEventListener('submit',e=>{e.preventDefault();ask($('question').value)});
for(const b of document.querySelectorAll('[data-question]'))b.addEventListener('click',()=>{$('question').value=b.dataset.question;ask(b.dataset.question)});
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
if(Speech){
  $('voiceButton').hidden=false;
  $('voiceButton').addEventListener('click',()=>{
    const recognition=new Speech();recognition.lang='en-IN';
    recognition.onstart=()=>{$('voiceButton').textContent='…'};
    recognition.onresult=e=>{$('question').value=e.results[0][0].transcript;ask($('question').value)};
    recognition.onerror=()=>showToast('Voice input unavailable. Please type your question.');
    recognition.onend=()=>{$('voiceButton').textContent='🎙'};
    try{recognition.start()}catch{showToast('Could not start microphone.')}
  })
}
$('loadOlder').addEventListener('click',async()=>{
  const btn=$('loadOlder');btn.disabled=true;
  try{const earliest=ballHistory[0]?.seq||1;const {balls}=await api('/api/matches/demo/balls?since='+Math.max(0,earliest-51));mergeBalls(balls);feedLimit=Math.min(300,feedLimit+50);renderFeed()}
  catch(e){showToast(e.message);btn.disabled=false}
});
window.addEventListener('online',()=>{retry=0;connect()});
window.addEventListener('offline',()=>stateNetwork('offline'));
(async()=>{
  setSession(readStorage(sessionStorage,'krikbuzz.session'));
  const cached=readStorage(localStorage,CACHE_KEY);
  if(cached?.match){match=cached.match;ballHistory=cached.ballHistory||[];lastSeq=cached.lastSeq||0;renderMatch();stateNetwork('offline')}
  try{
    const data=await api('/api/matches/demo');match=data.match;
    // On fresh visits the snapshot is the starting cursor. On return visits,
    // retain the saved cursor so WebSocket replay includes every missed ball.
    if(!cached||lastSeq>match.seq){lastSeq=match.seq;ballHistory=[]}
    mergeBalls(data.balls);renderMatch();
    if(!cached)cacheSnapshot();
  }catch(e){if(!cached){setText('matchStatus','Could not load match. Reconnecting…');$('scoreboard').setAttribute('aria-busy','false');$('feed').replaceChildren(empty(e.message))}}
  try{leaderboard=(await api('/api/matches/demo/leaderboard')).leaderboard;renderLeaderboard()}catch{}
  refreshChat();refreshMyPredictions();connect();
  if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
})();
