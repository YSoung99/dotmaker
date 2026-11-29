// 실험 탭(베타) 추가 알고리즘(순수 계산): 화면과 작업자가 함께 쓴다(SHARED).
// - labKuwahara: 질감 정리(경계선을 지키는 Kuwahara 평탄화)
// - labPixelOE: 대비 인식 윤곽 강조 + 축소 (KohakuBlueleaf/PixelOE 방식 응용)
// - labDetectGrid1D / labSnapGrid: 숨은 도트 격자 간격·어긋남 자동 감지 및 중앙 모드 복원
// - labQuantizeDither: Bayer 2×2 / 4×4 오더드 디더링 팔레트 양자화
// - labCleanDoubles: 계단(L-코너 겹픽셀) 정리
// - labSelOut: 광원 방향(좌상단) 유채색 윤곽선(Selective Outlining)

const LAB_BAYER2 = [
  [0, 2],
  [3, 1],
];
const LAB_BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** 질감 정리(Kuwahara): 2D 누적합으로 경계선은 또렷하게 두고 면 안의 붓질·노이즈를 평탄화한다. */
function labKuwahara(source, radius = 2) {
  const { w, h, bytes: src } = source;
  const out = new Uint8ClampedArray(src);
  const pw = w + 1, size = pw * (h + 1);
  const cnt = new Int32Array(size);
  const sumR = new Uint32Array(size), sumG = new Uint32Array(size), sumB = new Uint32Array(size);
  const sumL = new Float64Array(size), sumL2 = new Float64Array(size);

  for (let y = 0; y < h; y++) {
    let rc = 0, rr = 0, rg = 0, rb = 0, rl = 0, rl2 = 0;
    const rowSrc = y * w, rowPrev = y * pw, rowCur = (y + 1) * pw;
    for (let x = 0; x < w; x++) {
      const i = (rowSrc + x) * 4;
      if (src[i + 3] >= 128) {
        const r = src[i], g = src[i + 1], b = src[i + 2];
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        rc++; rr += r; rg += g; rb += b; rl += l; rl2 += l * l;
      }
      const idx = rowCur + x + 1, up = rowPrev + x + 1;
      cnt[idx] = cnt[up] + rc;
      sumR[idx] = sumR[up] + rr;
      sumG[idx] = sumG[up] + rg;
      sumB[idx] = sumB[up] + rb;
      sumL[idx] = sumL[up] + rl;
      sumL2[idx] = sumL2[up] + rl2;
    }
  }

  for (let y = 0; y < h; y++) {
    const yLo = y - radius < 0 ? 0 : y - radius;
    const yHi = y + radius >= h ? h - 1 : y + radius;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (src[o + 3] < 128) continue;
      const xLo = x - radius < 0 ? 0 : x - radius;
      const xHi = x + radius >= w ? w - 1 : x + radius;

      let bestVar = Infinity, bestR = src[o], bestG = src[o + 1], bestB = src[o + 2];
      // 4개의 겹치는 사분면: [xLo..x], [x..xHi] × [yLo..y], [y..yHi]
      for (let q = 0; q < 4; q++) {
        const ax = (q & 1) ? x : xLo;
        const bx = ((q & 1) ? xHi : x) + 1;
        const ay = (q & 2) ? y : yLo;
        const by = ((q & 2) ? yHi : y) + 1;
        const i11 = by * pw + bx, i01 = ay * pw + bx, i10 = by * pw + ax, i00 = ay * pw + ax;
        const n = cnt[i11] - cnt[i01] - cnt[i10] + cnt[i00];
        if (n <= 0) continue;
        const lSum = sumL[i11] - sumL[i01] - sumL[i10] + sumL[i00];
        const l2Sum = sumL2[i11] - sumL2[i01] - sumL2[i10] + sumL2[i00];
        const meanL = lSum / n;
        const variance = l2Sum / n - meanL * meanL;
        if (variance < bestVar) {
          bestVar = variance;
          bestR = Math.round((sumR[i11] - sumR[i01] - sumR[i10] + sumR[i00]) / n);
          bestG = Math.round((sumG[i11] - sumG[i01] - sumG[i10] + sumG[i00]) / n);
          bestB = Math.round((sumB[i11] - sumB[i01] - sumB[i10] + sumB[i00]) / n);
        }
      }
      out[o] = bestR; out[o + 1] = bestG; out[o + 2] = bestB;
    }
  }
  return { w, h, bytes: out };
}

/**
 * PixelOE (대비 인식 윤곽 강조 + 축소):
 * 1) 축소 전에 국소 평균 밝기 대비가 큰 어두운 선·밝은 하이라이트를 살짝 넓혀 작은 크기에서 뭉개지지 않게 한다.
 * 2) 칸 안의 중앙값 밝기와 최소/최대 밝기 차가 크면 대비 쪽 실제 픽셀 색을 선택해 선명도를 유지한다.
 */
function labPixelOE(source, wanted, strength = 2) {
  const sw = source.w, sh = source.h, src = source.bytes;
  const scale = Math.max(wanted, Math.max(sw, sh) / LAB_MAX_SIDE);
  const w = Math.max(1, Math.round(sw / scale)), h = Math.max(1, Math.round(sh / scale));
  const total = sw * sh;

  const luma = new Float32Array(total);
  const opaque = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (src[i + 3] >= 128) {
      opaque[p] = 1;
      luma[p] = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
    }
  }

  // 1단계: 대비 인식 윤곽 확장 (축소 비율이 충분할 때만)
  let work = src;
  let workLuma = luma;
  let ctxMean = luma;
  if (scale > 1.25) {
    const factors = [0, 0.20, 0.30, 0.45];
    const blends = [0, 0.65, 0.85, 1.0];
    const r = Math.max(1, Math.min(strength >= 3 ? 3 : 2, Math.round(scale * (factors[strength] ?? 0.30))));
    const blendStrength = blends[strength] ?? 0.85;

    // 2D 분리 가능 최소/최대 밝기 픽셀 인덱스 (원본 색상을 그대로 참조해 색 번짐 방지)
    const hMinIdx = new Int32Array(total).fill(-1);
    const hMaxIdx = new Int32Array(total).fill(-1);
    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      for (let x = 0; x < sw; x++) {
        const u0 = x - r < 0 ? 0 : x - r;
        const u1 = x + r >= sw ? sw - 1 : x + r;
        let minL = Infinity, maxL = -Infinity, minP = -1, maxP = -1;
        for (let u = u0; u <= u1; u++) {
          const p = row + u;
          if (!opaque[p]) continue;
          const l = luma[p];
          if (l < minL) { minL = l; minP = p; }
          if (l > maxL) { maxL = l; maxP = p; }
        }
        hMinIdx[row + x] = minP;
        hMaxIdx[row + x] = maxP;
      }
    }

    const erodeIdx = new Int32Array(total).fill(-1);
    const dilateIdx = new Int32Array(total).fill(-1);
    for (let y = 0; y < sh; y++) {
      const v0 = y - r < 0 ? 0 : y - r;
      const v1 = y + r >= sh ? sh - 1 : y + r;
      for (let x = 0; x < sw; x++) {
        let minL = Infinity, maxL = -Infinity, minP = -1, maxP = -1;
        for (let v = v0; v <= v1; v++) {
          const rowP = v * sw + x;
          const hpMin = hMinIdx[rowP];
          if (hpMin >= 0 && luma[hpMin] < minL) { minL = luma[hpMin]; minP = hpMin; }
          const hpMax = hMaxIdx[rowP];
          if (hpMax >= 0 && luma[hpMax] > maxL) { maxL = luma[hpMax]; maxP = hpMax; }
        }
        erodeIdx[y * sw + x] = minP;
        dilateIdx[y * sw + x] = maxP;
      }
    }

    // 국소 평균 밝기용 2D 누적합
    const pw = sw + 1, pSize = pw * (sh + 1);
    const sumL = new Float64Array(pSize), cntO = new Int32Array(pSize);
    for (let y = 0; y < sh; y++) {
      let rl = 0, rc = 0;
      const row = y * sw, rowPrev = y * pw, rowCur = (y + 1) * pw;
      for (let x = 0; x < sw; x++) {
        const p = row + x;
        if (opaque[p]) { rl += luma[p]; rc++; }
        const idx = rowCur + x + 1, up = rowPrev + x + 1;
        sumL[idx] = sumL[up] + rl;
        cntO[idx] = cntO[up] + rc;
      }
    }

    const cr = Math.max(3, Math.min(10, Math.round(scale * 1.1)));
    const expanded = new Uint8ClampedArray(src.length);
    const expandedLuma = new Float32Array(total);
    ctxMean = new Float32Array(total);
    for (let y = 0; y < sh; y++) {
      const ay = y - cr < 0 ? 0 : y - cr;
      const by = (y + cr >= sh ? sh - 1 : y + cr) + 1;
      for (let x = 0; x < sw; x++) {
        const p = y * sw + x, i = p * 4;
        if (!opaque[p]) {
          expanded[i] = src[i]; expanded[i + 1] = src[i + 1]; expanded[i + 2] = src[i + 2]; expanded[i + 3] = src[i + 3];
          continue;
        }
        const ax = x - cr < 0 ? 0 : x - cr;
        const bx = (x + cr >= sw ? sw - 1 : x + cr) + 1;
        const i11 = by * pw + bx, i01 = ay * pw + bx, i10 = by * pw + ax, i00 = ay * pw + ax;
        const n = cntO[i11] - cntO[i01] - cntO[i10] + cntO[i00];
        const meanL = n > 0 ? (sumL[i11] - sumL[i01] - sumL[i10] + sumL[i00]) / n : luma[p];
        ctxMean[p] = meanL;

        const eIdx = erodeIdx[p], dIdx = dilateIdx[p];
        const minL = eIdx >= 0 ? luma[eIdx] : luma[p];
        const maxL = dIdx >= 0 ? luma[dIdx] : luma[p];
        const darkGap = Math.max(0, meanL - minL);
        const brightGap = meanL < 105 ? Math.max(0, maxL - meanL) : 0;
        const wErode = Math.min(1, Math.max(0, (darkGap - 22) / 115)) * blendStrength;
        const wDilate = Math.min(1, Math.max(0, (brightGap - 30) / 115)) * blendStrength;

        let rr = src[i], gg = src[i + 1], bb = src[i + 2];
        if (wErode > wDilate && wErode > 0.05 && eIdx >= 0) {
          const ei = eIdx * 4;
          rr = Math.round(rr + (src[ei] - rr) * wErode);
          gg = Math.round(gg + (src[ei + 1] - gg) * wErode);
          bb = Math.round(bb + (src[ei + 2] - bb) * wErode);
        } else if (wDilate > 0.05 && dIdx >= 0) {
          const di = dIdx * 4;
          rr = Math.round(rr + (src[di] - rr) * wDilate);
          gg = Math.round(gg + (src[di + 1] - gg) * wDilate);
          bb = Math.round(bb + (src[di + 2] - bb) * wDilate);
        }
        expanded[i] = rr; expanded[i + 1] = gg; expanded[i + 2] = bb; expanded[i + 3] = src[i + 3];
        expandedLuma[p] = 0.299 * rr + 0.587 * gg + 0.114 * bb;
      }
    }
    work = expanded;
    workLuma = expandedLuma;
  }

  // 2단계: 대비 인식 다운스케일링
  const out = new Uint8ClampedArray(w * h * 4);
  const hist = new Int32Array(256);
  const threshold = strength === 1 ? 38 : strength === 3 ? 20 : 28;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sh / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sh / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sw / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sw / w));
      const area = (y1 - y0) * (x1 - x0);
      hist.fill(0);
      let count = 0, minL = Infinity, maxL = -Infinity, minIdx = -1, maxIdx = -1, ctxSum = 0;
      for (let v = y0; v < y1; v++) {
        const row = v * sw;
        for (let u = x0; u < x1; u++) {
          const p = row + u;
          if (!opaque[p]) continue;
          count++;
          ctxSum += ctxMean[p];
          const l = workLuma[p];
          const bin = Math.min(255, Math.max(0, Math.round(l)));
          hist[bin]++;
          if (l < minL) { minL = l; minIdx = p; }
          if (l > maxL) { maxL = l; maxIdx = p; }
        }
      }
      if (count * 2 < area || count === 0) continue;

      // 히스토그램으로 중앙값 밝기 찾기
      const midTarget = (count + 1) >> 1;
      let acc = 0, medL = 128;
      for (let b = 0; b < 256; b++) {
        acc += hist[b];
        if (acc >= midTarget) { medL = b; break; }
      }
      let medIdx = minIdx, medDiff = Infinity, darkHits = 0, brightHits = 0;
      for (let v = y0; v < y1; v++) {
        const row = v * sw;
        for (let u = x0; u < x1; u++) {
          const p = row + u;
          if (!opaque[p]) continue;
          const wl = workLuma[p];
          if (wl <= minL + 22) darkHits++;
          if (wl >= maxL - 22) brightHits++;
          const diff = Math.abs(wl - medL);
          if (diff < medDiff) { medDiff = diff; medIdx = p; }
        }
      }

      // 국소 문맥 평균·점유율을 함께 봐서 어두운 선과 어두운 면 속 하이라이트만 또렷이 살린다.
      const localMean = ctxSum / count;
      const darkOutlier = localMean - minL, brightOutlier = maxL - localMean;
      const dMin = medL - minL, dMax = maxL - medL;
      let chosen = medIdx;
      if (dMin >= threshold && darkOutlier >= brightOutlier * 1.15 && darkHits * 8 >= count) chosen = minIdx;
      else if (localMean < 105 && dMax >= threshold * 1.3 && brightOutlier >= darkOutlier * 1.15 && brightHits * 8 >= count) chosen = maxIdx;

      const si = chosen * 4, di = (y * w + x) * 4;
      out[di] = work[si]; out[di + 1] = work[si + 1]; out[di + 2] = work[si + 2]; out[di + 3] = 255;
    }
  }
  return { w, h, bytes: out, scale, kept: 0 };
}

/**
 * 1D 에지 프로파일에서 주기적인 격자 간격(period)과 시작 어긋남(phase)을 찾는다.
 * profile[i]는 인덱스 i-1과 i 사이의 색상 변화량(1 <= i < len).
 */
function labDetectGrid1D(profile, len, minP = 2, maxP = 32) {
  const hi = Math.min(maxP, Math.floor(len / 8));
  if (hi < minP || len < 16) return { period: 0, phase: 0, confidence: 0 };

  let sumAll = 0;
  for (let i = 1; i < len; i++) sumAll += profile[i];
  const meanProfile = sumAll / (len - 1);
  if (!(meanProfile > 1e-3)) return { period: 0, phase: 0, confidence: 0 };

  const evalCandidate = (p, phase) => {
    let bSum = 0, bCnt = 0, mSum = 0, mCnt = 0;
    const useThirds = p >= 5;
    for (let k = 0; ; k++) {
      const start = phase + k * p;
      if (start >= len - 1) break;
      const bIdx = Math.round(start);
      if (bIdx >= 1 && bIdx < len) { bSum += profile[bIdx]; bCnt++; }
      // 3배수(홀수 고조파) 오검출을 막기 위해 p >= 5에서는 1/3, 1/2, 2/3 지점을 함께 본다.
      if (useThirds) {
        for (const t of [1 / 3, 0.5, 2 / 3]) {
          const mIdx = Math.round(start + t * p);
          if (mIdx >= 1 && mIdx < len) { mSum += profile[mIdx]; mCnt++; }
        }
      } else {
        const mIdx = Math.round(start + 0.5 * p);
        if (mIdx >= 1 && mIdx < len) { mSum += profile[mIdx]; mCnt++; }
      }
    }
    if (bCnt < 3 || mCnt === 0) return -Infinity;
    return bSum / bCnt - mSum / mCnt;
  };

  const candidates = [];
  for (let p = minP; p <= hi; p++) {
    let bestPhaseForP = 0, bestScoreForP = -Infinity;
    for (let ph = 0; ph < p; ph++) {
      const sc = evalCandidate(p, ph);
      if (sc > bestScoreForP) { bestScoreForP = sc; bestPhaseForP = ph; }
    }
    candidates.push({ p, phase: bestPhaseForP, score: bestScoreForP });
  }

  let top = candidates[0];
  for (const c of candidates) if (c.score > top.score) top = c;
  if (!(top.score > 0)) return { period: 0, phase: 0, confidence: 0 };

  // 정수 배수 고조파(예: 2p, 3p, 5p)가 미세하게 앞설 때 진짜 작은 기본 주기를 우선한다.
  let baseP = top.p, basePhase = top.phase;
  for (const div of [5, 4, 3, 2]) {
    const sub = Math.round(top.p / div);
    if (sub >= minP && Math.abs(sub * div - top.p) <= 0.5) {
      const found = candidates.find(c => c.p === sub);
      if (found && found.score >= top.score * 0.85) {
        baseP = found.p;
        basePhase = found.phase;
        break;
      }
    }
  }

  // 소수점 단위(0.05px) 정밀 탐색
  let bestP = baseP, bestPhase = basePhase, bestScore = evalCandidate(baseP, basePhase);
  for (let dp = -0.45; dp <= 0.451; dp += 0.05) {
    const p = baseP + dp;
    if (p < minP || p > hi) continue;
    for (let dph = -0.5; dph <= 0.501; dph += 0.25) {
      const ph = ((basePhase + dph) % p + p) % p;
      const sc = evalCandidate(p, ph);
      if (sc > bestScore) { bestScore = sc; bestP = p; bestPhase = ph; }
    }
  }

  return { period: bestP, phase: bestPhase, confidence: bestScore / meanProfile };
}

/** 주어진 격자 간격 p에 가장 잘 맞는 시작 어긋남(phase)을 찾는다. */
function labBestPhase1D(profile, len, p) {
  if (!(p >= 2)) return 0;
  let bestPh = 0, bestSc = -Infinity;
  for (let ph = 0; ph < p; ph += 0.25) {
    let bSum = 0, bCnt = 0, mSum = 0, mCnt = 0;
    for (let k = 0; ; k++) {
      const start = ph + k * p;
      if (start >= len - 1) break;
      const bIdx = Math.round(start);
      if (bIdx >= 1 && bIdx < len) { bSum += profile[bIdx]; bCnt++; }
      const mIdx = Math.round(start + 0.5 * p);
      if (mIdx >= 1 && mIdx < len) { mSum += profile[mIdx]; mCnt++; }
    }
    const sc = bCnt > 0 && mCnt > 0 ? bSum / bCnt - mSum / mCnt : -Infinity;
    if (sc > bestSc) { bestSc = sc; bestPh = ph; }
  }
  return bestPh;
}

/**
 * 격자 자동 정렬(Pixel Snapper):
 * AI 그림이나 확대·어긋난 도트 이미지의 가로·세로 경계 주기를 찾아 정격자로 맞추고,
 * 각 칸 가운데 영역에서 가장 우세한 색으로 복원한다.
 */
function labSnapGrid(source, wanted, autoSize = true) {
  const sw = source.w, sh = source.h, src = source.bytes;
  const gx = new Float64Array(sw), gy = new Float64Array(sh);
  const step = Math.max(1, Math.floor(Math.max(sw, sh) / 512));

  for (let y = 0; y < sh; y += step) {
    const row = y * sw;
    for (let x = 1; x < sw; x++) {
      const i0 = (row + x - 1) * 4, i1 = (row + x) * 4;
      if (src[i0 + 3] < 128 && src[i1 + 3] < 128) continue;
      gx[x] += Math.abs(src[i1] - src[i0]) + Math.abs(src[i1 + 1] - src[i0 + 1])
        + Math.abs(src[i1 + 2] - src[i0 + 2]) + Math.abs(src[i1 + 3] - src[i0 + 3]);
    }
  }
  for (let y = 1; y < sh; y++) {
    const row0 = (y - 1) * sw, row1 = y * sw;
    for (let x = 0; x < sw; x += step) {
      const i0 = (row0 + x) * 4, i1 = (row1 + x) * 4;
      if (src[i0 + 3] < 128 && src[i1 + 3] < 128) continue;
      gy[y] += Math.abs(src[i1] - src[i0]) + Math.abs(src[i1 + 1] - src[i0 + 1])
        + Math.abs(src[i1 + 2] - src[i0 + 2]) + Math.abs(src[i1 + 3] - src[i0 + 3]);
    }
  }

  const dx = labDetectGrid1D(gx, sw);
  const dy = labDetectGrid1D(gy, sh);

  // 진짜 격자라면 이론 최대치(period) 대비 대비 비율이 높고, 가로·세로 픽셀 크기(정사각형)가 비슷해야 한다.
  const ratioX = dx.period > 0 ? dx.confidence / dx.period : 0;
  const ratioY = dy.period > 0 ? dy.confidence / dy.period : 0;
  const aspectMatch = dx.period > 0 && dy.period > 0
    && Math.abs(dx.period - dy.period) <= Math.max(0.8, Math.max(dx.period, dy.period) * 0.16);

  let px, py, phaseX, phaseY, detected = false;
  if (autoSize && ratioX >= 0.30 && ratioY >= 0.30 && aspectMatch) {
    detected = true;
    if (Math.abs(dx.period - dy.period) <= 0.6) {
      px = py = (dx.period + dy.period) / 2;
      phaseX = labBestPhase1D(gx, sw, px);
      phaseY = labBestPhase1D(gy, sh, py);
    } else {
      px = dx.period; py = dy.period;
      phaseX = dx.phase; phaseY = dy.phase;
    }
  } else {
    const scale = Math.max(wanted, Math.max(sw, sh) / LAB_MAX_SIDE);
    px = py = scale;
    phaseX = scale >= 2 ? labBestPhase1D(gx, sw, px) : 0;
    phaseY = scale >= 2 ? labBestPhase1D(gy, sh, py) : 0;
  }

  let w = Math.max(1, Math.round((sw - phaseX) / px));
  let h = Math.max(1, Math.round((sh - phaseY) / py));
  if (w > LAB_MAX_SIDE || h > LAB_MAX_SIDE) {
    const factor = Math.max(w / LAB_MAX_SIDE, h / LAB_MAX_SIDE);
    px *= factor; py *= factor;
    w = Math.max(1, Math.round((sw - phaseX) / px));
    h = Math.max(1, Math.round((sh - phaseY) / py));
  }

  const out = new Uint8ClampedArray(w * h * 4);
  const counts = new Int32Array(32768);
  const sumR = new Int32Array(32768), sumG = new Int32Array(32768), sumB = new Int32Array(32768);
  const touched = [];

  for (let cy = 0; cy < h; cy++) {
    const y0 = Math.max(0, Math.floor(phaseY + cy * py));
    const y1 = Math.min(sh, Math.max(y0 + 1, Math.floor(phaseY + (cy + 1) * py)));
    const my = Math.floor((y1 - y0) * 0.15);
    const iy0 = y0 + my < y1 - my ? y0 + my : y0;
    const iy1 = y0 + my < y1 - my ? y1 - my : y1;

    for (let cx = 0; cx < w; cx++) {
      const x0 = Math.max(0, Math.floor(phaseX + cx * px));
      const x1 = Math.min(sw, Math.max(x0 + 1, Math.floor(phaseX + (cx + 1) * px)));
      const mx = Math.floor((x1 - x0) * 0.15);
      const ix0 = x0 + mx < x1 - mx ? x0 + mx : x0;
      const ix1 = x0 + mx < x1 - mx ? x1 - mx : x1;

      const area = (iy1 - iy0) * (ix1 - ix0);
      let opaqueCount = 0;
      touched.length = 0;

      for (let v = iy0; v < iy1; v++) {
        const row = v * sw;
        for (let u = ix0; u < ix1; u++) {
          const si = (row + u) * 4;
          if (src[si + 3] < 128) continue;
          opaqueCount++;
          const r = src[si], g = src[si + 1], b = src[si + 2];
          const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          if (counts[key] === 0) touched.push(key);
          counts[key]++;
          sumR[key] += r; sumG[key] += g; sumB[key] += b;
        }
      }

      if (opaqueCount * 2 >= area && touched.length > 0) {
        let bestKey = touched[0], bestCnt = counts[bestKey];
        for (let k = 1; k < touched.length; k++) {
          const key = touched[k];
          if (counts[key] > bestCnt) { bestCnt = counts[key]; bestKey = key; }
        }
        const di = (cy * w + cx) * 4;
        out[di] = Math.round(sumR[bestKey] / bestCnt);
        out[di + 1] = Math.round(sumG[bestKey] / bestCnt);
        out[di + 2] = Math.round(sumB[bestKey] / bestCnt);
        out[di + 3] = 255;
      }

      for (let k = 0; k < touched.length; k++) {
        const key = touched[k];
        counts[key] = 0; sumR[key] = 0; sumG[key] = 0; sumB[key] = 0;
      }
    }
  }

  return { w, h, bytes: out, scale: (px + py) / 2, detected, gridW: px, gridH: py, kept: 0 };
}

/**
 * 팔레트 양자화 + 선택적 Bayer 2×2 / 4×4 오더드 디더링.
 * dither === 'none'이면 캐시된 labNearest 경로를 그대로 써 기존 스냅샷과 비트 단위로 일치한다.
 */
function labQuantizeDither(picture, palette, dither = 'none') {
  const { w, h, bytes: px } = picture;
  const used = new Set();
  if (!dither || dither === 'none') {
    const cache = new Map();
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] === 0) continue;
      const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
      let k = cache.get(key);
      if (k === undefined) cache.set(key, k = labNearest(px[i], px[i + 1], px[i + 2], palette));
      px[i] = palette[k][0]; px[i + 1] = palette[k][1]; px[i + 2] = palette[k][2];
      used.add(k);
    }
    return used.size;
  }

  const mat = dither === 'bayer2' ? LAB_BAYER2 : LAB_BAYER4;
  const size = mat.length, mask = size - 1, denom = size * size;
  const amp = Math.min(64, Math.max(12, Math.round(180 / Math.sqrt(Math.max(2, palette.length)))));
  const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0; y < h; y++) {
    const mRow = mat[y & mask];
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (px[i + 3] === 0) continue;
      const delta = ((mRow[x & mask] + 0.5) / denom - 0.5) * amp;
      const k = labNearest(clamp(px[i] + delta), clamp(px[i + 1] + delta), clamp(px[i + 2] + delta), palette);
      px[i] = palette[k][0]; px[i + 1] = palette[k][1]; px[i + 2] = palette[k][2];
      used.add(k);
    }
  }
  return used.size;
}

/**
 * 계단(L-코너 겹픽셀, Doubles) 정리:
 * 어두운 1px 선이 대각선으로 이어질 때 안쪽 모서리에 불필요하게 낀 픽셀을 지워 매끈한 1px 선으로 만든다.
 * 8방향 연결성을 끊지 않는 경우에만 제거한다.
 */
function labCleanDoubles(picture) {
  const { w, h, bytes: px } = picture;
  if (w < 3 || h < 3) return 0;
  const total = w * h;
  const dark = new Uint8Array(total);
  const lumaAt = i => 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  for (let i = 0; i < total; i++) {
    if (px[i * 4 + 3] >= 128 && lumaAt(i) < 95) dark[i] = 1;
  }

  // 8이웃 상대 좌표 (시계 방향: N, NE, E, SE, S, SW, W, NW)
  const dx8 = [0, 1, 1, 1, 0, -1, -1, -1];
  const dy8 = [-1, -1, 0, 1, 1, 1, 0, -1];
  // 4개의 L자 팔꿈치: [a, b, diag, c, d] (인덱스는 0..7)
  const elbows = [
    [0, 2, 1, 4, 6], // N, E, NE, S, W
    [2, 4, 3, 6, 0], // E, S, SE, W, N
    [4, 6, 5, 0, 2], // S, W, SW, N, E
    [6, 0, 7, 2, 4], // W, N, NW, E, S
  ];

  const isSingleComponent = (x, y) => {
    const pts = [];
    for (let k = 0; k < 8; k++) {
      const idx = (y + dy8[k]) * w + (x + dx8[k]);
      if (dark[idx]) pts.push([dx8[k], dy8[k]]);
    }
    if (pts.length <= 1) return false;
    const seen = new Uint8Array(pts.length);
    const q = [0];
    seen[0] = 1;
    for (let hq = 0; hq < q.length; hq++) {
      const [ax, ay] = pts[q[hq]];
      for (let j = 0; j < pts.length; j++) {
        if (!seen[j] && Math.abs(pts[j][0] - ax) <= 1 && Math.abs(pts[j][1] - ay) <= 1) {
          seen[j] = 1;
          q.push(j);
        }
      }
    }
    return q.length === pts.length;
  };

  let cleaned = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!dark[i]) continue;
      for (let e = 0; e < 4; e++) {
        const [ia, ib, idiag, ic, id] = elbows[e];
        const a = (y + dy8[ia]) * w + (x + dx8[ia]);
        const b = (y + dy8[ib]) * w + (x + dx8[ib]);
        const diag = (y + dy8[idiag]) * w + (x + dx8[idiag]);
        const c = (y + dy8[ic]) * w + (x + dx8[ic]);
        const d = (y + dy8[id]) * w + (x + dx8[id]);
        if (!dark[a] || !dark[b] || dark[c] || dark[d] || dark[diag]) continue;
        if (!isSingleComponent(x, y)) continue;

        const ca = px[c * 4 + 3], da = px[d * 4 + 3];
        if (ca < 128 || da < 128) {
          px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 0; px[i * 4 + 3] = 0;
        } else {
          const fill = lumaAt(c) >= lumaAt(d) ? c : d;
          px[i * 4] = px[fill * 4]; px[i * 4 + 1] = px[fill * 4 + 1]; px[i * 4 + 2] = px[fill * 4 + 2]; px[i * 4 + 3] = 255;
        }
        dark[i] = 0;
        cleaned++;
        break;
      }
    }
  }
  return cleaned;
}

/**
 * 유채색 윤곽선(Selective Outlining):
 * 바깥 실루엣의 어두운 외곽선을 맞닿은 안쪽 색 계열의 어두운 색으로 바꾼다.
 * 좌상단 광원(밝음) · 우하단 그림자(어둡고 차가운 쪽) 방향을 반영하고, 눈·입 등 안쪽 선은 건드리지 않는다.
 */
function labSelOut(picture) {
  const { w, h, bytes: px } = picture;
  const src = new Uint8ClampedArray(px);
  const lumaAt = idx => 0.299 * src[idx * 4] + 0.587 * src[idx * 4 + 1] + 0.114 * src[idx * 4 + 2];
  const isClear = (x, y) => x < 0 || y < 0 || x >= w || y >= h || src[(y * w + x) * 4 + 3] < 128;

  let tinted = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      if (src[o + 3] < 128 || lumaAt(i) >= 95) continue;
      const topClear = isClear(x, y - 1), bottomClear = isClear(x, y + 1);
      const leftClear = isClear(x - 1, y), rightClear = isClear(x + 1, y);
      if (!topClear && !bottomClear && !leftClear && !rightClear) continue;

      let fr = 0, fg = 0, fb = 0, fn = 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (src[n * 4 + 3] >= 128 && lumaAt(n) >= 95) {
          fr += src[n * 4]; fg += src[n * 4 + 1]; fb += src[n * 4 + 2]; fn++;
        }
      }
      if (fn === 0) {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (src[n * 4 + 3] >= 128 && lumaAt(n) >= 95) {
            fr += src[n * 4]; fg += src[n * 4 + 1]; fb += src[n * 4 + 2]; fn++;
          }
        }
      }
      if (fn === 0) continue;

      fr /= fn; fg /= fn; fb /= fn;
      const lightness = ((topClear || leftClear) ? 1 : 0) - ((bottomClear || rightClear) ? 1 : 0);
      const mul = lightness > 0 ? 0.48 : lightness < 0 ? 0.24 : 0.35;
      const r = Math.min(255, Math.max(0, Math.round(fr * mul)));
      const g = Math.min(255, Math.max(0, Math.round(fg * mul)));
      const b = Math.min(255, Math.max(0, Math.round(fb * mul) + (lightness < 0 ? 8 : 0)));
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
      tinted++;
    }
  }
  return tinted;
}
