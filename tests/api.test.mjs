import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';

let mf,db;
const url='https://tsunagu.test';
before(async()=>{
  mf=new Miniflare({modules:true,scriptPath:'dist/server/index.js',compatibilityDate:'2026-07-01',cf:false,d1Databases:{DB:'test-db'},r2Buckets:{BUCKET:'test-images'}});
  db=await mf.getD1Database('DB');
  const sql=await readFile('drizzle/0000_concerned_lionheart.sql','utf8');
  for(const statement of sql.split('--> statement-breakpoint'))if(statement.trim())await db.prepare(statement).run();
});
after(async()=>{await mf?.dispose();});
const req=(path,{owner='alice',method='GET',body,version,origin=url,headers={}}={})=>mf.dispatchFetch(url+path,{method,headers:{...(owner?{'oai-authenticated-user-id':owner}:{}),...(method==='GET'?{}:{Origin:origin}),...(body===undefined?{}:{'Content-Type':'application/json'}),...(version?{'If-Match':String(version)}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function create(owner='alice',overrides={}){const response=await req('/api/cards',{owner,method:'POST',body:{id:crypto.randomUUID(),name:'佐藤 美咲',company:'ミドリ株式会社',...overrides}});assert.equal(response.status,201);return (await response.json()).card;}

test('production bundle serves same-origin assets and has a working schema',async()=>{
  const response=await req('/');assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/script-src 'self'/);
  const html=await response.text();const asset=html.match(/src="(\/assets\/[^\"]+\.js)"/)[1];const js=await req(asset);assert.equal(js.status,200);assert.match(js.headers.get('cache-control'),/immutable/);
  const init=await req('/theme-init.js');assert.equal(init.status,200);assert.match(init.headers.get('content-type'),/javascript/);assert.match(await init.text(),/tsunaguAppearance/);
  assert.ok(html.indexOf('src="/theme-init.js"')<html.indexOf('rel="stylesheet"'),'Appearance must initialize before the stylesheet is rendered');
  const health=await req('/health');assert.equal(health.status,200);
});
test('unauthenticated APIs and cross-origin writes are rejected',async()=>{
  assert.equal((await req('/api/cards',{owner:null})).status,401);
  assert.equal((await req('/api/cards',{method:'POST',origin:'https://other.test',body:{name:'x'}})).status,403);
  assert.equal((await req('/api/cards',{method:'POST',body:null})).status,400);
});
test('JSON is limited while streaming, even without a Content-Length header',async()=>{
  const body = JSON.stringify({id:crypto.randomUUID(),name:'stream',note:'あ'.repeat(7000)});
  const stream = new ReadableStream({start(controller){
    const bytes=new TextEncoder().encode(body);
    for(let offset=0;offset<bytes.length;offset+=4096)controller.enqueue(bytes.slice(offset,offset+4096));
    controller.close();
  }});
  const response=await mf.dispatchFetch(url+'/api/cards',{method:'POST',headers:{Origin:url,'oai-authenticated-user-id':'stream-owner','Content-Type':'application/json'},body:stream,duplex:'half'});
  assert.equal(response.status,413);
  const invalidType=await req('/api/cards',{method:'POST',body:{id:crypto.randomUUID(),name:'x'},headers:{'Content-Type':'application/json-not-really'}});
  assert.equal(invalidType.status,415);
});
test('creation persists data, is idempotent, validates input and never trusts client ownership',async()=>{
  const c=await create('create-owner',{owner_id:'someone-else'});
  const duplicate=await req('/api/cards',{owner:'create-owner',method:'POST',body:{id:c.id,name:c.name}});assert.equal(duplicate.status,200);assert.equal((await duplicate.json()).duplicate,true);
  const list=await req('/api/cards',{owner:'create-owner'});assert.equal((await list.json()).count,1);
  assert.equal((await req('/api/cards/'+c.id,{owner:'someone-else'})).status,404);
  for(const value of [{name:' '},{name:'x',email:'invalid'},{name:'x',metOn:'2026-02-30'},{name:'x',note:'x'.repeat(2001)}])assert.equal((await req('/api/cards',{method:'POST',body:{id:crypto.randomUUID(),...value}})).status,400);
});
test('parallel retries with the same registration ID create only one card',async()=>{
  const id=crypto.randomUUID(),owner='parallel-create-owner';
  const responses=await Promise.all(Array.from({length:6},()=>req('/api/cards',{owner,method:'POST',body:{id,name:'並行登録'}})));
  assert.ok(responses.every(response=>response.status===200||response.status===201));
  const cards=await Promise.all(responses.map(response=>response.json()));
  assert.ok(cards.every(result=>result.card.id===id));
  const listing=await (await req('/api/cards',{owner})).json();assert.equal(listing.count,1);
});
test('another owner cannot read, edit, favorite, delete, or fetch a card image',async()=>{
 const c=await create('private-owner');
 for(const [path,method,body] of [['','GET'],['','PUT',{name:'changed'}],['/favorite','PATCH',{favorite:true}],['','DELETE'],['/image','GET']]){
   const response=await req('/api/cards/'+c.id+path,{owner:'intruder',method,body,version:c.version});assert.equal(response.status,404,method+path);
 }
});
test('search normalizes width and whitespace, escapes SQL wildcards, and filters tags and favorites',async()=>{
 const c=await create('search-owner',{name:'ＳＡＴＯ 太郎',company:'会社100%',tag:'取引先',note:'交流会で相談'});
 for(const q of ['sato太郎','交流会','100%','会社 ＳＡＴＯ','sato 100%']){const response=await req('/api/cards?q='+encodeURIComponent(q),{owner:'search-owner'});assert.equal((await response.json()).count,1);}
 const no=await req('/api/cards?q='+encodeURIComponent('_'),{owner:'search-owner'});assert.equal((await no.json()).count,0);
 const fav=await req('/api/cards/'+c.id+'/favorite',{owner:'search-owner',method:'PATCH',body:{favorite:true},version:c.version});assert.equal(fav.status,200);
 const yes=await req('/api/cards?favorite=1&tag='+encodeURIComponent('取引先'),{owner:'search-owner'});assert.equal((await yes.json()).count,1);
 const wrong=await req('/api/cards?tag='+encodeURIComponent('イベント'),{owner:'search-owner'});assert.equal((await wrong.json()).count,0);
});
test('duplicate candidates are advisory, owner-scoped and omit the edited card',async()=>{
 const c=await create('duplicates-owner',{email:'same@example.com'});
 await create('another-duplicate-owner',{email:'same@example.com'});
 const result=await (await req('/api/duplicates?email=SAME%40example.com',{owner:'duplicates-owner'})).json();assert.equal(result.cards.length,1);assert.equal(result.cards[0].id,c.id);
 const excluded=await (await req('/api/duplicates?email=same%40example.com&excluding='+c.id,{owner:'duplicates-owner'})).json();assert.equal(excluded.cards.length,0);
 const same=await (await req('/api/duplicates?'+new URLSearchParams({name:c.name,company:c.company}),{owner:'duplicates-owner'})).json();assert.equal(same.cards.length,1);
 const next=await create('duplicates-owner',{email:'same@example.com'});assert.ok(next.id!==c.id);
});
test('version checks reject stale updates and simultaneous edits',async()=>{
 const c=await create('edit-owner');
 const replies=await Promise.all(['one','two'].map(name=>req('/api/cards/'+c.id,{owner:'edit-owner',method:'PUT',body:{name},version:c.version})));
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
 assert.equal((await req('/api/cards/'+c.id,{owner:'edit-owner',method:'DELETE',version:c.version})).status,409);
 const latest=(await (await req('/api/cards/'+c.id,{owner:'edit-owner'})).json()).card;assert.equal(latest.version,2);
});
test('image persistence is owner-protected and validates bytes, size, and content type',async()=>{
 const c=await create('image-owner');
 const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLz8AAAAASUVORK5CYII=','base64'));
 const put=(bytes,type='image/png')=>mf.dispatchFetch(url+'/api/cards/'+c.id+'/image',{method:'PUT',headers:{Origin:url,'oai-authenticated-user-id':'image-owner','Content-Type':type,'If-Match':String(c.version)},body:bytes});
 assert.equal((await put(new Uint8Array([1,2,3]))).status,400);
 assert.equal((await put(png,'image/svg+xml')).status,415);
 assert.equal((await put(new Uint8Array(3*1024*1024+1))).status,413);
 const uploaded=await put(png);assert.equal(uploaded.status,200);const saved=(await uploaded.json()).card;assert.equal(saved.hasImage,true);
 const image=await req('/api/cards/'+c.id+'/image',{owner:'image-owner'});assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');assert.match(image.headers.get('cache-control'),/no-store/);assert.equal((await image.arrayBuffer()).byteLength,png.length);
 assert.equal((await req('/api/cards/'+c.id+'/image',{owner:'intruder'})).status,404);
 assert.equal((await req('/api/cards/'+c.id,{owner:'image-owner',method:'DELETE',version:saved.version})).status,200);
 assert.equal((await req('/api/cards/'+c.id,{owner:'image-owner'})).status,404);
});
test('cursor pagination has no duplicates when creation dates are equal',async()=>{
 const owner='pagination-owner',now=new Date().toISOString();
 const statements=Array.from({length:55},(_,i)=>db.prepare('INSERT INTO cards(id,owner_id,name,search_text,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind('page-'+String(i).padStart(3,'0'),owner,'名前'+i,'名前'+i,now,now));await db.batch(statements);
 const first=await (await req('/api/cards',{owner})).json();assert.equal(first.cards.length,50);assert.equal(first.count,55);assert.ok(first.nextCursor);
 const second=await (await req('/api/cards?cursor='+encodeURIComponent(first.nextCursor),{owner})).json();assert.equal(second.cards.length,5);assert.equal(second.nextCursor,null);assert.equal(new Set([...first.cards,...second.cards].map(c=>c.id)).size,55);
 assert.equal((await req('/api/cards?cursor=invalid',{owner})).status,400);
});
test('CSV contains only the current owner and neutralizes spreadsheet formulas',async()=>{
 await create('export-owner',{name:'=HYPERLINK("https://example.com")',note:'hello,"world"\nnext line'});
 await create('other-export-owner',{name:'他人の名刺'});
 const response=await req('/api/export',{owner:'export-owner'});assert.equal(response.status,200);const text=await response.text();assert.match(text,/'=HYPERLINK/);assert.ok(!text.includes('他人の名刺'));assert.match(text,/hello,""world""/);assert.match(response.headers.get('content-disposition'),/attachment/);
});
test('card storage quota is enforced atomically',async()=>{
 const owner='quota-owner',now=new Date().toISOString();
 await db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<3000) INSERT INTO cards(id,owner_id,name,search_text,created_at,updated_at) SELECT 'quota-'||x,?,'上限','上限',?,? FROM n`).bind(owner,now,now).run();
 const response=await req('/api/cards',{owner,method:'POST',body:{id:crypto.randomUUID(),name:'追加'}});assert.equal(response.status,409);
});
