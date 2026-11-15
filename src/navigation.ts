export type SortOrder='newest'|'name'|'company'|'metOn';
export type ListFilters={q:string;tag:string;favorite:boolean;sort:SortOrder};
export type NavigationState={
  app:'tsunagu';index:number;screen:'list'|'detail'|'form';cardId:string|null;
  listIndex:number;filters:ListFilters;scroll:number;loadedCount:number;
};
export const defaultFilters:ListFilters={q:'',tag:'',favorite:false,sort:'newest'};
export function readNavigation(value:unknown):NavigationState|null{
  if(!value||typeof value!=='object')return null;
  const s=value as Partial<NavigationState>;
  if(s.app!=='tsunagu'||!['list','detail','form'].includes(String(s.screen))||!Number.isInteger(s.index)||!Number.isInteger(s.listIndex)||!s.filters)return null;
  const f=s.filters;
  return {app:'tsunagu',index:Math.max(0,s.index!),screen:s.screen!,cardId:typeof s.cardId==='string'?s.cardId.slice(0,80):null,
    listIndex:Math.max(0,s.listIndex!),filters:{q:String(f.q||'').slice(0,120),tag:String(f.tag||'').slice(0,40),favorite:f.favorite===true,sort:['newest','name','company','metOn'].includes(f.sort)?f.sort:'newest'},
    scroll:Math.max(0,Math.min(1000000,Number(s.scroll)||0)),loadedCount:Math.max(50,Math.min(3000,Number(s.loadedCount)||50))};
}
export function routeHash(state:NavigationState){return state.screen==='list'?'#list':state.screen==='detail'?'#card/'+encodeURIComponent(state.cardId||''):'#'+(state.cardId?'edit/'+encodeURIComponent(state.cardId):'new');}
export function initialNavigation():NavigationState{
  const saved=readNavigation(history.state);if(saved)return saved;
  const route=location.hash.slice(1),isDetail=route.startsWith('card/'),isEdit=route.startsWith('edit/');
  let id:string|null=null;try{id=isDetail||isEdit?decodeURIComponent(route.slice(route.indexOf('/')+1)).slice(0,80):null;}catch{}
  return {app:'tsunagu',index:0,screen:isDetail&&id?'detail':isEdit&&id||route==='new'?'form':'list',cardId:id,listIndex:0,filters:{...defaultFilters},scroll:0,loadedCount:50};
}
export const filterKey=(filters:ListFilters)=>JSON.stringify(filters);
