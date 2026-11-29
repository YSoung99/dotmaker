// 직접 손보기(src/retouch.js) 순수 픽셀 편집 함수 단위 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/retouch.js', import.meta.url), 'utf8');
const context = vm.createContext({
  Uint8Array, Uint8ClampedArray, Int32Array, Map, Set, Array, Math, Number, String, Object, RegExp, parseInt,
});
vm.runInContext(source + '\n;globalThis.__retouch = { retouchHexToRgba, retouchRgbaToHex, retouchLinePoints, retouchFloodFill, retouchColorSwap, retouchApplyChanges, retouchTopColors };', context);
const r = context.__retouch;

test('retouchHexToRgba / retouchRgbaToHex 왕복', () => {
  assert.deepEqual(Array.from(r.retouchHexToRgba('#1d1514')), [0x1d, 0x15, 0x14, 255]);
  assert.equal(r.retouchRgbaToHex(0x1d, 0x15, 0x14), '#1d1514');
  assert.deepEqual(Array.from(r.retouchHexToRgba('ff77a8')), [0xff, 0x77, 0xa8, 255]);
});

test('retouchLinePoints: 대각선·수평선 끊김 없이 보간', () => {
  const diag = Array.from(r.retouchLinePoints(0, 0, 3, 3), p => Array.from(p));
  assert.deepEqual(diag, [[0, 0], [1, 1], [2, 2], [3, 3]]);
  const steep = Array.from(r.retouchLinePoints(1, 4, 2, 0), p => Array.from(p));
  assert.equal(steep.length, 5);
  assert.deepEqual(steep[0], [1, 4]);
  assert.deepEqual(steep[4], [2, 0]);
});

test('retouchFloodFill: 4방향 연결 영역만 채우고 Undo로 완벽 복원', () => {
  // 4×4 격자: 가운데 2×2를 빨강, 나머지 검정. 대각선 칸은 분리되어야 함.
  const w = 4, h = 4, bytes = new Uint8ClampedArray(w * h * 4);
  const set = (x, y, rgba) => bytes.set(rgba, (y * w + x) * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, [0, 0, 0, 255]);
  set(1, 1, [255, 0, 0, 255]); set(2, 1, [255, 0, 0, 255]);
  set(1, 2, [255, 0, 0, 255]); set(3, 3, [255, 0, 0, 255]); // (3,3)은 대각선 분리
  const before = bytes.slice();
  const changes = r.retouchFloodFill(bytes, w, h, 1, 1, [0, 255, 0, 255]);
  assert.equal(changes.length, 3);
  r.retouchApplyChanges(bytes, changes, false);
  assert.deepEqual(Array.from(bytes.slice((1 * w + 1) * 4, (1 * w + 1) * 4 + 4)), [0, 255, 0, 255]);
  assert.deepEqual(Array.from(bytes.slice((3 * w + 3) * 4, (3 * w + 3) * 4 + 4)), [255, 0, 0, 255]);
  r.retouchApplyChanges(bytes, changes, true);
  assert.deepEqual(bytes, before);
});

test('retouchColorSwap: 그림 전체의 같은 색을 한 번에 치환 및 복원', () => {
  const w = 3, h = 1, bytes = new Uint8ClampedArray([10, 20, 30, 255, 99, 99, 99, 255, 10, 20, 30, 255]);
  const before = bytes.slice();
  const changes = r.retouchColorSwap(bytes, w, h, [10, 20, 30, 255], [200, 100, 50, 255]);
  assert.equal(changes.length, 2);
  r.retouchApplyChanges(bytes, changes, false);
  assert.deepEqual(Array.from(bytes), [200, 100, 50, 255, 99, 99, 99, 255, 200, 100, 50, 255]);
  r.retouchApplyChanges(bytes, changes, true);
  assert.deepEqual(bytes, before);
});

test('retouchTopColors: 빈도순 상위 불투명 색만 추출', () => {
  const bytes = new Uint8ClampedArray([
    0, 0, 0, 0,       // 투명(무시)
    255, 0, 0, 255,   // 빨강 1
    0, 0, 255, 255,   // 파랑 1
    0, 0, 255, 255,   // 파랑 2
  ]);
  assert.deepEqual(Array.from(r.retouchTopColors({ w: 4, h: 1, bytes }, 4)), ['#0000ff', '#ff0000']);
});
