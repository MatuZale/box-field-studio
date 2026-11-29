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
  function gradeState(settings, enabled = true) {
    const values = BoxGrade.normalize(settings);
    return {settings: values, enabled, current: enabled && !BoxGrade.isNeutral(values) ? values : null};
  }
  let shared = gradeState();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved) shared = gradeState(saved.settings, saved.enabled !== false);
  } catch { /* Grading also works without browser storage. */ }
  let displayed = shared;

  function drawCurve() {
    if (!panel.open) return;
    const ctx = canvas.getContext("2d");
    const {width, height} = canvas;
    const css = getComputedStyle(canvas);
    const adjust = BoxGrade.transform(displayed.current || BoxGrade.DEFAULTS);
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
    const {settings, enabled, current} = displayed;
    const neutral = BoxGrade.isNeutral(settings);
    enable.checked = enabled;
    reset.disabled = neutral && enabled;
    byId("gradeIndicator").hidden = !current;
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

  function snapshot() {
    return {settings: {...displayed.settings}, enabled: displayed.enabled};
  }
  function persist() {
    if (displayed !== shared) return;
    try { localStorage.setItem(storageKey, JSON.stringify(snapshot())); }
    catch { /* Optional preference. */ }
  }
  function selectTape(saved) {
    displayed = saved ? gradeState(saved.settings, saved.enabled !== false) : shared;
    sync();
  }
  function adoptDraft() {
    shared = displayed;
    persist();
  }
  function edit(settings, enabled) {
    const next = gradeState(settings, enabled);
    const availabilityChanged = Boolean(displayed.current) !== Boolean(next.current);
    if (displayed === shared) shared = next;
    displayed = next;
    sync();
    onChange(availabilityChanged);
  }
  for (const [key, slider] of sliders) {
    slider.addEventListener("input", () => {
      if (displayed.settings[key] !== slider.valueAsNumber) {
        edit({...displayed.settings, [key]: slider.valueAsNumber}, displayed.enabled);
      }
    });
    slider.addEventListener("change", persist);
  }
  enable.addEventListener("change", () => {
    if (displayed.enabled !== enable.checked) edit(displayed.settings, enable.checked);
    persist();
  });
  reset.addEventListener("click", () => {
    edit(BoxGrade.DEFAULTS, true);
    persist();
  });
  panel.addEventListener("toggle", drawCurve);
  function openLinkedPanel() {
    if (location.hash === "#gradePanel") panel.open = true;
  }
  window.addEventListener("hashchange", openLinkedPanel);
  openLinkedPanel();
  sync();
  return {
    get current() { return displayed.current; },
    get sharedCurrent() { return shared.current; },
    snapshot, selectTape, adoptDraft, drawCurve, sync
  };
};
