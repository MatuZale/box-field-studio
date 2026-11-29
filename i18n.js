"use strict";
(() => {
  const messages = {
    themeTape: ["Tape", "Taśma"],
    themePaper: ["Paper", "Papier"],
    switchToPaper: ["Switch to the light Paper theme", "Włącz jasny wygląd Papier"],
    switchToTape: ["Switch to the dark Tape theme", "Włącz ciemny wygląd Taśma"],
    defaultsBoth: ["Defaults for both filters", "Domyślne dla obu wariantów"],
    defaultSource: ["Default · source RGB", "Domyślna · RGB ze źródła"],
    defaultReference: ["Default · reference palette", "Domyślna · z referencji"],
    twoFilters: ["Two filters", "Dwa warianty"],
    customTape: ["Custom tape", "Własna kaseta"],
    sourceRGB: ["Source RGB", "Źródło RGB"],
    referenceTape: ["Reference", "Referencyjna"],
    mixedColors: ["Fixed cells use source RGB. Merged cells use the reference palette.", "Stałe pola pobierają RGB, łączone pola używają palety referencyjnej."],
    editBrandColors: ["Edit a swatch to save your own tape.", "Zmień kolor, aby zapisać własną kasetę."],
    editOwnColors: ["Five colours from shadows to highlights. Select a swatch to edit it.", "Pięć kolorów od cieni do świateł. Kliknij próbkę, aby ją zmienić."],
    colourFromSource: ["Each cell takes its colour from the source.", "Kolor pola pochodzi z materiału źródłowego."],
    colourFromValue: ["Cell values from 00 to 99 determine the colour.", "Barwa odpowiada wartości pola w skali 00–99."],
    swatch: ["Colour {n} · {hex}", "Kolor {n} · {hex}"],
    fixedCells: ["Fixed cells", "Stałe pola"],
    mergedCells: ["Merged cells", "Łączone pola"],
    rawSource: ["Source", "Źródło"],
    exportTip: ["Save the selected filter and opacity to MP4 with the available audio.", "Zapisz wybrany filtr i krycie w MP4 wraz z dostępnym dźwiękiem."],
    localExportTip: ["Open Studio.command to export a video.", "Eksport filmu jest dostępny po otwarciu Studio.command."],
    playVideo: ["Play", "Odtwórz"],
    pauseVideo: ["Pause", "Pauza"],
    stillFrame: ["still image", "kadr"],
    cliffordDemo: ["Clifford attractor", "Atraktor Clifforda"],
    cliffordStill: ["Clifford attractor · sample frame", "Atraktor Clifforda · kadr demo"],
    sharkDemo: ["ASCII shark", "Rekin ASCII"],
    loadingFile: ["Opening file…", "Wczytywanie pliku…"],
    loadingShark: ["Loading the shark clip…", "Wczytywanie klipu z rekinem…"],
    loadingClifford: ["Loading the attractor…", "Wczytywanie atraktora…"],
    chooseMedia: ["Open a photo or video.", "Otwórz zdjęcie lub plik wideo."],
    previewFailed: ["Could not draw the preview.", "Nie udało się narysować podglądu."],
    pixelReadFailed: ["Could not read this image. Reopen the file or run Studio.command.", "Nie udało się odczytać pikseli materiału. Otwórz ponownie plik lub uruchom Studio.command."],
    interrupted: ["The decoder stopped playback. Open the file again.", "Odtwarzanie zostało przerwane przez dekoder. Wybierz plik ponownie."],
    mediaTimeout: ["The file took too long to open.", "Czas odczytu pliku został przekroczony."],
    unsupportedCodec: ["Could not decode this format.", "Nie udało się odczytać tego kodeka."],
    unreadable: ["Could not read the file.", "Nie udało się odczytać pliku."],
    emptyFile: ["This file is empty.", "Ten plik jest pusty."],
    localConverterNeeded: ["This browser could not read the file. Open Studio.command to convert it locally with FFmpeg.", "Przeglądarka nie odczytała pliku. Uruchom Studio.command, aby skorzystać z lokalnej konwersji FFmpeg."],
    converting: ["Converting the file locally with FFmpeg…", "Trwa lokalna konwersja pliku przez FFmpeg…"],
    conversionFailed: ["Could not convert the file.", "Konwersja pliku nie powiodła się."],
    sharkUnavailable: ["Could not open the shark clip. Open Studio.command or drop Rekin-ASCII.mp4 here.", "Nie udało się odczytać klipu. Uruchom Studio.command lub przeciągnij tutaj Rekin-ASCII.mp4."],
    stillFallback: ["Showing a frame from the same attractor. Open Studio.command to play the full 15 seconds.", "Wczytano kadr tego samego atraktora. Otwórz Studio.command, aby odtworzyć całe 15 s."],
    fileOpenFailed: ["Could not open this file.", "Nie udało się otworzyć materiału."],
    pngFailed: ["The browser could not create the PNG.", "Przeglądarka nie utworzyła pliku PNG."],
    frameSaveFailed: ["Could not save the frame. Try opening Studio.command.", "Nie udało się zapisać kadru. Spróbuj uruchomić Studio.command."],
    exportingFilm: ["Exporting the video with the selected filter. Longer clips can take a few minutes.", "Trwa zapis całego filmu z wybranym filtrem. Dłuższe nagranie może wymagać kilku minut."],
    mp4Failed: ["Could not export the MP4.", "Nie udało się wyrenderować MP4."],
    videoMissing: ["The server did not return a video file.", "Serwer nie zwrócił pliku wideo."],
    mp4Ready: ["Your MP4 is ready to download.", "Film MP4 jest gotowy do pobrania."],
    playbackFailed: ["Could not start video playback.", "Nie udało się uruchomić odtwarzania filmu."]
  };
  const labels = Object.assign(Object.create(null), window.StudioLabels, messages);
  const storageKey = "matuzale.box-field.language";
  let language = "en";
  try {
    if (localStorage.getItem(storageKey) === "pl") language = "pl";
  } catch { /* Storage may be unavailable when opened from Finder. */ }

  function t(key, values) {
    if (!key) return "";
    if (typeof key === "object") return key[language] || "";
    const pair = labels[key];
    if (!pair) return key;
    const text = pair[language === "pl" ? 1 : 0];
    return values ? text.replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : text;
  }

  function applyLanguage() {
    document.documentElement.lang = language;
    for (const node of document.querySelectorAll("[data-i18n]")) {
      node.textContent = t(node.dataset.i18n);
    }
    for (const attr of ["aria-label", "title"]) {
      const marker = "data-i18n-" + attr;
      for (const node of document.querySelectorAll("[" + marker + "]")) {
        node.setAttribute(attr, t(node.getAttribute(marker)));
      }
    }
    for (const button of document.querySelectorAll("[data-lang-choice]")) {
      button.setAttribute("aria-pressed", String(button.dataset.langChoice === language));
    }
  }

  for (const button of document.querySelectorAll("[data-lang-choice]")) {
    button.addEventListener("click", () => {
      const next = button.dataset.langChoice;
      if (next === language || !["en", "pl"].includes(next)) return;
      language = next;
      try { localStorage.setItem(storageKey, next); } catch { /* Optional preference. */ }
      applyLanguage();
      document.dispatchEvent(new Event("studio:language"));
    });
  }
  window.StudioI18n = { get language() { return language; }, t };
  applyLanguage();
})();
