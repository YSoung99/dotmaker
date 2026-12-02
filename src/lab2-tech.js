// 실험실 2 신기술 모듈: Elastic Grid, Oklab Wu 양자화, 다중 합의 격자 복구,
// 확장 Oklab 디더링(Blue Noise·Atkinson·Floyd-Steinberg), Lospec 팔레트, AI 도구 리터치.
// 화면과 작업자(worker.js)가 공용(/*FILES*/)으로 사용하며 DOM·전역 저장소를 직접 쓰지 않는다.

// 16×16 Void-and-Cluster Blue Noise 순위표 (0..255)
const LAB2_BLUE_NOISE_16 = [
  250, 166, 221, 21, 69, 142, 32, 155, 243, 114, 31, 141, 50, 230, 119, 185,
  55, 113, 40, 198, 104, 187, 57, 94, 6, 62, 186, 251, 17, 174, 83, 136,
  3, 235, 81, 159, 226, 15, 237, 210, 168, 228, 126, 96, 70, 200, 36, 213,
  98, 189, 143, 51, 121, 76, 137, 107, 25, 146, 41, 217, 153, 108, 240, 161,
  67, 29, 220, 9, 249, 178, 45, 192, 66, 204, 82, 2, 183, 53, 16, 131,
  252, 169, 120, 91, 203, 30, 151, 88, 241, 117, 163, 246, 132, 229, 89, 197,
  148, 44, 193, 68, 162, 111, 222, 7, 175, 49, 22, 100, 35, 172, 115, 23,
  78, 105, 233, 18, 134, 244, 63, 99, 211, 138, 188, 224, 75, 209, 58, 218,
  242, 4, 144, 180, 54, 27, 173, 129, 37, 248, 64, 124, 157, 8, 135, 177,
  123, 199, 71, 227, 103, 215, 194, 74, 156, 12, 93, 201, 48, 245, 87, 33,
  52, 95, 160, 39, 128, 84, 1, 236, 112, 216, 170, 24, 102, 182, 205, 154,
  232, 214, 14, 190, 253, 164, 140, 47, 184, 56, 133, 231, 145, 61, 116, 20,
  179, 139, 110, 80, 26, 59, 208, 97, 19, 254, 79, 34, 212, 0, 255, 77,
  38, 60, 238, 152, 202, 118, 234, 176, 150, 109, 191, 122, 158, 90, 167, 130,
  106, 206, 5, 181, 46, 92, 11, 72, 42, 225, 10, 65, 239, 43, 195, 223,
  28, 147, 86, 125, 247, 171, 219, 127, 196, 85, 165, 207, 101, 149, 13, 73,
];

const LAB2_BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];
const LAB2_BAYER8 = Array.from({ length: 64 }, (_, i) => {
  const x = i & 7, y = i >> 3;
  const q = [[0, 2], [3, 1]][y >> 2][x >> 2];
  return 4 * LAB2_BAYER4[(y & 3) * 4 + (x & 3)] + q;
});

const lab2Linearize = c => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};

const lab2Delinearize = c => {
  const x = c <= 0 ? 0 : c >= 1 ? 1 : c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055;
  return Math.max(0, Math.min(255, Math.round(x * 255)));
};

/** sRGB(0..255) → Oklab [L, a, b] */
function lab2SrgbToOklab(r, g, b) {
  const lr = lab2Linearize(r), lg = lab2Linearize(g), lb = lab2Linearize(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** Oklab [L, a, b] → sRGB [r, g, b] */
function lab2OklabToSrgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [lab2Delinearize(lr), lab2Delinearize(lg), lab2Delinearize(lb)];
}

function lab2OklabDist2(c1, c2) {
  const d0 = c1[0] - c2[0], d1 = c1[1] - c2[1], d2 = c1[2] - c2[2];
  return d0 * d0 + d1 * d1 + d2 * d2;
}

// ───────────── Lospec / GIMP(.gpl) / JASC(.pal) 팔레트 파서·내보내기

/** `.hex`, `.gpl`, `.pal` 또는 16진수 목록에서 중복 제거된 [[r, g, b], ...] 팔레트를 읽는다. */
function lab2ParsePaletteFile(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const colors = [];
  const seen = new Set();
  const push = (r, g, b) => {
    const cr = Math.max(0, Math.min(255, r | 0));
    const cg = Math.max(0, Math.min(255, g | 0));
    const cb = Math.max(0, Math.min(255, b | 0));
    const key = (cr << 16) | (cg << 8) | cb;
    if (seen.has(key)) return;
    seen.add(key);
    colors.push([cr, cg, cb]);
  };

  const lines = raw.split(/\r?\n/);
  const isGpl = /^GIMP Palette/i.test(lines[0]?.trim() ?? '');
  const isPal = /^JASC-PAL/i.test(lines[0]?.trim() ?? '');
  if (isGpl || isPal) {
    const start = isPal ? 3 : 1;
    for (let i = start; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#') || /^(Name|Columns):/i.test(line)) continue;
      const m = line.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s|$)/);
      if (m) push(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    if (colors.length) return colors;
  }

  for (const m of raw.matchAll(/(?:^|[^0-9a-fA-F])#?([0-9a-fA-F]{6})(?![0-9a-fA-F])/g)) {
    const v = parseInt(m[1], 16);
    push((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  return colors;
}

function lab2ExportHexPalette(palette) {
  return (palette ?? [])
    .map(([r, g, b]) => ((1 << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255)).toString(16).slice(1))
    .join('\n');
}

// ───────────── 근접 흑/백 정리 · 팔레트 병합 · Oklab Wu 모멘트 양자화

/**
 * 무채색에 가까운 아주 밝은 픽셀은 순백([255,255,255])으로, 아주 어두운 픽셀은
 * 원본에서 실제 존재하는 가장 어두운 색으로 모아 팔레트 낭비와 지저분한 잡색을 줄인다.
 */
function lab2CollapseBW(source, { highlight = 0.03, shadow = 0.16 } = {}) {
  const { w, h, bytes } = source;
  const out = new Uint8ClampedArray(bytes);
  let darkestL = Infinity;
  let darkest = null;

  const labs = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (bytes[o + 3] < 128) continue;
    const [L, a, b] = lab2SrgbToOklab(bytes[o], bytes[o + 1], bytes[o + 2]);
    labs[i * 3] = L;
    labs[i * 3 + 1] = a;
    labs[i * 3 + 2] = b;
    if (L < darkestL) {
      darkestL = L;
      darkest = [bytes[o], bytes[o + 1], bytes[o + 2]];
    }
  }
  if (!darkest) return { w, h, bytes: out };

  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (bytes[o + 3] < 128) continue;
    const L = labs[i * 3], a = labs[i * 3 + 1], b = labs[i * 3 + 2];
    const chroma = Math.hypot(a, b);
    if (chroma > 0.04) continue;
    if (L >= 1 - highlight) {
      out[o] = out[o + 1] = out[o + 2] = 255;
    } else if (L <= shadow) {
      out[o] = darkest[0];
      out[o + 1] = darkest[1];
      out[o + 2] = darkest[2];
    }
  }
  return { w, h, bytes: out };
}

/** Oklab 거리 threshold 미만의 비슷한 팔레트 색을 가중치가 큰 쪽으로 합친다. */
function lab2MergePalette(palette, weights, threshold = 0.03) {
  if (!palette.length || threshold <= 0) return palette.map(c => [...c]);
  const thr2 = threshold * threshold;
  const items = palette.map((rgb, idx) => ({
    rgb: [...rgb],
    lab: lab2SrgbToOklab(rgb[0], rgb[1], rgb[2]),
    weight: weights?.[idx] ?? 1,
  }));

  while (items.length > 1) {
    let bestI = -1, bestJ = -1, bestD2 = thr2;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const d2 = lab2OklabDist2(items[i].lab, items[j].lab);
        if (d2 < bestD2) { bestD2 = d2; bestI = i; bestJ = j; }
      }
    }
    if (bestI < 0) break;
    const keep = items[bestI].weight >= items[bestJ].weight ? bestI : bestJ;
    const drop = keep === bestI ? bestJ : bestI;
    items[keep].weight += items[drop].weight;
    items.splice(drop, 1);
  }
  return items.map(it => it.rgb);
}

/**
 * 33×33×33 Oklab 모멘트 큐브 기반 Wu 1992 분산 최소화 양자화.
 * 각 상자의 무게중심을 원본의 실제 색으로 스냅해 탁한 합성 색을 피한다.
 */
function lab2OklabWuPalette(source, count, { collapseBW = false, mergeThreshold = 0.03, highlight = 0.03, shadow = 0.16 } = {}) {
  const k = Math.max(2, Math.min(256, count | 0));
  const clean = collapseBW ? lab2CollapseBW(source, { highlight, shadow }) : source;
  const px = clean.bytes;
  const rgbMap = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    rgbMap.set(key, (rgbMap.get(key) ?? 0) + 1);
  }
  if (!rgbMap.size) return [[0, 0, 0]];

  const realColors = [];
  for (const [key, w] of rgbMap.entries()) {
    const r = (key >> 16) & 255, g = (key >> 8) & 255, b = key & 255;
    realColors.push({ rgb: [r, g, b], lab: lab2SrgbToOklab(r, g, b), w });
  }
  if (realColors.length <= k) {
    return mergeThreshold > 0
      ? lab2MergePalette(realColors.map(c => c.rgb), realColors.map(c => c.w), mergeThreshold)
      : realColors.map(c => c.rgb);
  }

  const SIDE = 33, S2 = SIDE * SIDE, S3 = SIDE * S2;
  const idx = (iL, ia, ib) => iL * S2 + ia * SIDE + ib;
  const wt = new Float64Array(S3);
  const mL = new Float64Array(S3);
  const ma = new Float64Array(S3);
  const mb = new Float64Array(S3);
  const m2 = new Float64Array(S3);

  const binL = L => Math.max(1, Math.min(32, 1 + Math.floor(L * 31.999)));
  const binAB = v => Math.max(1, Math.min(32, 1 + Math.floor(((v + 0.4) / 0.8) * 31.999)));

  for (const { lab, w } of realColors) {
    const [L, a, b] = lab;
    const cell = idx(binL(L), binAB(a), binAB(b));
    wt[cell] += w;
    mL[cell] += w * L;
    ma[cell] += w * a;
    mb[cell] += w * b;
    m2[cell] += w * (L * L + a * a + b * b);
  }

  // 3D 누적합 (Wu 1992)
  for (let l = 1; l < SIDE; l++) {
    const lineL = new Float64Array(SIDE), lineA = new Float64Array(SIDE), lineB = new Float64Array(SIDE);
    const line2 = new Float64Array(SIDE), lineW = new Float64Array(SIDE);
    for (let a = 1; a < SIDE; a++) {
      let rowW = 0, rowL = 0, rowA = 0, rowB = 0, row2 = 0;
      for (let b = 1; b < SIDE; b++) {
        const i = idx(l, a, b), prev = idx(l - 1, a, b);
        rowW += wt[i]; rowL += mL[i]; rowA += ma[i]; rowB += mb[i]; row2 += m2[i];
        lineW[b] += rowW; lineL[b] += rowL; lineA[b] += rowA; lineB[b] += rowB; line2[b] += row2;
        wt[i] = wt[prev] + lineW[b];
        mL[i] = mL[prev] + lineL[b];
        ma[i] = ma[prev] + lineA[b];
        mb[i] = mb[prev] + lineB[b];
        m2[i] = m2[prev] + line2[b];
      }
    }
  }

  const vol = (cube, box) => (
    cube[idx(box.l1, box.a1, box.b1)]
    - cube[idx(box.l1, box.a1, box.b0)]
    - cube[idx(box.l1, box.a0, box.b1)]
    + cube[idx(box.l1, box.a0, box.b0)]
    - cube[idx(box.l0, box.a1, box.b1)]
    + cube[idx(box.l0, box.a1, box.b0)]
    + cube[idx(box.l0, box.a0, box.b1)]
    - cube[idx(box.l0, box.a0, box.b0)]
  );

  const sliceAt = (cube, box, dir, pos) => {
    if (dir === 0) {
      return cube[idx(pos, box.a1, box.b1)] - cube[idx(pos, box.a1, box.b0)]
        - cube[idx(pos, box.a0, box.b1)] + cube[idx(pos, box.a0, box.b0)];
    }
    if (dir === 1) {
      return cube[idx(box.l1, pos, box.b1)] - cube[idx(box.l1, pos, box.b0)]
        - cube[idx(box.l0, pos, box.b1)] + cube[idx(box.l0, pos, box.b0)];
    }
    return cube[idx(box.l1, box.a1, pos)] - cube[idx(box.l1, box.a0, pos)]
      - cube[idx(box.l0, box.a1, pos)] + cube[idx(box.l0, box.a0, pos)];
  };

  const bottom = (cube, box, dir) => {
    const p = dir === 0 ? box.l0 : dir === 1 ? box.a0 : box.b0;
    return -sliceAt(cube, box, dir, p);
  };
  const top = (cube, box, dir, pos) => sliceAt(cube, box, dir, pos);

  const variance = box => {
    const w = vol(wt, box);
    if (w <= 0) return 0;
    const l = vol(mL, box), a = vol(ma, box), b = vol(mb, box);
    return Math.max(0, vol(m2, box) - (l * l + a * a + b * b) / w);
  };

  const maximize = (box, dir, first, last, wholeL, wholeA, wholeB, wholeW) => {
    const baseW = bottom(wt, box, dir), baseL = bottom(mL, box, dir);
    const baseA = bottom(ma, box, dir), baseB = bottom(mb, box, dir);
    let maxScore = 0, cut = -1;
    for (let i = first + 1; i < last; i++) {
      const halfW = baseW + top(wt, box, dir, i);
      if (halfW <= 0) continue;
      const halfL = baseL + top(mL, box, dir, i);
      const halfA = baseA + top(ma, box, dir, i);
      const halfB = baseB + top(mb, box, dir, i);
      const remW = wholeW - halfW;
      if (remW <= 0) continue;
      const remL = wholeL - halfL, remA = wholeA - halfA, remB = wholeB - halfB;
      const score = (halfL * halfL + halfA * halfA + halfB * halfB) / halfW
        + (remL * remL + remA * remA + remB * remB) / remW;
      if (score > maxScore) { maxScore = score; cut = i; }
    }
    return { max: maxScore, cut };
  };

  const cutBox = (boxA, boxB) => {
    const wholeW = vol(wt, boxA), wholeL = vol(mL, boxA), wholeA = vol(ma, boxA), wholeB = vol(mb, boxA);
    const cL = maximize(boxA, 0, boxA.l0, boxA.l1, wholeL, wholeA, wholeB, wholeW);
    const cA = maximize(boxA, 1, boxA.a0, boxA.a1, wholeL, wholeA, wholeB, wholeW);
    const cB = maximize(boxA, 2, boxA.b0, boxA.b1, wholeL, wholeA, wholeB, wholeW);
    let dir = 0, best = cL;
    if (cA.max > best.max) { dir = 1; best = cA; }
    if (cB.max > best.max) { dir = 2; best = cB; }
    if (best.cut < 0) return false;
    Object.assign(boxB, boxA);
    if (dir === 0) { boxA.l1 = best.cut; boxB.l0 = best.cut; }
    else if (dir === 1) { boxA.a1 = best.cut; boxB.a0 = best.cut; }
    else { boxA.b1 = best.cut; boxB.b0 = best.cut; }
    boxA.vol = variance(boxA);
    boxB.vol = variance(boxB);
    return true;
  };

  const boxes = [{ l0: 0, l1: 32, a0: 0, a1: 32, b0: 0, b1: 32, vol: 0 }];
  boxes[0].vol = variance(boxes[0]);

  while (boxes.length < k) {
    let pick = -1, bestVol = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if ((b.l1 - b.l0 > 1 || b.a1 - b.a0 > 1 || b.b1 - b.b0 > 1) && b.vol > bestVol) {
        bestVol = b.vol;
        pick = i;
      }
    }
    if (pick < 0) break;
    const next = {};
    if (!cutBox(boxes[pick], next)) {
      boxes[pick].vol = 0;
      continue;
    }
    boxes.push(next);
  }

  const palette = [];
  const weights = [];
  const usedKeys = new Set();
  for (const box of boxes) {
    const w = vol(wt, box);
    if (w <= 0) continue;
    const centroid = [vol(mL, box) / w, vol(ma, box) / w, vol(mb, box) / w];
    let nearest = realColors[0], bestD = Infinity;
    for (const rc of realColors) {
      const d = lab2OklabDist2(centroid, rc.lab);
      if (d < bestD) { bestD = d; nearest = rc; }
    }
    const key = (nearest.rgb[0] << 16) | (nearest.rgb[1] << 8) | nearest.rgb[2];
    if (!usedKeys.has(key)) {
      usedKeys.add(key);
      palette.push([...nearest.rgb]);
      weights.push(w);
    }
  }
  if (!palette.length) return [lab2OklabToSrgb(0.5, 0, 0)];
  return mergeThreshold > 0 ? lab2MergePalette(palette, weights, mergeThreshold) : palette;
}

// ───────────── 고대비 소형 디테일 확장 (Contrast Expansion)

function lab2ContrastExpand(source, radius = 1, alphaThreshold = 128) {
  const r = Math.min(3, Math.max(0, radius | 0));
  if (r === 0) return { w: source.w, h: source.h, bytes: source.bytes, changed: 0 };
  const { w, h, bytes } = source;
  const n = w * h;
  const opaque = new Uint8Array(n);
  const luma = new Float32Array(n);
  const chroma = new Float32Array(n);
  const labs = new Float32Array(n * 3);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (bytes[o + 3] < alphaThreshold) continue;
    opaque[i] = 1;
    const [L, a, b] = lab2SrgbToOklab(bytes[o], bytes[o + 1], bytes[o + 2]);
    luma[i] = L;
    chroma[i] = Math.hypot(a, b);
    labs[i * 3] = L; labs[i * 3 + 1] = a; labs[i * 3 + 2] = b;
  }

  const hasColorSupport = (x, y, i) => {
    if (chroma[i] <= 0.025) return true;
    const L0 = labs[i * 3], a0 = labs[i * 3 + 1], b0 = labs[i * 3 + 2];
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (!opaque[ni]) continue;
      const d2 = (L0 - labs[ni * 3]) ** 2 + (a0 - labs[ni * 3 + 1]) ** 2 + (b0 - labs[ni * 3 + 2]) ** 2;
      if (d2 <= 0.08 * 0.08) return true;
    }
    return false;
  };

  const features = [];
  const isFeature = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!opaque[i]) continue;
    let sum = 0, cnt = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (opaque[ni]) { sum += luma[ni]; cnt++; }
    }
    if (cnt < 3) continue;
    const mean = sum / cnt;
    const L = luma[i];
    const dark = L <= 0.35 && mean - L >= 0.18;
    const light = L >= 0.80 && L - mean >= 0.18;
    if ((dark || light) && hasColorSupport(x, y, i)) {
      features.push({ x, y, i, L, dark });
      isFeature[i] = 1;
    }
  }

  const out = new Uint8ClampedArray(bytes);
  let changed = 0;
  for (const f of features) {
    const so = f.i * 4;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (!dx && !dy) continue;
      const nx = f.x + dx, ny = f.y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (!opaque[ni] || isFeature[ni]) continue;
      const diff = f.dark ? luma[ni] - f.L : f.L - luma[ni];
      if (diff < 0.12) continue;
      const no = ni * 4;
      out[no] = bytes[so];
      out[no + 1] = bytes[so + 1];
      out[no + 2] = bytes[so + 2];
      changed++;
    }
  }
  return { w, h, bytes: out, changed };
}

// ───────────── 탄성 격자(Elastic Grid) & 2단계 셀 재구성

function lab2EdgeEnergy2D(source) {
  const { w, h, bytes } = source;
  const ex = new Float32Array(w * h);
  const ey = new Float32Array(w * h);
  const diffPremul = (i0, i1) => {
    const a0 = bytes[i0 + 3] / 255, a1 = bytes[i1 + 3] / 255;
    return Math.abs(bytes[i1] * a1 - bytes[i0] * a0)
      + Math.abs(bytes[i1 + 1] * a1 - bytes[i0 + 1] * a0)
      + Math.abs(bytes[i1 + 2] * a1 - bytes[i0 + 2] * a0)
      + Math.abs(bytes[i1 + 3] - bytes[i0 + 3]);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 1; x < w; x++) {
      const i = y * w + x;
      const d = diffPremul((i - 1) * 4, i * 4);
      if (d > 10) ex[i] = Math.min(1, (d - 10) / 30);
    }
  }
  for (let y = 1; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const d = diffPremul((i - w) * 4, i * 4);
      if (d > 10) ey[i] = Math.min(1, (d - 10) / 30);
    }
  }
  return { ex, ey };
}

function lab2DpBand(profile, count, len) {
  const pitch = len / count;
  const ANCHOR = 0.5, STRETCH = 0.5;
  const minW = Math.max(1, Math.round(0.45 * pitch));
  const maxShift = Math.max(1, Math.round(0.5 * pitch));

  // 밴드 안의 경계마다 허용 좌표 구간과 지역 위상 추정
  const targets = new Float64Array(count + 1);
  for (let i = 0; i <= count; i++) targets[i] = i * pitch;

  const win = 4;
  for (let i = 1; i < count; i++) {
    const lo = Math.max(1, Math.floor((i - win) * pitch));
    const hi = Math.min(len - 1, Math.ceil((i + win) * pitch));
    let cx = 0, cy = 0, wsum = 0;
    for (let x = lo; x <= hi; x++) {
      const e = profile[x];
      if (e <= 0) continue;
      const ang = ((x / pitch) % 1) * Math.PI * 2;
      cx += e * Math.cos(ang);
      cy += e * Math.sin(ang);
      wsum += e;
    }
    if (wsum >= 0.4) {
      const r = Math.hypot(cx, cy) / wsum;
      if (r >= 0.45) {
        let phase = Math.atan2(cy, cx) / (Math.PI * 2);
        if (phase < 0) phase += 1;
        let shift = phase * pitch - (targets[i] % pitch);
        if (shift > 0.5 * pitch) shift -= pitch;
        if (shift < -0.5 * pitch) shift += pitch;
        if (Math.abs(shift) >= 0.75) targets[i] += shift;
      }
    }
  }

  const candidates = Array.from({ length: count + 1 }, (_, i) => {
    if (i === 0) return [0];
    if (i === count) return [len];
    const t = targets[i];
    const lo = Math.max(i, Math.round(t - maxShift));
    const hi = Math.min(len - (count - i), Math.round(t + maxShift));
    const arr = [];
    for (let x = lo; x <= hi; x++) arr.push(x);
    return arr.length ? arr : [Math.max(i, Math.min(len - (count - i), Math.round(t)))];
  });

  let prevScores = [0];
  const back = [];
  for (let i = 1; i <= count; i++) {
    const curCands = candidates[i], prevCands = candidates[i - 1];
    const curScores = new Float64Array(curCands.length).fill(-1e12);
    const curBack = new Int16Array(curCands.length).fill(0);
    const ti = targets[i];
    for (let ci = 0; ci < curCands.length; ci++) {
      const cur = curCands[ci];
      const edgeGain = i < count ? profile[cur] : 0;
      const anchorCost = i < count ? ANCHOR * (((cur - ti) / pitch) ** 2) : 0;
      let bestVal = -1e12, bestPi = 0;
      for (let pi = 0; pi < prevCands.length; pi++) {
        const prev = prevCands[pi];
        if (cur - prev < minW && cur > prev) {
          // 좁은 셀도 최소 1px은 허용하되 최소 폭 미만이면 약한 패널티
          const penalty = STRETCH * (((cur - prev - pitch) / pitch) ** 2) + 0.35;
          const v = prevScores[pi] - penalty;
          if (v > bestVal) { bestVal = v; bestPi = pi; }
          continue;
        }
        if (cur <= prev) continue;
        const stretchCost = STRETCH * (((cur - prev - pitch) / pitch) ** 2);
        const v = prevScores[pi] - stretchCost;
        if (v > bestVal) { bestVal = v; bestPi = pi; }
      }
      curScores[ci] = bestVal + edgeGain - anchorCost;
      curBack[ci] = bestPi;
    }
    prevScores = curScores;
    back.push(curBack);
  }

  const out = new Float64Array(count + 1);
  let idx = 0;
  for (let i = count; i >= 1; i--) {
    out[i] = candidates[i][idx];
    idx = back[i - 1][idx];
  }
  out[0] = 0;
  return out;
}

/**
 * 원본 경계선을 따라 셀 경계가 미세하게 휘는 Elastic Grid를 계산한다.
 */
function lab2BuildElasticGrid(source, cols, rows, { elastic = true } = {}) {
  const { w, h } = source;
  const xs = new Float64Array(rows * (cols + 1));
  const ys = new Float64Array(cols * (rows + 1));
  const px = w / cols, py = h / rows;

  const fillUniform = () => {
    for (let cy = 0; cy < rows; cy++) {
      const off = cy * (cols + 1);
      for (let cx = 0; cx <= cols; cx++) xs[off + cx] = cx * px;
    }
    for (let cx = 0; cx < cols; cx++) {
      const off = cx * (rows + 1);
      for (let cy = 0; cy <= rows; cy++) ys[off + cy] = cy * py;
    }
    return { cols, rows, xs, ys, moved: 0 };
  };

  if (!elastic || px < 3.0 || py < 3.0) return fillUniform();

  const { ex, ey } = lab2EdgeEnergy2D(source);
  let moved = 0;

  const profX = new Float64Array(w);
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor(cy * py), y1 = Math.max(y0 + 1, Math.floor((cy + 1) * py));
    profX.fill(0);
    for (let y = y0; y < y1; y++) {
      const rowOff = y * w;
      for (let x = 1; x < w; x++) profX[x] += ex[rowOff + x];
    }
    const inv = 1 / (y1 - y0);
    for (let x = 1; x < w; x++) profX[x] *= inv;
    const band = lab2DpBand(profX, cols, w);
    const off = cy * (cols + 1);
    for (let cx = 0; cx <= cols; cx++) {
      xs[off + cx] = band[cx];
      if (cx > 0 && cx < cols && Math.abs(band[cx] - cx * px) >= 0.5) moved++;
    }
  }

  const profY = new Float64Array(h);
  for (let cx = 0; cx < cols; cx++) {
    const x0 = Math.floor(cx * px), x1 = Math.max(x0 + 1, Math.floor((cx + 1) * px));
    profY.fill(0);
    for (let y = 1; y < h; y++) {
      let sum = 0;
      const rowOff = y * w;
      for (let x = x0; x < x1; x++) sum += ey[rowOff + x];
      profY[y] = sum / (x1 - x0);
    }
    const band = lab2DpBand(profY, rows, h);
    const off = cx * (rows + 1);
    for (let cy = 0; cy <= rows; cy++) {
      ys[off + cy] = band[cy];
      if (cy > 0 && cy < rows && Math.abs(band[cy] - cy * py) >= 0.5) moved++;
    }
  }

  return { cols, rows, xs, ys, moved };
}

// ───────────── 확장 Oklab 디더링 (Bayer 4/8 · Blue Noise · Atkinson · Floyd-Steinberg)

function lab2Dither(picture, palette, method = 'none', strength = 0.5) {
  const { w, h, bytes } = picture;
  const pal = palette?.length ? palette : [[0, 0, 0]];
  const palLab = pal.map(([r, g, b]) => lab2SrgbToOklab(r, g, b));
  const out = new Uint8ClampedArray(w * h * 4);
  const str = Math.max(0, Math.min(1, Number(strength) || 0));

  const nearestLab = (L, a, b) => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < palLab.length; i++) {
      const d = (L - palLab[i][0]) ** 2 + (a - palLab[i][1]) ** 2 + (b - palLab[i][2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  if (method === 'none' || str === 0 || (method !== 'atkinson' && method !== 'floyd-steinberg')) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      if (bytes[o + 3] < 128) continue;
      let [L, a, b] = lab2SrgbToOklab(bytes[o], bytes[o + 1], bytes[o + 2]);
      if (method === 'bayer4' && str > 0) {
        L += (LAB2_BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 0.06 * str;
      } else if (method === 'bayer8' && str > 0) {
        L += (LAB2_BAYER8[(y & 7) * 8 + (x & 7)] / 64 - 0.5) * 0.06 * str;
      } else if (method === 'blue-noise' && str > 0) {
        L += (LAB2_BLUE_NOISE_16[(y & 15) * 16 + (x & 15)] / 256 - 0.5) * 0.065 * str;
      }
      const c = pal[nearestLab(L, a, b)];
      out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
    }
    return { w, h, bytes: out };
  }

  // 경계 차단 오차 확산 (Atkinson / Serpentine Floyd-Steinberg)
  const buf = Array.from({ length: w * h }, (_, i) => {
    const o = i * 4;
    return bytes[o + 3] < 128 ? null : lab2SrgbToOklab(bytes[o], bytes[o + 1], bytes[o + 2]);
  });
  const edgeMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!buf[i]) { edgeMask[i] = 1; continue; }
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!buf[j] || lab2OklabDist2(buf[i], buf[j]) > 0.18 * 0.18) { edgeMask[i] = 1; break; }
    }
  }

  const clampErr = e => Math.max(-0.10, Math.min(0.10, e));
  const atkinsonOffsets = (dx) => [[dx, 0, 1 / 8], [dx * 2, 0, 1 / 8], [-dx, 1, 1 / 8], [0, 1, 1 / 8], [dx, 1, 1 / 8], [0, 2, 1 / 8]];
  const fsOffsets = (dx) => [[dx, 0, 7 / 16], [-dx, 1, 3 / 16], [0, 1, 5 / 16], [dx, 1, 1 / 16]];

  for (let y = 0; y < h; y++) {
    const ltr = (y & 1) === 0;
    const dx = ltr ? 1 : -1;
    const kernel = method === 'atkinson' ? atkinsonOffsets(dx) : fsOffsets(dx);
    for (let step = 0; step < w; step++) {
      const x = ltr ? step : w - 1 - step;
      const i = y * w + x;
      if (!buf[i]) continue;
      const idx = nearestLab(buf[i][0], buf[i][1], buf[i][2]);
      const c = pal[idx];
      const o = i * 4;
      out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
      if (edgeMask[i]) continue;
      const err = [
        clampErr(buf[i][0] - palLab[idx][0]) * str,
        clampErr(buf[i][1] - palLab[idx][1]) * str,
        clampErr(buf[i][2] - palLab[idx][2]) * str,
      ];
      for (const [ox, oy, weight] of kernel) {
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (edgeMask[j] || !buf[j]) continue;
        buf[j][0] += err[0] * weight;
        buf[j][1] += err[1] * weight;
        buf[j][2] += err[2] * weight;
      }
    }
  }
  return { w, h, bytes: out };
}

/**
 * Elastic Grid + 고대비 확장 + 구조/색 분리 2단계 재구성 + Oklab Wu 팔레트 + 확장 디더링 파이프라인.
 */
function lab2ElasticCompute(source, options = {}) {
  const {
    size = 100,
    colors = 24,
    elastic = true,
    contrastExpansion = 1,
    quantizer = 'wu',
    collapseBW = true,
    paletteMerge = 0.03,
    dither = 'none',
    ditherStrength = 0.5,
    customPalette = null,
    grid = null,
  } = options;

  const targetSize = Math.max(16, Math.min(250, Math.round(size)));
  const maxDim = Math.max(source.w, source.h);
  const cols = Math.max(1, Math.round((source.w / maxDim) * targetSize));
  const rows = Math.max(1, Math.round((source.h / maxDim) * targetSize));

  // 격자는 확장 전 원본에서 먼저 찾고, 셀 투표 시에는 확장본을 쓴다.
  const usedGrid = grid ?? lab2BuildElasticGrid(source, cols, rows, { elastic });
  const expanded = contrastExpansion > 0 ? lab2ContrastExpand(source, contrastExpansion) : source;

  // 1단계: 구조용 32색 라벨로 셀 내부 투표 (중간 혼합색 제거)
  const structPal = lab2OklabWuPalette(expanded, 32, { collapseBW: false, mergeThreshold: 0 });
  const structLabs = structPal.map(([r, g, b]) => lab2SrgbToOklab(r, g, b));
  const nearestCache = new Int16Array(32768).fill(-1);
  const labelOf = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (nearestCache[key] >= 0) return nearestCache[key];
    const lab = lab2SrgbToOklab(r, g, b);
    let best = 0, bestD = Infinity;
    for (let k = 0; k < structLabs.length; k++) {
      const d = lab2OklabDist2(lab, structLabs[k]);
      if (d < bestD) { bestD = d; best = k; }
    }
    nearestCache[key] = best;
    return best;
  };

  const reconBytes = new Uint8ClampedArray(cols * rows * 4);
  const src = expanded.bytes;
  const K = structPal.length;
  const votes = new Float64Array(K);
  const sumR = new Float64Array(K), sumG = new Float64Array(K), sumB = new Float64Array(K), sumW = new Float64Array(K);

  for (let cy = 0; cy < rows; cy++) {
    const xOff = cy * (cols + 1);
    for (let cx = 0; cx < cols; cx++) {
      const fx0 = usedGrid.xs[xOff + cx], fx1 = usedGrid.xs[xOff + cx + 1];
      const yOff = cx * (rows + 1);
      const fy0 = usedGrid.ys[yOff + cy], fy1 = usedGrid.ys[yOff + cy + 1];

      const x0 = Math.max(0, Math.floor(fx0)), x1 = Math.min(source.w, Math.max(x0 + 1, Math.ceil(fx1)));
      const y0 = Math.max(0, Math.floor(fy0)), y1 = Math.min(source.h, Math.max(y0 + 1, Math.ceil(fy1)));
      const cellMidX = (fx0 + fx1) * 0.5, cellHalfW = Math.max(0.5, (fx1 - fx0) * 0.5);
      const cellMidY = (fy0 + fy1) * 0.5, cellHalfH = Math.max(0.5, (fy1 - fy0) * 0.5);

      votes.fill(0); sumR.fill(0); sumG.fill(0); sumB.fill(0); sumW.fill(0);
      let opaqueWeight = 0, totalArea = 0;

      for (let y = y0; y < y1; y++) {
        const wy = Math.min(y + 1, fy1) - Math.max(y, fy0);
        if (wy <= 0) continue;
        const cyWeight = 0.25 + 0.75 * Math.max(0, 1 - Math.abs(y + 0.5 - cellMidY) / cellHalfH);
        for (let x = x0; x < x1; x++) {
          const wx = Math.min(x + 1, fx1) - Math.max(x, fx0);
          if (wx <= 0) continue;
          const area = wx * wy;
          totalArea += area;
          const o = (y * source.w + x) * 4;
          const a = src[o + 3] / 255;
          if (a <= 0) continue;
          opaqueWeight += area * a;
          const cxWeight = 0.25 + 0.75 * Math.max(0, 1 - Math.abs(x + 0.5 - cellMidX) / cellHalfW);
          const wt = area * a * cxWeight * cyWeight;
          const l = labelOf(src[o], src[o + 1], src[o + 2]);
          votes[l] += wt;
          sumR[l] += src[o] * wt;
          sumG[l] += src[o + 1] * wt;
          sumB[l] += src[o + 2] * wt;
          sumW[l] += wt;
        }
      }

      if (totalArea <= 0 || opaqueWeight < totalArea * 0.5) continue;
      let win = 0;
      for (let l = 1; l < K; l++) if (votes[l] > votes[win]) win = l;
      if (sumW[win] <= 0) continue;
      const outO = (cy * cols + cx) * 4;
      reconBytes[outO] = Math.round(sumR[win] / sumW[win]);
      reconBytes[outO + 1] = Math.round(sumG[win] / sumW[win]);
      reconBytes[outO + 2] = Math.round(sumB[win] / sumW[win]);
      reconBytes[outO + 3] = 255;
    }
  }

  const reconstructed = { w: cols, h: rows, bytes: reconBytes };
  let palette;
  if (Array.isArray(customPalette) && customPalette.length) {
    palette = customPalette;
  } else if (quantizer === 'rgb' && typeof labAutoPalette === 'function') {
    palette = labAutoPalette(reconstructed, colors);
  } else {
    palette = lab2OklabWuPalette(reconstructed, colors, { collapseBW, mergeThreshold: paletteMerge });
  }

  const picture = lab2Dither(reconstructed, palette, dither, ditherStrength);
  return { picture, palette, colors: palette.length, moved: usedGrid.moved };
}

// ───────────── 다중 탐지기 합의 · 비정수 격자 복구 (Retro-Diffusion/pixel-art-fixer 방식)

function lab2AxisProfiles(source) {
  const { w, h, bytes } = source;
  const profX = new Float64Array(w);
  const profY = new Float64Array(h);
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, a = bytes[o + 3] / 255;
    luma[i] = (0.299 * bytes[o] + 0.587 * bytes[o + 1] + 0.114 * bytes[o + 2]) * a;
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 1; x < w; x++) {
      const i = row + x;
      const o0 = (i - 1) * 4, o1 = i * 4;
      const d = Math.abs(bytes[o1] - bytes[o0]) + Math.abs(bytes[o1 + 1] - bytes[o0 + 1])
        + Math.abs(bytes[o1 + 2] - bytes[o0 + 2]) + Math.abs(bytes[o1 + 3] - bytes[o0 + 3]);
      profX[x] += d;
    }
  }
  for (let x = 1; x < w; x++) profX[x] /= h;

  for (let y = 1; y < h; y++) {
    let sum = 0;
    const r0 = (y - 1) * w, r1 = y * w;
    for (let x = 0; x < w; x++) {
      const o0 = (r0 + x) * 4, o1 = (r1 + x) * 4;
      sum += Math.abs(bytes[o1] - bytes[o0]) + Math.abs(bytes[o1 + 1] - bytes[o0 + 1])
        + Math.abs(bytes[o1 + 2] - bytes[o0 + 2]) + Math.abs(bytes[o1 + 3] - bytes[o0 + 3]);
    }
    profY[y] = sum / w;
  }
  return { profX, profY, luma };
}

function lab2SampleProfile(prof, x) {
  if (x <= 0) return prof[0];
  if (x >= prof.length - 1) return prof[prof.length - 1];
  const lo = Math.floor(x), t = x - lo;
  return prof[lo] * (1 - t) + prof[lo + 1] * t;
}

function lab2DetectAutocorr(prof, minS, maxS) {
  const n = prof.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += prof[i];
  mean /= n;
  const c = new Float64Array(n);
  let norm = 0;
  for (let i = 0; i < n; i++) { c[i] = prof[i] - mean; norm += c[i] * c[i]; }
  if (norm <= 1e-6) return null;

  const limit = Math.min(maxS, Math.floor(n / 3));
  const scores = [];
  for (let p = minS; p <= limit; p += 0.25) {
    let sum = 0, cnt = 0;
    for (let x = 0; x + p < n - 1; x++) {
      sum += c[x] * (lab2SampleProfile(prof, x + p) - mean);
      cnt++;
    }
    scores.push({ p, val: cnt ? sum / (cnt * (norm / n)) : 0 });
  }
  // 가장 작은 의미 있는 기본 주기(fundamental)를 2배 고조파보다 우선
  let maxVal = -Infinity;
  for (const s of scores) if (s.val > maxVal) maxVal = s.val;
  if (maxVal <= 0.05) return null;

  for (let i = 1; i < scores.length - 1; i++) {
    const cur = scores[i];
    if (cur.val > scores[i - 1].val && cur.val >= scores[i + 1].val && cur.val >= maxVal * 0.65) {
      return cur.p;
    }
  }
  return scores.reduce((a, b) => (b.val > a.val ? b : a)).p;
}

function lab2DetectRunlength(prof, minS, maxS) {
  // 경계 피크 간 거리를 히스토그램으로 모아 가장 일관된 기본 간격 선택
  const n = prof.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += prof[i];
  mean /= n;
  const peaks = [];
  for (let i = 1; i < n - 1; i++) {
    if (prof[i] > mean * 1.1 && prof[i] >= prof[i - 1] && prof[i] > prof[i + 1]) {
      // 포물선 보간으로 서브픽셀 피크 위치 추정
      const denom = prof[i - 1] - 2 * prof[i] + prof[i + 1];
      const off = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, 0.5 * (prof[i - 1] - prof[i + 1]) / denom)) : 0;
      peaks.push(i + off);
    }
  }
  if (peaks.length < 3) return null;
  const dists = [];
  for (let i = 1; i < peaks.length; i++) dists.push(peaks[i] - peaks[i - 1]);

  let bestP = null, bestScore = 0;
  const limit = Math.min(maxS, Math.floor(n / 3));
  for (let p = minS; p <= limit; p += 0.25) {
    let score = 0;
    for (const d of dists) {
      const k = Math.max(1, Math.round(d / p));
      if (k > 3) continue;
      const err = Math.abs(d - k * p);
      if (err < p * 0.28) score += Math.exp(-(err * err) / (0.12 * p * p)) / k;
    }
    if (score > bestScore) { bestScore = score; bestP = p; }
  }
  return bestScore > 0.5 ? bestP : null;
}

function lab2DetectSelfSim(prof, minS, maxS) {
  // 기울기 프로파일의 이동 비유사도 d(t) = mean |F(x) - F(x+t)| 를 빗(comb) 대조로 채점
  const n = prof.length;
  const limit = Math.min(maxS, Math.floor(n / 4));
  const dAt = t => {
    let sum = 0, cnt = 0;
    for (let x = 0; x + t < n - 1; x++) {
      sum += Math.abs(prof[x] - lab2SampleProfile(prof, x + t));
      cnt++;
    }
    return cnt ? sum / cnt : 0;
  };
  let bestP = null, bestScore = 0;
  for (let p = minS; p <= limit; p += 0.25) {
    let sum = 0, harms = 0;
    const kMax = Math.min(8, Math.floor((n - 2) / p));
    if (kMax < 2) continue;
    for (let k = 1; k <= kMax; k++) {
      const dOn = dAt(k * p);
      const dHalf = dAt((k - 0.5) * p);
      sum += dHalf - dOn;
      harms++;
    }
    const score = harms ? sum / harms : 0;
    if (score > bestScore) { bestScore = score; bestP = p; }
  }
  return bestScore > 0 ? bestP : null;
}

function lab2RefineStepAndPhase(source, prof, axis, pInit) {
  const len = axis === 'x' ? source.w : source.h;
  const other = axis === 'x' ? source.h : source.w;
  const bytes = source.bytes;

  const evalStep = (p) => {
    if (p < 1.8 || p > len / 2) return null;
    // 최적 위상 찾기
    let bestPhase = 0, bestEdge = -Infinity;
    const pSteps = Math.max(12, Math.round(p * 8));
    for (let si = 0; si < pSteps; si++) {
      const ph = (si / pSteps) * p;
      let edgeSum = 0, cnt = 0;
      for (let pos = ph + p; pos < len - 1; pos += p) {
        edgeSum += lab2SampleProfile(prof, pos);
        cnt++;
      }
      if (cnt && edgeSum / cnt > bestEdge) { bestEdge = edgeSum / cnt; bestPhase = ph; }
    }

    // 셀 내부 색 분산(원본 RGB 기준) + 경계 대비 측정
    const bounds = [0];
    for (let pos = bestPhase + p; pos < len - 0.5; pos += p) {
      if (pos > bounds[bounds.length - 1] + 0.5) bounds.push(pos);
    }
    bounds.push(len);
    const numCells = bounds.length - 1;
    if (numCells < 2) return null;

    let totalVar = 0, varCount = 0;
    const stepOther = Math.max(1, Math.floor(other / 48));
    for (let k = 0; k < numCells; k++) {
      const c0 = Math.ceil(bounds[k] + 0.12 * p);
      const c1 = Math.floor(bounds[k + 1] - 0.12 * p);
      const a0 = c0 < c1 ? c0 : Math.floor(bounds[k]);
      const a1 = c0 < c1 ? c1 : Math.min(len, a0 + 1);
      for (let v = 0; v < other; v += stepOther) {
        let sr = 0, sg = 0, sb = 0, sr2 = 0, sg2 = 0, sb2 = 0, n = 0;
        for (let u = a0; u < a1; u++) {
          const o = (axis === 'x' ? (v * source.w + u) : (u * source.w + v)) * 4;
          if (bytes[o + 3] < 128) continue;
          const r = bytes[o], g = bytes[o + 1], b = bytes[o + 2];
          sr += r; sg += g; sb += b;
          sr2 += r * r; sg2 += g * g; sb2 += b * b;
          n++;
        }
        if (n >= 2) {
          totalVar += (sr2 - sr * sr / n) + (sg2 - sg * sg / n) + (sb2 - sb * sb / n);
          varCount += n;
        }
      }
    }
    const meanVar = varCount ? totalVar / varCount : 0;

    // 경계 최소 백분위(하프 스텝 오검출 방지: 가짜 경계선이 섞이면 25% 지점 에너지가 크게 떨어짐)
    const edges = [];
    for (let k = 1; k < bounds.length - 1; k++) edges.push(lab2SampleProfile(prof, bounds[k]));
    edges.sort((a, b) => a - b);
    const p25Edge = edges.length ? edges[Math.floor(edges.length * 0.25)] : bestEdge;

    return { p, phase: bestPhase, meanVar, bestEdge, p25Edge };
  };

  // 후보(기본, 절반, 두배) 중 정밀 미세 조정 후 증류성 점수로 중재
  const seeds = [];
  for (const cand of pInit) {
    if (!cand || cand < 1.8) continue;
    for (const mult of [0.5, 1, 2]) {
      const sp = cand * mult;
      if (sp >= 2 && sp <= Math.min(40, len / 3)) seeds.push(sp);
    }
  }
  if (!seeds.length) return { p: Math.max(2, len / 32), phase: 0, meanVar: 999, p25Edge: 0 };

  const uniqueSeeds = [];
  for (const s of seeds) if (!uniqueSeeds.some(u => Math.abs(u - s) < 0.3)) uniqueSeeds.push(s);

  const refined = [];
  for (const seed of uniqueSeeds) {
    let best = evalStep(seed);
    for (let dp = -0.35; dp <= 0.35; dp += 0.05) {
      const r = evalStep(seed + dp);
      if (!r) continue;
      if (!best || (r.bestEdge - r.meanVar * 0.04) > (best.bestEdge - best.meanVar * 0.04)) best = r;
    }
    if (best) {
      const center = best.p;
      for (let dp = -0.04; dp <= 0.04; dp += 0.01) {
        const r = evalStep(center + dp);
        if (r && (r.bestEdge - r.meanVar * 0.04) > (best.bestEdge - best.meanVar * 0.04)) best = r;
      }
      refined.push(best);
    }
  }
  refined.sort((a, b) => a.p - b.p);

  // 오차 게이트 승격: 작은 셀의 내부 분산 바닥 근처를 유지하면서 경계 25%가 가장 튼튼한 최대 주기 선택
  const floorVar = Math.min(...refined.map(r => r.meanVar));
  const maxEdge = Math.max(...refined.map(r => r.p25Edge), 1e-6);
  let winner = refined[0];
  let bestCombined = -Infinity;
  for (const r of refined) {
    const varJump = r.meanVar - floorVar;
    // 셀 내부 색 분산이 급격히 치솟는 2x 오답은 제외
    if (varJump > 220 && r !== refined[0]) continue;
    const score = (r.p25Edge / maxEdge) * 2.0 + (r.bestEdge / Math.max(winner.bestEdge, 1e-6)) * 0.5 - varJump * 0.006;
    if (score > bestCombined) { bestCombined = score; winner = r; }
  }
  return winner;
}

/**
 * 3종 독립 탐지기(자기상관 · 런렝스 · 이동 비유사도) 합의와 내부 분산 중재로 비정수 도트 격자를 찾는다.
 */
function lab2DetectGridConsensus(source, { minStep = 2, maxStep = 40 } = {}) {
  const { profX, profY } = lab2AxisProfiles(source);

  const analyzeAxis = (prof, axis) => {
    const d1 = lab2DetectAutocorr(prof, minStep, maxStep);
    const d2 = lab2DetectRunlength(prof, minStep, maxStep);
    const d3 = lab2DetectSelfSim(prof, minStep, maxStep);
    const ests = [['autocorr', d1], ['runlength', d2], ['selfsim', d3]].filter(([, v]) => v !== null);

    // 4% 오차 내 합의 확인
    const agreed = [];
    for (let i = 0; i < ests.length; i++) {
      for (let j = i + 1; j < ests.length; j++) {
        const a = ests[i][1], b = ests[j][1];
        if (Math.abs(a - b) / Math.max(a, b) <= 0.04) {
          if (!agreed.includes(ests[i][0])) agreed.push(ests[i][0]);
          if (!agreed.includes(ests[j][0])) agreed.push(ests[j][0]);
        }
      }
    }

    const best = lab2RefineStepAndPhase(source, prof, axis, ests.map(([, v]) => v));
    return { best, agreed, detectors: { autocorr: d1, runlength: d2, selfsim: d3 } };
  };

  const rx = analyzeAxis(profX, 'x');
  const ry = analyzeAxis(profY, 'y');

  // 정사각 픽셀 가능성이 높으면 두 축 간 4% 이내 차이 시 정밀 평균으로 안정화
  let stepX = rx.best.p, stepY = ry.best.p;
  if (Math.abs(stepX - stepY) / Math.max(stepX, stepY) <= 0.04) {
    const avg = (stepX + stepY) * 0.5;
    stepX = stepY = avg;
  }

  const cols = Math.max(1, Math.round(source.w / stepX));
  const rows = Math.max(1, Math.round(source.h / stepY));
  const agreedNames = rx.agreed.length >= ry.agreed.length ? rx.agreed : ry.agreed;
  const consensus = agreedNames.length >= 2 ? `fast:${agreedNames.join('+')}` : 'arbitrated';
  const confidence = agreedNames.length >= 3 ? 'high' : agreedNames.length === 2 ? 'medium' : 'low';

  return {
    stepX: Number(stepX.toFixed(4)),
    stepY: Number(stepY.toFixed(4)),
    phaseX: Number(rx.best.phase.toFixed(4)),
    phaseY: Number(ry.best.phase.toFixed(4)),
    cols,
    rows,
    consensus,
    confidence,
    detectors: { x: rx.detectors, y: ry.detectors },
  };
}

/**
 * 탐지된(또는 직접 지정한) 비정수 격자 위에서 구조 투표 + 비양자화 원본 색 복원 2단계 재구성을 수행한다.
 */
function lab2FixGrid(source, { manualStep = 0, colors = 0, quantizer = 'wu', collapseBW = false } = {}) {
  let info;
  if (manualStep >= 2) {
    const { profX, profY } = lab2AxisProfiles(source);
    const rx = lab2RefineStepAndPhase(source, profX, 'x', [manualStep]);
    const ry = lab2RefineStepAndPhase(source, profY, 'y', [manualStep]);
    info = {
      stepX: Number(manualStep.toFixed(4)),
      stepY: Number(manualStep.toFixed(4)),
      phaseX: Number(rx.phase.toFixed(4)),
      phaseY: Number(ry.phase.toFixed(4)),
      cols: Math.max(1, Math.round(source.w / manualStep)),
      rows: Math.max(1, Math.round(source.h / manualStep)),
      consensus: 'manual',
      confidence: 'high',
    };
  } else {
    info = lab2DetectGridConsensus(source);
  }

  const { stepX, stepY, phaseX, phaseY } = info;
  const xBounds = [0];
  let firstX = phaseX > stepX * 0.45 ? phaseX - stepX : phaseX;
  for (let x = firstX + stepX; x < source.w - stepX * 0.35; x += stepX) {
    if (x > 0.5) xBounds.push(x);
  }
  xBounds.push(source.w);

  const yBounds = [0];
  let firstY = phaseY > stepY * 0.45 ? phaseY - stepY : phaseY;
  for (let y = firstY + stepY; y < source.h - stepY * 0.35; y += stepY) {
    if (y > 0.5) yBounds.push(y);
  }
  yBounds.push(source.h);

  const cols = xBounds.length - 1;
  const rows = yBounds.length - 1;
  const xs = new Float64Array(rows * (cols + 1));
  const ys = new Float64Array(cols * (rows + 1));
  for (let r = 0; r < rows; r++) for (let c = 0; c <= cols; c++) xs[r * (cols + 1) + c] = xBounds[c];
  for (let c = 0; c < cols; c++) for (let r = 0; r <= rows; r++) ys[c * (rows + 1) + r] = yBounds[r];

  // 셀 가운데 60% 영역 위주 투표용 구조 계산
  const structPal = lab2OklabWuPalette(source, 32, { collapseBW: false, mergeThreshold: 0 });
  const structLabs = structPal.map(([r, g, b]) => lab2SrgbToOklab(r, g, b));
  const nearestCache = new Int16Array(32768).fill(-1);
  const labelOf = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (nearestCache[key] >= 0) return nearestCache[key];
    const lab = lab2SrgbToOklab(r, g, b);
    let best = 0, bestD = Infinity;
    for (let k = 0; k < structLabs.length; k++) {
      const d = lab2OklabDist2(lab, structLabs[k]);
      if (d < bestD) { bestD = d; best = k; }
    }
    nearestCache[key] = best;
    return best;
  };

  const outBytes = new Uint8ClampedArray(cols * rows * 4);
  const src = source.bytes;
  const K = structPal.length;
  const votes = new Float64Array(K);
  const sumR = new Float64Array(K), sumG = new Float64Array(K), sumB = new Float64Array(K), sumW = new Float64Array(K);

  for (let cy = 0; cy < rows; cy++) {
    const fy0 = yBounds[cy], fy1 = yBounds[cy + 1], hSpan = fy1 - fy0;
    const iy0 = hSpan >= 3 ? fy0 + hSpan * 0.18 : fy0;
    const iy1 = hSpan >= 3 ? fy1 - hSpan * 0.18 : fy1;
    const y0 = Math.max(0, Math.floor(iy0)), y1 = Math.min(source.h, Math.max(y0 + 1, Math.ceil(iy1)));

    for (let cx = 0; cx < cols; cx++) {
      const fx0 = xBounds[cx], fx1 = xBounds[cx + 1], wSpan = fx1 - fx0;
      const ix0 = wSpan >= 3 ? fx0 + wSpan * 0.18 : fx0;
      const ix1 = wSpan >= 3 ? fx1 - wSpan * 0.18 : fx1;
      const x0 = Math.max(0, Math.floor(ix0)), x1 = Math.min(source.w, Math.max(x0 + 1, Math.ceil(ix1)));

      votes.fill(0); sumR.fill(0); sumG.fill(0); sumB.fill(0); sumW.fill(0);
      let opaqueArea = 0, totalArea = 0;
      for (let y = y0; y < y1; y++) {
        const wy = Math.min(y + 1, iy1) - Math.max(y, iy0);
        if (wy <= 0) continue;
        for (let x = x0; x < x1; x++) {
          const wx = Math.min(x + 1, ix1) - Math.max(x, ix0);
          if (wx <= 0) continue;
          const area = wx * wy;
          totalArea += area;
          const o = (y * source.w + x) * 4;
          const a = src[o + 3] / 255;
          if (a <= 0) continue;
          opaqueArea += area * a;
          const wt = area * a;
          const l = labelOf(src[o], src[o + 1], src[o + 2]);
          votes[l] += wt;
          sumR[l] += src[o] * wt;
          sumG[l] += src[o + 1] * wt;
          sumB[l] += src[o + 2] * wt;
          sumW[l] += wt;
        }
      }
      if (totalArea <= 0 || opaqueArea < totalArea * 0.5) continue;
      let win = 0;
      for (let l = 1; l < K; l++) if (votes[l] > votes[win]) win = l;
      if (sumW[win] <= 0) continue;
      const outO = (cy * cols + cx) * 4;
      outBytes[outO] = Math.round(sumR[win] / sumW[win]);
      outBytes[outO + 1] = Math.round(sumG[win] / sumW[win]);
      outBytes[outO + 2] = Math.round(sumB[win] / sumW[win]);
      outBytes[outO + 3] = 255;
    }
  }

  let picture = { w: cols, h: rows, bytes: outBytes };
  let usedColors = 0;
  if (colors >= 2) {
    const pal = quantizer === 'rgb' && typeof labAutoPalette === 'function'
      ? labAutoPalette(picture, colors)
      : lab2OklabWuPalette(picture, colors, { collapseBW, mergeThreshold: 0.025 });
    picture = lab2Dither(picture, pal, 'none', 0);
    usedColors = pal.length;
  } else {
    const seen = new Set();
    for (let i = 0; i < outBytes.length; i += 4) {
      if (outBytes[i + 3] >= 128) seen.add((outBytes[i] << 16) | (outBytes[i + 1] << 8) | outBytes[i + 2]);
    }
    usedColors = seen.size;
  }

  return {
    picture,
    cols,
    rows,
    stepX,
    stepY,
    phaseX,
    phaseY,
    consensus: info.consensus,
    confidence: info.confidence,
    colors: usedColors,
  };
}

// ───────────── 격자 보존 AI 부분 리터치 도구 엔진 (EYamanS/texel-studio 방식)

const LAB2_AI_OPS = new Set([
  'draw_pixel',
  'draw_pixels',
  'draw_line',
  'fill_rect',
  'flood_fill',
  'color_swap',
  'erase_pixel',
]);

function lab2BuildAiRetouchPrompt({ w, h, paletteHex = [], instruction = '', lockPalette = true }) {
  const palText = paletteHex.length ? paletteHex.join(', ') : 'existing image colors';
  return [
    'You are an expert pixel artist editing an existing pixel-art sprite using deterministic pixel tools.',
    `Canvas size: width=${w} (x: 0..${w - 1}), height=${h} (y: 0..${h - 1}), origin (0,0) is top-left.`,
    `User request: ${instruction}`,
    `Palette (${lockPalette ? 'STRICT: use ONLY these hex colors' : 'prefer these colors'}): ${palText}`,
    'Image 1 has a coordinate ruler every 8px/10px so you can read exact (x, y) pixel positions.',
    'Return ONLY valid JSON with no markdown or commentary:',
    '{"note":"short Korean summary","ops":[...]}',
    'Allowed ops:',
    '- {"op":"draw_pixel","x":12,"y":18,"color":"#ffffff"}',
    '- {"op":"draw_pixels","points":[[12,18],[13,18]],"color":"#ffffff"}',
    '- {"op":"draw_line","x0":10,"y0":10,"x1":14,"y1":10,"color":"#1d1514"}',
    '- {"op":"fill_rect","x":10,"y":10,"w":3,"h":2,"color":"#1d1514"}',
    '- {"op":"flood_fill","x":10,"y":10,"color":"#ff0000"}',
    '- {"op":"color_swap","from":"#112233","to":"#445566"}',
    '- {"op":"erase_pixel","x":5,"y":5}',
    'Keep edits surgical and preserve untouched areas of the sprite.',
  ].join('\n');
}

function lab2ParseAiOps(rawText) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return { note: '', ops: [], dropped: 0 };
  let candidate = raw;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidate = fenced[1].trim();
  const objStart = candidate.indexOf('{');
  const arrStart = candidate.indexOf('[');
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) {
    const objEnd = candidate.lastIndexOf('}');
    if (objEnd > objStart) candidate = candidate.slice(objStart, objEnd + 1);
  } else if (arrStart >= 0) {
    const arrEnd = candidate.lastIndexOf(']');
    if (arrEnd > arrStart) candidate = candidate.slice(arrStart, arrEnd + 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new Error('AI 리터치 JSON 형식을 읽지 못했습니다.');
  }
  const rawOps = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.ops) ? parsed.ops : [];
  const note = typeof parsed?.note === 'string' ? parsed.note : '';
  const ops = [];
  let dropped = 0;
  for (const item of rawOps) {
    if (!item || typeof item !== 'object' || !LAB2_AI_OPS.has(item.op)) { dropped++; continue; }
    if (ops.length >= 200) { dropped++; continue; }
    ops.push(item);
  }
  return { note, ops, dropped };
}

function lab2ParseHexRgba(hex) {
  const m = String(hex ?? '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
}

/** AI 도구 명령 목록을 픽셀 단위로 실행하고 Undo 가능한 diff를 돌려준다. */
function lab2ApplyAiOps(picture, ops, { lockPalette = false, palette = null } = {}) {
  const { w, h } = picture;
  const beforeBytes = picture.bytes;
  const bytes = new Uint8ClampedArray(beforeBytes);
  const clampX = x => Math.max(0, Math.min(w - 1, Math.round(Number(x) || 0)));
  const clampY = y => Math.max(0, Math.min(h - 1, Math.round(Number(y) || 0)));

  const palRgb = Array.isArray(palette) && palette.length ? palette : null;
  const palLab = palRgb ? palRgb.map(([r, g, b]) => lab2SrgbToOklab(r, g, b)) : null;

  const resolveColor = hex => {
    const rgba = lab2ParseHexRgba(hex);
    if (!rgba) return null;
    if (!lockPalette || !palLab) return rgba;
    const lab = lab2SrgbToOklab(rgba[0], rgba[1], rgba[2]);
    let best = 0, bestD = Infinity;
    for (let i = 0; i < palLab.length; i++) {
      const d = lab2OklabDist2(lab, palLab[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return [palRgb[best][0], palRgb[best][1], palRgb[best][2], 255];
  };

  const setPx = (x, y, rgba) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    bytes[o] = rgba[0]; bytes[o + 1] = rgba[1]; bytes[o + 2] = rgba[2]; bytes[o + 3] = rgba[3];
  };

  let appliedOps = 0;
  for (const op of ops ?? []) {
    if (!op || !LAB2_AI_OPS.has(op.op)) continue;
    if (op.op === 'draw_pixel') {
      const c = resolveColor(op.color);
      if (!c) continue;
      setPx(clampX(op.x), clampY(op.y), c);
      appliedOps++;
    } else if (op.op === 'draw_pixels') {
      const c = resolveColor(op.color);
      if (!c || !Array.isArray(op.points)) continue;
      for (const pt of op.points) {
        if (Array.isArray(pt) && pt.length >= 2) setPx(clampX(pt[0]), clampY(pt[1]), c);
        else if (pt && typeof pt === 'object') setPx(clampX(pt.x), clampY(pt.y), c);
      }
      appliedOps++;
    } else if (op.op === 'draw_line') {
      const c = resolveColor(op.color);
      if (!c) continue;
      let x0 = clampX(op.x0), y0 = clampY(op.y0);
      const x1 = clampX(op.x1), y1 = clampY(op.y1);
      const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
      const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      for (;;) {
        setPx(x0, y0, c);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
      appliedOps++;
    } else if (op.op === 'fill_rect') {
      const c = resolveColor(op.color);
      if (!c) continue;
      const rx = clampX(op.x), ry = clampY(op.y);
      const rw = Math.max(1, Math.min(w - rx, Math.round(Number(op.w) || 1)));
      const rh = Math.max(1, Math.min(h - ry, Math.round(Number(op.h) || 1)));
      for (let dy = 0; dy < rh; dy++) for (let dx = 0; dx < rw; dx++) setPx(rx + dx, ry + dy, c);
      appliedOps++;
    } else if (op.op === 'flood_fill') {
      const c = resolveColor(op.color);
      if (!c) continue;
      const sx = clampX(op.x), sy = clampY(op.y), so = (sy * w + sx) * 4;
      const tr = bytes[so], tg = bytes[so + 1], tb = bytes[so + 2], ta = bytes[so + 3];
      if (tr === c[0] && tg === c[1] && tb === c[2] && ta === c[3]) continue;
      const seen = new Uint8Array(w * h);
      const queue = [sy * w + sx];
      seen[queue[0]] = 1;
      for (let q = 0; q < queue.length; q++) {
        const idx = queue[q], x = idx % w, y = (idx / w) | 0, o = idx * 4;
        if (bytes[o] !== tr || bytes[o + 1] !== tg || bytes[o + 2] !== tb || bytes[o + 3] !== ta) continue;
        bytes[o] = c[0]; bytes[o + 1] = c[1]; bytes[o + 2] = c[2]; bytes[o + 3] = c[3];
        if (x > 0 && !seen[idx - 1]) { seen[idx - 1] = 1; queue.push(idx - 1); }
        if (x + 1 < w && !seen[idx + 1]) { seen[idx + 1] = 1; queue.push(idx + 1); }
        if (y > 0 && !seen[idx - w]) { seen[idx - w] = 1; queue.push(idx - w); }
        if (y + 1 < h && !seen[idx + w]) { seen[idx + w] = 1; queue.push(idx + w); }
      }
      appliedOps++;
    } else if (op.op === 'color_swap') {
      const from = lab2ParseHexRgba(op.from), to = resolveColor(op.to);
      if (!from || !to) continue;
      for (let o = 0; o < bytes.length; o += 4) {
        if (bytes[o + 3] >= 128 && bytes[o] === from[0] && bytes[o + 1] === from[1] && bytes[o + 2] === from[2]) {
          bytes[o] = to[0]; bytes[o + 1] = to[1]; bytes[o + 2] = to[2]; bytes[o + 3] = to[3];
        }
      }
      appliedOps++;
    } else if (op.op === 'erase_pixel') {
      setPx(clampX(op.x), clampY(op.y), [0, 0, 0, 0]);
      appliedOps++;
    }
  }

  const changes = [];
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (bytes[o] !== beforeBytes[o] || bytes[o + 1] !== beforeBytes[o + 1]
      || bytes[o + 2] !== beforeBytes[o + 2] || bytes[o + 3] !== beforeBytes[o + 3]) {
      changes.push({
        i,
        before: [beforeBytes[o], beforeBytes[o + 1], beforeBytes[o + 2], beforeBytes[o + 3]],
        after: [bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]],
      });
    }
  }

  return {
    picture: { w, h, bytes },
    changes,
    appliedOps,
    changedPixels: changes.length,
  };
}

function lab2UndoAiChanges(picture, changes, reverse = true) {
  const bytes = new Uint8ClampedArray(picture.bytes);
  for (const ch of changes ?? []) {
    const o = ch.i * 4;
    const vals = reverse ? ch.before : ch.after;
    bytes[o] = vals[0]; bytes[o + 1] = vals[1]; bytes[o + 2] = vals[2]; bytes[o + 3] = vals[3];
  }
  return { w: picture.w, h: picture.h, bytes };
}
