import { randomInt } from 'node:crypto';

export const MATCH_ID = 'demo';
export const MAX_OVERS = 5;
export const BUCKETS = ['0-5','6-10','11+'];
const teams = [
  { code:'BLU', name:'Bengaluru Blazers', short:'Blazers', color:'#4c8eff', players:['Arjun Rao','Rohan Mehta','Kabir Sen','Dev Sharma','Vihaan Patel','Ishaan Kumar','Aarav Das','Aditya Nair','Manav Singh','Neil Shah','Samir Khan'] },
  { code:'GLD', name:'Mumbai Gold', short:'Gold', color:'#f6bd57', players:['Aryan Joshi','Kunal Verma','Sahil Iyer','Aman Gupta','Rehan Ali','Nikhil Sethi','Varun Bhat','Aniket Bose','Rishi Kapoor','Harsh Malhotra','Om Mishra'] }
];
export function freshInnings(number) {
  const team = teams[number-1];
  return { number, team: team.code, runs:0, wickets:0, legalBalls:0, deliveries:0,
    extras:0, overRuns:0, overDeliveries:0, striker:0, nonStriker:1, nextBatter:2,
    batters:team.players.map(name=>({name,runs:0,balls:0,fours:0,sixes:0,out:false})),
    recent:[], complete:false };
}
export function initialState(cycle=1, seq=0) {
  return { id:MATCH_ID, title:'Bengaluru Blazers vs Mumbai Gold', format:'5-over demo',
    teams, maxOvers:MAX_OVERS, cycle, seq, innings:1, inningsStats:[freshInnings(1)],
    status:'live', target:null, result:null, updatedAt:null, summaries:[] };
}
export function overs(legalBalls) { return Math.floor(legalBalls/6)+'.'+legalBalls%6; }
export function bucketFor(runs) { return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+'; }
export function scorePrediction(predicted, actual) {
  const delta = Math.abs(BUCKETS.indexOf(predicted)-BUCKETS.indexOf(actual));
  return delta===0 ? 10 : delta===1 ? 3 : 0;
}
export function nextPrediction(state) {
  if (state.status === 'complete') return {cycle:state.cycle+1,innings:1,over:1};
  const i = state.inningsStats.at(-1);
  if (i.complete) return {cycle:state.cycle,innings:2,over:1};
  const started = i.overDeliveries > 0;
  const next = Math.floor(i.legalBalls/6)+1+(started?1:0);
  if (next<=MAX_OVERS) return {cycle:state.cycle,innings:state.innings,over:next};
  if (state.innings===1) return {cycle:state.cycle,innings:2,over:1};
  return {cycle:state.cycle+1,innings:1,over:1};
}
export function publicState(state) {
  const i=state.inningsStats.at(-1);
  const allBatters=state.inningsStats.flatMap(x=>x.batters.map(b=>({...b,team:x.team})));
  const topScorer=allBatters.filter(b=>b.balls>0).sort((a,b)=>b.runs-a.runs||a.balls-b.balls)[0]||null;
  return {...state,score:{runs:i.runs,wickets:i.wickets,overs:overs(i.legalBalls),
    legalBalls:i.legalBalls,runRate:i.legalBalls ? Number((i.runs*6/i.legalBalls).toFixed(2)) : 0,
    extras:i.extras,team:i.team}, nextPrediction:nextPrediction(state), topScorer};
}
export function rollOutcome(roll=randomInt(100)) {
  if(roll<6) return {runs:1,batRuns:0,extra:1,kind:'wide',legal:false,wicket:false};
  if(roll<9) return {runs:1,batRuns:0,extra:1,kind:'no-ball',legal:false,wicket:false};
  if(roll<16) return {runs:0,batRuns:0,extra:0,kind:'wicket',legal:true,wicket:true};
  const n=roll<33?0:roll<57?1:roll<71?2:roll<75?3:roll<92?4:6;
  return {runs:n,batRuns:n,extra:0,kind:n===4?'four':n===6?'six':'runs',legal:true,wicket:false};
}
export function advance(previous,outcome=rollOutcome(),now=Date.now()) {
  let s=structuredClone(previous);
  if(s.status==='complete') s=initialState(s.cycle+1,s.seq);
  else if(s.inningsStats.at(-1).complete) {
    s.innings=2; s.target=s.inningsStats[0].runs+1;
    s.inningsStats.push(freshInnings(2));
  }
  const i=s.inningsStats.at(-1), team=teams[s.innings-1], opposition=teams[2-s.innings];
  const over=Math.floor(i.legalBalls/6)+1, ball=i.legalBalls%6+1;
  const batter=i.batters[i.striker], batterName=batter.name;
  const bowler=opposition.players[10-(over-1)%5];
  i.deliveries++; i.overDeliveries++; i.runs+=outcome.runs; i.extras+=outcome.extra; i.overRuns+=outcome.runs;
  if(outcome.legal) { i.legalBalls++; batter.balls++; }
  batter.runs+=outcome.batRuns;
  if(outcome.kind==='four') batter.fours++;
  if(outcome.kind==='six') batter.sixes++;
  if(outcome.wicket){ i.wickets++; batter.out=true; if(i.nextBatter<11)i.striker=i.nextBatter++; }
  else if(outcome.batRuns%2===1) [i.striker,i.nonStriker]=[i.nonStriker,i.striker];
  const overComplete=outcome.legal && i.legalBalls%6===0;
  const inningsComplete=i.legalBalls>=MAX_OVERS*6 || i.wickets>=10 || (s.innings===2&&i.runs>=s.target);
  const settledOver=overComplete||inningsComplete ? {cycle:s.cycle,innings:s.innings,over,runs:i.overRuns,bucket:bucketFor(i.overRuns)} : null;
  if(overComplete){ [i.striker,i.nonStriker]=[i.nonStriker,i.striker]; i.overRuns=0; i.overDeliveries=0; }
  if(inningsComplete) {
    i.complete=true;
    if(s.innings===2){
      s.status='complete';
      const margin=i.runs-s.inningsStats[0].runs;
      s.result=margin>0?teams[1].short+' win by '+(10-i.wickets)+' wickets':margin===0?'Match tied':teams[0].short+' win by '+(-margin)+' runs';
    }
  }
  const symbol=outcome.kind==='wicket'?'W':outcome.kind==='wide'?'Wd':outcome.kind==='no-ball'?'Nb':String(outcome.runs);
  i.recent=[...i.recent,{label:symbol,kind:outcome.kind}].slice(-12);
  s.seq++;s.updatedAt=now;
  const event={type:'ball',matchId:MATCH_ID,seq:s.seq,cycle:s.cycle,innings:s.innings,over,ball,
    delivery:i.deliveries,legalBall:outcome.legal,overs:overs(i.legalBalls),batter:batterName,bowler,team:team.code,
    ...outcome,score:{runs:i.runs,wickets:i.wickets,overs:overs(i.legalBalls),legalBalls:i.legalBalls,
      runRate:i.legalBalls?Number((i.runs*6/i.legalBalls).toFixed(2)):0},
    commentary:'',commentarySource:'pending',timestamp:now,overComplete,inningsComplete,
    match:publicState(s)};
  return {state:s,event,settledOver};
}
