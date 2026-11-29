"use strict";

window.createTapeEditor = function createTapeEditor({onChange, stockColors}) {
  const byId = id => document.getElementById(id);
  const t = (key, values) => window.StudioI18n.t(key, values);
  const bank = byId("tape");
  const swatches = byId("swatchBank");
  const picker = byId("colourPicker");
  const hex = byId("colourHex");
  const error = byId("colourError");
  const limit = byId("bankLimit");
  const minStops = 1;
  const maxStops = 12;
  const reference = ["#221B4D", "#638FC0", "#ACE29E", "#E8B49B", "#F3E8ED"];
  const rgb = ["#E36869", "#75B880", "#749BDE"];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let state;
  let selected = 0;
  let renderKey = "";
  let playing = false;
  let animation;

  function ribbon(colors) {
    if (colors.length === 1) return colors[0];
    const step = 100 / colors.length;
    const bands = colors.map((color, i) => color + " " + i * step + "% " + (i + 1) * step + "%");
    return "linear-gradient(90deg, " + bands.join(", ") + ")";
  }

  function editedColors() {
    return state.palette === "matuzale" ? stockColors : state.colors;
  }

  function normalizeHex(value) {
    const raw = value.trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(raw)) return "#" + [...raw].map(c => c + c).join("").toUpperCase();
    return /^[0-9a-f]{6}$/i.test(raw) ? "#" + raw.toUpperCase() : null;
  }

  function clearError() {
    hex.removeAttribute("aria-invalid");
    error.hidden = true;
  }

  function makeStop() {
    const label = document.createElement("label");
    label.className = "colour-stop";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "tape-stop";
    radio.className = "sr";
    label.append(radio);
    swatches.append(label);
  }

  function paintStops() {
    const colors = editedColors();
    selected = Math.min(selected, colors.length - 1);
    while (swatches.childElementCount < colors.length) makeStop();
    while (swatches.childElementCount > colors.length) swatches.lastElementChild.remove();
    colors.forEach((color, i) => {
      const label = swatches.children[i];
      const radio = label.firstElementChild;
      const description = t("bank.stop", {n: i + 1, hex: color});
      label.style.setProperty("--swatch", color);
      label.title = description;
      radio.value = String(i);
      radio.setAttribute("aria-label", description);
      radio.checked = i === selected;
    });
    const color = colors[selected];
    if (picker.value.toUpperCase() !== color) picker.value = color;
    if (hex.value !== color) hex.value = color;
    clearError();
    byId("tapeCount").textContent = colors.length + " / " + maxStops;
    byId("addColour").disabled = colors.length === maxStops;
    byId("removeColour").disabled = colors.length === minStops;
    byId("reverseColors").disabled = colors.length === minStops;
    const atLimit = colors.length === minStops || colors.length === maxStops;
    limit.hidden = !atLimit;
    limit.textContent = atLimit ? t(colors.length === minStops ? "bank.min" : "bank.max") : "";
  }

  function update(next) {
    const key = [window.StudioI18n.language, next.palette, next.variant, next.both, ...next.colors].join("|");
    if (key === renderKey) return;
    renderKey = key;
    state = next;
    const {palette, variant, both} = state;
    const autoColors = both ? [...rgb, ...reference] : variant === "classic" ? rgb : reference;
    const samples = {auto: autoColors, reference, source: rgb, matuzale: stockColors, custom: state.colors};
    for (const radio of bank.querySelectorAll("input[name=palette]")) {
      radio.checked = radio.value === palette;
      radio.parentNode.style.setProperty("--tape-colours", ribbon(samples[radio.value]));
    }
    const notes = {
      auto: both ? "bank.autoBoth" : variant === "classic" ? "bank.autoClassic" : "bank.autoMerged",
      reference: "bank.referenceNote", source: "bank.sourceNote",
      matuzale: "bank.brandHint", custom: "bank.customHint"
    };
    byId("bankNote").textContent = t(notes[palette]);
    const editable = palette === "custom" || palette === "matuzale";
    byId("tapeControls").hidden = !editable;
    if (editable) paintStops();
  }

  function focusStop() {
    swatches.children[selected]?.firstElementChild.focus();
  }

  function commitColour(color) {
    const colors = [...editedColors()];
    if (color !== colors[selected]) {
      colors[selected] = color;
      onChange("custom", colors);
    }
    if (hex.value !== color) hex.value = color;
    clearError();
  }

  function commitHex() {
    const color = normalizeHex(hex.value);
    if (color) {
      commitColour(color);
      return;
    }
    hex.setAttribute("aria-invalid", "true");
    error.textContent = t("bank.hexError");
    error.hidden = false;
  }

  bank.addEventListener("change", event => {
    if (event.target.name === "palette") onChange(event.target.value);
  });
  swatches.addEventListener("change", event => {
    if (event.target.name !== "tape-stop") return;
    selected = Number(event.target.value);
    paintStops();
  });
  for (const event of ["input", "change"]) {
    picker.addEventListener(event, () => commitColour(picker.value.toUpperCase()));
  }
  hex.addEventListener("input", clearError);
  hex.addEventListener("change", commitHex);
  hex.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitHex();
    } else if (event.key === "Escape") {
      hex.value = editedColors()[selected];
      clearError();
    }
  });

  byId("addColour").addEventListener("click", () => {
    const colors = [...editedColors()];
    if (colors.length >= maxStops) return;
    const left = colors[selected];
    const right = colors[selected + 1] || left;
    const mid = [1, 3, 5].map(offset => {
      const start = parseInt(left.slice(offset, offset + 2), 16);
      const end = parseInt(right.slice(offset, offset + 2), 16);
      return Math.round((start + end) / 2).toString(16).padStart(2, "0");
    });
    colors.splice(++selected, 0, "#" + mid.join("").toUpperCase());
    onChange("custom", colors);
    focusStop();
  });
  byId("removeColour").addEventListener("click", () => {
    const colors = [...editedColors()];
    if (colors.length <= minStops) return;
    colors.splice(selected, 1);
    selected = Math.min(selected, colors.length - 1);
    onChange("custom", colors);
    focusStop();
  });
  byId("reverseColors").addEventListener("click", () => {
    const colors = [...editedColors()].reverse();
    selected = colors.length - selected - 1;
    onChange("custom", colors);
    // A symmetrical palette can keep its colours while the selected position changes.
    paintStops();
  });

  function animate() {
    animation?.cancel();
    if (reduced.matches) return;
    const shell = bank.querySelector("input:checked + .tape-case");
    animation = shell?.animate?.([
      {transform: "translateY(-2px) rotate(-1deg)"},
      {transform: "translateY(1px)", offset: 0.65},
      {transform: "none"}
    ], {duration: 170, easing: "ease-out"});
  }

  function setPlaying(next) {
    if (playing === Boolean(next)) return;
    playing = Boolean(next);
    bank.classList.toggle("is-playing", playing);
  }

  return {update, animate, setPlaying};
};
