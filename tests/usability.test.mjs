import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {transform} from 'esbuild';

const moduleDirectory=await mkdtemp(join(tmpdir(),'tsunagu-unit-'));
after(()=>rm(moduleDirectory,{recursive:true,force:true}));
async function moduleFromSource(path){const source=await readFile(path,'utf8');const result=await transform(source,{loader:'ts',format:'esm',target:'es2022'});const file=join(moduleDirectory,basename(path,'.ts')+'.mjs');await writeFile(file,result.code);return import(pathToFileURL(file).href);}
const {DraftAutosave}=await moduleFromSource('src/draft-autosave.ts');
const {readNavigation,routeHash,initialNavigation}=await moduleFromSource('src/navigation.ts');
const empty={name:'',company:'',department:'',role:'',email:'',phone:'',metOn:'',tag:'',note:''};
const payload=()=>({id:crypto.randomUUID(),cardId:null,cardVersion:null,fields:{...empty}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function memoryServer({loseFirstReply=false,blockFirst=false}={}){
 let saved=null,release,started,active=0,maxActive=0,putCount=0;const calls=[];
 const firstStarted=new Promise(resolve=>{started=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const request=async(path,options={})=>{
  const method=options.method||'GET';calls.push(method);
  if(method==='GET')return {draft:saved?structuredClone(saved):null};
  if(method==='PUT'){
   active++;maxActive=Math.max(maxActive,active);const number=++putCount;
   try{if(number===1){started();if(blockFirst)await gate;}await tick();
    const body=JSON.parse(options.body),version=Number(options.headers['If-Match']);
    if(saved?(saved.id!==body.id||saved.version!==version):version!==0)throw Error('409 draft changed');
    saved={...body,version:version+1,updatedAt:'2026-11-15T12:00:00.000Z'};
    if(number===1&&loseFirstReply)throw Error('reply lost');
    return {draft:structuredClone(saved)};
   }finally{active--;}
  }
  if(method==='DELETE'){
   if(saved&&(saved.id!==options.headers['X-Draft-Id']||saved.version!==Number(options.headers['If-Match'])))throw Error('409 draft changed');
   saved=null;return {deleted:true};
  }
  throw Error('unexpected request');
 };
 return {request,calls,firstStarted,release:()=>release(),get saved(){return saved;},get maxActive(){return maxActive;},replace(value){saved=structuredClone(value);}};
}
test('simultaneous flushes serialize every revision under one draft version',async()=>{
 const server=memoryServer({blockFirst:true}),queue=new DraftAutosave(server.request,()=>{});
 await queue.begin(payload());queue.update({...empty,name:'最初'});const first=queue.flush();await server.firstStarted;
 queue.update({...empty,name:'最後の入力'});const second=queue.flush();server.release();
 const result=await Promise.allSettled([first,second]);await queue.pause();
 assert.ok(result.every(r=>r.status==='fulfilled'));assert.equal(server.maxActive,1);assert.equal(server.saved.fields.name,'最後の入力');assert.equal(queue.dirty,false);
 await queue.remove();
});
test('removal waits for in-flight saves and does not recreate the finished draft',async()=>{
 const server=memoryServer({blockFirst:true}),queue=new DraftAutosave(server.request,()=>{});
 await queue.begin(payload());queue.update({...empty,name:'保存済み名刺'});const writing=queue.flush();await server.firstStarted;
 queue.update({...empty,note:'書き込み待ち中の変更'});const removing=queue.remove();server.release();await Promise.all([writing,removing]);
 assert.equal(server.saved,null);assert.equal(queue.id,null);assert.equal(server.calls.at(-1),'DELETE');
 await queue.flush();assert.equal(server.saved,null);
});
test('a lost save response is reconciled only against the exact server contents',async()=>{
 const server=memoryServer({loseFirstReply:true}),queue=new DraftAutosave(server.request,()=>{});
 await queue.begin(payload());queue.update({...empty,name:' 応答だけ消失 ',email:'unfinished@'});await queue.flush();
 assert.equal(queue.status,'saved');assert.equal(server.saved.fields.name,' 応答だけ消失 ');assert.ok(server.calls.includes('GET'));await queue.remove();
});
test('another tab draft is preserved on save and delete conflicts',async()=>{
 const server=memoryServer(),queue=new DraftAutosave(server.request,()=>{});
 await queue.begin(payload());queue.update({...empty,name:'自分'});await queue.flush();
 const other={...payload(),fields:{...empty,name:'別画面'},version:1,updatedAt:'2026-11-15'};server.replace(other);
 queue.update({...empty,name:'自分の追記'});await assert.rejects(queue.flush());assert.equal(queue.status,'error');
 await assert.rejects(queue.remove());assert.equal(server.saved.id,other.id);assert.equal(server.saved.fields.name,'別画面');
});
test('history state projects only navigation fields and never carries card or draft bodies',()=>{
 const clean=readNavigation({app:'tsunagu',index:2,listIndex:0,screen:'detail',cardId:'card-id',filters:{q:'会社',tag:'イベント',favorite:true,sort:'company'},scroll:480,loadedCount:100,name:'秘密の氏名',email:'private@example.com',draft:{note:'秘密のメモ'}});
 assert.equal(clean.cardId,'card-id');assert.equal(clean.filters.sort,'company');assert.equal(clean.scroll,480);assert.equal(routeHash(clean),'#card/card-id');
 const json=JSON.stringify(clean);for(const secret of ['秘密の氏名','private@example.com','秘密のメモ'])assert.ok(!json.includes(secret));
 assert.equal(readNavigation({app:'other'}),null);assert.equal(readNavigation(null),null);
});
test('reload navigation bounds filters and handles malformed location hashes',()=>{
 const previousHistory=globalThis.history,previousLocation=globalThis.location;
 try{globalThis.history={state:null};globalThis.location={hash:'#card/%E0%A4%A'};assert.equal(initialNavigation().screen,'list');
  globalThis.location={hash:'#edit/test-id'};const edit=initialNavigation();assert.equal(edit.screen,'form');assert.equal(edit.cardId,'test-id');
  const clean=readNavigation({...edit,filters:{q:'x'.repeat(500),tag:'t'.repeat(80),favorite:false,sort:'unknown'},scroll:-50,loadedCount:10000});assert.equal(clean.filters.q.length,120);assert.equal(clean.filters.tag.length,40);assert.equal(clean.filters.sort,'newest');assert.equal(clean.scroll,0);assert.equal(clean.loadedCount,3000);
 }finally{if(previousHistory===undefined)delete globalThis.history;else globalThis.history=previousHistory;if(previousLocation===undefined)delete globalThis.location;else globalThis.location=previousLocation;}
});
