"use strict";

window.createGradePanel = function createGradePanel({onChange, setTrack}) {
  const byId = id => document.getElementById(id);
  const panel = byId("gradePanel");
  const enable = byId("gradeEnabled");
  const reset = byId("gradeReset");
  const canvas = byId("gradeCurve");
  const storageKey = "matuzale.box-field.grade.1";
  const sliders = new Map(Object.keys(BoxGrade.DEFAULTS).map(key =>
    [key, byId("grade" + key[0].toUpperCase() + key.slice(1))]));
  let settings = BoxGrade.DEFAULTS;
  let enabled = true;
  let effective = null;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved) {
      settings = BoxGrade.normalize(saved.settings);
      enabled = saved.enabled !== false;
    }
  } catch { /* Grading also works without browser storage. */ }

  function drawCurve() {
    if (!panel.open) return;
    const ctx = canvas.getContext("2d");
    const {width, height} = canvas;
    const css = getComputedStyle(canvas);
    const adjust = BoxGrade.transform(effective || BoxGrade.DEFAULTS);
    const ramps = Array.from({length: 256}, (_, i) => adjust(i, i, i));
    const same = ramps.every(([r, g, b]) => r === g && g === b);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = "round";
    (same ? ["neutral"] : ["red", "green", "blue"]).forEach((colour, channel) => {
      ctx.strokeStyle = css.getPropertyValue("--grade-" + colour).trim();
      ctx.lineWidth = 2;
      // Dashes leave coincident channels visible when just one channel changes.
      ctx.setLineDash(channel === 1 ? [7, 3] : channel === 2 ? [2, 4] : []);
      ctx.beginPath();
      ramps.forEach((rgb, i) => {
        const x = 1 + i / 255 * (width - 2);
        const y = height - 1 - rgb[channel] / 255 * (height - 2);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
  }

  function sync() {
    const neutral = BoxGrade.isNeutral(settings);
    effective = enabled && !neutral ? settings : null;
    enable.checked = enabled;
    reset.disabled = neutral && enabled;
    byId("gradeIndicator").hidden = !effective;
    for (const [key, slider] of sliders) {
      const value = settings[key];
      const sign = key !== "saturation" && value > 0 ? "+" : "";
      const text = sign + value.toLocaleString(StudioI18n.language) + (key === "exposure" ? " EV" : "%");
      slider.value = value;
      slider.disabled = !enabled;
      slider.setAttribute("aria-valuetext", text);
      byId(slider.id + "Value").value = text;
      setTrack(slider);
    }
    drawCurve();
  }

  function persist() {
    try { localStorage.setItem(storageKey, JSON.stringify({settings, enabled})); }
    catch { /* Optional preference. */ }
  }
  function changed() {
    const previous = effective;
    sync();
    if (previous !== effective) onChange(Boolean(previous) !== Boolean(effective));
  }
  for (const [key, slider] of sliders) {
    slider.addEventListener("input", () => {
      settings = BoxGrade.normalize({...settings, [key]: slider.valueAsNumber});
      changed();
    });
    slider.addEventListener("change", persist);
  }
  enable.addEventListener("change", () => {
    enabled = enable.checked;
    changed();
    persist();
  });
  reset.addEventListener("click", () => {
    settings = BoxGrade.DEFAULTS;
    enabled = true;
    changed();
    persist();
  });
  panel.addEventListener("toggle", drawCurve);
  function openLinkedPanel() {
    if (location.hash === "#gradePanel") panel.open = true;
  }
  window.addEventListener("hashchange", openLinkedPanel);
  openLinkedPanel();
  sync();
  return {get current() { return effective; }, drawCurve, sync};
};
