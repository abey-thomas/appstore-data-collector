import test from "node:test";
import assert from "node:assert/strict";
import {run,validateAppleRequest} from "../radar-collector.mjs";
const valid={url:"https://itunes.apple.com/search?term=private&entity=software&country=us&limit=25",retryEmpty:true};
test("only approved Apple hosts, paths and header",()=>{
  assert.equal(validateAppleRequest(valid).u.hostname,"itunes.apple.com");
  for(const spec of [
    {url:"https://evil.example/search"}, {url:"https://itunes.apple.com.evil.example/search"},
    {url:"https://itunes.apple.com:444/search"}, {url:"https://user@itunes.apple.com/search"},
    {url:"https://itunes.apple.com/other"}, {...valid,headers:{Authorization:"secret"}},
    {url:"http://itunes.apple.com/search"}
  ])assert.throws(()=>validateAppleRequest(spec));
});
test("private transport keeps credentials out of Apple requests and never prints research",async()=>{
  const origin="https://private.example",token="x".repeat(32),runId="public:12345678-1234-1234-1234-123456789abc",period="2026-W51";
  const log=[],calls=[];let time=0,appleCalls=0;
  const json=x=>new Response(JSON.stringify(x),{headers:{"content-type":"application/json"}});
  const fetcher=async(url,opts)=>{
    const u=new URL(url);calls.push(u.pathname);assert.equal(opts.redirect,"error");
    if(u.hostname==="itunes.apple.com"){
      assert.equal(opts.headers.authorization,undefined);
      assert.equal(opts.headers.Authorization,undefined);
      assert.equal(u.searchParams.get("term"),"private");
      appleCalls++;
      return json({resultCount:appleCalls===1?0:1,results:appleCalls===1?[]:[{trackId:1,trackName:"private competitor",description:"unused field"}]});
    }
    assert.equal(u.origin,origin);assert.equal(opts.headers.authorization,"Bearer "+token);
    const p=JSON.parse(opts.body);
    if(u.pathname.endsWith("/start"))return json({runId,period});
    if(u.pathname.endsWith("/plan"))return json({period,tasks:p.kind==="keywords"?[{key:"private-key",requests:[valid]}]:[]});
    if(u.pathname.endsWith("/ingest")){assert.equal(p.responses[0].length,2);assert.deepEqual(JSON.parse(p.responses[0][1].text).results,[{trackId:1,trackName:"private competitor"}]);return json({accepted:true});}
    if(u.pathname.endsWith("/finish")){assert.equal(p.interrupted,false);return json({complete:true});}
    throw Error("unexpected");
  };
  assert.equal(await run({origin,token,fetcher,clock:()=>time,pause:async ms=>{time+=ms;},log:x=>log.push(x)}),true);
  assert.equal(appleCalls,2);
  assert.deepEqual(log,["Collection completed."]);
  assert.equal(calls.filter(p=>p.endsWith("/plan")).length,6);
});
test("malicious plan stops without contacting unknown host or logging payload",async()=>{
  const calls=[],logs=[];
  const fetcher=async(url,opts)=>{
    const u=new URL(url);calls.push(u.hostname);
    const body=u.pathname.endsWith("/start")?{runId:"public:12345678-1234-1234-1234-123456789abc",period:"2026-W51"}:u.pathname.endsWith("/plan")?{period:"2026-W51",tasks:[{key:"private",requests:[{url:"https://evil.example/leak"}]}]}:{complete:false};
    return new Response(JSON.stringify(body));
  };
  assert.equal(await run({origin:"https://private.example",token:"x".repeat(32),fetcher,log:x=>logs.push(x)}),false);
  assert.ok(calls.every(x=>x==="private.example"));assert.equal(logs.length,1);assert.ok(!logs[0].includes("private")||logs[0]==="Collection incomplete; inspect private service diagnostics.");
});
