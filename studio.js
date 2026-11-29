"use strict";
(() => {
  const byId = id => document.getElementById(id);
  const { t } = StudioI18n;
  const preview = byId("preview");
  const out = preview.getContext("2d");
  const layers = Object.fromEntries(["classic", "merged"].map(variant => {
    const canvas = document.createElement("canvas");
    return [variant, { canvas, ctx: canvas.getContext("2d"), renderer: null, key: null }];
  }));
  const demoURL = "assets/Clifford-source-15s.mp4";
  const sharkURL = "assets/Rekin-ASCII.mp4";
  const initialShark = new URLSearchParams(location.search).get("source") === "shark";
  const maxSide = 1280;
  let active = null;
  let pendingImport = null;
  let exportJob = null;
  let token = null;
  let sourceNumber = 0;
  let entryPitch = initialShark;
  let frameVersion = 0;
  let paintRequest = 0;
  let playingCallback = null;
  let dragDepth = 0;

  const stockColors = ["#F4B72E","#EE7848","#DF5172","#AB63BB","#6E9AFF"];
  const referenceColors = ["#221B4D","#638FC0","#ACE29E","#E8B49B","#F3E8ED"];
  const prefsKey = "matuzale.box-field.studio.1";
  const prefs = {theme:"tape", palette:"auto", colors:[...stockColors]};
  try {
    const saved = JSON.parse(localStorage.getItem(prefsKey) || "{}");
    if (["tape","paper"].includes(saved.theme)) prefs.theme = saved.theme;
    if (["auto","reference","source","matuzale","custom"].includes(saved.palette)) prefs.palette = saved.palette;
    if (Array.isArray(saved.colors) && saved.colors.length===5 && saved.colors.every(c=>typeof c==="string" && /^#[0-9a-f]{6}$/i.test(c))) {
      prefs.colors = saved.colors.map(c=>c.toUpperCase());
    }
  } catch { /* The editor also works without persistent local storage. */ }
  function persist() {
    try { localStorage.setItem(prefsKey, JSON.stringify(prefs)); } catch { /* Optional on file URLs. */ }
  }
  function applyTheme() {
    const dark=prefs.theme==="tape";
    document.documentElement.dataset.theme=prefs.theme;
    byId("themeName").textContent = t(dark ? "themeTape" : "themePaper");
    byId("themeToggle").setAttribute("aria-pressed",String(dark));
    byId("themeToggle").title = t(dark ? "switchToPaper" : "switchToTape");
  }
  function paletteFor(variant) {
    if (prefs.palette==="matuzale") return {palette:"custom",colors:stockColors};
    if (prefs.palette==="custom") return {palette:"custom",colors:prefs.colors};
    return {palette:prefs.palette==="auto" ? (variant==="classic"?"source":"reference") : prefs.palette};
  }
  let tapeAnimations = [];
  function changeTape() {
    const tape = byId("tape");
    for (const animation of tapeAnimations) animation.cancel();
    tapeAnimations = [];
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !tape.animate) return;
    tapeAnimations.push(tape.animate([
      {transform: "translateY(0)"},
      {transform: "translateY(-3px) rotate(-1deg)", offset: 0.35},
      {transform: "translateY(0)"}
    ], {duration: 240, easing: "ease-out"}));
    for (const reel of tape.querySelectorAll(".reel")) {
      tapeAnimations.push(reel.animate([{rotate: "0deg"}, {rotate: "100deg"}], {
        duration: 320, easing: "ease-out"
      }));
    }
  }
  let lastTapeState = "";
  function syncTape() {
    const variant = selected("variant");
    const both = selected("view") === "split" && byId("pair").value === "variants";
    const state = [StudioI18n.language, variant, both, prefs.palette, ...prefs.colors].join("|");
    if (state === lastTapeState) return;
    lastTapeState = state;
    const activePalette=paletteFor(variant).palette;
    const editable=activePalette==="custom";
    const mixed=both && prefs.palette==="auto";
    const source=activePalette==="source";
    const paletteSelect = byId("palette");
    paletteSelect.value = prefs.palette;
    paletteSelect.querySelector('[value="auto"]').textContent = t(
      both ? "defaultsBoth" : variant === "classic" ? "defaultSource" : "defaultReference"
    );
    let face = t("referenceTape");
    let note = "colourFromValue";
    if (mixed) {
      face = t("twoFilters");
      note = "mixedColors";
    } else if (editable) {
      const stock = prefs.palette === "matuzale";
      face = stock ? "Matuzale" : t("customTape");
      note = stock ? "editBrandColors" : "editOwnColors";
    } else if (source) {
      face = t("sourceRGB");
      note = "colourFromSource";
    }
    byId("tapeFace").textContent = face;
    byId("bankNote").textContent = t(note);
    byId("swatchBank").hidden=!editable;
    byId("reverseColors").hidden=!editable;
    const colors=editable ? paletteFor(variant).colors : source && !mixed ? ["#C45C62","#C45C62","#6BA579","#6E8FD0","#6E8FD0"] : referenceColors;
    colors.forEach((c,i)=>{
      byId("tape").style.setProperty("--sw"+i,c);
      if (!editable) return;
      const input=byId("swatch"+i);
      if (input.value.toUpperCase()!==c) input.value=c;
      input.parentNode.style.setProperty("--swatch",c);
      input.parentNode.querySelector("span").textContent=c;
      input.title = t("swatch", {n: i + 1, hex: c});
    });
  }
  function usePalette(next, colors) {
    prefs.palette=next;
    if (colors) prefs.colors=colors.map(c=>c.toUpperCase());
    persist();
    resetLayers();
    syncUI();
    changeTape();
  }
  applyTheme();

  function selected(name) {
    return document.querySelector('input[name="' + name + '"]:checked').value;
  }
  let statusMessage = "";
  let stageMessage = initialShark ? "loadingShark" : "loadingClifford";
  function setStage(message) {
    stageMessage = message;
    byId("stageNote").textContent = t(message);
  }
  function setStatus(message = "", error = false) {
    statusMessage = message;
    const text = t(message);
    const status = byId("status");
    status.textContent = text;
    status.classList.toggle("error", error);
    status.hidden = !text;
  }
  function studioError(message) {
    const error = new Error(t(message));
    error.studioMessage = message;
    return error;
  }
  function clock(seconds) {
    const whole = Math.floor(Math.max(0, Number(seconds) || 0));
    return String(Math.floor(whole / 60)).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
  }
  function setTrack(input) {
    const fraction = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min) || 1);
    input.style.setProperty("--pct", (fraction * 100) + "%");
  }
  function dimensions(el) {
    return el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight];
  }
  function resetLayers() {
    for (const layer of Object.values(layers)) {
      layer.renderer?.reset();
      layer.key = null;
    }
  }
  function fitPicture() {
    if (!active) return;
    const stage = byId("stage");
    const factor = Math.min(stage.clientWidth / preview.width, stage.clientHeight / preview.height);
    const box = byId("picture");
    box.style.width = (preview.width * factor) + "px";
    box.style.height = (preview.height * factor) + "px";
  }
  const sizeObserver = new ResizeObserver(fitPicture);
  sizeObserver.observe(byId("stage"));

  function renderLayer(variant) {
    const layer = layers[variant];
    const pitch = Math.max(4, byId("pitch").valueAsNumber * Math.max(preview.width, preview.height) / 1920);
    const lumaKey = byId("lumaKey").checked ? 0.08 : null;
    const color = paletteFor(variant);
    const key = [sourceNumber, frameVersion, pitch, lumaKey, color.palette, ...(color.colors || [])].join("|");
    if (layer.key !== key) {
      layer.renderer ??= BoxFilters.createRenderer();
      layer.renderer.draw(layer.ctx, active.element, {
        variant, pitch, lumaKey, ...color, time: active.video ? active.element.currentTime : 0
      });
      layer.key = key;
    }
    return layer.canvas;
  }
  function drawSide(variant, from, to) {
    if (from === to) return;
    const w = preview.width;
    const h = preview.height;
    out.save();
    try {
      out.beginPath();
      out.rect(from, 0, to - from, h);
      out.clip();
      out.drawImage(active.element, 0, 0, w, h);
      const opacity = byId("opacity").valueAsNumber / 100;
      if (variant && opacity > 0) {
        out.globalAlpha = opacity;
        out.drawImage(renderLayer(variant), 0, 0, w, h);
      }
    } finally { out.restore(); }
  }
  function draw() {
    if (!active || active.element.seeking) return;
    const view = selected("view");
    const variant = selected("variant");
    const pair = byId("pair").value;
    out.clearRect(0, 0, preview.width, preview.height);
    if (view === "split") {
      const pos = Math.round(preview.width * byId("split").valueAsNumber / 100);
      drawSide(pair === "variants" ? "classic" : null, 0, pos);
      drawSide(pair === "variants" ? "merged" : variant, pos, preview.width);
    } else {
      drawSide(view === "source" ? null : variant, 0, preview.width);
    }
  }
  function paint() {
    paintRequest = 0;
    try {
      draw();
      if (active) byId("stageNote").hidden = true;
    } catch (error) {
      if (active?.video) active.element.pause();
      byId("stageNote").hidden = false;
      setStage("previewFailed");
      setStatus("pixelReadFailed", true);
      console.error("Preview:", error.name, error.message);
    }
  }
  function invalidate() {
    if (!paintRequest) paintRequest = requestAnimationFrame(paint);
  }
  function syncUI() {
    const variant = selected("variant");
    const compare = selected("view") === "split";
    const pair = byId("pair").value;
    const both = compare && pair === "variants";
    syncTape();
    byId("keySetting").hidden = !both && variant !== "classic";
    byId("comparison").hidden = !compare;
    byId("splitLine").hidden = !compare || !active;
    byId("splitTags").hidden = !compare || !active;
    byId("picture").style.setProperty("--split", byId("split").value + "%");
    byId("leftName").textContent = t(pair === "variants" ? "fixedCells" : "rawSource");
    byId("rightName").textContent = t(pair === "variants" || variant === "merged" ? "mergedCells" : "fixedCells");
    byId("pitchValue").value = byId("pitch").value + " px";
    byId("opacityValue").value = byId("opacity").value + "%";
    byId("splitValue").value = byId("split").value + "%";
    byId("saveFrame").disabled = !active;
    byId("saveFilm").disabled = !active?.video || !token || !!exportJob || !!pendingImport;
    byId("saveFilm").title = t(token ? "exportTip" : "localExportTip");
    byId("fileModeHint").hidden = Boolean(token);
    for (const id of ["pitch", "opacity", "split", "seek"]) setTrack(byId(id));
    invalidate();
  }
  function timeline() {
    const v = active?.video ? active.element : null;
    const valid = Boolean(v && Number.isFinite(v.duration) && v.duration > 0);
    const playing = Boolean(v && !v.paused && !v.ended);
    byId("tape").classList.toggle("is-playing", playing && !document.hidden);
    byId("play").disabled = !valid;
    byId("play").classList.toggle("playing", playing);
    byId("play").setAttribute("aria-label", t(playing ? "pauseVideo" : "playVideo"));
    byId("play").title = t(playing ? "pauseVideo" : "playVideo");
    const seek = byId("seek");
    seek.disabled = !valid;
    seek.max = valid ? String(v.duration) : "1";
    seek.value = valid ? String(v.currentTime) : "0";
    byId("clock").textContent = clock(v?.currentTime);
    byId("length").textContent = clock(valid ? v.duration : 0);
    setTrack(seek);
  }
  function cancelPlaybackFrames() {
    if (!playingCallback) return;
    const {video, id, native} = playingCallback;
    if (native) video.cancelVideoFrameCallback(id);
    else cancelAnimationFrame(id);
    playingCallback = null;
  }
  function schedulePlaybackFrames(video) {
    if (playingCallback || video !== active?.element || video.paused || video.ended || document.hidden) return;
    const native = typeof video.requestVideoFrameCallback === "function";
    const tick = () => {
      playingCallback = null;
      if (active?.element !== video || video.paused || document.hidden) return;
      frameVersion++;
      invalidate();
      timeline();
      schedulePlaybackFrames(video);
    };
    const id = native ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    playingCallback = {video, id, native};
  }
  function release(item) {
    if (!item) return;
    item.events?.abort();
    if (item.video) { item.element.pause(); item.element.removeAttribute("src"); item.element.load(); }
    if (item.objectURL) URL.revokeObjectURL(item.objectURL);
  }
  function showSourceInfo() {
    if (!active) {
      byId("fileName").textContent = t(initialShark ? "sharkDemo" : "cliffordDemo");
      return;
    }
    const [width, height] = dimensions(active.element);
    const name = active.demo === "shark" ? "sharkDemo" : active.video ? "cliffordDemo" : "cliffordStill";
    byId("fileName").textContent = active.demo ? t(name) : active.name;
    const detail = active.video ? clock(active.element.duration) : t("stillFrame");
    byId("fileInfo").textContent = width + " × " + height + " · " + detail;
  }
  function adopt(item) {
    cancelPlaybackFrames();
    release(active);
    active = item;
    if (entryPitch && item.demo !== "shark") { byId("pitch").value = "24"; entryPitch = false; }
    sourceNumber++;
    frameVersion++;
    resetLayers();
    const [w,h] = dimensions(item.element);
    const scale = Math.min(1, maxSide / Math.max(w,h));
    preview.width = Math.max(1, Math.round(w * scale));
    preview.height = Math.max(1, Math.round(h * scale));
    for (const layer of Object.values(layers)) {
      layer.canvas.width = preview.width;
      layer.canvas.height = preview.height;
    }
    byId("previewSize").textContent = preview.width + " × " + preview.height;
    showSourceInfo();
    byId("lumaKey").checked = Boolean(item.demo);
    byId("stageNote").hidden = true;
    if (item.video) {
      const v = item.element;
      item.events = new AbortController();
      const opts = { signal: item.events.signal };
      v.addEventListener("play", () => { timeline(); schedulePlaybackFrames(v); }, opts);
      v.addEventListener("pause", () => { cancelPlaybackFrames(); timeline(); frameVersion++; invalidate(); }, opts);
      v.addEventListener("ended", timeline, opts);
      v.addEventListener("seeked", () => { resetLayers(); frameVersion++; invalidate(); timeline(); schedulePlaybackFrames(v); }, opts);
      v.addEventListener("durationchange", timeline, opts);
      v.addEventListener("error", () => setStatus("interrupted",true), opts);
    }
    fitPicture();
    timeline();
    syncUI();
  }

  function loadURL(url, video, signal) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const el = video ? document.createElement("video") : new Image();
      if (video) { el.preload = "auto"; el.muted = true; el.playsInline = true; }
      const event = video ? "loadeddata" : "load";
      const timer = setTimeout(() => fail(studioError("mediaTimeout")), 20000);
      function clean() {
        clearTimeout(timer);
        el.removeEventListener(event, ready);
        el.removeEventListener("error", failed);
        signal.removeEventListener("abort", aborted);
      }
      function fail(err) {
        clean();
        if (video) { el.removeAttribute("src"); el.load(); }
        else el.removeAttribute("src");
        reject(err);
      }
      function aborted() { fail(new DOMException("Aborted","AbortError")); }
      function failed() { fail(studioError("unsupportedCodec")); }
      function ready() {
        const [w,h] = dimensions(el);
        if (!w || !h) { failed(); return; }
        try {
          // Reading one pixel checks whether this source can actually be filtered and exported.
          const probe = document.createElement("canvas");
          probe.width = probe.height = 1;
          const ctx = probe.getContext("2d");
          ctx.drawImage(el,0,0,1,1);
          ctx.getImageData(0,0,1,1);
        } catch (e) { fail(e); return; }
        clean();
        resolve(el);
      }
      el.addEventListener(event, ready);
      el.addEventListener("error", failed);
      signal.addEventListener("abort", aborted, {once:true});
      el.src = url;
      if (video) el.load();
    });
  }

  function candidates(file) {
    const name = file.name.toLowerCase();
    if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|avif|bmp|tiff?|heic|heif|gif|svg|ico)$/.test(name)) return [false];
    if (file.type.startsWith("video/") || /\.(mp4|m4v|mov|avi|mkv|webm|ogv|ts|mts|mxf)$/.test(name)) return [true];
    return [false, true];
  }
  async function fromBlob(blob, types, signal) {
    const url = URL.createObjectURL(blob);
    let keep = false;
    try {
      let failure;
      for (const video of types) {
        signal.throwIfAborted();
        try {
          const element = await loadURL(url, video, signal);
          keep = true;
          return {element, video, objectURL:url};
        } catch (error) { failure = error; }
      }
      throw failure || studioError("unreadable");
    } finally { if (!keep) URL.revokeObjectURL(url); }
  }
  const loopback = ["localhost","127.0.0.1","[::1]"].includes(location.hostname) &&
    ["http:","https:"].includes(location.protocol);
  const apiReady = (async () => {
    if (!loopback) return;
    try {
      const r = await fetch("api-info",{cache:"no-store",redirect:"error",headers:{"Accept-Language":StudioI18n.language}});
      if (!r.ok || !r.headers.get("content-type")?.includes("application/json")) return;
      const info = await r.json();
      if (typeof info.token === "string" && info.token.length) token = info.token;
    } catch { /* Native imports work without a local server. */ }
    finally {syncUI();}
  })();
  async function errorMessage(response, otherwise) {
    if (!response.headers.get("content-type")?.includes("application/json")) return otherwise;
    try {
      const data = await response.json();
      if (["en", "pl"].every(code => typeof data.messages?.[code] === "string")) {
        return {en: data.messages.en.slice(0, 360), pl: data.messages.pl.slice(0, 360)};
      }
      return otherwise;
    } catch { return otherwise; }
  }
  async function fromFile(file, signal) {
    if (!file.size) throw studioError("emptyFile");
    try {
      return await fromBlob(file,candidates(file),signal);
    } catch {
      signal.throwIfAborted();
      await apiReady;
      signal.throwIfAborted();
      if (!token) throw studioError("localConverterNeeded");
    }
    setStatus("converting");
    const q = new URLSearchParams({name:file.name});
    const r = await fetch("convert?" + q,{method:"POST",body:file,headers:{"X-Studio-Token":token, "Accept-Language":StudioI18n.language},signal,redirect:"error"});
    if (!r.ok) throw studioError(await errorMessage(r,"conversionFailed"));
    const blob = await r.blob();
    return fromBlob(blob,[blob.type.startsWith("video/")],signal);
  }
  async function fromDemo(signal, sample) {
    if (sample === "shark") {
      try {
        return {element:await loadURL(sharkURL,true,signal),video:true,demo:"shark"};
      } catch {
        signal.throwIfAborted();
        throw studioError("sharkUnavailable");
      }
    }
    try {
      return {element:await loadURL(demoURL,true,signal),video:true,demo:"clifford"};
    } catch {
      signal.throwIfAborted();
      const src = "data:image/webp;base64," + byId("offlineFrame").textContent.trim();
      return {element:await loadURL(src,false,signal),video:false,demo:"clifford",
        message:"stillFallback"};
    }
  }
  async function importSource(file = null, sample = "clifford") {
    pendingImport?.abort();
    exportJob?.abort();
    const task = new AbortController();
    pendingImport = task;
    syncUI();
    setStatus(file ? "loadingFile" : sample === "shark" ? "loadingShark" : "loadingClifford");
    try {
      const item = file ? {...await fromFile(file,task.signal),name:file.name,file} : await fromDemo(task.signal,sample);
      if (task !== pendingImport || task.signal.aborted) { release(item); return; }
      adopt(item);
      setStatus(item.message || "");
    } catch (error) {
      if (task.signal.aborted) return;
      setStatus(error.studioMessage || "fileOpenFailed",true);
      if (!active) {
        byId("stageNote").hidden = false;
        setStage("chooseMedia");
      }
    } finally {
      if (pendingImport === task) { pendingImport = null; syncUI(); }
    }
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url),30000);
  }
  function exportName(item, ext, variant) {
    const stem = item.demo === "shark" ? "Rekin-ASCII" : item.demo ? "Clifford" : item.name.replace(/\.[^./]+$/,"");
    return stem + "-" + variant + "." + ext;
  }
  byId("saveFrame").addEventListener("click", () => {
    if (!active || active.element.seeking) return;
    try {
      draw();
      const name = exportName(active,"png",selected("view") === "filter" ? selected("variant") : selected("view"));
      preview.toBlob(blob => {
        if (blob) download(blob,name);
        else setStatus("pngFailed",true);
      },"image/png");
    } catch { setStatus("frameSaveFailed",true); }
  });
  byId("saveFilm").addEventListener("click", async () => {
    if (!active?.video || !token || exportJob) return;
    const item = active;
    const variant = selected("variant");
    const task = new AbortController();
    exportJob = task;
    syncUI();
    active.element.pause();
    setStatus("exportingFilm");
    try {
      const {palette, colors} = paletteFor(variant);
      const params = new URLSearchParams({
        name: item.file?.name || (item.demo === "shark" ? "Rekin-ASCII.mp4" : "Clifford.mp4"),
        variant, palette,
        pitch: byId("pitch").value,
        opacity: String(byId("opacity").valueAsNumber / 100)
      });
      if (colors) params.set("colors", colors.map(color => color.slice(1)).join(","));
      if (item.demo) params.set("demo",item.demo === "shark" ? "shark" : "1");
      if (byId("lumaKey").checked) params.set("lumaKey","0.08");
      const r = await fetch("render?" + params,{method:"POST",headers:{"X-Studio-Token":token, "Accept-Language":StudioI18n.language},body:item.file || null,signal:task.signal,redirect:"error"});
      if (!r.ok) throw studioError(await errorMessage(r,"mp4Failed"));
      const blob = await r.blob();
      task.signal.throwIfAborted();
      if (!blob.size || !blob.type.startsWith("video/")) throw studioError("videoMissing");
      download(blob,exportName(item,"mp4",variant));
      setStatus("mp4Ready");
    } catch(error) {
      if (!task.signal.aborted) setStatus(error.studioMessage || "mp4Failed",true);
    } finally { if (exportJob === task) exportJob = null; syncUI(); }
  });

  byId("themeToggle").addEventListener("click",()=>{
    prefs.theme=prefs.theme==="tape"?"paper":"tape";
    persist();
    applyTheme();
  });
  byId("palette").addEventListener("change",e=>usePalette(e.target.value));
  byId("reverseColors").addEventListener("click",()=>usePalette("custom",[...paletteFor(selected("variant")).colors].reverse()));
  for (let i=0;i<5;i++) {
    const input=byId("swatch"+i);
    const update = () => {
      const colors=[...(paletteFor(selected("variant")).colors || prefs.colors)];
      const value=input.value.toUpperCase();
      if (colors[i]===value) return;
      colors[i]=value;
      usePalette("custom",colors);
    };
    input.addEventListener("input",update);
    input.addEventListener("change",update);
  }
  byId("openFile").addEventListener("click",() => byId("fileInput").click());
  byId("fileInput").addEventListener("change",e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) importSource(file);
  });
  byId("loadDemo").addEventListener("click",() => importSource());
  byId("play").addEventListener("click",async () => {
    if (!active?.video) return;
    const v = active.element;
    if (!v.paused) {v.pause(); return;}
    if (v.ended) v.currentTime = 0;
    try { await v.play(); } catch { if (active?.element === v) setStatus("playbackFailed",true); }
  });
  byId("seek").addEventListener("input",e => {
    if (!active?.video) return;
    const t = e.target.valueAsNumber;
    active.element.currentTime = t;
    byId("clock").textContent = clock(t);
    setTrack(e.target);
  });
  for (const input of document.querySelectorAll('input[name="variant"],input[name="view"],#pair,#lumaKey,#pitch,#opacity,#split')) {
    input.addEventListener("input",() => {
      if (input.id === "pitch") entryPitch = false;
      if (["pitch","lumaKey"].includes(input.id)) resetLayers();
      syncUI();
    });
  }
  function isFileDrag(e) { return Array.from(e.dataTransfer?.types || []).includes("Files"); }
  const stage = byId("stage");
  document.addEventListener("dragover",e => { if (isFileDrag(e)) e.preventDefault(); });
  document.addEventListener("drop",e => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0; byId("dragHint").hidden = true;
    const file = e.dataTransfer.files[0];
    if (file) importSource(file);
  });
  stage.addEventListener("dragenter",e => {
    if (isFileDrag(e)) { e.preventDefault(); dragDepth++; byId("dragHint").hidden = false; }
  });
  stage.addEventListener("dragleave",() => {
    dragDepth = Math.max(0,dragDepth - 1);
    if (!dragDepth) byId("dragHint").hidden = true;
  });
  document.addEventListener("visibilitychange",() => {
    if (!active?.video) return;
    if (document.hidden) { cancelPlaybackFrames(); timeline(); }
    else { frameVersion++; invalidate(); timeline(); schedulePlaybackFrames(active.element); }
  });

  if (initialShark) {
    document.querySelector('input[name="view"][value="split"]').checked = true;
    byId("pair").value = "source";
    byId("pitch").value = "14";

  }
  document.addEventListener("studio:language", () => {
    applyTheme();
    showSourceInfo();
    setStage(stageMessage);
    byId("status").textContent = t(statusMessage);
    syncUI();
    timeline();
  });
  showSourceInfo();
  setStage(stageMessage);
  syncUI();
  importSource(null,initialShark ? "shark" : "clifford");
})();
