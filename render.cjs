'use strict';
const {parseArgs} = require('node:util');
const {createModel} = require('./filters.js');
async function main() {
  const names = ['width','height','fps','pitch','variant','shape','lumaKey','palette','colors','grade','numberMode','shadowCleanup'];
  const {values} = parseArgs({options:Object.fromEntries(names.map(k=>[k,{type:'string'}]))});
  const w=Number(values.width), h=Number(values.height), pitch=Number(values.pitch), fps=Number(values.fps);
  if (![w,h].every(x=>Number.isInteger(x) && x>0 && x<=8192) || w*h>16777216 ||
      !(pitch>=2 && pitch<=512 && fps>0 && fps<=240) || !['classic','merged'].includes(values.variant))
    throw Error('Niepoprawne parametry renderowania.');
  const lumaKey=['','off','null','none',undefined].includes(values.lumaKey)?null:Number(values.lumaKey);
  if (lumaKey!=null && (!Number.isFinite(lumaKey)||lumaKey<0||lumaKey>1)) throw Error('Niepoprawny próg jasności.');
  const palette=values.palette ?? (values.variant==='classic'?'source':'reference');
  if (!['source','reference','custom'].includes(palette)) throw Error('Nieznana paleta.');
  const shape = values.shape ?? 'square';
  const numberMode = values.numberMode ?? 'hybrid';
  const cleanup = values.shadowCleanup ?? '50';
  if (!/^(?:[0-9]{1,2}|100)$/.test(cleanup))
    throw Error('Shadow cleanup must be a whole percentage from 0 to 100. / Oczyszczanie cieni wymaga całkowitej wartości od 0 do 100%.');
  const shadowCleanup = Number(cleanup);
  if (!['hybrid','always','off'].includes(numberMode))
    throw Error('Unknown number mode. / Nieznany tryb liczb.');
  if (!['square','circle','diamond','hexagon'].includes(shape))
    throw Error('Choose a square, circle, diamond or hexagon. / Wybierz kwadrat, koło, romb lub sześciokąt.');
  let colors;
  if (palette==='custom' || values.colors!==undefined) {
    const stops = (values.colors ?? '').split(',');
    if (stops.length > 12 || stops.some(hex => hex.length !== 6 || /[^0-9a-f]/i.test(hex)))
      throw Error('Use 1 to 12 comma-separated RRGGBB colours. / Podaj od 1 do 12 kolorów RRGGBB oddzielonych przecinkami.');
    colors=stops.map(hex=>'#'+hex.toUpperCase());
  }
  const grade = values.grade === undefined ? undefined : JSON.parse(values.grade);
  const cols=Math.ceil(w/pitch), rows=Math.ceil(h/pitch);
  const input=Buffer.alloc(cols*rows*4), out=Buffer.alloc(w*h*4), pixels=new Uint32Array(out.buffer,out.byteOffset,w*h);
  const model=createModel(); let used=0, index=0;
  for await (const chunk of process.stdin) {
    let offset=0;
    while (offset<chunk.length) {
      const bytes=Math.min(chunk.length-offset,input.length-used);
      chunk.copy(input,used,offset,offset+bytes); used+=bytes; offset+=bytes;
      if (used!==input.length) continue;
      model.paint(pixels,w,h,input,cols,rows,{variant:values.variant,shape,palette,colors,lumaKey,grade,numberMode,shadowCleanup,time:index++/fps});
      // Reuse the backing store only after the OS has consumed the frame.
      await new Promise((resolve,reject)=>process.stdout.write(out,err=>err?reject(err):resolve()));
      used=0;
    }
  }
  if (used || !index) throw Error('Niepełny strumień wejściowy.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
