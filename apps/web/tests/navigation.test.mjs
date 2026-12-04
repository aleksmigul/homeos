import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
const source = await readFile(new URL('../src/navigation.ts', import.meta.url), 'utf8');
const context = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
const { navigationFromPath, pathFromNavigation } = context.exports;
test('day editor has a refreshable URL, while itinerary has its own URL', () => {
  const path = '/travel/plans/trip/days/day-1';
  const state = navigationFromPath(path);
  assert.equal(state.travelPlanId, 'trip');
  assert.equal(state.travelRowId, 'day-1');
  assert.equal(pathFromNavigation(state), path);
  assert.equal(pathFromNavigation({ ...state, travelRowId: undefined }), '/travel/plans/trip');
  assert.equal(navigationFromPath(path + '/invalid'), null);
});

test('retired Dev URLs open the interactive Codex terminal', () => {
  assert.equal(navigationFromPath('/codex-terminal').module, 'codex-terminal');
  assert.equal(pathFromNavigation({ module: 'codex-terminal' }), '/codex-terminal');
  assert.equal(navigationFromPath('/dev').module, 'codex-terminal');
  assert.equal(pathFromNavigation(navigationFromPath('/dev')), '/codex-terminal');
  assert.equal(navigationFromPath('/dev/unknown'), null);
  assert.equal(navigationFromPath('/codex-terminal/invalid'), null);
});

test('files and nested folders have refreshable navigation paths', () => {
  assert.equal(navigationFromPath('/files').module, 'files');
  const state = navigationFromPath('/files/folders/folder-1');
  assert.equal(state.fileFolderId, 'folder-1');
  assert.equal(pathFromNavigation(state), '/files/folders/folder-1');
  assert.equal(navigationFromPath('/files/unknown'), null);
  assert.equal(navigationFromPath('/files/folders/folder-1/extra'), null);
});

test('saved legacy Dev history selects the terminal after an update', () => {
  context.window = { location: { pathname: '/unknown' }, history: { state: { homeos: { module: 'dev' } } } };
  assert.equal(context.exports.currentNavigation().module, 'codex-terminal');
});
