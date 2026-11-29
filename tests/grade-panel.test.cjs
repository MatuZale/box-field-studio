'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const BoxGrade = require('../grading.js');
const panelScript = readFileSync(require.resolve('../grade-panel.js'), 'utf8');
const storageKey = 'matuzale.box-field.grade.1';

function panelWithDraft(saved, onEdit = () => {}) {
  const storage = new Map([[storageKey, JSON.stringify(saved)]]);
  const elements = new Map();
  function control(id) {
    if (!elements.has(id)) {
      const element = new EventTarget();
      element.id = id;
      element.setAttribute = () => {};
      elements.set(id, element);
    }
    return elements.get(id);
  }
  const window = new EventTarget();
  runInNewContext(panelScript, {window, BoxGrade, document:{getElementById:control},
    localStorage:{getItem:key => storage.get(key), setItem:(key, value) => storage.set(key, value)},
    location:{hash:''}, StudioI18n:{language:'en'}});
  const panel = window.createGradePanel({setTrack() {}, onChange:changed => onEdit(panel, changed)});
  return {panel, control, stored: () => JSON.parse(storage.get(storageKey))};
}

test('selecting and inspecting tapes leaves their saved snapshots and the previous shared grade intact', () => {
  const draft = {settings:{red:24}, enabled:true};
  const tape = {settings:{red:-32}, enabled:false};
  const {panel, control, stored} = panelWithDraft(draft, () => assert.fail('selection reported an edit'));
  panel.selectTape(tape);
  assert.equal(panel.current, null);
  assert.equal(panel.sharedCurrent.red, 24);
  assert.equal(control('gradeRed').disabled, true);
  const copy = panel.snapshot();
  copy.settings.red = 12;
  assert.equal(panel.snapshot().settings.red, -32);
  assert.equal(tape.settings.red, -32);
  assert.deepEqual(stored(), draft);
  panel.selectTape({settings:{blue:41}, enabled:true});
  assert.equal(panel.current.blue, 41);
  panel.selectTape(null);
  assert.equal(control('gradeEnabled').checked, true);
  assert.equal(panel.current.red, 24);
  assert.equal(panel.current.blue, 0);
});

test('a neutral bypass edit still forks once and retains the new draft on recall', () => {
  const changes = [];
  const {panel, control, stored} = panelWithDraft({settings:{green:16}}, (panel, changed) => {
    changes.push(changed);
    panel.adoptDraft();
  });
  const tape = {settings:BoxGrade.DEFAULTS, enabled:true};
  panel.selectTape(tape);
  const enable = control('gradeEnabled');
  enable.checked = false;
  enable.dispatchEvent(new Event('change'));
  enable.dispatchEvent(new Event('change'));
  assert.deepEqual(changes, [false]);
  assert.equal(stored().enabled, false);
  panel.selectTape(tape);
  assert.equal(enable.checked, true);
  panel.selectTape(null);
  assert.equal(enable.checked, false);
  enable.checked = true;
  enable.dispatchEvent(new Event('change'));
  const green = control('gradeGreen');
  green.valueAsNumber = 63;
  green.dispatchEvent(new Event('input'));
  green.dispatchEvent(new Event('input'));
  green.dispatchEvent(new Event('change'));
  assert.deepEqual(changes, [false, false, true]);
  assert.equal(stored().settings.green, 63);
  assert.equal(panel.sharedCurrent.green, 63);
  assert.equal(tape.settings.green, 0);
});
