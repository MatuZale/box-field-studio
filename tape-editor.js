"use strict";

window.createTapeEditor = function createTapeEditor({onChange, stockColors, onSave, onRename, onDelete}) {
  const byId = id => document.getElementById(id);
  const t = (key, values) => window.StudioI18n.t(key, values);
  const bank = byId("tape");
  const swatches = byId("swatchBank");
  const picker = byId("colourPicker");
  const hex = byId("colourHex");
  const error = byId("colourError");
  const limit = byId("bankLimit");
  const form = byId("libraryForm");
  const nameField = byId("tapeName");
  const save = byId("saveTape");
  const rename = byId("renameTape");
  const remove = byId("deleteTape");
  const prompt = byId("deletePrompt");
  const libraryFeedback = byId("libraryError");
  const namedCards = new Map();
  const builtin = [...bank.querySelectorAll("input[name=palette]")];
  const customCard = builtin.find(radio => radio.value === "custom").parentElement;
  const stockCard = builtin.find(radio => radio.value === "matuzale").parentElement;
  let entries = new Map();
  let lastTapes;
  let libraryError = "";
  let busy = false;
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

  function printInks(card, colors) {
    card.style.setProperty("--tape-colours", ribbon(colors));
    for (let plate = 0; plate < 4; plate++) {
      const sample = Math.round((colors.length - 1) * plate / 3);
      card.style.setProperty("--plate-" + plate, colors[sample]);
    }
  }

  function swatchColors(id) {
    if (id === "auto") return state.both ? [...rgb, ...reference] : state.variant === "classic" ? rgb : reference;
    if (id === "reference") return reference;
    if (id === "source") return rgb;
    if (id === "matuzale") return stockColors;
    return entries.get(id)?.colors || state.colors;
  }

  function printSavedCover(card, id) {
    // The permanent ID selects a design and its framing. Renaming the tape preserves both.
    const motifs = ["folds", "island", "eclipse", "loop"];
    let seed = 2166136261;
    for (const letter of id) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619) >>> 0;
    const image = card.querySelector(".tape-art use");
    image.setAttribute("href", "#cover-" + motifs[seed % motifs.length]);
    const direction = (seed & 256) ? 1 : -1;
    const tilt = ((seed >>> 10) % 11) - 5;
    const zoom = 1.06 + ((seed >>> 15) % 11) / 100;
    const offset = ((seed >>> 20) % 19) - 9;
    image.setAttribute("transform",
      `translate(${120 + offset} 56) rotate(${tilt}) scale(${zoom * direction} ${zoom}) translate(-120 -56)`);
  }

  function editedColors() {
    if (state.palette === "matuzale") return stockColors;
    return entries.get(state.palette)?.colors || state.colors;
  }

  function changeEditedColors(colors) {
    const original = entries.get(state.palette);
    const draftName = nameField.value;
    const keepName = state.palette === "matuzale" || (original && draftName.trim() !== original.name);
    onChange("custom", colors);
    if (keepName && state.palette === "custom") nameField.value = draftName;
  }

  function syncShelf(tapes) {
    const focused = document.activeElement;
    const restoreFocus = focused?.name === "palette" && namedCards.has(focused.value);
    let previous = stockCard;
    entries = new Map(tapes.map(tape => [tape.id, tape]));
    for (const [id, card] of namedCards) {
      if (!entries.has(id)) {
        card.remove();
        namedCards.delete(id);
      }
    }
    for (const tape of tapes) {
      let card = namedCards.get(tape.id);
      if (!card) {
        card = customCard.cloneNode(true);
        card.dataset.bank = "saved";
        card.querySelector(".tape-title").removeAttribute("data-i18n");
        card.querySelector("input").value = tape.id;
        printSavedCover(card, tape.id);
        namedCards.set(tape.id, card);
      }
      const title = card.querySelector(".tape-title");
      if (title.textContent !== tape.name) title.textContent = tape.name;
      printInks(card, tape.colors);
      if (previous.nextElementSibling !== card) previous.after(card);
      previous = card;
    }
    if (restoreFocus && document.activeElement !== focused) {
      const target = namedCards.get(focused.value) || namedCards.get(state.palette) || customCard;
      target.querySelector("input").focus({preventScroll: true});
    }
  }

  function showFormError(key) {
    libraryError = key || "";
    libraryFeedback.textContent = key ? t(key) : "";
    libraryFeedback.hidden = !key;
    if (["bank.nameEmpty", "bank.nameLong", "bank.nameTaken"].includes(key)) {
      nameField.setAttribute("aria-invalid", "true");
    } else {
      nameField.removeAttribute("aria-invalid");
    }
  }

  function closePrompt() {
    prompt.hidden = true;
    remove.setAttribute("aria-expanded", "false");
  }

  function paintForm(previousId, previousName) {
    const tape = entries.get(state.palette);
    if (state.palette !== previousId) {
      closePrompt();
      showFormError("");
      nameField.value = tape?.name || "";
    } else if (tape && tape.name !== previousName && nameField.value === previousName) {
      nameField.value = tape.name;
    }
    if (libraryError) showFormError(libraryError);
    save.textContent = t(tape ? "bank.copy" : "bank.save");
    rename.hidden = !tape;
    remove.hidden = !tape;
    if (tape) byId("deleteQuestion").textContent = t("bank.deleteQuestion", {name: tape.name});
  }

  function copyName(name) {
    const names = new Set([...entries.values()].map(tape => tape.name.normalize("NFC").toLowerCase()));
    const suffix = t("bank.copySuffix");
    for (let n = 1; ; n++) {
      const end = n === 1 ? " (" + suffix + ")" : " (" + suffix + " " + n + ")";
      // Keep whole Unicode characters while respecting the input's UTF-16 limit.
      let stem = "";
      for (const character of name) {
        if (stem.length + character.length + end.length > nameField.maxLength) break;
        stem += character;
      }
      const candidate = stem.trimEnd() + end;
      if (!names.has(candidate.normalize("NFC").toLowerCase())) return candidate;
    }
  }

  async function submit(action) {
    if (busy) return;
    const palette = state.palette;
    const tape = entries.get(palette);
    let name = nameField.value.trim().normalize("NFC");
    if (action !== "delete" && (!name || name.length > nameField.maxLength)) {
      showFormError(name ? "bank.nameLong" : "bank.nameEmpty");
      nameField.focus();
      return;
    }
    if (action === "save" && tape && name === tape.name) name = copyName(name);
    if (action !== "save" && !tape) return;
    showFormError("");
    byId("libraryStatus").textContent = "";
    busy = true;
    form.setAttribute("aria-busy", "true");
    let result;
    try {
      if (action === "save") result = await onSave(name, [...editedColors()]);
      else if (action === "rename") result = await onRename(tape.id, name);
      else result = await onDelete(tape.id);
    } catch {
      result = "bank.saveFailed";
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
    }
    if (result) {
      showFormError(result);
      if (nameField.hasAttribute("aria-invalid")) nameField.focus();
    } else {
      closePrompt();
      const selectedTape = entries.get(state.palette);
      const notice = {save: "bank.saved", rename: "bank.renamed", delete: "bank.deleted"};
      byId("libraryStatus").textContent = t(notice[action], {name: action === "delete" ? tape.name : selectedTape?.name || name});
      if (action === "rename") nameField.value = selectedTape?.name || "";
      else bank.querySelector("input:checked")?.focus();
    }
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
    const shelfChanged = next.tapes !== lastTapes;
    if (key === renderKey && !shelfChanged) return;
    const previousId = state?.palette;
    const previousName = entries.get(previousId)?.name;
    renderKey = key;
    state = next;
    if (shelfChanged) {
      lastTapes = next.tapes;
      syncShelf(next.tapes || []);
    }
    const {palette, variant, both} = state;
    for (const radio of builtin) {
      radio.checked = radio.value === palette;
      printInks(radio.parentNode, swatchColors(radio.value));
    }
    const named = namedCards.get(palette);
    if (named) named.querySelector("input").checked = true;
    const notes = {
      auto: both ? "bank.autoBoth" : variant === "classic" ? "bank.autoClassic" : "bank.autoMerged",
      reference: "bank.referenceNote", source: "bank.sourceNote",
      matuzale: "bank.brandHint", custom: "bank.customHint"
    };
    byId("bankNote").textContent = t(named ? "bank.savedHint" : notes[palette]);
    const editable = Boolean(named) || palette === "custom" || palette === "matuzale";
    byId("tapeControls").hidden = !editable;
    paintForm(previousId, previousName);
    if (editable) paintStops();
  }

  function focusStop() {
    swatches.children[selected]?.firstElementChild.focus();
  }

  function commitColour(color) {
    const colors = [...editedColors()];
    if (color !== colors[selected]) {
      colors[selected] = color;
      changeEditedColors(colors);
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
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (prompt.hidden) submit("save");
  });
  nameField.addEventListener("input", () => {
    showFormError("");
    closePrompt();
  });
  rename.addEventListener("click", () => submit("rename"));
  remove.addEventListener("click", () => {
    if (busy) return;
    showFormError("");
    prompt.hidden = false;
    remove.setAttribute("aria-expanded", "true");
    byId("cancelDeleteTape").focus();
  });
  function cancelDelete() {
    closePrompt();
    remove.focus();
  }
  byId("cancelDeleteTape").addEventListener("click", cancelDelete);
  byId("confirmDeleteTape").addEventListener("click", () => submit("delete"));
  prompt.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelDelete();
    }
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
    changeEditedColors(colors);
    focusStop();
  });
  byId("removeColour").addEventListener("click", () => {
    const colors = [...editedColors()];
    if (colors.length <= minStops) return;
    colors.splice(selected, 1);
    selected = Math.min(selected, colors.length - 1);
    changeEditedColors(colors);
    focusStop();
  });
  byId("reverseColors").addEventListener("click", () => {
    const colors = [...editedColors()].reverse();
    selected = colors.length - selected - 1;
    changeEditedColors(colors);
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

  return {update, animate, setPlaying, startDraft: () => changeEditedColors([...editedColors()]),
    stripeFor: id => ribbon(swatchColors(id)), accentFor: id => swatchColors(id)[0]};
};
