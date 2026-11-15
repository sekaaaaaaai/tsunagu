import { build as viteBuild } from 'vite';
import { build } from 'esbuild';
import { readFile, writeFile, readdir, mkdir, copyFile, rm } from 'node:fs/promises';
import { join, extname, relative, resolve } from 'node:path';

await rm('dist',{recursive:true,force:true});
await viteBuild();
const assets={};
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webmanifest':'application/manifest+json; charset=utf-8','.png':'image/png'};
async function walk(dir){
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const file=join(dir,entry.name);
    if(entry.isDirectory()){await walk(file);continue;}
    const bytes=await readFile(file),binary=extname(file)==='.png';
    assets['/'+relative('dist/client',file)]={body:bytes.toString(binary?'base64':'utf8'),type:mime[extname(file)]||'text/plain',...(binary?{encoding:'base64'}:{})};
  }
}
await walk('dist/client');
await mkdir('.build',{recursive:true});
await writeFile('.build/assets.js','export default '+JSON.stringify(assets)+';');
await mkdir('dist/server',{recursive:true});
await build({entryPoints:['worker/index.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:'dist/server/index.js',minify:true,plugins:[{name:'embedded-assets',setup(b){b.onResolve({filter:/^\.\/generated-assets$/},()=>({path:resolve('.build/assets.js')}));}}]});
await mkdir('dist/.openai',{recursive:true});
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
await mkdir('dist/drizzle',{recursive:true});
for(const file of await readdir('drizzle',{recursive:true})){try{await mkdir(join('dist/drizzle',file,'..'),{recursive:true});await copyFile(join('drizzle',file),join('dist/drizzle',file));}catch(e){if(e.code!=='EISDIR')throw e;}}
console.log('Worker and D1 migrations built. Static assets are embedded in the Worker.');
