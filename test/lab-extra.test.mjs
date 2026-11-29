// 실험 탭 추가 알고리즘(src/lab-extra.js) 단위·통합 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLab } from './load-lab.mjs';
import { character } from './pictures.mjs';

const lab = loadLab();

function makePicture(w, h, fill = [255, 255, 255, 255]) {
  const bytes = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    bytes[i * 4] = fill[0]; bytes[i * 4 + 1] = fill[1]; bytes[i * 4 + 2] = fill[2]; bytes[i * 4 + 3] = fill[3];
  }
  return { w, h, bytes };
}

test('labPixelOE: 밝은 바탕 위 1px 검은 선이 4배 축소 뒤에도 살아남고 원본을 변경하지 않는다', () => {
  const w = 120, h = 120;
  const src = makePicture(w, h, [245, 245, 245, 255]);
  // 바깥 여백 16px는 투명
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x < 16 || y < 16 || x >= w - 16 || y >= h - 16) src.bytes[(y * w + x) * 4 + 3] = 0;
  }
  // 가로 1px 검은 선 (y = 60, x = 30..90)
  for (let x = 30; x <= 90; x++) {
    const o = (60 * w + x) * 4;
    src.bytes[o] = 10; src.bytes[o + 1] = 10; src.bytes[o + 2] = 10; src.bytes[o + 3] = 255;
  }
  const snapshot = src.bytes.slice();
  const res = lab.labPixelOE(src, 4, 2);
  assert.equal(res.w, 30);
  assert.equal(res.h, 30);
  // 원본 불변 확인
  assert.deepEqual(src.bytes, snapshot);
  // 바깥(모서리)은 투명 유지
  assert.equal(res.bytes[3], 0);
  // y=15 부근에 어두운 선 픽셀이 남아 있어야 함
  let darkCount = 0;
  for (let x = 8; x <= 22; x++) {
    const o = (15 * res.w + x) * 4;
    if (res.bytes[o + 3] === 255 && res.bytes[o] < 60 && res.bytes[o + 1] < 60 && res.bytes[o + 2] < 60) darkCount++;
  }
  assert.ok(darkCount >= 10, `expected >= 10 dark line pixels, got ${darkCount}`);
});

test('labDetectGrid1D / labSnapGrid: 7배 확대+2px 어긋난 16×16 스프라이트의 격자와 색을 정확히 복원한다', () => {
  // 16×16 원본 팔레트 패턴 생성
  const colors = [
    [220, 60, 90],
    [60, 170, 230],
    [245, 215, 95],
    [40, 35, 50],
  ];
  const orig = [];
  for (let gy = 0; gy < 16; gy++) for (let gx = 0; gx < 16; gx++) {
    orig.push(colors[(gx + gy * 3) % colors.length]);
  }
  // 7× 확대 + 왼쪽/위쪽 2px 어긋남(114×114)
  const sw = 114, sh = 114;
  const src = makePicture(sw, sh, [0, 0, 0, 0]);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const gx = Math.min(15, Math.max(0, Math.floor((x - 2) / 7)));
    const gy = Math.min(15, Math.max(0, Math.floor((y - 2) / 7)));
    const c = orig[gy * 16 + gx];
    const o = (y * sw + x) * 4;
    src.bytes[o] = c[0]; src.bytes[o + 1] = c[1]; src.bytes[o + 2] = c[2]; src.bytes[o + 3] = 255;
  }
  const snap = src.bytes.slice();
  const res = lab.labSnapGrid(src, 4, true);
  assert.deepEqual(src.bytes, snap);
  assert.equal(res.detected, true);
  assert.ok(Math.abs(res.gridW - 7) < 0.3, `expected gridW ~7, got ${res.gridW}`);
  assert.equal(res.w, 16);
  assert.equal(res.h, 16);
  // 중앙부(1..14) 픽셀 색상이 100% 일치하는지 확인
  for (let gy = 1; gy < 15; gy++) for (let gx = 1; gx < 15; gx++) {
    const o = (gy * res.w + gx) * 4;
    const expected = orig[gy * 16 + gx];
    assert.deepEqual([res.bytes[o], res.bytes[o + 1], res.bytes[o + 2]], expected);
  }
});

test('labSnapGrid: 격자가 없는 부드러운 그림에서는 오검출하지 않는다', () => {
  const smooth = character(120, 120);
  const res = lab.labSnapGrid(smooth, 4, true);
  assert.equal(res.detected, false);
  assert.equal(res.w, 30);
  assert.equal(res.h, 30);
});

test('labKuwahara: 검은/흰 경계는 유지하면서 평탄한 영역의 튀는 노이즈를 정리한다', () => {
  const w = 16, h = 16;
  const src = makePicture(w, h, [220, 220, 220, 255]);
  // 왼쪽 반은 어두운 색(20,20,20), 오른쪽 반은 밝은 색(220,220,220)
  for (let y = 0; y < h; y++) for (let x = 0; x < 8; x++) {
    const o = (y * w + x) * 4;
    src.bytes[o] = 20; src.bytes[o + 1] = 20; src.bytes[o + 2] = 20;
  }
  // 오른쪽 평탄 영역 안 (12, 8)에 노이즈 1px 찍기
  const nIdx = (8 * w + 12) * 4;
  src.bytes[nIdx] = 50; src.bytes[nIdx + 1] = 50; src.bytes[nIdx + 2] = 50;
  const before = src.bytes.slice();
  const out = lab.labKuwahara(src, 2);
  assert.deepEqual(src.bytes, before);
  // 경계 바로 왼쪽(x=7)은 어둡게, 오른쪽(x=8)은 밝게 유지
  assert.ok(out.bytes[(8 * w + 7) * 4] < 40);
  assert.ok(out.bytes[(8 * w + 8) * 4] > 200);
  // 노이즈 픽셀(12, 8)은 주변 220에 가까워짐
  assert.ok(out.bytes[nIdx] > 180);
});

test('labQuantizeDither: Bayer 2×2 · 4×4 디더링은 중간 회색을 흑백 패턴으로 나눈다', () => {
  const palette = [[0, 0, 0], [255, 255, 255]];
  const pNone = makePicture(8, 8, [128, 128, 128, 255]);
  assert.equal(lab.labQuantizeDither(pNone, palette, 'none'), 1);

  const pB2 = makePicture(8, 8, [128, 128, 128, 255]);
  assert.equal(lab.labQuantizeDither(pB2, palette, 'bayer2'), 2);

  const pB4 = makePicture(8, 8, [128, 128, 128, 255]);
  assert.equal(lab.labQuantizeDither(pB4, palette, 'bayer4'), 2);
});

test('labCleanDoubles: L자 겹픽셀(doubles)을 제거하면서도 8방향 선 연결을 유지한다', () => {
  // 5×5: (1,1)=검정, (2,1)=검정(L코너), (2,2)=검정, 나머지 흰색
  const pic = makePicture(5, 5, [255, 255, 255, 255]);
  for (const [x, y] of [[1, 1], [2, 1], [2, 2]]) {
    const o = (y * 5 + x) * 4;
    pic.bytes[o] = 10; pic.bytes[o + 1] = 10; pic.bytes[o + 2] = 10;
  }
  const cleaned = lab.labCleanDoubles(pic);
  assert.equal(cleaned, 1);
  // (2,1)의 L코너가 흰색으로 정리되고 (1,1), (2,2)는 유지됨
  assert.equal(pic.bytes[(1 * 5 + 2) * 4], 255);
  assert.equal(pic.bytes[(1 * 5 + 1) * 4], 10);
  assert.equal(pic.bytes[(2 * 5 + 2) * 4], 10);
});

test('labSelOut: 바깥 어두운 윤곽선을 안쪽 색 계열로 칠하고 좌상단이 우하단보다 밝다', () => {
  // 6×6: 바깥 1칸 투명, 안쪽 4×4 중 테두리는 검정(10,10,10), 속 2×2는 분홍(240,120,160)
  const pic = makePicture(6, 6, [0, 0, 0, 0]);
  for (let y = 1; y <= 4; y++) for (let x = 1; x <= 4; x++) {
    const o = (y * 6 + x) * 4;
    const inner = x >= 2 && x <= 3 && y >= 2 && y <= 3;
    pic.bytes[o] = inner ? 240 : 10;
    pic.bytes[o + 1] = inner ? 120 : 10;
    pic.bytes[o + 2] = inner ? 160 : 10;
    pic.bytes[o + 3] = 255;
  }
  const tinted = lab.labSelOut(pic);
  assert.ok(tinted >= 8);
  // 좌상단(1,1) vs 우하단(4,4) 비교: R 채널이 가장 큰 분홍 계열이면서 좌상단이 더 밝아야 함
  const tl = (1 * 6 + 1) * 4, br = (4 * 6 + 4) * 4;
  assert.ok(pic.bytes[tl] > pic.bytes[tl + 1], 'tinted outline should preserve pink hue');
  assert.ok(pic.bytes[tl] > pic.bytes[br], 'top-left outline should be lighter than bottom-right');
});

test('labCompute 통합: PixelOE / 격자 정렬 / 질감정리+Bayer4+계단정리+유채색윤곽선 정상 동작', () => {
  const src = character(120, 120);
  const oe = lab.labCompute(src, { method: 'pixeloe', wanted: 3, oeStrength: 2, repair: true, count: 16, palette: null });
  assert.equal(oe.w, 40);
  assert.equal(oe.bytes.length, oe.w * oe.h * 4);

  const combo = lab.labCompute(src, {
    method: 'average', wanted: 3, count: 16, palette: null,
    kuwahara: true, dither: 'bayer4', cleanJaggies: true, selOut: true,
  });
  assert.equal(combo.w, 40);
  assert.ok(combo.used > 1);

  const snap = lab.labCompute(src, { method: 'snap', wanted: 3, autoSize: true, count: 16, palette: null });
  assert.equal(snap.w, 40);
});
