// Optional asset-maintenance command. ImageMagick 7 is required; normal builds use committed PNGs.
import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
await mkdir(root+'public/icons',{recursive:true});
for(const [name,size] of [['icon-192',192],['icon-512',512],['apple-touch-icon',180],['favicon-32',32]]){
  execFileSync('magick',[root+'docs/design/tsunagu-icon-original.png','-resize',`${size}x${size}`,'-strip',root+`public/icons/${name}.png`]);
}
