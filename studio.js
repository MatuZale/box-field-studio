"use strict";
(() => {
  const byId = id => document.getElementById(id);
  const { t } = StudioI18n;
  const preview = byId("preview");
  const out = preview.getContext("2d");
  const sampleSource = BoxFilters.createSampler();
  const subjectCompositor = BoxFilters.createSubjectCompositor();
  const subject = {scope:"frame", background:"keep", selecting:false, timeline:null,
    task:null, status:"idle", progress:0, visible:false, rect:null};
  const subjectControls = SubjectControls.create({
    onScopeChange(scope) {
      clearSubjectSelection();
      subject.scope = scope;
      resetLayers();
      timeline();
      syncUI();
    },
    onBackgroundChange(background) {
      subject.background = background;
      syncUI();
    },
    onStartSelection: startSubjectSelection,
    onSelect: analyzeSubject,
    onCancelSelection: cancelSubjectSelection
  });
  let sampledFrame = null;
  let pairGeometry = null;
  const layers = Array.from({length:2}, () => {
    const canvas = document.createElement("canvas");
    return {canvas, ctx: canvas.getContext("2d"), renderer: null, key: null};
  });
  const demoURL = "assets/Clifford-source-15s.mp4";
  const sharkURL = "assets/Rekin-ASCII.mp4";
  const initialParams = new URLSearchParams(location.search);
  const initialShark = initialParams.get("source") === "shark";
  const maxSide = 1280;
  let active = null;
  let pendingImport = null;
  let exportJob = null;
  let savingFrame = false;
  let token = null;
  let localFormats = [];
  let localSizes = [];
  let localTrim = false;
  let localGrade = false;
  let localNumberMode = false;
  let localShadowCleanup = false;
  let localSubject = false;
  const browserFormats = window.BrowserVideoExport?.formats() || [];
  const videoFormats = ["mp4", "webm", "mov"];
  const videoSizes = ["source", "1280", "854", "half"];
  const dialog = byId("exportDialog");
  const exportOrb = window.BoxFieldExportOrb?.create(byId("exportOrb"));
  const clipRange = window.createClipRange({
    onChange: syncUI,
    onPlaybackError: () => setStatus("playbackFailed", true)
  });
  let chosenFormat = "mp4";
  let chosenSize = "source";
  let sourceNumber = 0;
  let entryPitch = initialShark;
  let frameVersion = 0;
  let presentedTime = null;
  let paintRequest = 0;
  let playingCallback = null;
  let dragDepth = 0;

  const stockColors = ["#F4B72E","#EE7848","#DF5172","#AB63BB","#6E9AFF"];
  const prefsKey = "matuzale.box-field.studio.1";
  const tapePrefix = "matuzale.box-field.library.1.";
  const comparePrefix = "matuzale.box-field.compare.1.";
  const presetIds = ["auto","reference","source","matuzale","custom"];
  const presetNames = presetIds.flatMap(id => window.StudioLabels["bank." + id]);
  const defaultPair = {leftTape:"matuzale", rightTape:"reference"};
  const comparisonTapes = {...defaultPair};
  const prefs = {theme:"tape", palette:"auto", colors:[...stockColors], shape:"square",
    numberMode:"hybrid", shadowCleanup:50};
  let tapes = [];
  let listedTapes, listedLanguage;
  let namedTapes = new Map();

  function setTapes(records) {
    tapes = records;
    namedTapes = new Map(records.map(tape => [tape.id, tape]));
  }

  function validColors(colors) {
    return Array.isArray(colors) && colors.length >= 1 && colors.length <= 12 &&
      colors.every(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
  }

  function readTapes() {
    const result = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(tapePrefix)) continue;
      const id = key.slice(tapePrefix.length);
      if (!/^tape-[a-f0-9]{32}$/.test(id)) continue;
      let tape;
      try { tape = JSON.parse(localStorage.getItem(key)); } catch { continue; }
      if (typeof tape?.name !== "string" || !tape.name.trim() || tape.name.length > 48 ||
          !validColors(tape.colors) || !Number.isFinite(tape.created)) continue;
      const record = {id, name: tape.name, colors: tape.colors.map(c => c.toUpperCase()), created: tape.created};
      const grade = tape.grade;
      if (typeof grade?.enabled === "boolean" && grade.settings && typeof grade.settings === "object" && !Array.isArray(grade.settings)) {
        record.grade = {settings: BoxGrade.normalize(grade.settings), enabled: grade.enabled};
      }
      result.push(record);
    }
    return result.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  }

  try {
    setTapes(readTapes());
    const saved = JSON.parse(localStorage.getItem(prefsKey) || "{}");
    if (["tape","paper"].includes(saved.theme)) prefs.theme = saved.theme;
    if (presetIds.includes(saved.palette) || tapes.some(tape => tape.id === saved.palette)) {
      prefs.palette = saved.palette;
    } else if (typeof saved.palette === "string" && saved.palette.startsWith("tape-")) {
      prefs.palette = "custom";
    }
    if (["square","circle","diamond","hexagon"].includes(saved.shape)) prefs.shape = saved.shape;
    if (["always","off","hybrid"].includes(saved.numberMode)) prefs.numberMode = saved.numberMode;
    if (Number.isInteger(saved.shadowCleanup) && saved.shadowCleanup >= 0 && saved.shadowCleanup <= 100) {
      prefs.shadowCleanup = saved.shadowCleanup;
    }
    if (validColors(saved.colors)) prefs.colors = saved.colors.map(c => c.toUpperCase());
    for (const side of Object.keys(defaultPair)) {
      const id = localStorage.getItem(comparePrefix + side);
      if (presetIds.includes(id) || tapes.some(tape => tape.id === id)) comparisonTapes[side] = id;
    }
  } catch { /* The editor also works without persistent local storage. */ }
  function persist() {
    try { localStorage.setItem(prefsKey, JSON.stringify(prefs)); } catch { /* Optional on file URLs. */ }
  }
  const gradePanel = window.createGradePanel({setTrack, onChange(availabilityChanged) {
    if (namedTapes.has(prefs.palette)) tapeEditor.startDraft();
    else if (availabilityChanged) syncUI();
    else invalidate();
  }});
  gradePanel.selectTape(namedTapes.get(prefs.palette)?.grade);

  // A separate entry per tape keeps a stale tab from replacing the whole collection.
  async function changeLibrary(action, id, name, colors) {
    const grade = action === "save" ? gradePanel.snapshot() : null;
    function write() {
      const current = readTapes();
      const existing = current.find(tape => tape.id === id);
      if (action !== "save" && !existing) return "bank.missingTape";
      if (action === "delete") {
        localStorage.removeItem(tapePrefix + id);
        setTapes(current.filter(tape => tape.id !== id));
        if (prefs.palette === id) usePalette("custom");
        else syncUI();
        return null;
      }
      const label = name.trim().normalize("NFC");
      if (!label) return "bank.nameEmpty";
      if (label.length > 48) return "bank.nameLong";
      const sameName = other => other.normalize("NFC").toLowerCase() === label.toLowerCase();
      if (presetNames.some(sameName) || current.some(tape => tape.id !== id && sameName(tape.name))) {
        return "bank.nameTaken";
      }
      let tape;
      if (action === "rename") {
        tape = {...existing, name: label};
      } else {
        if (!validColors(colors)) return "bank.saveFailed";
        const random = crypto.getRandomValues(new Uint8Array(16));
        const tapeId = "tape-" + Array.from(random, byte => byte.toString(16).padStart(2, "0")).join("");
        const created = Math.max(Date.now(), (current.at(-1)?.created ?? 0) + 1);
        tape = {id: tapeId, name: label, colors: [...colors], grade, created};
      }
      localStorage.setItem(tapePrefix + tape.id, JSON.stringify(tape));
      setTapes(action === "rename" ? current.map(item => item.id === id ? tape : item) : [...current, tape]);
      if (action === "save") usePalette(tape.id);
      else syncUI();
      return null;
    }
    try {
      // Coordinate name reservations across tabs as well as individual record writes.
      return navigator.locks ? await navigator.locks.request(tapePrefix, write) : write();
    } catch { return "bank.saveFailed"; }
  }
  window.addEventListener("storage", event => {
    if (event.key !== null && !event.key.startsWith(tapePrefix)) return;
    try { setTapes(readTapes()); } catch { return; }
    if (!presetIds.includes(prefs.palette)) {
      if (!namedTapes.has(prefs.palette)) prefs.palette = "custom";
      gradePanel.selectTape(namedTapes.get(prefs.palette)?.grade);
    }
    syncUI();
  });

  function applyTheme() {
    const dark=prefs.theme==="tape";
    document.documentElement.dataset.theme=prefs.theme;
    byId("themeName").textContent = t(dark ? "themeTape" : "themePaper");
    byId("themeToggle").setAttribute("aria-pressed",String(dark));
    byId("themeToggle").title = t(dark ? "switchToPaper" : "switchToTape");
    gradePanel.drawCurve();
  }
  function paletteFor(variant, id = prefs.palette) {
    const named = namedTapes.get(id);
    if (named?.grade) {
      const {settings, enabled} = named.grade;
      return {palette:"custom", colors:named.colors, grade:enabled && !BoxGrade.isNeutral(settings) ? settings : null};
    }
    const grade = gradePanel.sharedCurrent;
    if (named) return {palette:"custom", colors:named.colors, grade};
    if (id === "matuzale") return {palette:"custom", colors:stockColors, grade};
    if (id === "custom") return {palette:"custom", colors:prefs.colors, grade};
    return {palette:id === "auto" ? (variant === "classic" ? "source" : "reference") : id, grade};
  }
  const tapeEditor = window.createTapeEditor({
    stockColors, onChange: usePalette,
    onSave: (name, colors) => changeLibrary("save", null, name, colors),
    onRename: (id, name) => changeLibrary("rename", id, name),
    onDelete: id => changeLibrary("delete", id)
  });
  function tapeName(id) {
    return namedTapes.get(id)?.name ?? t("bank." + id);
  }
  function syncTapeSelectors(visible) {
    if (listedTapes !== tapes || listedLanguage !== StudioI18n.language) {
      const ids = [...presetIds.filter(id => id !== "custom"), ...namedTapes.keys(), "custom"];
      for (const side of Object.keys(defaultPair)) {
        if (!ids.includes(comparisonTapes[side])) comparisonTapes[side] = defaultPair[side];
        byId(side).replaceChildren(...ids.map(id => new Option(tapeName(id), id)));
      }
      listedTapes = tapes;
      listedLanguage = StudioI18n.language;
    }
    byId("tapeComparison").hidden = !visible;
    if (!visible) return;
    for (const side of Object.keys(defaultPair)) {
      const selector = byId(side);
      const id = comparisonTapes[side];
      selector.value = id;
      selector.title = tapeName(id);
      byId(side + "Stripe").style.background = tapeEditor.stripeFor(id);
    }
  }
  function usePalette(next, colors) {
    const tapeChanged = next !== prefs.palette;
    if (tapeChanged) {
      if (next === "custom" && colors && namedTapes.has(prefs.palette)) gradePanel.adoptDraft();
      gradePanel.selectTape(namedTapes.get(next)?.grade);
    }
    prefs.palette = next;
    if (colors) prefs.colors = colors.map(color => color.toUpperCase());
    persist();
    syncUI();
    if (tapeChanged) tapeEditor.animate();
  }
  for (const radio of document.querySelectorAll('input[name="shape"],input[name="numberMode"]')) {
    radio.checked = radio.value === prefs[radio.name];
  }
  byId("shadowCleanup").value = prefs.shadowCleanup;
  applyTheme();

  function selected(name) {
    return document.querySelector('input[name="' + name + '"]:checked').value;
  }
  let statusMessage = "";
  let importMessage = null;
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
  function showImportMessage(message) {
    importMessage = message;
    const notice = byId("importNotice");
    notice.hidden = !message;
    if (!message) return;
    notice.dataset.state = message.state;
    byId("importSignal").textContent = {ready:"✓", error:"!", loading:"…"}[message.state];
    byId("importLabel").textContent = t(message.label);
    byId("importName").textContent = message.name;
    byId("importDetail").textContent = t(message.detail);
  }
  function studioError(message) {
    const error = new Error(t(message));
    error.studioMessage = message;
    return error;
  }
  function clock(seconds) {
    if (!Number.isFinite(seconds)) return "—";
    const whole = Math.floor(Math.max(0, seconds));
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
    sampledFrame = null;
    for (const layer of layers) {
      layer.renderer?.reset();
      layer.key = null;
    }
  }
  function subjectTime() {
    return active?.video ? presentedTime ?? active.element.currentTime : 0;
  }
  function syncSubjectControls() {
    let status = subject.status;
    if (subject.timeline && status === "ready" && !subject.visible) status = "lost";
    subjectControls.update({scope:subject.scope, background:subject.background,
      available:!!active && !pendingImport && !exportJob, selecting:subject.selecting,
      progress:subject.progress, rect:subject.rect, status});
  }
  function clearSubjectSelection() {
    subject.task?.abort();
    subject.task = null;
    subject.selecting = false;
    subject.status = subject.timeline ? "ready" : "idle";
  }
  function cancelSubjectSelection() {
    clearSubjectSelection();
    timeline();
    syncUI();
  }
  function startSubjectSelection() {
    if (!active || active.element.seeking || pendingImport || exportJob || subject.task) return;
    if (active.video) active.element.pause();
    subject.selecting = true;
    subject.status = "select";
    timeline();
    syncUI();
  }
  async function analyzeSubject(rect) {
    if (!active || !subject.selecting || active.element.seeking) return;
    const item = active;
    const task = new AbortController();
    subject.selecting = false;
    subject.task = task;
    subject.status = "tracking";
    subject.progress = 0;
    const time = subjectTime();
    timeline();
    syncUI();
    try {
      const tracked = await SubjectTimeline.analyze({source:item.element, time, rect,
        sourceUrl:item.element.currentSrc || item.element.src, signal:task.signal,
        onProgress(fraction) {
          if (subject.task !== task) return;
          const progress = Math.floor(fraction * 100) / 100;
          if (progress === subject.progress) return;
          subject.progress = progress;
          syncSubjectControls();
        }});
      if (subject.task !== task) return;
      subject.timeline = tracked;
      subject.rect = rect;
      subject.visible = Boolean(tracked.maskAt(subjectTime()));
      subject.status = "ready";
      resetLayers();
    } catch (error) {
      if (subject.task !== task) return;
      subject.status = error.code === "noSubject" ? "noSubject" : "failed";
    } finally {
      if (subject.task === task) {
        subject.task = null;
        syncUI();
      }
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

  function frameForFilter(mask) {
    const pitch = Math.max(4, byId("pitch").valueAsNumber * Math.max(preview.width, preview.height) / 1920);
    if (sampledFrame?.version !== frameVersion || sampledFrame.pitch !== pitch) {
      sampledFrame = {version:frameVersion, pitch, time:active.video ? active.element.currentTime : 0,
        samples:sampleSource(mask ? subjectCompositor.maskSource(active.element, mask) : active.element,
          preview.width, preview.height, pitch)};
    }
    return sampledFrame;
  }
  function renderLayer(variant, color, layer = layers[variant === "classic" ? 0 : 1], mask) {
    const frame = frameForFilter(mask);
    const lumaKey = byId("lumaKey").checked ? 0.08 : null;
    const gradeKey = color.grade ? Object.values(color.grade).join(",") : "";
    const key = [variant, sourceNumber, frame.version, frame.pitch, lumaKey, prefs.shape, prefs.numberMode,
      prefs.shadowCleanup, color.palette, gradeKey, ...(color.colors || [])].join("|");
    if (layer.key !== key) {
      layer.renderer ??= BoxFilters.createRenderer();
      layer.renderer.drawSamples(layer.ctx, frame.samples, {variant, shape:prefs.shape, numberMode:prefs.numberMode, pitch:frame.pitch,
        lumaKey, shadowCleanup:prefs.shadowCleanup, ...color, time:frame.time});
      layer.key = key;
    }
    return layer.canvas;
  }
  function drawPart(paintPart, from, to) {
    out.save();
    try {
      out.beginPath();
      out.rect(from, 0, to - from, preview.height);
      out.clip();
      paintPart();
    } finally { out.restore(); }
  }
  function draw() {
    if (!active || active.element.seeking) return;
    const view = selected("view");
    const variant = selected("variant");
    const pair = byId("pair").value;
    const w = preview.width, h = preview.height;
    out.clearRect(0, 0, w, h);
    out.drawImage(active.element, 0, 0, w, h);
    const opacity = byId("opacity").valueAsNumber / 100;
    const subjectOnly = subject.scope === "subject";
    if (view === "source" || subject.selecting || (subjectOnly && !subject.timeline)) return;
    const mask = subjectOnly ? subject.timeline.maskAt(subjectTime()) : null;
    if (subjectOnly && subject.visible !== Boolean(mask)) {
      subject.visible = Boolean(mask);
      syncSubjectControls();
    }
    if (!opacity && (!subjectOnly || subject.background === "keep")) return;
    function filtered(variant, color, layer) {
      const effect = !subjectOnly || (mask && opacity) ? renderLayer(variant, color, layer, mask) : null;
      if (subjectOnly) subjectCompositor.draw(out, active.element, effect, mask, opacity, subject.background);
      else out.drawImage(effect, 0, 0);
    }
    out.save();
    if (!subjectOnly) out.globalAlpha = opacity;
    try {
      const pos = Math.round(w * byId("split").valueAsNumber / 100);
      if (view === "split" && pair === "tapes") {
        const left = paletteFor(variant, comparisonTapes.leftTape), right = paletteFor(variant, comparisonTapes.rightTape);
        // Source RGB also uses chroma to decide which cells merge. Restart the
        // two histories together when the rules change, then advance both even
        // when the divider hides one of the tapes.
        const geometry = [variant, left.palette === "source", right.palette === "source"].join("/");
        if (geometry !== pairGeometry) resetLayers();
        pairGeometry = geometry;
        drawPart(() => filtered(variant, left, layers[0]), 0, pos);
        drawPart(() => filtered(variant, right, layers[1]), pos, w);
      } else {
        if (pairGeometry !== null) { resetLayers(); pairGeometry = null; }
        if (view !== "split") filtered(variant, paletteFor(variant));
        else {
          if (pos > 0 && pair === "variants") drawPart(() => filtered("classic", paletteFor("classic")), 0, pos);
          const right = pair === "variants" ? "merged" : variant;
          if (pos < w) drawPart(() => filtered(right, paletteFor(right)), pos, w);
        }
      }
    } finally { out.restore(); }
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
  function syncDivider() {
    const split = byId("split");
    const percent = split.value + "%";
    byId("previewSplit").value = split.value;
    byId("picture").style.setProperty("--split", percent);
    byId("splitValue").value = percent;
    byId("leftName").hidden = split.valueAsNumber === 0;
    byId("rightName").hidden = split.valueAsNumber === 100;
    setTrack(split);
  }
  function syncUI() {
    const variant = selected("variant");
    const view = selected("view");
    const compare = view === "split";
    const pair = byId("pair").value;
    const both = compare && pair === "variants";
    const tapePair = compare && pair === "tapes";
    tapeEditor.update({palette: prefs.palette, colors: prefs.colors, variant, both, tapes});
    syncTapeSelectors(tapePair);
    byId("numberHint").textContent = t("numbers.hint." + prefs.numberMode);
    const shelfTape = namedTapes.get(prefs.palette);
    byId("gradeHint").textContent = shelfTape
      ? t("grade.tapeHint", {name: shelfTape.name}) : t("grade.hint");
    byId("keySetting").hidden = !both && variant !== "classic";
    byId("shadowCleanupSetting").hidden = view === "source";
    byId("shadowCleanupValue").value = prefs.shadowCleanup + "%";
    byId("shadowCleanup").setAttribute("aria-valuetext", prefs.shadowCleanup + "%");
    byId("comparison").hidden = !compare;
    byId("splitLine").hidden = !compare || !active || subject.selecting;
    byId("splitTags").hidden = !compare || !active || subject.selecting;
    byId("previewSplit").hidden = !compare || !active || subject.selecting;
    byId("leftName").textContent = tapePair ? tapeName(comparisonTapes.leftTape) : t(pair === "variants" ? "fixedCells" : "rawSource");
    byId("rightName").textContent = tapePair ? tapeName(comparisonTapes.rightTape) : t(pair === "variants" || variant === "merged" ? "mergedCells" : "fixedCells");
    byId("pitchValue").value = byId("pitch").value + " px";
    byId("opacityValue").value = byId("opacity").value + "%";
    syncDivider();
    const subjectPending = subject.scope === "subject" && (!subject.timeline || !!subject.task);
    byId("saveFrame").disabled = !active || savingFrame || !!exportJob || subject.selecting || (view !== "source" && subjectPending);
    byId("saveFilm").disabled = !active?.video || savingFrame || !!exportJob || !!pendingImport || subject.selecting || subjectPending;
    byId("saveFilm").title = t(active?.video ? "exportTip" : "export.sourceNeeded");
    const formats = availableFormats();
    byId("availableFormats").textContent = formats.length
      ? t("formats.outputList", {formats: formats.join(", ").toUpperCase()}) : t("formats.stillsOnly");
    for (const id of ["pitch", "opacity", "shadowCleanup", "seek"]) setTrack(byId(id));
    syncSubjectControls();
    invalidate();
  }
  function timeline() {
    const v = active?.video ? active.element : null;
    const valid = Boolean(v && Number.isFinite(v.duration) && v.duration > 0);
    const playing = Boolean(v && !v.paused && !v.ended);
    tapeEditor.setPlaying(playing && !document.hidden);
    byId("play").disabled = !valid || subject.selecting;
    byId("play").classList.toggle("playing", playing);
    byId("play").setAttribute("aria-label", t(playing ? "pauseVideo" : "playVideo"));
    byId("play").title = t(playing ? "pauseVideo" : "playVideo");
    const seek = byId("seek");
    seek.disabled = !valid || subject.selecting;
    seek.max = valid ? String(v.duration) : "1";
    seek.value = valid ? String(v.currentTime) : "0";
    const position = clipRange.timecode(valid ? v.currentTime : 0);
    byId("clock").textContent = position;
    seek.setAttribute("aria-valuetext", position);
    byId("length").textContent = clock(valid ? v.duration : 0);
    setTrack(seek);
    if (valid) byId("clipRange").style.setProperty("--head-pos", (v.currentTime / v.duration * 100) + "%");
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
    const tick = (_now, frame) => {
      playingCallback = null;
      if (active?.element !== video || video.paused || document.hidden) return;
      if (!clipRange.wrapAtEnd(frame?.mediaTime)) {
        presentedTime = frame?.mediaTime ?? null;
        frameVersion++;
        invalidate();
      }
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
    subject.timeline = null;
    subject.rect = null;
    subject.visible = false;
    presentedTime = null;
    clearSubjectSelection();
    subject.scope = "frame";
    release(active);
    active = item;
    clipRange.setVideo(item.video ? item.element : null);
    if (entryPitch && item.demo !== "shark") { byId("pitch").value = "24"; entryPitch = false; }
    sourceNumber++;
    frameVersion++;
    resetLayers();
    const [w,h] = dimensions(item.element);
    const scale = Math.min(1, maxSide / Math.max(w,h));
    preview.width = Math.max(1, Math.round(w * scale));
    preview.height = Math.max(1, Math.round(h * scale));
    for (const layer of layers) {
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
      v.addEventListener("ended", () => { clipRange.onEnded(); timeline(); }, opts);
      v.addEventListener("timeupdate", () => clipRange.wrapAtEnd(), opts);
      v.addEventListener("seeked", () => {
        presentedTime = null;
        resetLayers(); frameVersion++; invalidate(); timeline(); schedulePlaybackFrames(v);
      }, opts);
      v.addEventListener("durationchange", () => { clipRange.refreshDuration(); timeline(); }, opts);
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
      if (typeof info.token === "string" && info.token.length) {
        token = info.token;
        localFormats = info.apiVersion >= 2 ? videoFormats.filter(f => info.videoFormats?.includes(f)) : ["mp4"];
        localSizes = info.apiVersion >= 2 ? videoSizes.filter(size => info.videoSizes?.includes(size)) : ["source"];
        localTrim = info.videoTrim === true;
        localGrade = info.videoGrade === true;
        localNumberMode = info.videoNumberMode === true;
        localShadowCleanup = info.videoShadowCleanup === true;
        localSubject = info.videoSubject === true;
        if (dialog.open && !exportJob) configureExport();
      }
    } catch { /* Native imports work without a local server. */ }
    finally {syncUI();}
  })();
  apiReady.then(() => {
    if (token) return;
    const notice = byId("mediaPrivacy");
    notice.dataset.i18n = "guide.browserPrivacy";
    notice.textContent = t(notice.dataset.i18n);
  });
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
    if (!file.size) throw studioError("import.empty");
    const types = candidates(file);
    try {
      return await fromBlob(file,types,signal);
    } catch (error) {
      signal.throwIfAborted();
      await apiReady;
      signal.throwIfAborted();
      if (!token) {
        if (error.studioMessage === "mediaTimeout") throw studioError("import.timeout");
        if (types.length !== 1) throw studioError("import.unknown");
        throw studioError(types[0] ? "import.videoDecode" : "import.imageDecode");
      }
    }
    showImportMessage({state:"loading", label:"converting", name:file.name});
    const q = new URLSearchParams({name:file.name});
    const r = await fetch("convert?" + q,{method:"POST",body:file,headers:{"X-Studio-Token":token, "Accept-Language":StudioI18n.language},signal,redirect:"error"});
    if (!r.ok) throw studioError(await errorMessage(r,"conversionFailed"));
    const blob = await r.blob();
    const converted = await fromBlob(blob,[blob.type.startsWith("video/")],signal);
    if (converted.video) {
      const originalSize = ["Width", "Height"].map(axis => Number(r.headers.get("X-Studio-Source-" + axis)));
      if (originalSize.every(n => Number.isSafeInteger(n) && n > 0)) converted.originalSize = originalSize;
    }
    return converted;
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
    if (dialog.open) dialog.close();
    const task = new AbortController();
    pendingImport = task;
    syncUI();
    setStatus();
    showImportMessage(file ? {state:"loading", label:"loadingFile", name:file.name} : null);
    try {
      const item = file ? {...await fromFile(file,task.signal),name:file.name,file} : await fromDemo(task.signal,sample);
      if (task !== pendingImport || task.signal.aborted) { release(item); return; }
      adopt(item);
      if (file) showImportMessage({state:"ready", label:item.video ? "import.video" : "import.photo", name:file.name});
      else if (item.message) setStatus(item.message);
    } catch (error) {
      if (task !== pendingImport || task.signal.aborted) return;
      if (file) showImportMessage({state:"error", label:"import.failed", name:file.name, detail:error.studioMessage || "unreadable"});
      else setStatus(error.studioMessage || "fileOpenFailed",true);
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
  function exportName(item, ext, variant, shape, resolution = "", range = null) {
    const stem = item.demo === "shark" ? "Rekin-ASCII" : item.demo ? "Clifford" : item.name.replace(/\.[^./]+$/,"");
    const suffix = variant !== "source" && shape !== "square" ? "-" + shape : "";
    const cut = range ? "-in" + range.startTime.toFixed(2) + "-out" + range.endTime.toFixed(2) : "";
    return stem + "-" + variant + suffix + cut + (resolution ? "-" + resolution : "") + "." + ext;
  }
  function showExportActivity(host, variant) {
    const tape = prefs.palette === "auto" ? paletteFor(variant).palette : prefs.palette;
    host.prepend(byId("exportIndicator"));
    host.hidden = false;
    exportOrb?.start(tapeEditor.swatchColors(tape));
  }
  function hideExportActivity(host) {
    host.hidden = true;
    exportOrb?.stop();
  }
  byId("saveFrame").addEventListener("click", async () => {
    if (!active || active.element.seeking || byId("saveFrame").disabled) return;
    savingFrame = true;
    const activity = byId("frameActivity");
    try {
      showExportActivity(activity, selected("variant"));
      byId("saveFrame").disabled = byId("saveFilm").disabled = true;
      draw();
      const name = exportName(active,"png",selected("view") === "filter" ? selected("variant") : selected("view"),prefs.shape);
      const blob = await new Promise(resolve => preview.toBlob(resolve, "image/png"));
      if (blob) download(blob, name);
      else setStatus("pngFailed", true);
    } catch { setStatus("frameSaveFailed",true); }
    finally {
      savingFrame = false;
      hideExportActivity(activity);
      syncUI();
    }
  });
  function nativeSupportsCleanup() {
    return localShadowCleanup || (selected("variant") === "merged" && prefs.shadowCleanup === 50);
  }
  function nativeSupportsSettings() {
    return (localTrim || !clipRange.selection()) && (localGrade || !gradePanel.current)
      && (localNumberMode || prefs.numberMode === "hybrid") && nativeSupportsCleanup()
      && (subject.scope === "frame" || localSubject);
  }
  function availableFormats() {
    const native = nativeSupportsSettings() ? localFormats : [];
    return videoFormats.filter(format => native.includes(format) || browserFormats.includes(format));
  }

  function outputDimensions(item, size, format) {
    const [w, h] = item.originalSize && useLocalEncoder(format, size) ? item.originalSize : dimensions(item.element);
    const cap = size === "source" || size === "half" ? 1920 : Number(size);
    const scale = Math.min(1, cap / Math.max(w,h)) * (size === "half" ? .5 : 1);
    const even = n => Math.max(2, Math.min(2 * Math.floor(n / 2), 2 * Math.round(n * scale / 2)));
    return [even(w), even(h)];
  }

  function useLocalEncoder(format, size) {
    return localFormats.includes(format) && localSizes.includes(size) && nativeSupportsSettings();
  }

  function configureExport() {
    if (!active?.video) return;
    const formats = availableFormats();
    const fileFormat = byId("exportFormat");
    const resolution = byId("exportSize");
    fileFormat.replaceChildren(...formats.map(fmt => new Option(fmt.toUpperCase(), fmt)));
    fileFormat.value = formats.includes(chosenFormat) ? chosenFormat : formats[0] || "";
    const fmt = fileFormat.value;
    const sizes = browserFormats.includes(fmt) ? videoSizes : localSizes;
    const choices = [];
    const seen = new Set();
    for (const size of sizes) {
      const [width, height] = outputDimensions(active, size, fmt);
      const pixels = width + " × " + height;
      if (seen.has(pixels)) continue;
      seen.add(pixels);
      const tag = size === "source" ? t("export.max") : size === "half" ? t("export.half") : "";
      choices.push({size, width, text: pixels + (tag ? " · " + tag : "")});
    }
    choices.sort((a,b) => b.width - a.width);
    resolution.replaceChildren(...choices.map(option => new Option(option.text, option.size)));
    resolution.value = choices.some(o => o.size === chosenSize) ? chosenSize : choices[0]?.size || "";
    const local = useLocalEncoder(fmt, resolution.value);
    const knownDuration = Number.isFinite(active.element.duration) && active.element.duration > 0;
    const canExport = Boolean(fmt) && choices.length > 0 && dimensions(active.element).every(n => n >= 2)
      && (local || knownDuration);
    fileFormat.disabled = !fmt || !!exportJob;
    resolution.disabled = byId("startExport").disabled = !canExport || !!exportJob;
    byId("exportSource").textContent = byId("fileName").textContent + " · " + clock(active.element.duration);
    byId("exportRange").textContent = clipRange.exportLabel();
    const tapeComparison = selected("view") === "split" && byId("pair").value === "tapes";
    byId("exportTapeNote").hidden = !tapeComparison;
    byId("exportTapeNote").textContent = tapeComparison ? t("export.activeTape", {tape:tapeName(prefs.palette)}) : "";
    byId("exportSummary").hidden = !canExport;
    byId("exportSummary").textContent = t("export.summary", {
      filter: t(selected("variant") === "classic" ? "fixedCells" : "mergedCells"),
      shape: t("shape." + prefs.shape), opacity: byId("opacity").value
    }) + " · " + t("numbers.label") + " (" + t("numbers." + prefs.numberMode) + ")"
      + (gradePanel.current ? " · " + t("grade.summary") : "")
      + (prefs.shadowCleanup !== 50 ? " · " + t("controls.shadowCleanup") + " " + prefs.shadowCleanup + "%" : "")
      + (subject.scope === "subject" ? " · " + t("subject.only") : "");
    const range = clipRange.selection();
    let method = local ? "export.local" : "export.browser";
    if (!fmt) {
      method = "export.unavailable";
      if (localFormats.length && range && !localTrim) method = "export.updateForTrim";
      if (localFormats.length && gradePanel.current && !localGrade) method = "export.updateForGrade";
      if (localFormats.length && prefs.numberMode !== "hybrid" && !localNumberMode) method = "numbers.updateHelper";
      if (localFormats.length && !nativeSupportsCleanup()) method = "controls.updateForCleanup";
      if (localFormats.length && subject.scope === "subject" && !localSubject) method = "export.updateForSubject";
    } else if (!knownDuration && !local) method = "export.unknownDuration";
    else if (!canExport) method = "export.tooSmall";
    else if (!local && range && Math.round((range.endTime - range.startTime) * 1000) < 100) method = "export.browserShort";
    byId("exportMethod").textContent = t(method, {codecs: fmt === "webm" ? "VP9 / Opus" : "H.264 / AAC"});
    byId("exportSetup").hidden = !["export.unavailable", "export.updateForTrim", "export.updateForGrade", "numbers.updateHelper",
      "controls.updateForCleanup", "export.updateForSubject", "export.unknownDuration", "export.browserShort"].includes(method);
  }

  function showExportError(message) {
    byId("exportError").textContent = t(message);
    byId("exportError").hidden = !message;
  }
  byId("saveFilm").addEventListener("click", () => {
    if (!active?.video || byId("saveFilm").disabled) return;
    configureExport();
    showExportError("");
    byId("exportActivity").hidden = true;
    dialog.showModal();
  });
  byId("exportFormat").addEventListener("change", event => {
    chosenFormat = event.target.value;
    showExportError("");
    configureExport();
  });
  byId("exportSize").addEventListener("change", event => {
    chosenSize = event.target.value;
    showExportError("");
    configureExport();
  });
  function cancelExport() {
    exportJob?.abort();
    dialog.close();
    if (!exportJob) byId("saveFilm").focus({preventScroll:true});
  }
  byId("cancelExport").addEventListener("click", cancelExport);
  dialog.addEventListener("cancel", event => { event.preventDefault(); cancelExport(); });

  function subjectTrackBlob(track) {
    const header = new DataView(new ArrayBuffer(12));
    [track.width, track.height, track.count].forEach((value, i) => header.setUint32(i * 4, value, true));
    const stride = 8 + Math.ceil(track.width * track.height / 2);
    const parts = [header];
    for (const {time, mask} of track.samples()) {
      const bytes = new Uint8Array(stride);
      new DataView(bytes.buffer).setFloat64(0, time, true);
      if (mask) for (let i = 0; i < mask.alpha.length; i++) {
        bytes[8 + (i >> 1)] |= Math.round(mask.alpha[i] / 17) << (i % 2 * 4);
      }
      parts.push(bytes);
    }
    return new Blob(parts);
  }
  async function renderLocally(item, settings, signal) {
    const {variant, shape, palette, pitch, opacity, format, size, colors, lumaKey} = settings;
    const params = new URLSearchParams({
      name: item.file?.name || (item.demo === "shark" ? "Rekin-ASCII.mp4" : "Clifford.mp4"),
      variant, shape, palette, pitch, opacity, format, size
    });
    if (colors) params.set("colors", colors.map(color => color.slice(1)).join(","));
    if (settings.grade) params.set("grade", JSON.stringify(settings.grade));
    if (settings.numberMode !== "hybrid") params.set("numberMode", settings.numberMode);
    if (settings.shadowCleanup !== 50) params.set("shadowCleanup", String(settings.shadowCleanup));
    if (settings.startTime !== undefined) {
      params.set("start", String(settings.startTime));
      // A converted preview can end a fraction of a frame later than its source.
      if (settings.endTime < item.element.duration) params.set("end", String(settings.endTime));
    }
    if (item.demo) params.set("demo",item.demo === "shark" ? "shark" : "1");
    if (lumaKey !== null) params.set("lumaKey", String(lumaKey));
    const headers = {"X-Studio-Token": token, "Accept-Language": StudioI18n.language};
    let body = item.file || null;
    if (settings.subjectTrack) {
      const track = subjectTrackBlob(settings.subjectTrack);
      params.set("subjectBackground", settings.subjectBackground);
      headers["X-Studio-Subject-Length"] = String(track.size);
      body = item.file ? new Blob([track, item.file]) : track;
    }
    const r = await fetch("render?" + params, {
      method:"POST", headers, body, signal, redirect:"error"
    });
    if (!r.ok) throw studioError(await errorMessage(r,"export.failed"));
    const blob = await r.blob();
    if (!blob.size || !blob.type.startsWith("video/")) throw studioError("videoMissing");
    return blob;
  }

  byId("exportForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!active?.video || exportJob || savingFrame || byId("startExport").disabled) return;
    const item = active;
    const variant = selected("variant");
    const format = byId("exportFormat").value;
    const size = byId("exportSize").value;
    const [width, height] = outputDimensions(item, size, format);
    const range = clipRange.selection();
    const settings = {variant, shape: prefs.shape, numberMode: prefs.numberMode, ...paletteFor(variant), pitch: byId("pitch").valueAsNumber,
      shadowCleanup: prefs.shadowCleanup,
      opacity: byId("opacity").valueAsNumber / 100, lumaKey: byId("lumaKey").checked ? .08 : null,
      subjectTrack: subject.scope === "subject" ? subject.timeline : null, subjectBackground: subject.background,
      format, size, width, height, ...range};
    const task = new AbortController();
    exportJob = task;
    const local = useLocalEncoder(format, size);
    const resumePreview = !item.element.paused && !item.element.ended;
    if (resumePreview) item.element.pause();
    const progress = byId("exportProgress");
    if (local) progress.removeAttribute("value");
    else progress.value = 0;
    const activity = byId("exportActivity");
    const percent = byId("exportPercent");
    percent.hidden = local;
    percent.textContent = local ? "" : "0%";
    showExportError("");
    setStatus("");
    configureExport();
    syncUI();
    try {
      showExportActivity(activity, variant);
      const blob = local ? await renderLocally(item, settings, task.signal)
        : await window.BrowserVideoExport.render({...settings, sourceUrl: item.element.currentSrc || item.element.src,
          signal: task.signal, onProgress(fraction) {
            if (task.signal.aborted) return;
            progress.value = fraction;
            percent.textContent = Math.round(fraction * 100) + "%";
          }});
      task.signal.throwIfAborted();
      download(blob, exportName(item, format, variant, settings.shape, size === "source" ? "" : width + "x" + height, range));
      dialog.close();
      setStatus("export.ready");
    } catch (error) {
      if (!task.signal.aborted) showExportError(error.studioMessage || "export.failed");
    } finally {
      if (exportJob === task) {
        exportJob = null;
        hideExportActivity(activity);
        if (dialog.open) configureExport();
        syncUI();
        if (!pendingImport && active === item) {
          if (resumePreview && !document.hidden) clipRange.play();
          if (!dialog.open && (document.activeElement === document.body || dialog.contains(document.activeElement))) {
            byId("saveFilm").focus({preventScroll:true});
          }
        }
      }
    }
  });

  byId("themeToggle").addEventListener("click",()=>{
    const cassette = byId("themeToggle").querySelector(".cassette");
    if (cassette.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cassette.getAnimations().forEach(animation => animation.cancel());
      cassette.animate([{transform:"rotateY(0)"}, {transform:"rotateY(90deg)"}, {transform:"rotateY(0)"}],
        {duration: 520, easing: "ease-in-out"});
    }
    prefs.theme=prefs.theme==="tape"?"paper":"tape";
    persist();
    applyTheme();
  });
  byId("openFile").addEventListener("click",() => byId("fileInput").click());
  byId("fileInput").addEventListener("change",e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) importSource(file);
  });
  byId("loadDemo").addEventListener("click",() => importSource());
  byId("play").addEventListener("click",() => {
    if (!active?.video) return;
    const v = active.element;
    if (!v.paused) {v.pause(); return;}
    clipRange.play();
  });
  byId("seek").addEventListener("input",e => {
    if (!active?.video) return;
    const t = e.target.valueAsNumber;
    clipRange.seek(t);
    timeline();
  });
  for (const side of Object.keys(defaultPair)) {
    byId(side).addEventListener("change", event => {
      comparisonTapes[side] = event.target.value;
      try { localStorage.setItem(comparePrefix + side, event.target.value); } catch { /* Optional preference. */ }
      syncUI();
    });
  }
  for (const id of ["split", "previewSplit"]) {
    byId(id).addEventListener("input", event => {
      byId("split").value = event.target.value;
      syncDivider();
      invalidate();
    });
  }
  for (const input of document.querySelectorAll('input[name="variant"],input[name="shape"],input[name="numberMode"],input[name="view"],#pair,#lumaKey,#pitch,#opacity,#shadowCleanup')) {
    input.addEventListener("input",() => {
      if (["shape", "numberMode"].includes(input.name) && input.checked) {
        prefs[input.name] = input.value;
        persist();
      }
      if (input.id === "shadowCleanup") {
        prefs.shadowCleanup = input.valueAsNumber;
        persist();
      }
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

  if (initialShark || initialParams.get("compare") === "tapes") {
    document.querySelector('input[name="view"][value="split"]').checked = true;
    byId("pair").value = initialParams.get("compare") === "tapes" ? "tapes" : "source";
  }
  if (initialShark) byId("pitch").value = "14";
  document.addEventListener("studio:language", () => {
    applyTheme();
    gradePanel.sync();
    showSourceInfo();
    setStage(stageMessage);
    byId("status").textContent = t(statusMessage);
    showImportMessage(importMessage);
    if (dialog.open && !exportJob) configureExport();
    syncUI();
    timeline();
  });
  showSourceInfo();
  setStage(stageMessage);
  syncUI();
  importSource(null,initialShark ? "shark" : "clifford");
})();
