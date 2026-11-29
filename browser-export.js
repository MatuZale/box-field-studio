'use strict';

window.BrowserVideoExport = (() => {
  const mimeTypes = {
    mp4: ['video/mp4', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus'],
    webm: ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
  };
  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  const words = {
    unsupported: ['This browser cannot record the selected video format.', 'Ta przeglądarka nie potrafi zapisać wybranego formatu filmu.'],
    input: ['The browser could not play this video from the beginning.', 'Przeglądarka nie mogła odtworzyć tego filmu od początku.'],
    timeline: ['The file needs a video track with a known duration.', 'Plik musi mieć ścieżkę wideo o znanym czasie trwania.'],
    hidden: ['Export cancelled when the tab left the foreground. Keep Studio visible while recording.', 'Zapis anulowano po ukryciu karty. Podczas nagrywania pozostaw Studio na ekranie.'],
    stalled: ['The video or encoder stopped responding. Run the export again.', 'Film lub enkoder przestał odpowiadać. Uruchom zapis ponownie.'],
    recording: ['The browser could not finish this recording. Try another available format or the local Studio.', 'Przeglądarka nie ukończyła nagrania. Spróbuj innego dostępnego formatu lub lokalnego Studia.']
  };
  function problem(key) {
    const [en, pl] = words[key];
    return Object.assign(new Error(en), { studioMessage: {en, pl} });
  }
  function formats() {
    if (!window.MediaRecorder?.isTypeSupported || !window.HTMLCanvasElement?.prototype.captureStream ||
        !AudioEngine?.prototype.createMediaElementSource || !AudioEngine.prototype.createMediaStreamDestination) return [];
    return Object.keys(mimeTypes).filter(key => mimeTypes[key].some(type => MediaRecorder.isTypeSupported(type)));
  }
  function recorderFor(stream, format, width, height) {
    const videoBitsPerSecond = Math.round(Math.max(1000000, Math.min(18000000,width*height*7)));
    for (const mimeType of mimeTypes[format]) {
      if (!MediaRecorder.isTypeSupported(mimeType)) continue;
      try {
        return new MediaRecorder(stream,{mimeType,videoBitsPerSecond,audioBitsPerSecond:128000});
      } catch { /* A browser may implement only some codec and track combinations. */ }
    }
    throw problem('unsupported');
  }
  function hasAudio(video) {
    if (video.audioTracks) return video.audioTracks.length>0;
    if (typeof video.mozHasAudio==='boolean') return video.mozHasAudio;
    // Chromium exposes track metadata on a playing media element's capture stream.
    if (video.captureStream) {
      try {
        const probe=video.captureStream();
        const result=probe.getAudioTracks().length>0;
        for (const track of probe.getTracks()) track.stop();
        return result;
      } catch { /* Preserve possible audio on browsers without track discovery. */ }
    }
    return true;
  }

  // MediaRecorder may write WebM without a duration. WebKit's live header
  // explicitly stores the default one-millisecond TimestampScale in seven bytes.
  // A float32 Duration element fits those exact bytes. Using the implicit default
  // preserves all media, cluster, and seek-index offsets.
  async function finishWebM(blob, seconds) {
    const header=new Uint8Array(await blob.slice(0,65536).arrayBuffer());
    function vint(at,keepMarker) {
      const first=header[at];
      if (!first) throw problem('recording');
      const length=Math.clz32(first)-23;
      if (at+length>header.length) throw problem('recording');
      const marker=1<<(8-length);
      let value=keepMarker?first:first-marker;
      for (let i=1;i<length;i++) value=value*256+header[at+i];
      return {value,length};
    }
    let scaleOffset=-1,infoEnd=header.length;
    for (let at=0;at<infoEnd;) {
      const id=vint(at,true),size=vint(at+id.length,false);
      const data=at+id.length+size.length, end=data+size.value;
      if (id.value===0x18538067) {at=data;continue;} // Segment
      if (id.value===0x1549a966) {infoEnd=Math.min(end,header.length);at=data;continue;} // Info
      if (id.value===0x4489) return blob; // Already finalised by the native muxer.
      if (id.value===0x2ad7b1 && end-at===7 && size.value===3 &&
          header[data]===0x0f && header[data+1]===0x42 && header[data+2]===0x40) scaleOffset=at;
      at=end;
    }
    if (scaleOffset<0) return blob; // Keep other muxers' native metadata intact.
    const duration=new Uint8Array([0x44,0x89,0x84,0,0,0,0]);
    new DataView(duration.buffer).setFloat32(3,seconds*1000);
    return new Blob([blob.slice(0,scaleOffset),duration,blob.slice(scaleOffset+7)],{type:blob.type});
  }

  async function render({sourceUrl,width,height,variant,shape,palette,colors,pitch,lumaKey,opacity,format,signal,onProgress}) {
    signal?.throwIfAborted();
    if (!formats().includes(format)) throw problem('unsupported');
    if (document.hidden) throw problem('hidden');
    if (![width,height].every(n=>Number.isSafeInteger(n) && n>0)) throw problem('timeline');
    const options={variant,shape,palette,colors:colors && [...colors], lumaKey,
      pitch:Math.max(4,pitch*Math.max(width,height)/1920)};
    const mix=Math.min(1,Math.max(0,opacity));
    const events=new AbortController();
    const job=new AbortController();
    const cancelled=new Promise((_,reject)=>{
      job.signal.addEventListener('abort',()=>reject(job.signal.reason),{once:true});
    });
    const listen=(target,event,fn)=>target.addEventListener(event,fn,{signal:events.signal});
    const once=(target,event)=>new Promise(resolve=>target.addEventListener(event,resolve,{once:true,signal:events.signal}));
    const cancel=reason=>job.abort(reason);
    if (signal) listen(signal,'abort',()=>cancel(signal.reason));
    const onHide=()=>{if(document.hidden) cancel(problem('hidden'));};
    listen(document,'visibilitychange',onHide);
    listen(window,'pagehide',()=>cancel(problem('hidden')));

    const video=document.createElement('video');
    video.playsInline=true;
    video.preload='auto';
    let audio, audioSource, audioOutput, stream, recorder, raf;
    let lastActivity=performance.now(), lastMediaTime=-1, limit=30000;
    const guard=setInterval(()=>{
      if (performance.now()-lastActivity>limit) cancel(problem('stalled'));
    },1000);
    listen(video,'error',()=>cancel(problem('input')));

    async function record() {
      // Bind Web Audio and unlock playback in the initiating click's call stack.
      // Only the capture destination is connected; the speakers receive no export audio.
      audio=new AudioEngine();
      audioSource=audio.createMediaElementSource(video);
      audioOutput=audio.createMediaStreamDestination();
      audioSource.connect(audioOutput);
      video.src=sourceUrl;
      // Start playback once in the user gesture. Warm the private decoder and
      // audio clock, then seek while still playing; a second play() can lose
      // the original activation on iOS.
      await Promise.all([audio.resume(),video.play()]);
      job.signal.throwIfAborted();
      const withAudio=hasAudio(video);
      if (!Number.isFinite(video.duration) || video.duration<=0 || !video.videoWidth) throw problem('timeline');
      if (video.duration>.35) {
        await new Promise(resolve=>{
          function warm() {
            if (video.currentTime>=Math.min(.3,video.duration/4)) resolve();
            else raf=requestAnimationFrame(warm);
          }
          warm();
        });
        job.signal.throwIfAborted();
        const rewound=once(video,'seeked');
        video.currentTime=0;
        await rewound;
        job.signal.throwIfAborted();
      }
      const ended=video.ended?Promise.resolve():once(video,'ended');
      const canvas=document.createElement('canvas');
      canvas.width=width; canvas.height=height;
      const ctx=canvas.getContext('2d');
      let renderer, layer;
      if (mix>0) {
        renderer=BoxFilters.createRenderer();
        const image=document.createElement('canvas');
        image.width=width; image.height=height;
        layer=image.getContext('2d');
      }
      function paint() {
        if (mix<1) {
          ctx.clearRect(0,0,width,height);
          ctx.drawImage(video,0,0,width,height);
        }
        if (renderer) {
          renderer.draw(layer,video,{...options,time:video.currentTime});
          ctx.globalAlpha=mix;
          ctx.drawImage(layer.canvas,0,0);
          ctx.globalAlpha=1;
        }
      }
      paint();
      stream=canvas.captureStream(30);
      const track=stream.getVideoTracks()[0];
      if (!track) throw problem('unsupported');
      if (withAudio) for (const audioTrack of audioOutput.stream.getAudioTracks()) stream.addTrack(audioTrack);
      recorder=recorderFor(stream,format,width,height);
      const chunks=[];
      let finishedPlayback=false, lastDraw=-Infinity, lastReport=-Infinity;
      let startedAt, heldAt=0, heldMs=0;
      listen(recorder,'dataavailable',event=>{if(event.data.size) chunks.push(event.data);});
      listen(recorder,'error',()=>cancel(problem('recording')));
      listen(recorder,'stop',()=>{if (!finishedPlayback) cancel(problem('recording'));});
      const stopped=once(recorder,'stop');
      function pump(now) {
        if (finishedPlayback || job.signal.aborted) return;
        try {
          // A decoder can hold its clock during buffering even at readyState 4.
          // Do not stretch that still frame and its buffered audio in the output.
          const recordingMs=(heldAt || now)-startedAt-heldMs;
          const driftMs=recordingMs-video.currentTime*1000;
          if (!heldAt && driftMs>85 && recorder.state==='recording') {
            recorder.pause();
            heldAt=now;
          } else if (heldAt && driftMs<18 && recorder.state==='paused') {
            recorder.resume();
            heldMs+=now-heldAt;
            heldAt=0;
          }
          if (video.currentTime!==lastMediaTime && video.readyState>=2) {
            if (now-lastDraw>=1000/30-1) {
              paint(); lastDraw=now;
              lastActivity=now; lastMediaTime=video.currentTime;
            }
            if (now-lastReport>=200) {
              onProgress?.(Math.min(.999,video.currentTime/video.duration));
              lastReport=now;
            }
          }
          raf=requestAnimationFrame(pump);
        } catch { cancel(problem('recording')); }
      }
      paint();
      startedAt=performance.now();
      recorder.start();
      paint();
      track.requestFrame?.();
      raf=requestAnimationFrame(pump);
      lastActivity=performance.now();
      limit=15000;
      await ended;
      job.signal.throwIfAborted();
      finishedPlayback=true;
      cancelAnimationFrame(raf);
      if (recorder.state==='paused') recorder.resume();
      paint();
      track.requestFrame?.();
      // Give the compositor the final frame before flushing the recorder.
      await new Promise(resolve=>{raf=requestAnimationFrame(()=>{raf=requestAnimationFrame(resolve);});});
      job.signal.throwIfAborted();
      recorder.stop();
      await stopped;
      job.signal.throwIfAborted();
      let blob=new Blob(chunks,{type:recorder.mimeType || 'video/'+format});
      if (!blob.size || !blob.type.toLowerCase().startsWith('video/'+format)) throw problem('recording');
      if (format==='webm') blob=await finishWebM(blob,video.duration);
      job.signal.throwIfAborted();
      onProgress?.(1);
      return blob;
    }
    try {
      return await Promise.race([record(),cancelled]);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error?.studioMessage) throw error;
      throw problem('recording');
    } finally {
      events.abort();
      clearInterval(guard);
      cancelAnimationFrame(raf);
      if (recorder && recorder.state!=='inactive') recorder.stop();
      video.pause();
      for (const track of stream?.getTracks() || []) track.stop();
      for (const track of audioOutput?.stream.getTracks() || []) track.stop();
      audioSource?.disconnect();
      audioOutput?.disconnect();
      if (audio && audio.state!=='closed') audio.close().catch(()=>{});
      video.removeAttribute('src');
      video.load();
    }
  }
  return {formats, render};
})();
