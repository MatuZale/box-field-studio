'use strict';

window.BrowserVideoExport = (() => {
  const mimeTypes = {
    mp4: ['video/mp4', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus'],
    // VP9 carries the full-range canvas signal through to desktop video decoders.
    webm: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
  };
  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  const words = {
    unsupported: ['This browser cannot record the selected video format.', 'Ta przeglądarka nie potrafi zapisać wybranego formatu filmu.'],
    input: ['The browser could not play this video from the beginning.', 'Przeglądarka nie mogła odtworzyć tego filmu od początku.'],
    timeline: ['The file needs a video track with a known duration.', 'Plik musi mieć ścieżkę wideo o znanym czasie trwania.'],
    range: ['IN must be before OUT and within the video.', 'Punkt IN musi poprzedzać OUT i mieścić się w filmie.'],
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

  async function decodedRangeAudio(audio,url,duration,signal) {
    // A scheduled buffer can play even a sub-frame cut, which may be shorter
    // than the live decoder's audio latency. Keep larger sources streaming.
    const budget=48*1024*1024;
    if (duration*audio.sampleRate*2*4>budget) return null;
    try {
      const response=await fetch(url,{signal});
      const size=Number(response.headers.get('Content-Length'));
      if (!response.ok || !size || size>budget) {
        await response.body?.cancel();
        return null;
      }
      return await audio.decodeAudioData(await response.arrayBuffer());
    } catch { signal.throwIfAborted(); return null; }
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

  async function render({sourceUrl,width,height,variant,shape,numberMode,shadowCleanup,palette,colors,pitch,lumaKey,opacity,grade,
    subjectTrack,subjectBackground,format,startTime,endTime,signal,onProgress}) {
    signal?.throwIfAborted();
    if (!formats().includes(format)) throw problem('unsupported');
    if (document.hidden) throw problem('hidden');
    if (![width,height].every(n=>Number.isSafeInteger(n) && n>0)) throw problem('timeline');
    const start=startTime??0;
    if (!Number.isFinite(start) || start<0 ||
        (endTime!=null && (!Number.isFinite(endTime) || endTime<=start))) throw problem('range');
    const options={variant,shape,numberMode,shadowCleanup,palette,colors:colors && [...colors], lumaKey,grade,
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
    let audio, audioSource, audioOutput, audioGate, sliceSource, boundary, stream, recorder, raf, flushTimer;
    let videoFrame;
    let lastActivity=performance.now(), lastMediaTime=-1, limit=30000;
    const guard=setInterval(()=>{
      if (performance.now()-lastActivity>limit) cancel(problem('stalled'));
    },1000);
    listen(video,'error',()=>cancel(problem('input')));

    async function seek(element,time) {
      if (!element.seeking && element.currentTime===time) return;
      const ready=once(element,'seeked');
      element.currentTime=time;
      await ready;
      job.signal.throwIfAborted();
    }
    function stopVideoFrames() {
      if (videoFrame == null) return;
      video.cancelVideoFrameCallback(videoFrame);
      videoFrame=undefined;
    }
    async function snapshot(element,time,patience) {
      function capture(mediaTime,confirmed=false) {
        const image=document.createElement('canvas');
        image.width=width; image.height=height;
        image.getContext('2d').drawImage(element,0,0,width,height);
        return {image,mediaTime,confirmed};
      }
      const sought=seek(element,time);
      if (typeof element.requestVideoFrameCallback!=='function') {
        await sought;
        return capture(time);
      }
      let callback, timer, candidate;
      function stop() {
        clearTimeout(timer);
        if (callback != null) element.cancelVideoFrameCallback(callback);
        events.signal.removeEventListener('abort',stop);
      }
      events.signal.addEventListener('abort',stop,{once:true});
      try {
        const presented=new Promise(resolve=>{
          function observe(_now,{mediaTime}) {
            if (events.signal.aborted) return;
            if (Number.isFinite(mediaTime) && mediaTime<=time+.000001 && mediaTime>=time-.15) {
              try {
                const frame=capture(mediaTime,true);
                if (!element.seeking) { resolve(frame); return; }
                candidate=frame;
              } catch { resolve(null); return; }
            }
            callback=element.requestVideoFrameCallback(observe);
          }
          callback=element.requestVideoFrameCallback(observe);
        });
        await sought;
        if (candidate) {
          // Chromium can notify before seeked. Verify its early timestamp
          // belongs to the settled picture before using it for the mask.
          const settled=capture(time);
          const pixels=frame=>new Uint32Array(frame.image.getContext('2d').getImageData(0,0,width,height).data.buffer);
          const old=pixels(candidate), current=pixels(settled);
          if (old.every((value,index)=>value===current[index])) return candidate;
        }
        // Some decoders never notify while the private element is paused.
        const frame=await Promise.race([presented,new Promise(resolve=>{timer=setTimeout(resolve,patience);})]);
        job.signal.throwIfAborted();
        return frame || capture(time);
      } finally { stop(); }
    }
    // Native recording follows a real-time clock. Snapshot both boundary
    // pictures independently so a late animation callback cannot cross OUT.
    async function boundaryFrames(start,end) {
      boundary=document.createElement('video');
      boundary.preload='auto'; boundary.playsInline=true; boundary.muted=true;
      listen(boundary,'error',()=>cancel(problem('input')));
      const ready=once(boundary,'loadeddata');
      boundary.src=sourceUrl;
      await ready;
      job.signal.throwIfAborted();
      const inside=Math.min(.001,(end-start)/4);
      if (subjectTrack) {
        const patience=end-start<.1 ? 24 : 70;
        const last=await snapshot(boundary,end-inside,patience);
        const first=await snapshot(boundary,start+inside,patience);
        return {first:first.image,last:last.image,firstTime:first.mediaTime,lastTime:last.mediaTime,lastConfirmed:last.confirmed};
      }
      const last=document.createElement('canvas');
      last.width=width; last.height=height;
      await seek(boundary,end-inside);
      last.getContext('2d').drawImage(boundary,0,0,width,height);
      await seek(boundary,start+inside);
      return {first:boundary,last};
    }
    async function record() {
      // Bind Web Audio and unlock playback in the initiating click's call stack.
      // Only the capture destination is connected; the speakers receive no export audio.
      audio=new AudioEngine();
      audioSource=audio.createMediaElementSource(video);
      audioOutput=audio.createMediaStreamDestination();
      audioGate=audio.createGain();
      audioGate.gain.value=0;
      audioSource.connect(audioGate).connect(audioOutput);
      if (start>0 || endTime!=null) {
        const url=new URL(sourceUrl,location.href);
        url.hash='t='+start+(endTime!=null?','+endTime:'');
        video.src=url.href;
      } else video.src=sourceUrl;
      // Start playback once in the user gesture. Warm the private decoder and
      // audio clock, then seek while still playing; a second play() can lose
      // the original activation on iOS.
      await Promise.all([audio.resume(),video.play()]);
      job.signal.throwIfAborted();
      const withAudio=hasAudio(video);
      if (!Number.isFinite(video.duration) || video.duration<=0 || !video.videoWidth) throw problem('timeline');
      const end=Math.min(endTime??video.duration,video.duration);
      if (start>=end) throw problem('range');
      const trimmed=start>0 || end<video.duration;
      const length=end-start;
      const [stills,buffer]=await Promise.all([
        trimmed || subjectTrack ? boundaryFrames(start,end) : null,
        trimmed && withAudio ? decodedRangeAudio(audio,sourceUrl,video.duration,job.signal) : null
      ]);
      job.signal.throwIfAborted();
      if (video.currentTime+.05<start) await seek(video,start);
      if (length>.35 && !video.paused) {
        await new Promise(resolve=>{
          function warm() {
            if (video.paused || video.currentTime>=start+Math.min(.3,length/4)) resolve();
            else raf=requestAnimationFrame(warm);
          }
          warm();
        });
        job.signal.throwIfAborted();
      }
      if (trimmed || length>.35) await seek(video,start);
      const canvas=document.createElement('canvas');
      canvas.width=width; canvas.height=height;
      const ctx=canvas.getContext('2d');
      const subject=subjectTrack && BoxFilters.createSubjectCompositor();
      let renderer, layer;
      if (mix>0) {
        renderer=BoxFilters.createRenderer();
        const image=document.createElement('canvas');
        image.width=width; image.height=height;
        layer=image.getContext('2d');
      }
      function paint(source=video,time=video.currentTime) {
        if (subject) {
          const mask=subjectTrack.maskAt(time);
          if (mask && renderer) renderer.draw(layer,subject.maskSource(source,mask),{...options,time});
          subject.draw(ctx,source,mask && layer?.canvas,mask,mix,subjectBackground);
          if (subjectBackground==='hide') {
            ctx.globalCompositeOperation='destination-over';
            ctx.fillStyle='#020204';
            ctx.fillRect(0,0,width,height);
            ctx.globalCompositeOperation='source-over';
          }
          return;
        }
        if (mix<1) {
          ctx.clearRect(0,0,width,height);
          ctx.drawImage(source,0,0,width,height);
        }
        if (renderer) {
          renderer.draw(layer,source,{...options,time});
          ctx.globalAlpha=mix;
          ctx.drawImage(layer.canvas,0,0);
          ctx.globalAlpha=1;
        }
      }
      function paintFirst() { paint(stills?.first || video,stills?.firstTime ?? start); }
      paintFirst();
      stream=canvas.captureStream(30);
      const track=stream.getVideoTracks()[0];
      if (!track) throw problem('unsupported');
      if (withAudio) for (const audioTrack of audioOutput.stream.getAudioTracks()) stream.addTrack(audioTrack);
      recorder=recorderFor(stream,format,width,height);
      const chunks=[];
      let finishedPlayback=false, lastDraw=-Infinity, lastReport=-Infinity;
      let lastFrameNotice=-Infinity, lastSubjectTime=-Infinity;
      let drawnFromPresentedFrame=false;
      const useVideoFrames=subject && typeof video.requestVideoFrameCallback==='function';
      let startedAt, heldAt=0, heldMs=0;
      listen(recorder,'dataavailable',event=>{if(event.data.size) chunks.push(event.data);});
      listen(recorder,'error',()=>cancel(problem('recording')));
      listen(recorder,'stop',()=>{if (!finishedPlayback) cancel(problem('recording'));});
      const stopped=once(recorder,'stop');
      let resolveAudio,playedAudio=0,sliceStart;
      const audioDone=buffer ? new Promise(resolve=>{resolveAudio=resolve;}) : null;
      function playSlice(lead=0) {
        const remaining=Math.min(length,buffer.duration-start)-playedAudio;
        if (remaining<=0) {resolveAudio();return;}
        sliceSource=audio.createBufferSource();
        sliceSource.buffer=buffer;
        sliceSource.connect(audioOutput);
        sliceSource.onended=resolveAudio;
        sliceStart=audio.currentTime+lead;
        sliceSource.start(sliceStart,start+playedAudio,remaining);
      }
      function pauseSlice() {
        if (!sliceSource) return;
        playedAudio+=Math.max(0,audio.currentTime-sliceStart);
        sliceSource.onended=null;
        sliceSource.stop();
        sliceSource.disconnect();
        sliceSource=null;
      }
      function openAudioUntilOut() {
        const now=audio.currentTime;
        audioGate.gain.cancelScheduledValues(now);
        audioGate.gain.setValueAtTime(1,now);
        if (trimmed) audioGate.gain.setValueAtTime(0,now+Math.max(0,end-video.currentTime));
      }
      let endPlayback;
      const segmentPlayed=new Promise(resolve=>{endPlayback=resolve;});
      function finishPlayback() {
        if (finishedPlayback) return;
        finishedPlayback=true;
        stopVideoFrames();
        audioGate.gain.cancelScheduledValues(audio.currentTime);
        audioGate.gain.setValueAtTime(0,audio.currentTime);
        if (trimmed) video.pause();
        endPlayback();
      }
      listen(video,'ended',finishPlayback);
      listen(video,'pause',()=>{
        // A fragment may pause at its last presentation timestamp, a fraction
        // of a frame before OUT, without dispatching the normal ended event.
        if (trimmed && video.paused && video.currentTime>=end-Math.min(.05,length/2)) finishPlayback();
      });
      function paintPlayback(now,time,presented=false) {
        paint(video,time);
        lastDraw=now;
        lastActivity=now;
        lastMediaTime=video.currentTime;
        lastSubjectTime=time;
        drawnFromPresentedFrame=presented;
      }
      function presentedFrame(now,{mediaTime}) {
        videoFrame=undefined;
        if (finishedPlayback || job.signal.aborted) return;
        videoFrame=video.requestVideoFrameCallback(presentedFrame);
        if (video.seeking || video.readyState<2 || !Number.isFinite(mediaTime) || mediaTime<start || mediaTime>=end) return;
        lastFrameNotice=now;
        // Draw while the callback's picture is current. The playback clock can
        // already be between frames, or lead them during decoder catch-up.
        if (mediaTime-lastSubjectTime<1/30-.001) return;
        try { paintPlayback(now,mediaTime,true); }
        catch { cancel(problem('recording')); }
      }
      function pump(now) {
        if (finishedPlayback || job.signal.aborted) return;
        try {
          if (video.currentTime>=end) {finishPlayback();return;}
          if (video.currentTime<start) {raf=requestAnimationFrame(pump);return;}
          // A decoder can hold its clock during buffering even at readyState 4.
          // Do not stretch that still frame and its buffered audio in the output.
          const recordingMs=(heldAt || now)-startedAt-heldMs;
          const driftMs=recordingMs-(video.currentTime-start)*1000;
          if (!heldAt && driftMs>85 && recorder.state==='recording') {
            recorder.pause();
            heldAt=now;
            if (buffer) pauseSlice();
          } else if (heldAt && driftMs<18 && recorder.state==='paused') {
            recorder.resume();
            heldMs+=now-heldAt;
            heldAt=0;
            if (buffer) playSlice();
            else openAudioUntilOut();
          }
          if (video.readyState>=2) {
            if ((!useVideoFrames || now-lastFrameNotice>150) && video.currentTime!==lastMediaTime && now-lastDraw>=1000/30-1)
              paintPlayback(now,video.currentTime);
            if (now-lastReport>=200) {
              onProgress?.(Math.max(0,Math.min(.999,(video.currentTime-start)/length)));
              lastReport=now;
            }
          }
          raf=requestAnimationFrame(pump);
        } catch { cancel(problem('recording')); }
      }
      paintFirst();
      startedAt=performance.now();
      recorder.start();
      // A very short tone can finish before the native MP4 recorder accepts
      // its first audio packet. Give it a brief silent lead on these cuts.
      if (buffer) playSlice(format==='mp4' && Math.round(length*1000)<100 ? .12 : .045);
      else openAudioUntilOut();
      paintFirst();
      track.requestFrame?.();
      if (useVideoFrames) {
        lastFrameNotice=performance.now();
        videoFrame=video.requestVideoFrameCallback(presentedFrame);
      }
      raf=requestAnimationFrame(pump);
      lastActivity=performance.now();
      limit=15000;
      if (video.paused && !video.ended) video.play().catch(()=>cancel(problem('input')));
      if (video.ended) finishPlayback();
      await segmentPlayed;
      job.signal.throwIfAborted();
      cancelAnimationFrame(raf);
      if (recorder.state==='paused') {
        recorder.resume();
        heldMs+=performance.now()-heldAt;
        if (buffer) playSlice();
      }
      // If the paused decoder could not confirm the final timestamp, keep
      // the last verified live picture and its mask on the capture canvas.
      if (!subject || stills?.lastConfirmed || !drawnFromPresentedFrame)
        paint(stills?.last || video,stills?.lastTime ?? end);
      track.requestFrame?.();
      if (audioDone) await audioDone;
      job.signal.throwIfAborted();
      // A sub-packet cut still needs a complete encoded packet after encoder
      // priming. Some muxers report their actual codec only when stopped.
      // No material outside the selected buffer enters this tail.
      const subPacketCut=trimmed && withAudio && length<.25;
      if (subPacketCut) {
        await new Promise(resolve=>{flushTimer=setTimeout(resolve,100);});
        job.signal.throwIfAborted();
      }
      // Give the compositor the final frame before flushing the recorder.
      await new Promise(resolve=>{raf=requestAnimationFrame(()=>{raf=requestAnimationFrame(resolve);});});
      job.signal.throwIfAborted();
      const capturedLength=subPacketCut?Math.max(length,(performance.now()-startedAt-heldMs)/1000):length;
      recorder.stop();
      await stopped;
      job.signal.throwIfAborted();
      let blob=new Blob(chunks,{type:recorder.mimeType || 'video/'+format});
      if (!blob.size || !blob.type.toLowerCase().startsWith('video/'+format)) throw problem('recording');
      if (format==='webm') blob=await finishWebM(blob,capturedLength);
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
      clearTimeout(flushTimer);
      cancelAnimationFrame(raf);
      stopVideoFrames();
      if (recorder && recorder.state!=='inactive') recorder.stop();
      video.pause();
      for (const track of stream?.getTracks() || []) track.stop();
      for (const track of audioOutput?.stream.getTracks() || []) track.stop();
      audioSource?.disconnect();
      if (sliceSource) {
        sliceSource.onended=null;
        sliceSource.stop();
        sliceSource.disconnect();
      }
      audioGate?.disconnect();
      audioOutput?.disconnect();
      if (audio && audio.state!=='closed') audio.close().catch(()=>{});
      video.removeAttribute('src');
      video.load();
      if (boundary) {
        boundary.removeAttribute('src');
        boundary.load();
      }
    }
  }
  return {formats, render};
})();
