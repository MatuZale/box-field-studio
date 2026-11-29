"use strict";

window.createClipRange = function createClipRange({onChange, onPlaybackError}) {
  const byId = id => document.getElementById(id);
  const panel = byId("clipRange");
  const inMarker = byId("inMarker");
  const outMarker = byId("outMarker");
  let video = null;
  let duration = 0;
  let start = 0;
  let end = 0;
  let looping = false;

  function timecode(seconds) {
    const ticks = Math.round(seconds * 100);
    return String(Math.floor(ticks / 6000)).padStart(2, "0") + ":" +
      String(Math.floor(ticks / 100) % 60).padStart(2, "0") + "." + String(ticks % 100).padStart(2, "0");
  }

  function selection() {
    return duration && (start > 0 || end < duration) ? {startTime: start, endTime: end} : null;
  }

  function paint() {
    panel.hidden = !duration;
    if (!duration) return;
    // Make the exact end reachable even for media ending between two slider ticks.
    const max = Math.ceil(duration * 100) / 100;
    for (const [marker, point] of [[inMarker, start], [outMarker, end]]) {
      marker.max = max;
      marker.value = point === duration ? max : point;
      marker.setAttribute("aria-valuetext", timecode(point));
    }
    panel.style.setProperty("--in-pos", start / duration * 100 + "%");
    panel.style.setProperty("--out-pos", end / duration * 100 + "%");
    byId("inTime").textContent = timecode(start);
    byId("outTime").textContent = timecode(end);
    byId("rangeLength").textContent = timecode(end - start);
    byId("loopRange").setAttribute("aria-pressed", String(looping));
    byId("resetRange").disabled = !selection() && !looping;
  }

  function refreshDuration() {
    const next = Number.isFinite(video?.duration) && video.duration > 0 ? video.duration : 0;
    if (next !== duration) {
      end = end === duration ? next : Math.min(end, next);
      if (start >= end) start = 0;
      duration = next;
    }
    paint();
  }

  function setVideo(element) {
    video = element;
    start = end = duration = 0;
    looping = false;
    refreshDuration();
  }

  function wrapAtEnd(frameTime) {
    if (!looping || !duration || video.paused || video.seeking) return false;
    if (video.currentTime < end && !(frameTime >= end)) return false;
    video.currentTime = start;
    return true;
  }

  function play() {
    if (!video || !duration) return;
    if (looping && (video.ended || video.currentTime < start || video.currentTime >= end)) video.currentTime = start;
    else if (video.ended) video.currentTime = 0;
    const source = video;
    source.play().catch(error => {
      if (source === video && error.name !== "AbortError") onPlaybackError();
    });
  }

  function onEnded() {
    if (looping && video?.ended) play();
  }

  function seek(seconds) {
    if (video) video.currentTime = looping && !video.paused && (seconds < start || seconds >= end) ? start : seconds;
  }

  function setPoint(marker, seconds, inspect) {
    if (!duration || !Number.isFinite(seconds)) return;
    const point = seconds >= duration ? duration : Math.round(seconds * 100) / 100;
    if (marker === inMarker) {
      const lastStart = Math.max(0, (Math.floor(end * 100 + 1e-8) - 1) / 100);
      start = Math.max(0, Math.min(lastStart, point));
    } else {
      const firstEnd = Math.min(duration, (Math.round(start * 100) + 1) / 100);
      end = Math.max(firstEnd, Math.min(duration, point));
    }
    if (inspect) {
      video.pause();
      video.currentTime = marker === inMarker ? start : end;
    } else wrapAtEnd();
    paint();
    onChange();
  }

  for (const [button, marker] of [[byId("setIn"), inMarker], [byId("setOut"), outMarker]]) {
    button.addEventListener("click", () => setPoint(marker, video?.currentTime, false));
    marker.addEventListener("input", () => setPoint(marker, marker.valueAsNumber, true));
  }
  byId("loopRange").addEventListener("click", () => {
    if (!duration) return;
    looping = !looping;
    if (looping) {
      video.currentTime = start;
      play();
    }
    paint();
  });
  byId("resetRange").addEventListener("click", () => {
    start = 0;
    end = duration;
    looping = false;
    paint();
    onChange();
  });

  function exportLabel() {
    if (!duration) return StudioI18n.t("export.fullUnknown");
    const key = selection() ? "export.selectedRange" : "export.fullRange";
    return StudioI18n.t(key, {start: timecode(start), end: timecode(end), duration: timecode(end - start)});
  }
  return {setVideo, refreshDuration, selection, exportLabel, timecode, wrapAtEnd, onEnded, play, seek};
};
