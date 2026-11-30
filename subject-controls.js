"use strict";

window.SubjectControls = (() => {
  const initialRect = {x:.28, y:.28, width:.44, height:.44};
  const minimumSize = .015;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function create({onScopeChange, onBackgroundChange, onStartSelection, onSelect, onCancelSelection}) {
    const byId = id => document.getElementById(id);
    const {t} = window.StudioI18n;
    const scopeSetting = byId("subjectScopeSetting");
    const scopeInputs = scopeSetting.querySelectorAll("input");
    const options = byId("subjectOptions");
    const backgroundInputs = byId("subjectBackground").querySelectorAll("input");
    const start = byId("subjectStart");
    const status = byId("subjectStatus");
    const overlay = byId("subjectOverlay");
    const box = byId("subjectBox");
    const coordinates = byId("subjectCoordinates");
    const actions = byId("subjectSelectionActions");
    const instructions = byId("subjectSelectionInstructions");
    const trackingProgress = byId("subjectTrackingProgress");
    const progress = byId("subjectProgress");
    const percent = byId("subjectPercent");
    const confirm = byId("subjectConfirm");
    const cancel = byId("subjectCancel");

    let selecting = false;
    let tracking = false;
    let rectangle = {...initialRect};
    let drag;

    function showRectangle(announce = false) {
      const {x, y, width, height} = rectangle;
      Object.assign(box.style, {left:`${x*100}%`, top:`${y*100}%`, width:`${width*100}%`, height:`${height*100}%`});
      if (announce) {
        coordinates.textContent = t("subject.coordinates", {
          x:Math.round(x*100), y:Math.round(y*100), width:Math.round(width*100), height:Math.round(height*100)
        });
      }
    }

    function point(event) {
      const bounds = overlay.getBoundingClientRect();
      return {
        x:clamp((event.clientX - bounds.left) / bounds.width, 0, 1),
        y:clamp((event.clientY - bounds.top) / bounds.height, 0, 1)
      };
    }

    function drawTo(end) {
      rectangle = {
        x:Math.min(drag.x, end.x), y:Math.min(drag.y, end.y),
        width:Math.abs(drag.x - end.x), height:Math.abs(drag.y - end.y)
      };
      showRectangle();
    }

    function commitSelection() {
      if (selecting && !drag) onSelect({...rectangle});
    }

    function cancelDrag() {
      if (!drag) return;
      const {id, previous} = drag;
      drag = null;
      rectangle = previous;
      if (overlay.hasPointerCapture(id)) overlay.releasePointerCapture(id);
      showRectangle();
    }

    for (const input of scopeInputs) input.addEventListener("change", () => onScopeChange(input.value));
    for (const input of backgroundInputs) input.addEventListener("change", () => onBackgroundChange(input.value));
    start.addEventListener("click", onStartSelection);
    confirm.addEventListener("click", commitSelection);
    cancel.addEventListener("click", onCancelSelection);

    overlay.addEventListener("pointerdown", event => {
      if (!selecting || drag || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      overlay.focus({preventScroll:true});
      overlay.setPointerCapture(event.pointerId);
      drag = {id:event.pointerId, previous:rectangle, ...point(event)};
    });
    overlay.addEventListener("pointermove", event => {
      if (drag?.id === event.pointerId) drawTo(point(event));
    });
    overlay.addEventListener("pointerup", event => {
      if (drag?.id !== event.pointerId) return;
      drawTo(point(event));
      if (rectangle.width < minimumSize || rectangle.height < minimumSize) {
        cancelDrag();
        return;
      }
      drag = null;
      commitSelection();
    });
    for (const name of ["pointercancel", "lostpointercapture"]) {
      overlay.addEventListener(name, event => {
        if (drag?.id === event.pointerId) cancelDrag();
      });
    }

    function escape(event) {
      if (event.key !== "Escape" || (!selecting && !tracking)) return;
      event.preventDefault();
      event.stopPropagation();
      onCancelSelection();
    }

    overlay.addEventListener("keydown", event => {
      if (event.key === "Escape") return escape(event);
      if (event.ctrlKey || event.altKey || event.metaKey || drag) return;
      if (event.key === "Enter") {
        event.preventDefault();
        commitSelection();
        return;
      }
      const directions = {ArrowLeft:[-1, 0], ArrowRight:[1, 0], ArrowUp:[0, -1], ArrowDown:[0, 1]};
      if (!Object.hasOwn(directions, event.key)) return;
      event.preventDefault();
      const [dx, dy] = directions[event.key];
      const {x, y, width, height} = rectangle;
      const step = .02;
      rectangle = event.shiftKey
        ? {x, y, width:clamp(width+dx*step, minimumSize, 1-x), height:clamp(height+dy*step, minimumSize, 1-y)}
        : {x:clamp(x+dx*step, 0, 1-width), y:clamp(y+dy*step, 0, 1-height), width, height};
      showRectangle(true);
    });
    actions.addEventListener("keydown", escape);

    function update(state) {
      const subject = state.available && state.scope === "subject";
      const nextSelecting = subject && Boolean(state.selecting);
      const nextTracking = subject && state.status === "tracking" && !nextSelecting;
      const wasEditing = selecting || tracking;
      const focus = document.activeElement;
      const editorHadFocus = focus === overlay || actions.contains(focus);

      scopeSetting.disabled = !state.available;
      for (const input of scopeInputs) input.checked = input.value === state.scope;
      for (const input of backgroundInputs) input.checked = input.value === state.background;
      options.hidden = !subject;
      start.disabled = nextSelecting || nextTracking;
      const startLabel = state.rect || ["ready", "lost"].includes(state.status) ? "subject.repick" : "subject.pick";
      start.dataset.i18n = startLabel;
      const nextStartLabel = t(startLabel);
      if (start.textContent !== nextStartLabel) start.textContent = nextStartLabel;

      const showStatus = subject && !nextSelecting && !nextTracking && ["ready", "lost", "noSubject", "failed"].includes(state.status);
      const message = showStatus ? t("subject." + state.status) : "";
      if (status.textContent !== message) status.textContent = message;
      status.hidden = !showStatus;
      overlay.hidden = !nextSelecting;
      actions.hidden = !nextSelecting && !nextTracking;
      instructions.hidden = confirm.hidden = !nextSelecting;
      trackingProgress.hidden = !nextTracking;
      if (nextTracking && Number.isFinite(state.progress)) {
        progress.value = clamp(state.progress, 0, 1);
        percent.textContent = `${Math.round(progress.value*100)}%`;
      } else {
        progress.removeAttribute("value");
        percent.textContent = "";
      }

      if (nextSelecting && !selecting) {
        rectangle = {...(state.rect || initialRect)};
        showRectangle();
        coordinates.textContent = "";
        overlay.focus();
      } else if (selecting && !nextSelecting) {
        cancelDrag();
        if (nextTracking && editorHadFocus) cancel.focus({preventScroll:true});
      }
      if (wasEditing && !nextSelecting && !nextTracking && editorHadFocus && subject) {
        start.focus({preventScroll:true});
      }
      selecting = nextSelecting;
      tracking = nextTracking;
    }

    return {update};
  }

  return {create};
})();
