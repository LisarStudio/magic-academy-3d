import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const dom = new JSDOM('<!doctype html><canvas id="game"></canvas>', { url: 'https://wukong.test/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
window.matchMedia = () => ({ matches: true, media: '(pointer: fine)', addListener() {}, removeListener() {} });

const source = await readFile(new URL('../src/core/InputManager.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { InputManager } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const canvas = document.getElementById('game');
let pointerLocked = true;
Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => pointerLocked ? canvas : null });

const input = new InputManager(canvas);
let releases = 0;
input.onAttackPress = () => {};
input.onAttackRelease = () => { releases += 1; };
document.dispatchEvent(new window.Event('pointerlockchange'));
canvas.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
input.resetInputs();
assert.equal(releases, 1, 'resetting controls must release a held mouse attack exactly once');

canvas.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
pointerLocked = false;
document.dispatchEvent(new window.Event('pointerlockchange'));
assert.equal(releases, 2, 'losing pointer lock must release a held mouse attack');

window.dispatchEvent(new window.Event('blur'));
assert.equal(releases, 2, 'a duplicate blur after release must not emit a second release');
dom.window.close();
console.log(JSON.stringify({ result: 'PASS', checks: 3 }, null, 2));
