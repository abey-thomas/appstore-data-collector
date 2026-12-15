// Public transport only. No private keywords, app IDs, SQL, configuration or credentials in source/logs.
import { pathToFileURL } from "node:url";

const kinds=["keywords","competitors","charts","reviews","wide"];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const limit=1_500_000;
const deadlineMs=100*60_000;
const safeError=()=>new Error("Collection operation failed");
export function validateAppleRequest(spec){
  if(!spec||typeof spec.url!=="string"||spec.url.length>4096)throw safeError();
  const u=new URL(spec.url);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash)throw safeError();
  const ok=(u.hostname==="itunes.apple.com"&&(/^\/(?:search|lookup|WebObjects\/MZStore\.woa\/wa\/userReviewsRow)$/.test(u.pathname)||/^\/[a-z]{2}\/customer-reviews\/id\d+$/.test(u.pathname)))
    ||(u.hostname==="search.itunes.apple.com"&&u.pathname==="/WebObjects/MZSearchHints.woa/wa/hints")
    ||(u.hostname==="rss.marketingtools.apple.com"&&/^\/api\/v2\/[a-z]{2}\/apps\/top-(?:free|paid)\/100\/apps\.json$/.test(u.pathname));
  if(!ok)throw safeError();
  const headers=spec.headers??{};
  if(typeof headers!=="object"||Array.isArray(headers)||Object.keys(headers).some(k=>k!=="X-Apple-Store-Front"))throw safeError();
  if(headers["X-Apple-Store-Front"]!==undefined&&!/^\d{6}-\d+,\d+$/.test(headers["X-Apple-Store-Front"]))throw safeError();
  if(spec.retryEmpty===true&&!(u.hostname==="itunes.apple.com"&&u.pathname==="/search"))throw safeError();
  return {u,headers};
}
const searchFields=["trackId","trackName","artistName","userRatingCount","currentVersionReleaseDate","supportedDevices"];
const reviewFields=["userReviewId","rating","title","body","date","name","voteCount"];
function pick(row,fields){
  if(!row||typeof row!=="object"||Array.isArray(row))return row;
  return Object.fromEntries(fields.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
}
function compactApple(url,text){
  // Keep the fields used by private validation and collection. Leave malformed input for the Worker to reject.
  try{
    if(url.pathname==="/search"){
      const body=JSON.parse(text);
      if(Array.isArray(body?.results))return JSON.stringify({resultCount:body.resultCount,results:body.results.map(row=>pick(row,searchFields))});
    }
    if(url.pathname.endsWith("/userReviewsRow")){
      const body=JSON.parse(text);
      if(Array.isArray(body?.userReviewList))return JSON.stringify({userReviewList:body.userReviewList.map(row=>{
        const review=pick(row,reviewFields);
        if(review!==row&&row.developerResponse)review.developerResponse=true;
        return review;
      })});
    }
    if(url.hostname==="rss.marketingtools.apple.com"){
      const body=JSON.parse(text);
      if(Array.isArray(body?.feed?.results))return JSON.stringify({feed:{results:body.feed.results.map(row=>pick(row,["id"]))}});
    }
  }catch{}
  return text;
}
function isEmpty(r){
  if(r.status!==200)return false;
  try{const results=JSON.parse(r.text).results;return Array.isArray(results)&&results.length===0}catch{return false}
}
async function readBounded(r,max){
  if(Number(r.headers.get("content-length")??0)>max||!r.body)throw safeError();
  const reader=r.body.getReader();const decoder=new TextDecoder();let bytes=0,text="";
  try{
    while(true){const x=await reader.read();if(x.done)break;bytes+=x.value.byteLength;if(bytes>max)throw safeError();text+=decoder.decode(x.value,{stream:true});}
    return text+decoder.decode();
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function run({origin,token,wideScan="auto",fetcher=fetch,pause=sleep,clock=Date.now,log=console.log}){
  const u=new URL(origin);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash||typeof token!=="string"||token.length<32||!["auto","0","1"].includes(wideScan))throw safeError();
  const deadline=clock()+deadlineMs;
  const ensureTime=()=>{if(clock()>=deadline)throw safeError();};
  async function api(path,body){
    const url=new URL("/collector/v1/"+path,u);
    const payload=JSON.stringify(body);
    const attempts=path==="start"?1:3;
    for(let attempt=0;attempt<attempts;attempt++){
      let response;
      try{
        response=await fetcher(url,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:payload,redirect:"error",signal:AbortSignal.timeout(60_000)});
        if(response.ok)return JSON.parse(await readBounded(response,2_000_000));
      }catch{
        await response?.body?.cancel().catch(()=>{});
      }
      if(response&&!response.ok)await response.body?.cancel().catch(()=>{});
      if(response&&response.status>=400&&response.status<500&&response.status!==409)throw safeError();
      if(attempt+1<attempts)await pause(2000*(attempt+1));
    }
    throw safeError();
  }
  const last=new Map();
  async function apple(spec){
    const {u:a,headers}=validateAppleRequest(spec);
    for(let attempt=0;attempt<3;attempt++){
      ensureTime();
      const wait=(last.get(a.hostname)??-Infinity)+3500-clock();
      if(wait>0)await pause(wait);
      ensureTime();last.set(a.hostname,clock());
      let status=0,text="",backoff=3500*4*(attempt+1);
      try{
        const r=await fetcher(a,{headers:{"User-Agent":"appstore-data-collector/1.0",...headers},redirect:"error",signal:AbortSignal.timeout(20_000)});
        status=r.status;
        if(status===200)text=compactApple(a,await readBounded(r,limit));
        else{const ra=Number(r.headers.get("retry-after"));if(Number.isFinite(ra)&&ra>0)backoff=Math.min(60_000,ra*1000);await r.body?.cancel().catch(()=>{});}
      }catch{status=0;text="";}
      if((status===0||status===403||status===429||status>=500)&&attempt<2){await pause(backoff);continue;}
      return {status,text};
    }
    return {status:0,text:""};
  }
  let runId,period,interrupted=true,complete=false;
  try{
    const started=await api("start",{wideScan});
    runId=started.runId;period=started.period;
    if(typeof runId!=="string"||!/^public:[0-9a-f-]{36}$/.test(runId)||!/^20\d{2}-W\d{2}$/.test(period))throw safeError();
    for(const kind of kinds){
      ensureTime();
      const plan=await api("plan",{runId,kind,wideScan});
      if(plan.period!==period||!Array.isArray(plan.tasks)||plan.tasks.length>1500)throw safeError();
      for(const task of plan.tasks){
        ensureTime();
        if(typeof task.key!=="string"||task.key.length>80||!Array.isArray(task.requests)||task.requests.length<1||task.requests.length>5)throw safeError();
        const responses=[];
        for(const spec of task.requests){
          const rs=[await apple(spec)];
          while(spec.retryEmpty&&rs.length<3&&isEmpty(rs.at(-1)))rs.push(await apple(spec));
          responses.push(rs);
        }
        const accepted=await api("ingest",{runId,kind,wideScan,key:task.key,period,responses});
        if(accepted.accepted!==true)throw safeError();
      }
    }
    // The Worker promotes monthly candidates separately from the last prefix write.
    await api("plan",{runId,kind:"wide",wideScan});
    interrupted=false;
  }catch{interrupted=true;}
  finally{
    if(runId){try{complete=(await api("finish",{runId,interrupted})).complete===true&&!interrupted;}catch{complete=false;}}
  }
  log(complete?"Collection completed.":"Collection incomplete; inspect private service diagnostics.");
  return complete;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{if(!await run({origin:process.env.RADAR_MCP_URL,token:process.env.RADAR_JOB_TOKEN,wideScan:process.env.WIDE_SCAN||"auto"}))process.exitCode=1;}
  catch{console.error("Collection failed; inspect private service diagnostics.");process.exitCode=1;}
}
