import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../asc-collector.mjs';
const term = 'confidential search phrase';
const config = {base: 'https://collector.example.com', token: 'x'.repeat(32), pause: async () => {}};
const json = (value, status=200) => Response.json(value, {status});
function mock({apple, ack, keywords=[{term,country:'us'}]}={}) {
  const posts=[], logs=[], requests=[];
  const fetcher=async (url,init)=>{
    requests.push({url,init});
    assert.equal(init.redirect,'error');
    if(url.hostname==='collector.example.com') {
      assert.equal(init.headers.authorization,'Bearer '+config.token);
      if(url.pathname==='/ranks/pending') return json({date:'2026-12-15',keywords});
      if(url.pathname==='/ranks/results') {posts.push(JSON.parse(init.body));return json(ack??{stored:posts.at(-1).results.length,ignored:0});}
    }
    assert.equal(url.hostname,'itunes.apple.com');
    assert.equal(init.headers,undefined);
    return apple ? apple() : json({resultCount:1,results:[{trackId:42,trackName:'Sample',userRatingCount:3}]});
  };
  return {posts,logs,requests, options:{...config,fetcher,log:m=>logs.push(m)}};
}
test('same pending and result contract; no private inputs in logs',async()=>{
 const m=mock();assert.deepEqual(await collect(m.options),{complete:true,planned:1,stored:1,failed:0});
 assert.deepEqual(m.posts,[{date:'2026-12-15',results:[{term,country:'us',hits:[{id:'42',name:'Sample',ratings:3}]}]}]);
 assert.equal(m.requests[1].url.searchParams.get('limit'),'200');
 assert.ok(!m.logs.join(' ').includes(term));
});
test('valid empty search is stored as an observed unranked result',async()=>{
 const m=mock({apple:()=>json({resultCount:0,results:[]})});assert.equal((await collect(m.options)).complete,true);assert.deepEqual(m.posts[0].results[0].hits,[]);
});
test('failed requests are not stored as unranked, and retry',async()=>{
 let calls=0;const m=mock({apple:()=>{calls++;return json({secret:term},429)}});assert.equal((await collect(m.options)).complete,false);assert.equal(calls,4);assert.equal(m.posts.length,0);assert.ok(!m.logs.join(' ').includes(term));
});
test('bad Apple result counts are not stored',async()=>{
 const m=mock({apple:()=>json({resultCount:1,results:[]})});assert.equal((await collect(m.options)).failed,1);assert.equal(m.posts.length,0);
});
test('reject partial acknowledgement without leaking response',async()=>{
 const m=mock({ack:{stored:0,ignored:1,detail:term}});await assert.rejects(collect(m.options),/Incomplete storage acknowledgement/);
});
test('reject non-HTTPS and credential-bearing URLs',async()=>{
 for(const base of ['http://collector.example.com','https://user:pass@collector.example.com']) await assert.rejects(collect({...config,base}),/Invalid collector configuration/);
});
test('manual recollection flag and no-op',async()=>{
 const m=mock({keywords:[]});assert.equal((await collect({...m.options,all:true})).complete,true);assert.equal(m.requests[0].url.search,'?all=1');assert.equal(m.posts.length,0);
});
