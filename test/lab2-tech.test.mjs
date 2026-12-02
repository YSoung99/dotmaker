import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// gif.js·lab2-tech.js도 ES 모듈이 아니라서 vm으로 불러 함수를 꺼낸다.
const context = vm.createContext({});
const code = ['lab-core.js', 'lab-extra.js', 'gif.js', 'lab2-tech.js']
  .map(name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')).join('\n');
vm.runInContext(`${code}\nthis.t = { gifDecode, gifEncode, lab2SrgbToOklab, lab2OklabToSrgb, lab2OklabWuPalette,
  lab2ElasticCompute, lab2FixGrid, lab2ParsePaletteFile, lab2ParseAiOps, lab2ApplyAiOps, lab2UndoAiChanges };`, context);
const t = context.t;

// 작은 도트 그림을 step 배율(소수 가능)로 키워 "가짜 도트" 그림을 만든다.
function upscale(cells, cw, ch, step) {
  const w = Math.round(cw * step), h = Math.round(ch * step), bytes = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const cx = Math.min(cw - 1, Math.floor(x / step)), cy = Math.min(ch - 1, Math.floor(y / step));
    bytes.set(cells[cy * cw + cx], (y * w + x) * 4);
  }
  return { w, h, bytes };
}
const checker = (cw, ch) => Array.from({ length: cw * ch }, (_, i) => {
  const x = i % cw, y = Math.floor(i / cw);
  return (x * 7 + y * 3) % 5 < 2 ? [230, 60, 40, 255] : (x + y) % 3 === 0 ? [30, 40, 200, 255] : [240, 230, 200, 255];
});

test('Oklab 변환은 sRGB로 왕복해도 색이 거의 그대로다', () => {
  for (const c of [[0, 0, 0], [255, 255, 255], [200, 30, 90], [12, 180, 77]]) {
    const back = t.lab2OklabToSrgb(...t.lab2SrgbToOklab(...c));
    c.forEach((v, i) => assert.ok(Math.abs(back[i] - v) <= 1, `${c} → ${back}`));
  }
});

test('Oklab Wu 양자화는 요청한 색 수를 넘지 않는다', () => {
  const src = upscale(checker(12, 12), 12, 12, 4);
  const pal = t.lab2OklabWuPalette(src, 8);
  assert.ok(pal.length >= 2 && pal.length <= 8);
});

test('탄성 격자 도트화는 비율대로 크기를 맞추고 팔레트 밖 색을 쓰지 않는다', () => {
  const src = upscale(checker(20, 10), 20, 10, 5);
  const r = t.lab2ElasticCompute(src, { size: 20, colors: 6 });
  assert.equal(r.picture.w, 20);
  assert.equal(r.picture.h, 10);
  const keys = new Set(r.palette.map(([a, b, c]) => `${a},${b},${c}`));
  for (let i = 0; i < r.picture.bytes.length; i += 4) {
    if (r.picture.bytes[i + 3] === 0) continue;
    assert.ok(keys.has(`${r.picture.bytes[i]},${r.picture.bytes[i + 1]},${r.picture.bytes[i + 2]}`));
  }
});

test('가짜 도트 복구는 비정수 배율(6.4px) 그림에서 원래 칸 수를 찾는다', () => {
  const cells = checker(16, 12);
  const r = t.lab2FixGrid(upscale(cells, 16, 12, 6.4), {});
  assert.ok(Math.abs(r.cols - 16) <= 1, `cols=${r.cols}`);
  assert.ok(Math.abs(r.rows - 12) <= 1, `rows=${r.rows}`);
  assert.ok(Math.abs(r.stepX - 6.4) < 0.3, `stepX=${r.stepX}`);
});

test('GIF 인코딩 후 디코딩하면 프레임 수·크기·색이 그대로다', () => {
  const frame = (color) => ({ w: 4, h: 3, delayMs: 100, bytes: new Uint8ClampedArray(Array.from({ length: 12 }, () => color).flat()) });
  const bytes = t.gifEncode([frame([255, 0, 0, 255]), frame([0, 0, 255, 255])], { loop: 0 });
  const decoded = t.gifDecode(bytes);
  assert.equal(decoded.w, 4);
  assert.equal(decoded.frames.length, 2);
  assert.deepEqual([...decoded.frames[1].bytes.slice(0, 4)], [0, 0, 255, 255]);
});

test('팔레트 파일은 .hex·.gpl 형식을 모두 읽는다', () => {
  assert.equal(t.lab2ParsePaletteFile('ff0000\n00ff00\n#0000ff').length, 3);
  const gpl = 'GIMP Palette\nName: test\n#\n255 0 0\tRed\n0 255 0\tGreen\n';
  assert.equal(t.lab2ParsePaletteFile(gpl).length, 2);
});

test('AI 리터치 명령은 허용된 것만 실행하고 Undo로 원래대로 돌아간다', () => {
  const parsed = t.lab2ParseAiOps('```json\n{"note":"x","ops":[{"op":"draw_pixel","x":1,"y":1,"color":"#ffffff"},{"op":"rm_rf"}]}\n```');
  assert.equal(parsed.ops.length, 1);
  assert.equal(parsed.dropped, 1);
  const pic = { w: 3, h: 3, bytes: new Uint8ClampedArray(36).fill(10) };
  const applied = t.lab2ApplyAiOps(pic, parsed.ops);
  assert.deepEqual([...applied.picture.bytes.slice(16, 20)], [255, 255, 255, 255]);
  const undone = t.lab2UndoAiChanges(applied.picture, applied.changes);
  assert.deepEqual([...undone.bytes], [...pic.bytes]);
});
