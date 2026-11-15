import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { DraftAutosave, type DraftStatus, type ServerDraft } from './draft-autosave';
import { initialNavigation, readNavigation, routeHash, filterKey, type ListFilters, type NavigationState, type SortOrder } from './navigation';

type Card = { id:string;name:string;company:string;department:string;role:string;email:string;phone:string;metOn:string;tag:string;note:string;favorite:boolean;hasImage:boolean;version:number;createdAt:string;updatedAt:string };
type Draft = Pick<Card,'name'|'company'|'department'|'role'|'email'|'phone'|'metOn'|'tag'|'note'>;
type Page = {cards:Card[];count:number;total:number;nextCursor:string|null};
type Me = {name:string;email:string;limit:number};
type Appearance = 'system'|'light'|'dark';
declare global {
 interface Window {
  tsunaguAppearance?: {getPreference:()=>Appearance;setPreference:(value:Appearance)=>void};
 }
}
const blank:Draft={name:'',company:'',department:'',role:'',email:'',phone:'',metOn:'',tag:'',note:''};
class ApiError extends Error { constructor(message:string,public status:number){super(message);} }
async function api<T>(path:string,options:RequestInit={}):Promise<T>{
  let response:Response;
  try{response=await fetch(path,{...options,credentials:'same-origin',headers:{...options.headers}});}catch(e){if(e instanceof DOMException&&e.name==='AbortError')throw e;throw new ApiError('接続できませんでした。通信状況を確認してください。保存を試した場合は、一覧で結果を確認してから再操作してください。',0);}
  if(response.redirected||response.status===401)throw new ApiError('ログインの有効期限が切れました。ログインし直してください。',401);
  const data=await response.json().catch(()=>null) as {error?:string}|null;
  if(!response.ok||!data)throw new ApiError(data?.error||'読み込みに失敗しました。時間をおいて再度お試しください。',response.status);
  return data as T;
}
const json=(method:string,value:unknown,version?:number):RequestInit=>({method,headers:{'Content-Type':'application/json',...(version?{'If-Match':String(version)}:{})},body:JSON.stringify(value)});
function App(){
 const [appearance,setAppearance]=useState<Appearance>(()=>window.tsunaguAppearance?.getPreference()||'system');
 useEffect(()=>{const sync=()=>setAppearance(window.tsunaguAppearance?.getPreference()||'system');window.addEventListener('tsunagu:appearance',sync);return()=>window.removeEventListener('tsunagu:appearance',sync);},[]);
 const [initialRoute]=useState(initialNavigation);
 const [me,setMe]=useState<Me|null>(null),[screen,setScreen]=useState<'list'|'detail'|'form'>('list');
 const [favoriteOnly,setFavoriteOnly]=useState(initialRoute.filters.favorite),[sort,setSort]=useState<SortOrder>(initialRoute.filters.sort);
 const [q,setQ]=useState(initialRoute.filters.q),[search,setSearch]=useState(initialRoute.filters.q),[tag,setTag]=useState(initialRoute.filters.tag),[tags,setTags]=useState<string[]>([]);
 const [page,setPage]=useState<Page>({cards:[],count:0,total:0,nextCursor:null}),[selected,setSelected]=useState<Card|null>(null);
 const [loading,setLoading]=useState(true),[loadingMore,setLoadingMore]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[loginRequired,setLoginRequired]=useState(false),[notice,setNotice]=useState('');
 const [refresh,setRefresh]=useState(0),[editing,setEditing]=useState<Card|null>(null),[draft,setDraftValue]=useState<Draft>({...blank});
 const [image,setImage]=useState<Blob|null>(null),[imagePreview,setImagePreview]=useState(''),[processingImage,setProcessingImage]=useState(false),[detailsOpen,setDetailsOpen]=useState(false);
 const [deleteTarget,setDeleteTarget]=useState<Card|null>(null),[duplicates,setDuplicates]=useState<{id:string;name:string;company:string}[]>([]);
 const [draftStatus,setDraftStatus]=useState<DraftStatus>('idle'),[draftError,setDraftError]=useState('');
 const [draftOffer,setDraftOffer]=useState<{saved:ServerDraft;card:Card|null;route?:NavigationState}|null>(null);
 const draftId=useRef(''),dialogRef=useRef<HTMLDialogElement>(null),draftDialogRef=useRef<HTMLDialogElement>(null),headingRef=useRef<HTMLHeadingElement>(null),generation=useRef(0),imageJob=useRef(0),fileRef=useRef<HTMLInputElement>(null);
 const routeRef=useRef<NavigationState>(initialRoute),ignorePop=useRef(false),booted=useRef(false),navigationBusy=useRef(false);
 const listCache=useRef(new Map<string,Page>()),loadedKey=useRef(''),restoreList=useRef<{scroll:number;count:number}|null>(initialRoute.screen==='list'?{scroll:initialRoute.scroll,count:initialRoute.loadedCount}:null);
 const autosaveRef=useRef<DraftAutosave|null>(null);
 if(!autosaveRef.current)autosaveRef.current=new DraftAutosave(api,(status,cause)=>{
   setDraftStatus(status);if(status!=='error')setDraftError('');
   if(cause){setDraftError(cause instanceof Error?cause.message:'下書きを保存できませんでした。');if(cause instanceof ApiError&&cause.status===401)setLoginRequired(true);}
 });
 const autosave=autosaveRef.current;
 const filters:ListFilters={q,tag,favorite:favoriteOnly,sort};
 const queryFilters:ListFilters={...filters,q:search};
 const queryKey=filterKey(queryFilters);
 function report(e:unknown){setError(e instanceof Error?e.message:'操作に失敗しました。');if(e instanceof ApiError&&e.status===401)setLoginRequired(true);}
 function reload(){listCache.current.clear();setRefresh(v=>v+1);}
 function setDraft(value:Draft){setDraftValue(value);autosave.update(value);}
 function discardImage(){imageJob.current++;setProcessingImage(false);setImage(null);setImagePreview('');}
 function applyFilters(value:ListFilters){setQ(value.q);setSearch(value.q);setTag(value.tag);setFavoriteOnly(value.favorite);setSort(value.sort);}
 function replaceHistory(state:NavigationState){routeRef.current=state;history.replaceState(state,'',routeHash(state));}
 function snapshotList(){
   if(routeRef.current.screen!=='list')return;
   replaceHistory({...routeRef.current,filters:{...filters},scroll:window.scrollY,loadedCount:Math.max(50,page.cards.length)});
 }
 function commitRoute(nextScreen:'list'|'detail'|'form',cardId:string|null,replace=false){
   snapshotList();
   const previous=routeRef.current,index=previous.index+(replace?0:1);
   const next:NavigationState={...previous,screen:nextScreen,cardId,index,filters:{...filters},listIndex:nextScreen==='list'?index:previous.listIndex};
   routeRef.current=next;
   history[replace?'replaceState':'pushState'](next,'',routeHash(next));
 }
 async function leaveForm(){
   if(screen!=='form')return true;
   if((image||processingImage)&&!window.confirm('文字は下書きに保存して戻ります。選択した写真は下書きに残りません。よろしいですか？'))return false;
   try{await autosave.flush();await autosave.pause();discardImage();return true;}
   catch(e){report(e);return false;}
 }
 function revertPop(target:NavigationState){
   const delta=routeRef.current.index-target.index;
   if(delta){ignorePop.current=true;history.go(delta);}else replaceHistory({...routeRef.current,screen,cardId:screen==='list'?null:selected?.id||null,listIndex:screen==='list'?routeRef.current.index:routeRef.current.listIndex});
 }
 function restoreScroll(y:number){requestAnimationFrame(()=>requestAnimationFrame(()=>window.scrollTo({top:y,behavior:'instant'})));}
 useEffect(()=>{api<Me>('/api/me').then(setMe).catch(report);},[]);
 useEffect(()=>{const id=setTimeout(()=>setSearch(q),250);return()=>clearTimeout(id);},[q]);
 useEffect(()=>{
   if(screen!=='list')return;
   const nextFilters={q,tag,favorite:favoriteOnly,sort};
   if(filterKey(routeRef.current.filters)!==filterKey(nextFilters)){
     restoreList.current=null;replaceHistory({...routeRef.current,filters:nextFilters,scroll:0,loadedCount:50});window.scrollTo({top:0});
   }
 },[screen,q,tag,favoriteOnly,sort]);
 useEffect(()=>{
   generation.current++;
   if(screen!=='list')return;
   const controller=new AbortController(),restoration=restoreList.current;restoreList.current=null;
   const cached=restoration?listCache.current.get(queryKey):null;
   if(cached){loadedKey.current=queryKey;setPage(cached);setLoading(false);restoreScroll(restoration!.scroll);}
   else{
     setLoading(true);setError('');
     void (async()=>{
       const params=new URLSearchParams({q:search,tag,favorite:favoriteOnly?'1':'0',sort});
       let result=await api<Page>('/api/cards?'+params,{signal:controller.signal});
       while(restoration&&result.cards.length<restoration.count&&result.nextCursor){
         params.set('cursor',result.nextCursor);
         const more=await api<Page>('/api/cards?'+params,{signal:controller.signal});
         result={...more,cards:[...result.cards,...more.cards]};
       }
       if(controller.signal.aborted)return;
       loadedKey.current=queryKey;listCache.current.set(queryKey,result);setPage(result);setLoginRequired(false);
       if(restoration)restoreScroll(restoration.scroll);
     })().catch(e=>{if(e.name!=='AbortError')report(e);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
   }
   api<{tags:string[]}>('/api/tags',{signal:controller.signal}).then(result=>setTags(result.tags)).catch(()=>{});
   return()=>controller.abort();
 },[screen,search,tag,favoriteOnly,sort,refresh]);
 useEffect(()=>{if(screen==='list'&&!loading&&loadedKey.current===queryKey){listCache.current.set(queryKey,page);if(listCache.current.size>8)listCache.current.delete(listCache.current.keys().next().value!);}},[page,screen,loading,queryKey]);
 useEffect(()=>{
   if(screen!=='list')return;
   let timer:ReturnType<typeof setTimeout>|undefined;
   const savePosition=()=>{if(timer)clearTimeout(timer);timer=setTimeout(snapshotList,120);};
   window.addEventListener('scroll',savePosition,{passive:true});
   return()=>{window.removeEventListener('scroll',savePosition);if(timer)clearTimeout(timer);};
 },[screen,q,tag,favoriteOnly,sort,page.cards.length]);
 useEffect(()=>{headingRef.current?.focus({preventScroll:true});if(screen!=='list')window.scrollTo({top:0});},[screen]);
 useEffect(()=>{setDuplicates([]);if(screen!=='form')return;const controller=new AbortController();const timer=setTimeout(()=>{const params=new URLSearchParams({name:draft.name,company:draft.company,email:draft.email,excluding:editing?.id||''});api<{cards:{id:string;name:string;company:string}[]}>('/api/duplicates?'+params,{signal:controller.signal}).then(r=>setDuplicates(r.cards)).catch(()=>{});},400);return()=>{clearTimeout(timer);controller.abort();};},[screen,draft.name,draft.company,draft.email,editing?.id]);
 useEffect(()=>{if(!image)return;const url=URL.createObjectURL(image);setImagePreview(url);return()=>URL.revokeObjectURL(url);},[image]);
 useEffect(()=>{if(deleteTarget)dialogRef.current?.showModal();else dialogRef.current?.close();},[deleteTarget]);
 useEffect(()=>{if(draftOffer)draftDialogRef.current?.showModal();else draftDialogRef.current?.close();},[draftOffer]);
 useEffect(()=>{
   if(screen!=='form')return;
   const beforeUnload=(e:BeforeUnloadEvent)=>{if(image||processingImage||autosave.dirty||draftStatus==='error'){e.preventDefault();e.returnValue='';}};
   const background=()=>{if(document.visibilityState==='hidden')void autosave.flush().catch(()=>{});};
   window.addEventListener('beforeunload',beforeUnload);document.addEventListener('visibilitychange',background);
   return()=>{window.removeEventListener('beforeunload',beforeUnload);document.removeEventListener('visibilitychange',background);};
 },[screen,image,processingImage,draftStatus]);
 async function initializeForm(card:Card|null,saved:ServerDraft|null=null,target?:NavigationState,inherited?:Pick<Draft,'metOn'|'tag'>,replace=false){
   const fields=saved?{...saved.fields}:card?Object.fromEntries(Object.keys(blank).map(k=>[k,card[k as keyof Draft]])) as Draft:{...blank,...inherited};
   const id=saved?.id||crypto.randomUUID();
   await autosave.begin({id,cardId:card?.id||null,cardVersion:card?(saved?.cardVersion||card.version):null,fields},saved?.version||0);
   discardImage();setEditing(card?{...card,version:saved?.cardVersion||card.version}:null);setDraftValue(fields);draftId.current=card?.id||id;
   setDetailsOpen(Boolean(saved||card)&&Object.entries(fields).some(([key,value])=>!['name','company'].includes(key)&&Boolean(value)));
   setDraftError('');setError('');setDraftOffer(null);
   if(target){replaceHistory({...target,cardId:card?.id||null});applyFilters(target.filters);}else commitRoute('form',card?.id||null,replace);
   setScreen('form');
   if(saved)setNotice('文字の下書きを復元しました。写真を選択していた場合は、もう一度選んでください。');
 }
 async function requestForm(card:Card|null,target?:NavigationState){
   const saved=(await api<{draft:ServerDraft|null}>('/api/draft')).draft;
   if(saved){setDraftOffer({saved,card,route:target});return;}
   await initializeForm(card,null,target);
 }
 async function openForm(card:Card|null){
   if(busy||navigationBusy.current)return;setBusy(true);navigationBusy.current=true;setError('');setNotice('');
   try{await requestForm(card);}catch(e){report(e);}finally{setBusy(false);navigationBusy.current=false;}
 }
 async function restoreDraft(){
   if(!draftOffer||busy)return;setBusy(true);const offer=draftOffer;
   try{const card=offer.saved.cardId?(await api<{card:Card}>('/api/cards/'+offer.saved.cardId)).card:null;
     await initializeForm(card,offer.saved,offer.route);
   }catch(e){report(e);}finally{setBusy(false);}
 }
 async function discardSavedDraft(){
   if(!draftOffer||busy)return;setBusy(true);const offer=draftOffer;
   try{await autosave.pause();await api('/api/draft',{method:'DELETE',headers:{'If-Match':String(offer.saved.version),'X-Draft-Id':offer.saved.id}});
     await initializeForm(offer.card,null,offer.route);setNotice('前の下書きを破棄しました。');
   }catch(e){report(e);}finally{setBusy(false);}
 }
 function cancelDraftOffer(){if(busy)return;if(draftOffer?.route)revertPop(draftOffer.route);setDraftOffer(null);}
 async function activateRoute(target:NavigationState){
   if(navigationBusy.current||busy){revertPop(target);return;}
   navigationBusy.current=true;setBusy(true);setError('');setNotice('');
   try{
     if(!await leaveForm()){revertPop(target);return;}
     if(target.screen==='form'){
       const card=target.cardId?(await api<{card:Card}>('/api/cards/'+target.cardId)).card:null;
       await requestForm(card,target);return;
     }
     if(target.screen==='detail'){
       const result=await api<{card:Card}>('/api/cards/'+target.cardId);setSelected(result.card);
     }else restoreList.current={scroll:target.scroll,count:target.loadedCount};
     routeRef.current=target;applyFilters(target.filters);setScreen(target.screen);
     if(target.screen==='list')setRefresh(v=>v+1);
   }catch(e){report(e);revertPop(target);}finally{navigationBusy.current=false;setBusy(false);}
 }
 const activateRouteRef=useRef(activateRoute);activateRouteRef.current=activateRoute;
 useEffect(()=>{
   const oldRestoration=history.scrollRestoration;history.scrollRestoration='manual';
   if(!booted.current){booted.current=true;history.replaceState(initialRoute,'',routeHash(initialRoute));if(initialRoute.screen!=='list')void activateRouteRef.current(initialRoute);}
   const onPop=(e:PopStateEvent)=>{if(ignorePop.current){ignorePop.current=false;return;}const target=readNavigation(e.state);if(target)void activateRouteRef.current(target);};
   window.addEventListener('popstate',onPop);
   return()=>{window.removeEventListener('popstate',onPop);history.scrollRestoration=oldRestoration;};
 },[]);
 async function goList(){
   if(busy||navigationBusy.current)return;
   const distance=routeRef.current.index-routeRef.current.listIndex;
   if(distance>0){history.go(-distance);return;}
   navigationBusy.current=true;setBusy(true);
   try{if(!await leaveForm())return;const target={...routeRef.current,screen:'list' as const,cardId:null,filters:{...filters}};replaceHistory(target);restoreList.current={scroll:target.scroll,count:target.loadedCount};setScreen('list');setRefresh(v=>v+1);}
   finally{navigationBusy.current=false;setBusy(false);}
 }
 async function filterFavorites(value:boolean){
   if(busy||navigationBusy.current)return;navigationBusy.current=true;setBusy(true);
   try{if(!await leaveForm())return;discardImage();const nextFilters={...filters,q:'',tag:'',favorite:value};
     if(screen==='list')replaceHistory({...routeRef.current,filters:nextFilters,scroll:0,loadedCount:50});
     else{commitRoute('list',null);replaceHistory({...routeRef.current,filters:nextFilters,scroll:0,loadedCount:50});}
     restoreList.current=null;applyFilters(nextFilters);setScreen('list');setNotice('');setError('');window.scrollTo({top:0});
   }finally{navigationBusy.current=false;setBusy(false);}
 }
 async function openCard(id:string){
   if(busy||navigationBusy.current)return;setBusy(true);navigationBusy.current=true;setError('');setNotice('');
   try{const result=await api<{card:Card}>('/api/cards/'+id);setSelected(result.card);commitRoute('detail',id,screen==='detail');setScreen('detail');}
   catch(e){report(e);}finally{setBusy(false);navigationBusy.current=false;}
 }
 async function toggleFavorite(card:Card){if(busy)return;setBusy(true);setError('');try{const r=await api<{card:Card}>('/api/cards/'+card.id+'/favorite',json('PATCH',{favorite:!card.favorite},card.version));setSelected(s=>s?.id===card.id?r.card:s);listCache.current.clear();setPage(p=>({...p,cards:p.cards.map(c=>c.id===card.id?r.card:c)}));if(favoriteOnly)reload();}catch(e){report(e);}finally{setBusy(false);}}
 async function loadMore(){if(!page.nextCursor||loadingMore)return;const currentGeneration=generation.current;setLoadingMore(true);const params=new URLSearchParams({q:search,tag,favorite:favoriteOnly?'1':'0',sort,cursor:page.nextCursor});try{const next=await api<Page>('/api/cards?'+params);if(currentGeneration===generation.current)setPage(p=>({...next,cards:[...p.cards,...next.cards.filter(c=>!p.cards.some(x=>x.id===c.id))]}));}catch(e){if(currentGeneration===generation.current)report(e);}finally{setLoadingMore(false);}}
 async function chooseImage(file:File|undefined){if(!file)return;setError('');if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>20*1024*1024){setError('JPEG・PNG・WebPの20MB以下の写真を選んでください。iPhoneの場合は写真をJPEG形式で書き出すこともできます。');if(fileRef.current)fileRef.current.value='';return;}const job=++imageJob.current;setProcessingImage(true);let bitmap:ImageBitmap|undefined;
  try{bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});if(job!==imageJob.current)return;const ratio=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*ratio));canvas.height=Math.max(1,Math.round(bitmap.height*ratio));const context=canvas.getContext('2d');if(!context)throw Error('このブラウザでは写真を処理できません。');context.drawImage(bitmap,0,0,canvas.width,canvas.height);const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('写真を変換できませんでした。')),'image/webp',0.85));if(job!==imageJob.current)return;if(blob.size>3*1024*1024)throw Error('写真が大きすぎます。小さい写真を選んでください。');setImage(blob);
  }catch(e){if(job===imageJob.current)report(e);}finally{bitmap?.close();if(job===imageJob.current){setProcessingImage(false);if(fileRef.current)fileRef.current.value='';}}}
 async function save(e:React.FormEvent<HTMLFormElement>){
   e.preventDefault();if(busy||processingImage)return;if(!draft.name.trim()){setError('氏名を入力してください。');return;}
   const saveNext=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='next';
   setBusy(true);setError('');let saved:Card|null=null,stage:'draft'|'card'|'image'|'cleanup'='draft';
   try{
     await autosave.flush();await autosave.pause();stage='card';
     const result=editing?await api<{card:Card;duplicate?:boolean}>('/api/cards/'+editing.id,json('PUT',draft,editing.version)):await api<{card:Card;duplicate?:boolean}>('/api/cards',json('POST',{...draft,id:draftId.current}));saved=result.card;
     if(result.duplicate&&Object.keys(blank).some(key=>saved![key as keyof Draft]!==draft[key as keyof Draft].trim())){
       setEditing(saved);setSelected(saved);autosave.updateCard(saved.id,saved.version);autosave.resume();
       setNotice('前回の登録は保存されていました。入力中の変更を反映するには「変更を保存」を押してください。');return;
     }
     stage='image';
     if(image){const imageResult=await api<{card:Card}>('/api/cards/'+saved.id+'/image',{method:'PUT',headers:{'Content-Type':image.type,'If-Match':String(saved.version)},body:image});saved=imageResult.card;}
     stage='cleanup';await autosave.remove();listCache.current.clear();discardImage();
     if(saveNext){await initializeForm(null,null,undefined,{metOn:draft.metOn,tag:draft.tag},true);setNotice('保存しました。続けて次の名刺を登録できます。交換日とタグを引き継いでいます。');}
     else{setSelected(saved);commitRoute('detail',saved.id,true);setScreen('detail');setNotice('名刺を保存しました。');}
   }catch(err){
     if(saved){
       if(stage==='image'){try{await autosave.remove();}catch{/* Keep the draft paused if cleanup fails. */}}
       if(err instanceof ApiError&&err.status===401)setLoginRequired(true);
       listCache.current.clear();setSelected(saved);commitRoute('detail',saved.id,true);setScreen('detail');discardImage();
       setError(stage==='cleanup'?'名刺は保存済みですが、下書きの削除を確認できませんでした。次の登録前に下書きを確認してください。':'名刺情報は保存済みです。写真の保存結果を確認できませんでした。最新の内容を確認し、必要なら編集から写真を選び直してください。');
     }else{autosave.resume();report(err);}
   }finally{setBusy(false);}
 }
 async function remove(){if(!deleteTarget||busy)return;setBusy(true);setError('');try{await api('/api/cards/'+deleteTarget.id,{method:'DELETE',headers:{'If-Match':String(deleteTarget.version)}});setDeleteTarget(null);setSelected(null);listCache.current.clear();commitRoute('list',null,true);setScreen('list');setNotice('名刺を削除しました。');reload();}catch(e){setDeleteTarget(null);report(e);}finally{setBusy(false);}}
 async function downloadCsv(){if(busy)return;setBusy(true);setError('');try{const res=await fetch('/api/export',{credentials:'same-origin'});if(!res.ok||!res.headers.get('content-type')?.includes('text/csv'))throw new Error('CSVを取得できませんでした。ログイン状態を確認してください。');const blob=await res.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='tsunagu-'+new Date().toISOString().slice(0,10)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice('CSVを書き出しました。写真はCSVに含まれません。');}catch(e){report(e);}finally{setBusy(false);}}
 const field=(key:keyof Draft,label:string,type='text',placeholder='')=><label className={'field '+(['name','company','email','note'].includes(key)?'wide':'')} key={key}><span>{label}{key==='name'&&<small className="required">必須</small>}</span><input name={key} type={type} placeholder={placeholder} value={draft[key]} required={key==='name'} maxLength={({name:80,company:120,department:80,role:80,email:160,phone:40,metOn:10,tag:40,note:2000})[key]} onChange={e=>setDraft({...draft,[key]:e.target.value})} autoComplete="off"/></label>;
 return <div className="app-shell">
  <aside className="sidebar"><a className="brand" href="/" aria-label="tsunagu ホーム"><span className="brand-mark" aria-hidden="true">t</span>tsunagu<span className="brand-dot">.</span></a><p className="brand-caption">出会いを、次のつながりへ。</p><nav aria-label="名刺帳"><button className={!favoriteOnly?'nav-item active':'nav-item'} onClick={()=>filterFavorites(false)}><span aria-hidden="true">▤</span>すべての名刺</button><button className={favoriteOnly?'nav-item active':'nav-item'} onClick={()=>filterFavorites(true)}><span aria-hidden="true">☆</span>お気に入り</button></nav><div className="sidebar-bottom"><span className="privacy-dot"/> 自分だけの名刺帳<p className="muted small">{me?.name||'読み込み中…'}</p><a className="small" href="/signout-with-chatgpt?return_to=%2F" target="_top">ログアウト</a></div></aside>
  <main>
   <div className="mobile-brand"><a className="brand" href="/">tsunagu<span className="brand-dot">.</span></a><div className="mobile-account"><span className="private-label">非公開</span><a href="/signout-with-chatgpt?return_to=%2F" target="_top">ログアウト</a></div></div>
   <div className="appearance-bar"><label className="theme-control"><span>表示モード</span><select value={appearance} onChange={e=>{const next=e.target.value as Appearance;window.tsunaguAppearance?.setPreference(next);setAppearance(next);}}><option value="system">自動（端末設定）</option><option value="light">ライト</option><option value="dark">ダーク</option></select></label></div>
   {notice&&<div className="notice" role="status">✓ {notice}<button onClick={()=>setNotice('')} aria-label="お知らせを閉じる">×</button></div>}
   {error&&<div className="error" role="alert"><span>{error}</span>{loginRequired?<a href="/signin-with-chatgpt?return_to=%2F" target="_top">ログインする</a>:<button disabled={busy} onClick={()=>{if(screen==='detail'&&selected){void openCard(selected.id);}else if(screen==='list'){setError('');reload();}else setError('');}}>{screen==='detail'?'最新の内容を確認':screen==='list'?'一覧を再読み込み':'エラーを閉じる'}</button>}</div>}
   {screen==='list'&&<>
    <header className="page-header"><div><p className="eyebrow">YOUR CONNECTIONS</p><h1 ref={headingRef} tabIndex={-1}>{favoriteOnly?'お気に入り':'すべての名刺'}</h1><p className="muted intro">大切な出会いを、すぐ手元に。</p></div><button className="button primary desktop-add" onClick={()=>openForm(null)} disabled={busy}>＋ 名刺を登録</button></header>
    <div className="toolbar"><label className="search-field"><span className="sr-only">名前・会社・メモで検索</span><span aria-hidden="true">⌕</span><input type="search" placeholder="名前・会社・メモ（空白でAND検索）" value={q} onChange={e=>setQ(e.target.value)} maxLength={120}/></label><label className="tag-filter"><span className="sr-only">タグで絞り込み</span><select value={tag} onChange={e=>setTag(e.target.value)}><option value="">すべてのタグ</option>{[...new Set([...tags,...(tag?[tag]:[])])].map(t=><option key={t}>{t}</option>)}</select></label><label className="sort-filter"><span className="sr-only">並べ替え</span><select value={sort} onChange={e=>setSort(e.target.value as SortOrder)}><option value="newest">登録が新しい順</option><option value="name">氏名順</option><option value="company">会社名順</option><option value="metOn">交換日が新しい順</option></select></label></div>
    <div className="list-caption"><span aria-live="polite">{loading?'読み込み中…':`${page.count}件のつながり`}</span><div><button className="text-button" onClick={downloadCsv} disabled={busy||loading||page.total===0}>CSV出力</button><button className="icon-button" onClick={reload} disabled={loading} aria-label="最新の内容に更新">↻</button></div></div>
    {loading?<div className="loading" role="status"><span className="spinner"/>名刺を読み込んでいます</div>:error&&page.cards.length===0?<section className="empty-state"><h2>名刺の一覧を取得できませんでした</h2><p className="muted">上のお知らせを確認して、もう一度お試しください。</p></section>:page.cards.length===0?<section className="empty-state"><div className="empty-mark" aria-hidden="true">▧</div><h2>{search||tag||favoriteOnly?'条件に合う名刺がありません':'はじめてのつながりを、登録しよう。'}</h2><p className="muted">{search||tag||favoriteOnly?'検索条件を変更するか、お気に入りを追加してください。':'名刺の写真と、話したことをひとつの場所に。'}</p>{!search&&!tag&&!favoriteOnly&&<button className="button primary" onClick={()=>openForm(null)}>＋ 最初の名刺を登録</button>}</section>:<div className="card-list" aria-label="登録された名刺"><div className="list-head" aria-hidden="true"><span>名前 / 役職</span><span>会社</span><span>タグ</span><span>お気に入り</span></div>{page.cards.map(c=><article className="card-row" key={c.id}><button className="person" onClick={()=>openCard(c.id)} disabled={busy} aria-label={`${c.name}の詳細を開く`}><span className="avatar" aria-hidden="true">{c.name.slice(0,1)}</span><span><span className="person-name">{c.name}</span><span className="muted small">{c.role||'役職未登録'}</span></span></button><div className="company"><span>{c.company||'会社未登録'}</span><span className="muted small">{c.department}</span></div><span className={'tag '+(!c.tag?'untagged':'')}>{c.tag||'未設定'}</span><button className={'favorite '+(c.favorite?'selected':'')} aria-label={`${c.name}を${c.favorite?'お気に入りから解除':'お気に入りに追加'}`} aria-pressed={c.favorite} onClick={()=>toggleFavorite(c)} disabled={busy}>{c.favorite?'★':'☆'}</button></article>)}</div>}
    {page.nextCursor&&!loading&&<div className="pagination"><button className="button" onClick={loadMore} disabled={loadingMore||busy}>{loadingMore?'読み込み中…':'さらに50件を表示'}</button></div>}
    <footer className="page-footer"><span>{{newest:"登録が新しい順",name:"氏名順",company:"会社名順",metOn:"交換日が新しい順"}[sort]}</span><span>{page.total.toLocaleString()} / {(me?.limit||3000).toLocaleString()}件</span></footer>
    <div className="mobile-create"><button className="button primary" onClick={()=>openForm(null)} disabled={busy}>＋ 名刺を登録</button></div>
   </>}
   {screen==='detail'&&selected&&<>
    <button className="back" onClick={goList} disabled={busy}>← 一覧へ戻る</button><header className="page-header"><div><p className="eyebrow">CONNECTION DETAILS</p><h1 ref={headingRef} tabIndex={-1}>{selected.name}</h1><p className="muted intro">{selected.company||'会社未登録'}</p></div><button className={'favorite large '+(selected.favorite?'selected':'')} onClick={()=>toggleFavorite(selected)} aria-label="お気に入り" aria-pressed={selected.favorite} disabled={busy}>{selected.favorite?'★':'☆'}</button></header>
    <div className="detail-layout"><div>{selected.hasImage?<div className="card-photo"><img key={`${selected.id}-${selected.version}`} src={`/api/cards/${selected.id}/image?v=${selected.version}`} alt={`${selected.name}の名刺`} onError={e=>{e.currentTarget.hidden=true;const label=e.currentTarget.nextElementSibling as HTMLElement;label.hidden=false;}}/><p className="muted" hidden>写真を読み込めませんでした。再読み込みしてください。</p></div>:<div className="paper-card"><span className="paper-company">{selected.company||'会社未登録'}</span><div><p className="muted small">{[selected.department,selected.role].filter(Boolean).join(' / ')}</p><p className="paper-name">{selected.name}</p></div><div className="muted small">{selected.email}<br/>{selected.phone}</div></div>}{!selected.hasImage&&<p className="muted small photo-hint">入力情報から作成した名刺イメージ</p>}<dl className="meta"><dt>交換日</dt><dd>{selected.metOn?selected.metOn.replaceAll('-',' / '):'未登録'}</dd><dt>タグ</dt><dd><span className="tag">{selected.tag||'未設定'}</span></dd><dt>登録日</dt><dd>{new Date(selected.createdAt).toLocaleDateString('ja-JP')}</dd></dl></div><div className="detail-info"><h2>連絡先</h2><dl className="meta"><dt>メール</dt><dd>{selected.email?<a href={'mailto:'+selected.email}>{selected.email}</a>:'未登録'}</dd><dt>電話</dt><dd>{selected.phone?<a href={'tel:'+selected.phone.replace(/[^\d+]/g,'')}>{selected.phone}</a>:'未登録'}</dd><dt>部署</dt><dd>{selected.department||'未登録'}</dd><dt>役職</dt><dd>{selected.role||'未登録'}</dd></dl><section className="note-section"><h2>出会いのメモ</h2><p className="note">{selected.note||'メモはまだありません。編集から追加できます。'}</p></section><div className="detail-actions"><button className="button primary" onClick={()=>openForm(selected)} disabled={busy}>情報を編集</button><button className="text-button danger" onClick={()=>setDeleteTarget(selected)} disabled={busy}>名刺を削除</button></div></div></div>
   </>}
   {screen==='form'&&<>
    <button className="back" onClick={goList} disabled={busy}>← 一覧へ戻る</button>
    <header className="page-header"><div><p className="eyebrow">{editing?'EDIT CONNECTION':'NEW CONNECTION'}</p><h1 ref={headingRef} tabIndex={-1}>{editing?'名刺を編集':'新しい名刺を登録'}</h1><p className="muted intro">氏名だけでも登録できます。詳しい情報は後から。</p></div></header>
    <form onSubmit={save} aria-busy={busy||processingImage} onInvalidCapture={e=>{const input=e.target as HTMLInputElement;if(input.closest('details')){setDetailsOpen(true);requestAnimationFrame(()=>input.focus());}}}>
     <div className={'draft-save-status '+(draftStatus==='error'?'draft-save-error':'')} aria-live="polite" role="status">
      <span>{draftStatus==='saving'?'文字の下書きを保存しています…':draftStatus==='waiting'?'文字の下書きは保存待ちです':draftStatus==='saved'?'✓ 文字の下書きを保存しました':draftStatus==='error'?'下書きを保存できていません。入力内容はこの画面に保持しています。':'入力した文字は、自動で下書き保存されます。'}</span>
      {draftStatus==='error'&&<>{loginRequired?<a href="/signin-with-chatgpt?return_to=%2F" target="_top">ログインする</a>:<button type="button" className="text-button" disabled={busy} onClick={()=>{void autosave.flush().catch(report);}}>保存を再試行</button>}<p>{draftError}</p></>}
     </div>
     {duplicates.length>0&&<div className="duplicate-warning" role="status"><strong>登録済みの名刺かもしれません</strong><p>{duplicates.map(c=>[c.name,c.company].filter(Boolean).join(' / ')).join('、')}</p><p>同じメール、または氏名と会社の名刺があります。別の名刺なら、そのまま登録できます。</p></div>}
     <fieldset disabled={busy||processingImage}>
      <div className="form-quick-layout">
       <div className="quick-fields">{field('name','氏名','text','例：山田 太郎')}{field('company','会社名','text','例：株式会社つながり')}</div>
       <div>
        <section className="upload">
         <div className="upload-icon" aria-hidden="true">▧</div><h2>名刺の写真</h2><p className="muted small">写真を撮るか、保存済みの画像を選択</p>
         <label className="button file-button">{image?'写真を選び直す':'写真を選ぶ'}<input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>chooseImage(e.target.files?.[0])} disabled={busy||processingImage}/></label>
         {processingImage&&<p role="status">写真を軽量化しています…</p>}
         {image&&<><img className="upload-preview" src={imagePreview} alt="選択した名刺のプレビュー"/><button type="button" className="text-button" onClick={()=>{setImage(null);setImagePreview('');}}>選択を取り消す</button></>}
         {!image&&editing?.hasImage&&<img className="upload-preview" src={`/api/cards/${editing.id}/image?v=${editing.version}`} alt="保存済みの名刺"/>}
        </section>
        <p className="muted small upload-hint">写真は下書き保存されません。下書きの復元時は再選択してください。</p>
        <p className="muted small upload-hint">JPEG・PNG・WebPに対応。端末内で縮小して保存します。文字の自動読み取りはありません。</p>
       </div>
      </div>
      <details className="form-details" open={detailsOpen} onToggle={e=>setDetailsOpen(e.currentTarget.open)}>
       <summary>詳細を追加 <span className="muted small">部署・連絡先・交換日・タグ・メモ</span></summary>
       <div className="fields">
        {field('department','部署','text','営業部')}{field('role','役職','text','マネージャー')}{field('email','メールアドレス','email','name@example.com')}{field('phone','電話番号','tel','03-0000-0000')}{field('metOn','交換日','date')}
        <label className="field wide"><span>タグ</span><input name="tag" list="tag-options" value={draft.tag} maxLength={40} placeholder="例：取引先、イベント、パートナー" onChange={e=>setDraft({...draft,tag:e.target.value})}/><datalist id="tag-options">{[...new Set(['取引先','イベント','パートナー',...tags])].map(t=><option key={t} value={t}/>)}</datalist></label>
        <div className="field wide"><label htmlFor="card-note">メモ</label>{!draft.note&&<button type="button" className="text-button note-template" onClick={()=>setDraft({...draft,note:'出会った場所：\n話したこと：\n次に連絡すること：'})}>＋ メモのひな形を入れる</button>}<textarea id="card-note" name="note" rows={4} value={draft.note} onChange={e=>setDraft({...draft,note:e.target.value})} maxLength={2000} placeholder="出会った場所、話したこと、次に連絡したいこと…"/><span className="muted small character-count">{draft.note.length} / 2,000</span></div>
       </div>
      </details>
     </fieldset>
     <div className="form-actions">
      <button className="button primary" type="submit" name="saveAction" value="save" disabled={busy||processingImage}>{busy?'保存しています…':editing?'変更を保存':'名刺を登録'}</button>
      <button className="button" type="submit" name="saveAction" value="next" disabled={busy||processingImage}>保存して次を登録</button>
      <button className="text-button" type="button" onClick={goList} disabled={busy}>下書きを残して戻る</button>
     </div>
    </form>
   </>}
  </main>
  <nav className="mobile-nav" aria-label="メインメニュー"><button className={!favoriteOnly?'active':''} onClick={()=>filterFavorites(false)}><span aria-hidden="true">▤</span>すべての名刺</button><button className={favoriteOnly?'active':''} onClick={()=>filterFavorites(true)}><span aria-hidden="true">☆</span>お気に入り</button></nav>
  <dialog ref={draftDialogRef} onCancel={e=>{e.preventDefault();cancelDraftOffer();}} aria-labelledby="draft-title">
   <h2 id="draft-title">保存途中の下書きがあります</h2>
   <p>{draftOffer?.saved.fields.name||'氏名未入力'}{draftOffer?.saved.fields.company?' / '+draftOffer.saved.fields.company:''}</p>
   <p className="muted small">{draftOffer?new Date(draftOffer.saved.updatedAt).toLocaleString('ja-JP'):''} に保存。写真は下書きに含まれません。</p>
   {error&&<div className="error" role="alert">{error}{loginRequired&&<a href="/signin-with-chatgpt?return_to=%2F" target="_top">ログインする</a>}</div>}
   <div className="draft-choice-actions"><button className="button primary" onClick={restoreDraft} disabled={busy}>下書きを再開</button><button className="button" onClick={discardSavedDraft} disabled={busy}>破棄して新しく入力</button><button className="text-button" onClick={cancelDraftOffer} disabled={busy}>キャンセル</button></div>
  </dialog>
  <dialog ref={dialogRef} onCancel={e=>{if(busy)e.preventDefault();else setDeleteTarget(null);}} aria-labelledby="delete-title"><h2 id="delete-title">この名刺を削除しますか？</h2><p>「{deleteTarget?.name}」の名刺と写真を削除します。この操作は取り消せません。</p><div className="dialog-actions"><button className="button" onClick={()=>setDeleteTarget(null)} disabled={busy} autoFocus>キャンセル</button><button className="button danger-fill" onClick={remove} disabled={busy}>{busy?'削除中…':'削除する'}</button></div></dialog>
 </div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
