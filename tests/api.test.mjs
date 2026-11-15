import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare } from 'miniflare';

let mf,db;
const url='https://tsunagu.test';
before(async()=>{
  mf=new Miniflare({modules:true,scriptPath:'dist/server/index.js',compatibilityDate:'2026-07-01',cf:false,d1Databases:{DB:'test-db'},r2Buckets:{BUCKET:'test-images'}});
  db=await mf.getD1Database('DB');
  for(const filename of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()){
    const sql=await readFile('drizzle/'+filename,'utf8');
    for(const statement of sql.split('--> statement-breakpoint'))if(statement.trim())await db.prepare(statement).run();
  }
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
test('home screen manifest and icons survive production binary asset packaging',async()=>{
  const html=await (await req('/')).text();
  assert.match(html,/<link rel="manifest" href="\/manifest.webmanifest" crossorigin="use-credentials">/);
  assert.match(html,/<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon.png">/);
  const response=await req('/manifest.webmanifest');assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/application\/manifest\+json/);
  const manifest=await response.json();
  assert.equal(manifest.short_name,'tsunagu');assert.equal(manifest.display,'standalone');assert.equal(manifest.start_url,'/#list');
  assert.ok(manifest.icons.some(icon=>icon.sizes==='192x192'));
  assert.ok(manifest.icons.some(icon=>icon.sizes==='512x512'&&icon.purpose.split(' ').includes('maskable')));
  for(const [path,size] of [...manifest.icons.map(icon=>[icon.src,Number(icon.sizes.split('x')[0])]),['/icons/apple-touch-icon.png',180],['/icons/favicon-32.png',32]]){
    const image=await req(path);assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');
    const bytes=Buffer.from(await image.arrayBuffer());
    assert.deepEqual(bytes.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
    assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);
    assert.deepEqual(bytes,await readFile('public'+path),'PNG bytes must be preserved by the Worker bundle');
  }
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
test('all list sorts paginate stable ties, preserve UTF-8 values, and place missing exchange dates last',async()=>{
 const owner='sort-owner';
 const fixtures=Array.from({length:57},(_,i)=>({
   id:'sort-'+String(i).padStart(3,'0'),name:i<3?'Aさん':'佐藤',company:i<4?'A社':'会社',
   met_on:i<12?'':i<30?'2026-10-01':'2026-11-15',created_at:i<20?'2026-11-01T00:00:00.000Z':'2026-11-02T00:00:00.000Z',
 }));
 await db.batch(fixtures.map(c=>db.prepare('INSERT INTO cards(id,owner_id,name,company,met_on,search_text,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind(c.id,owner,c.name,c.company,c.met_on,'佐藤会社',c.created_at,c.created_at)));
 for(const [sort,key,direction] of [['newest','created_at',-1],['name','name',1],['company','company',1],['metOn','met_on',-1]]){
   const first=await (await req('/api/cards?sort='+sort,{owner})).json();assert.equal(first.cards.length,50,sort);assert.ok(first.nextCursor,sort);
   const second=await (await req('/api/cards?'+new URLSearchParams({sort,cursor:first.nextCursor}),{owner})).json();assert.equal(second.cards.length,7,sort);assert.equal(second.nextCursor,null,sort);
   const actual=[...first.cards,...second.cards];
   const expected=fixtures.slice().sort((a,b)=>(a[key]<b[key]?-1:a[key]>b[key]?1:a.id<b.id?-1:a.id>b.id?1:0)*direction);
   assert.deepEqual(actual.map(c=>c.id),expected.map(c=>c.id),sort);
   assert.equal(new Set(actual.map(c=>c.id)).size,57,sort);
   if(sort==='metOn'){const values=actual.map(c=>c.metOn);const missing=values.indexOf('');assert.ok(missing>0);assert.ok(values.slice(missing).every(value=>value===''));}
 }
});
test('pagination cursor is bound to sort, search, tag, favorites and current owner; old cursors are rejected',async()=>{
 const owner='sort-owner';
 const first=await (await req('/api/cards',{owner})).json();assert.ok(first.nextCursor);
 for(const query of [{sort:'name'},{q:'佐藤'},{tag:'取引先'},{favorite:'1'}]){
   const response=await req('/api/cards?'+new URLSearchParams({...query,cursor:first.nextCursor}),{owner});assert.equal(response.status,400,JSON.stringify(query));
 }
 assert.equal((await req('/api/cards?'+new URLSearchParams({cursor:first.nextCursor}),{owner:'different-sort-owner'})).status,400);
 const legacy=btoa(JSON.stringify(['2026-11-01T00:00:00.000Z','sort-001']));
 assert.equal((await req('/api/cards?'+new URLSearchParams({cursor:legacy}),{owner})).status,400);
 for(const sort of ['invalid','__proto__','toString'])assert.equal((await req('/api/cards?sort='+sort,{owner})).status,400);
});
test('draft creation preserves unfinished raw text and isolates owners',async()=>{
 const owner='draft-owner',id=crypto.randomUUID();
 const empty=await req('/api/draft',{owner});assert.equal(empty.status,200);assert.match(empty.headers.get('cache-control'),/no-store/);assert.equal((await empty.json()).draft,null);
 const fields={name:'  ',company:' 草稿会社 ',department:'',role:'',email:'unfinished@',phone:' +81 ',metOn:'2026-',tag:' 交流会 ',note:' 前後の空白\n'};
 const created=await req('/api/draft',{owner,method:'PUT',version:'0',body:{id,cardId:null,cardVersion:null,fields}});assert.equal(created.status,200);
 const saved=(await created.json()).draft;assert.equal(saved.id,id);assert.equal(saved.version,1);assert.equal(saved.cardId,null);assert.equal(saved.cardVersion,null);assert.deepEqual(saved.fields,fields);assert.ok(saved.updatedAt);
 const read=(await (await req('/api/draft',{owner})).json()).draft;assert.deepEqual(read,saved);
 const another=await req('/api/draft',{owner:'another-draft-owner'});assert.equal((await another.json()).draft,null);
 const otherDelete=await req('/api/draft',{owner:'another-draft-owner',method:'DELETE',version:1,headers:{'X-Draft-Id':id}});assert.equal(otherDelete.status,200);
 assert.equal((await (await req('/api/draft',{owner})).json()).draft.id,id);
});
test('draft CAS prevents competing tabs from replacing or deleting each other',async()=>{
 const owner='draft-cas-owner',id=crypto.randomUUID(),otherId=crypto.randomUUID(),payload={id,cardId:null,cardVersion:null,fields:{name:''}};
 const created=await req('/api/draft',{owner,method:'PUT',version:'0',body:payload});assert.equal(created.status,200);
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:payload})).status,409);
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:1,body:{...payload,id:otherId}})).status,409);
 const updates=await Promise.all(['first','second'].map(name=>req('/api/draft',{owner,method:'PUT',version:1,body:{...payload,fields:{name}}})));
 assert.deepEqual(updates.map(r=>r.status).sort(),[200,409]);
 assert.equal((await req('/api/draft',{owner,method:'DELETE',version:1,headers:{'X-Draft-Id':id}})).status,409);
 assert.equal((await req('/api/draft',{owner,method:'DELETE',version:2,headers:{'X-Draft-Id':otherId}})).status,409);
 assert.equal((await req('/api/draft',{owner,method:'DELETE',version:2})).status,400);
 assert.equal((await req('/api/draft',{owner,method:'DELETE',version:2,headers:{'X-Draft-Id':id}})).status,200);
 assert.equal((await req('/api/draft',{owner,method:'DELETE',version:2,headers:{'X-Draft-Id':id}})).status,200);
 assert.equal((await (await req('/api/draft',{owner})).json()).draft,null);
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,id:otherId}})).status,200);
});
test('parallel new drafts retain only the winning draft for the owner',async()=>{
 const owner='parallel-draft-owner',ids=[crypto.randomUUID(),crypto.randomUUID()];
 const responses=await Promise.all(ids.map(id=>req('/api/draft',{owner,method:'PUT',version:'0',body:{id,cardId:null,cardVersion:null,fields:{name:'入力中'}}})));
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 const winningIndex=responses.findIndex(response=>response.status===200);
 const current=(await (await req('/api/draft',{owner})).json()).draft;assert.equal(current.id,ids[winningIndex]);assert.equal(current.version,1);
});
test('drafts require auth, same-origin writes, valid types and owned cards, but allow old card versions',async()=>{
 const owner='draft-validate-owner',id=crypto.randomUUID(),payload={id,cardId:null,cardVersion:null,fields:{name:''}};
 for(const method of ['GET','PUT','DELETE'])assert.equal((await req('/api/draft',{owner:null,method,...(method==='PUT'?{body:payload,version:'0'}:{})})).status,401);
 assert.equal((await req('/api/draft',{owner,method:'PUT',origin:'https://other.test',version:'0',body:payload})).status,403);
 assert.equal((await req('/api/draft',{owner,method:'PUT',body:payload})).status,400);
 for(const fields of [[],{name:15},{name:null},{email:42},{note:'x'.repeat(2001)}])assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,fields}})).status,400);
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,id:'not-a-uuid'}})).status,400);
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,cardVersion:1}})).status,400);
 const notOwned=await create('draft-other-card-owner');
 assert.equal((await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,cardId:notOwned.id,cardVersion:1}})).status,404);
 const own=await create(owner);const edit=await req('/api/cards/'+own.id,{owner,method:'PUT',version:own.version,body:{name:'updated'}});assert.equal(edit.status,200);
 const saved=await req('/api/draft',{owner,method:'PUT',version:'0',body:{...payload,cardId:own.id,cardVersion:1}});assert.equal(saved.status,200);assert.equal((await saved.json()).draft.cardVersion,1);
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
