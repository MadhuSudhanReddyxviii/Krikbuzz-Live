import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState,advance,rollOutcome,scorePrediction,bucketFor,publicState } from '../src/cricket.js';
const run=n=>({runs:n,batRuns:n,extra:0,kind:n===4?'four':n===6?'six':'runs',legal:true,wicket:false});
test('illegal deliveries add runs without advancing legal overs',()=>{
  let s=initialState();
  s=advance(s,rollOutcome(0)).state;
  s=advance(s,rollOutcome(7)).state;
  for(let j=0;j<6;j++)s=advance(s,run(1)).state;
  const p=publicState(s);
  assert.equal(p.score.legalBalls,6);assert.equal(p.score.overs,'1.0');assert.equal(p.score.runs,8);assert.equal(p.score.extras,2);
  assert.equal(p.score.runRate,8);assert.equal(p.seq,8);assert.equal(p.nextPrediction.over,2);
});
test('over bucket scoring uses exact and adjacent buckets',()=>{
  assert.deepEqual([0,5,6,10,11,28].map(bucketFor),['0-5','0-5','6-10','6-10','11+','11+']);
  assert.equal(scorePrediction('6-10','6-10'),10);
  assert.equal(scorePrediction('0-5','6-10'),3);
  assert.equal(scorePrediction('11+','0-5'),0);
});
test('simulator completes innings, target, result and loops with monotonic seq',()=>{
  let s=initialState();
  for(let j=0;j<30;j++)s=advance(s,run(1)).state;
  assert.equal(s.inningsStats[0].complete,true);
  s=advance(s,run(6)).state;assert.equal(s.target,31);assert.equal(s.innings,2);
  for(let j=0;j<5;j++)s=advance(s,run(6)).state;
  assert.equal(s.status,'complete');assert.equal(s.seq,36);
  s=advance(s,run(0)).state;
  assert.equal(s.cycle,2);assert.equal(s.seq,37);assert.equal(s.innings,1);
});
test('first wide locks over and next target is over two',()=>{
  const s=advance(initialState(),rollOutcome(0)).state;
  assert.equal(publicState(s).nextPrediction.over,2);
});
