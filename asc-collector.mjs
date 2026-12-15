import { pathToFileURL } from 'node:url';
// Generic ASC rank collector. No portfolio data is stored or logged locally.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const GAP_MS = 3500;
const BACKOFF_MS = [30_000, 60_000, 120_000];
const POST_EVERY = 10;
class CollectionError extends Error {}

export async function collect({ base, token, all = false, fetcher = fetch, pause = sleep, log = console.log } = {}) {
  let endpoint;
  try { endpoint = new URL(base); } catch { throw new CollectionError('Invalid collector URL'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' || typeof token !== 'string' || token.length < 32) {
    throw new CollectionError('Invalid collector configuration');
  }
  const request = (url, init = {}) => fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  async function worker(path, payload) {
    let res;
    try {
      res = await request(new URL(path, endpoint), { method: payload ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, ...(payload ? {'content-type': 'application/json'} : {}) }, ...(payload ? {body: JSON.stringify(payload)} : {}) });
    } catch { throw new CollectionError('Collector API network failure'); }
    if (!res.ok) throw new CollectionError('Collector API HTTP ' + res.status);
    try { return await res.json(); } catch { throw new CollectionError('Invalid collector API JSON'); }
  }
  async function search(term, country) {
    const url = new URL('https://itunes.apple.com/search');
    url.search = new URLSearchParams({term, country, entity: 'software', limit: '200'});
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await request(url); } catch { throw new CollectionError('Apple network failure'); }
      if ((res.status === 429 || res.status === 403 || res.status >= 500) && attempt < BACKOFF_MS.length) {
        await pause(BACKOFF_MS[attempt]); continue;
      }
      if (!res.ok) throw new CollectionError('Apple HTTP ' + res.status);
      let doc;
      try { doc = await res.json(); } catch { throw new CollectionError('Invalid Apple JSON'); }
      if (!Array.isArray(doc?.results) || !Number.isInteger(doc.resultCount) || doc.resultCount !== doc.results.length || doc.results.length > 200 || doc.results.some(r => !Number.isSafeInteger(r?.trackId) || r.trackId <= 0) || new Set(doc.results.map(r => r.trackId)).size !== doc.results.length) {
        throw new CollectionError('Invalid Apple result set');
      }
      return doc.results.map(r => ({id: String(r.trackId), name: r.trackName ?? '', ratings: Number(r.userRatingCount ?? 0)}));
    }
  }
  const pending = await worker('/ranks/pending' + (all ? '?all=1' : ''));
  const {date, keywords} = pending ?? {};
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(keywords) || keywords.some(k => typeof k?.term !== 'string' || !k.term.trim() || !/^[a-z]{2}$/i.test(k.country))) throw new CollectionError('Invalid pending task list');
  let batch = [], stored = 0, failed = 0;
  async function flush() {
    if (!batch.length) return;
    const ack = await worker('/ranks/results', {date, results: batch});
    if (!Number.isInteger(ack?.stored) || ack.stored !== batch.length || ack.ignored !== 0) throw new CollectionError('Incomplete storage acknowledgement');
    stored += ack.stored; batch = [];
  }
  for (const [i, {term, country}] of keywords.entries()) {
    if (i) await pause(GAP_MS);
    try { batch.push({term, country, hits: await search(term, country)}); }
    catch { failed++; }
    if (batch.length >= POST_EVERY) await flush();
  }
  await flush();
  // Do not publish task counts, terms, storefronts, app IDs, payloads or error bodies.
  const complete = failed === 0 && stored === keywords.length;
  log(complete ? 'Collection completed.' : 'Collection incomplete; retry required.');
  return {complete, planned: keywords.length, stored, failed};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await collect({base: process.env.ASC_MCP_URL, token: process.env.RANK_JOB_TOKEN, all: /^(1|true|yes)$/i.test(process.env.RANK_ALL ?? '')});
    if (!result.complete) process.exitCode = 1;
  } catch {
    console.error('Collection failed; inspect private service diagnostics.');
    process.exitCode = 1;
  }
}
