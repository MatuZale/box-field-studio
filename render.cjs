'use strict';
const {parseArgs} = require('node:util');
const {createModel} = require('./filters.js');
const {createSubjectRenderer} = require('./render-subject.cjs');
async function main() {
  const names = ['width','height','fps','pitch','variant','shape','lumaKey','palette','colors','grade','numberMode','shadowCleanup',
    'subjectTrack','subjectBackground','opacity','start','firstFrame'];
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
  const opacity = Number(values.opacity ?? '1'), start = Number(values.start ?? '0'), firstFrame = Number(values.firstFrame ?? '0');
  if (values.subjectTrack && (!['keep','hide'].includes(values.subjectBackground) ||
      !Number.isFinite(opacity) || opacity < 0 || opacity > 1 || !Number.isFinite(start) || start < 0 ||
      !Number.isSafeInteger(firstFrame) || firstFrame < 0))
    throw Error('Invalid subject export settings');
  const subject = values.subjectTrack && createSubjectRenderer(values.subjectTrack,w,h,cols,rows,values.subjectBackground,opacity);
  const grid=Buffer.alloc(cols*rows*4), input=subject?Buffer.alloc(w*h*4):grid;
  const out=Buffer.alloc(w*h*4), pixels=new Uint32Array(out.buffer,out.byteOffset,w*h);
  const model=createModel(); let used=0, index=0;
  for await (const chunk of process.stdin) {
    let offset=0;
    while (offset<chunk.length) {
      const bytes=Math.min(chunk.length-offset,input.length-used);
      chunk.copy(input,used,offset,offset+bytes); used+=bytes; offset+=bytes;
      if (used!==input.length) continue;
      const time = index / fps;
      if (subject) subject.samples(input, index ? (firstFrame + index) / fps : start, grid);
      if (!subject || opacity)
        model.paint(pixels,w,h,grid,cols,rows,{variant:values.variant,shape,palette,colors,lumaKey,grade,numberMode,shadowCleanup,time});
      if (subject) subject.composite(input, out);
      // Reuse the backing store only after the OS has consumed the frame.
      await new Promise((resolve,reject)=>process.stdout.write(out,err=>err?reject(err):resolve()));
      used=0;
      index++;
    }
  }
  if (used || !index) throw Error('Niepełny strumień wejściowy.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
