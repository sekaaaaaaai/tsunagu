import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const script=await readFile('public/theme-init.js','utf8');
function boot({stored=null,dark=false,storageBlocked=false,legacyMedia=false}={}){
 const listeners={},mediaListeners={};let saved=stored,themeColor='';
 const media={matches:dark,...(legacyMedia?{addListener(fn){mediaListeners.change=fn;}}:{addEventListener(type,fn){mediaListeners[type]=fn;}})};
 const root={dataset:{},style:{}};
 const window={matchMedia:()=>media,localStorage:{getItem(){if(storageBlocked)throw Error('denied');return saved;},setItem(key,value){if(storageBlocked)throw Error('denied');saved=value;}},addEventListener(type,fn){listeners[type]=fn;},dispatchEvent(event){listeners[event.type]?.(event);}};
 vm.runInNewContext(script,{window,document:{documentElement:root,querySelector:()=>({setAttribute(k,v){themeColor=v;}})},CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}}});
 return{root,window,media,mediaListeners,listeners,get saved(){return saved;},get themeColor(){return themeColor;}};
}
test('first paint follows the device and a manual setting wins after reload',()=>{
 const system=boot({dark:true});assert.equal(system.root.dataset.theme,'dark');assert.equal(system.window.tsunaguAppearance.getPreference(),'system');assert.equal(system.root.style.colorScheme,'dark');
 system.window.tsunaguAppearance.setPreference('light');assert.equal(system.root.dataset.theme,'light');assert.equal(system.saved,'light');
 const reload=boot({stored:system.saved,dark:true});assert.equal(reload.root.dataset.theme,'light');assert.equal(reload.themeColor,'#245b43');
});
test('device appearance changes apply only while automatic mode is selected',()=>{
 const b=boot();b.media.matches=true;b.mediaListeners.change();assert.equal(b.root.dataset.theme,'dark');
 b.window.tsunaguAppearance.setPreference('light');b.mediaListeners.change();assert.equal(b.root.dataset.theme,'light');
 b.window.tsunaguAppearance.setPreference('system');assert.equal(b.root.dataset.theme,'dark');
});
test('invalid storage, blocked storage, and legacy media listeners remain usable',()=>{
 const invalid=boot({stored:'corrupted'});assert.equal(invalid.window.tsunaguAppearance.getPreference(),'system');
 const blocked=boot({storageBlocked:true,legacyMedia:true});blocked.window.tsunaguAppearance.setPreference('dark');assert.equal(blocked.root.dataset.theme,'dark');assert.equal(blocked.themeColor,'#121a16');
 blocked.window.tsunaguAppearance.setPreference('invalid');assert.equal(blocked.root.dataset.theme,'dark');
});
test('other tabs update the chosen mode; unrelated storage events are ignored',()=>{
 const b=boot();b.listeners.storage({key:'other',newValue:'dark'});assert.equal(b.root.dataset.theme,'light');
 b.listeners.storage({key:'tsunagu.appearance',newValue:'dark'});assert.equal(b.root.dataset.theme,'dark');assert.equal(b.window.tsunaguAppearance.getPreference(),'dark');
 b.listeners.storage({key:null,newValue:null});assert.equal(b.window.tsunaguAppearance.getPreference(),'system');
});
