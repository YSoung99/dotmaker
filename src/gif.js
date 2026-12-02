// 순수 JS GIF89a 디코더·LZW 인코더(외부 의존성 없음).
// 화면과 작업자(worker.js) 양쪽에서 공용(/*FILES*/)으로 쓴다.

const GIF_INTERLACE = [
  [0, 8],
  [4, 8],
  [2, 4],
  [1, 2],
];

function gifThrow(message) {
  if (typeof DotError === 'function') throw new DotError(message);
  throw new Error(message);
}

function gifLzwDecode(subBytes, minCodeSize, expectedLen) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const firstChar = new Uint8Array(4096);
  for (let i = 0; i < clearCode; i++) {
    prefix[i] = -1;
    suffix[i] = i;
    firstChar[i] = i;
  }

  const out = new Uint8Array(expectedLen);
  const stack = new Uint8Array(4096);
  let outPos = 0;
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  let prevCode = -1;

  const readCode = () => {
    while (bitCount < codeSize) {
      if (bytePos >= subBytes.length) return -1;
      bitBuf |= subBytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    const code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  while (outPos < expectedLen) {
    const code = readCode();
    if (code < 0 || code === eoiCode) break;
    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = eoiCode + 1;
      prevCode = -1;
      continue;
    }
    if (prevCode < 0) {
      if (code >= nextCode) break;
      out[outPos++] = firstChar[code];
      prevCode = code;
      continue;
    }

    let inCode = code;
    let stackLen = 0;
    if (code === nextCode) {
      stack[stackLen++] = firstChar[prevCode];
      inCode = prevCode;
    } else if (code > nextCode) {
      break;
    }

    let cur = inCode;
    while (cur >= clearCode && stackLen < 4096) {
      stack[stackLen++] = suffix[cur];
      cur = prefix[cur];
    }
    if (cur < 0 || cur >= clearCode) break;
    stack[stackLen++] = cur;
    const fc = cur;

    for (let i = stackLen - 1; i >= 0 && outPos < expectedLen; i--) {
      out[outPos++] = stack[i];
    }
    if (nextCode < 4096) {
      prefix[nextCode] = prevCode;
      suffix[nextCode] = fc;
      firstChar[nextCode] = firstChar[prevCode];
      nextCode++;
      if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prevCode = code;
  }
  return out;
}

/**
 * GIF 바이트열을 프레임별 RGBA 배열로 푼다.
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {{ w: number, h: number, frames: Array<{ w: number, h: number, bytes: Uint8ClampedArray, delayMs: number }> }}
 */
function gifDecode(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 14) gifThrow('GIF 파일이 너무 짧거나 손상되었습니다.');
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') gifThrow('지원하지 않는 GIF 형식입니다.');

  const w = bytes[6] | (bytes[7] << 8);
  const h = bytes[8] | (bytes[9] << 8);
  if (w < 1 || h < 1 || w > 4096 || h > 4096) gifThrow('GIF 크기가 올바르지 않습니다.');
  const packed = bytes[10];
  let pos = 13;

  let gct = null;
  if (packed & 0x80) {
    const gctSize = 1 << ((packed & 7) + 1);
    if (pos + gctSize * 3 > bytes.length) gifThrow('GIF 색상표가 잘렸습니다.');
    gct = bytes.subarray(pos, pos + gctSize * 3);
    pos += gctSize * 3;
  }

  const canvas = new Uint8ClampedArray(w * h * 4);
  const frames = [];
  let disposal = 0;
  let hasTrans = false;
  let delayCs = 10;
  let transIdx = 0;

  while (pos < bytes.length) {
    const marker = bytes[pos++];
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      if (pos >= bytes.length) break;
      const label = bytes[pos++];
      if (label === 0xf9) {
        const blockSize = bytes[pos++];
        if (blockSize >= 4 && pos + blockSize <= bytes.length) {
          const gcePacked = bytes[pos];
          disposal = (gcePacked >> 2) & 7;
          hasTrans = (gcePacked & 1) !== 0;
          delayCs = bytes[pos + 1] | (bytes[pos + 2] << 8);
          transIdx = bytes[pos + 3];
        }
        pos += blockSize;
        while (pos < bytes.length) {
          const len = bytes[pos++];
          if (len === 0) break;
          pos += len;
        }
      } else {
        while (pos < bytes.length) {
          const len = bytes[pos++];
          if (len === 0) break;
          pos += len;
        }
      }
      continue;
    }
    if (marker !== 0x2c) continue;
    if (pos + 9 > bytes.length) break;

    const ix = bytes[pos] | (bytes[pos + 1] << 8);
    const iy = bytes[pos + 2] | (bytes[pos + 3] << 8);
    const iw = bytes[pos + 4] | (bytes[pos + 5] << 8);
    const ih = bytes[pos + 6] | (bytes[pos + 7] << 8);
    const ipacked = bytes[pos + 8];
    pos += 9;

    let ct = gct;
    if (ipacked & 0x80) {
      const lctSize = 1 << ((ipacked & 7) + 1);
      if (pos + lctSize * 3 > bytes.length) break;
      ct = bytes.subarray(pos, pos + lctSize * 3);
      pos += lctSize * 3;
    }
    if (!ct || pos >= bytes.length) break;

    const minCodeSize = bytes[pos++];
    const chunks = [];
    let totalSub = 0;
    while (pos < bytes.length) {
      const len = bytes[pos++];
      if (len === 0) break;
      const end = Math.min(bytes.length, pos + len);
      chunks.push(bytes.subarray(pos, end));
      totalSub += end - pos;
      pos = end;
    }
    const subBytes = new Uint8Array(totalSub);
    let offset = 0;
    for (const chunk of chunks) {
      subBytes.set(chunk, offset);
      offset += chunk.length;
    }

    const indices = gifLzwDecode(subBytes, minCodeSize, iw * ih);
    const prevCanvas = disposal === 3 ? canvas.slice() : null;
    const interlaced = (ipacked & 0x40) !== 0;

    let srcRow = 0;
    const drawRow = destY => {
      const gy = iy + destY;
      const rowBase = srcRow * iw;
      srcRow++;
      if (gy < 0 || gy >= h) return;
      for (let dx = 0; dx < iw; dx++) {
        const gx = ix + dx;
        if (gx < 0 || gx >= w) continue;
        const cidx = indices[rowBase + dx];
        if (hasTrans && cidx === transIdx) continue;
        const ci = cidx * 3;
        if (ci + 2 >= ct.length) continue;
        const o = (gy * w + gx) * 4;
        canvas[o] = ct[ci];
        canvas[o + 1] = ct[ci + 1];
        canvas[o + 2] = ct[ci + 2];
        canvas[o + 3] = 255;
      }
    };

    if (interlaced) {
      for (const [start, step] of GIF_INTERLACE) {
        for (let y = start; y < ih; y += step) drawRow(y);
      }
    } else {
      for (let y = 0; y < ih; y++) drawRow(y);
    }

    frames.push({
      w,
      h,
      bytes: canvas.slice(),
      delayMs: Math.max(20, (delayCs || 10) * 10),
    });

    if (disposal === 2) {
      for (let dy = 0; dy < ih; dy++) {
        const gy = iy + dy;
        if (gy < 0 || gy >= h) continue;
        for (let dx = 0; dx < iw; dx++) {
          const gx = ix + dx;
          if (gx < 0 || gx >= w) continue;
          const o = (gy * w + gx) * 4;
          canvas[o] = canvas[o + 1] = canvas[o + 2] = canvas[o + 3] = 0;
        }
      }
    } else if (disposal === 3 && prevCanvas) {
      canvas.set(prevCanvas);
    }

    disposal = 0;
    hasTrans = false;
    delayCs = 10;
    transIdx = 0;
  }

  if (!frames.length) gifThrow('GIF에서 프레임을 읽지 못했습니다.');
  return { w, h, frames };
}

function gifLzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  // 8192 슬롯 오픈 어드레싱 테이블(4096 엔트리 여유 수용)
  const H_MASK = 8191;
  const keys = new Int32Array(8192).fill(-1);
  const vals = new Int16Array(8192);

  const out = [];
  const sub = new Uint8Array(255);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSub = () => {
    if (!subLen) return;
    out.push(subLen);
    for (let i = 0; i < subLen; i++) out.push(sub[i]);
    subLen = 0;
  };
  const emit = code => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      sub[subLen++] = bitBuf & 255;
      bitBuf >>>= 8;
      bitCount -= 8;
      if (subLen === 255) flushSub();
    }
  };
  const reset = () => {
    keys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const sym = indices[i];
    const key = (prefix << 8) | sym;
    let slot = (Math.imul(key, 2654435761) >>> 19) & H_MASK;
    let found = -1;
    while (keys[slot] !== -1) {
      if (keys[slot] === key) { found = vals[slot]; break; }
      slot = (slot + 1) & H_MASK;
    }
    if (found >= 0) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (nextCode < 4096) {
      keys[slot] = key;
      vals[slot] = nextCode++;
      if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      emit(clearCode);
      reset();
    }
    prefix = sym;
  }
  emit(prefix);
  emit(eoiCode);
  if (bitCount > 0) {
    sub[subLen++] = bitBuf & 255;
  }
  flushSub();
  out.push(0);
  return out;
}

/**
 * RGBA 프레임 배열을 공통 팔레트 기반 GIF89a 바이트로 인코딩한다.
 * @param {Array<{ w: number, h: number, bytes: Uint8ClampedArray, delayMs?: number }>} frames
 * @param {{ loop?: number, palette?: Array<number[]>|null }} [options]
 * @returns {Uint8Array}
 */
function gifEncode(frames, { loop = 0, palette = null } = {}) {
  if (!Array.isArray(frames) || !frames.length) gifThrow('인코딩할 프레임이 없습니다.');
  const { w, h } = frames[0];
  if (w < 1 || h < 1) gifThrow('GIF 크기가 올바르지 않습니다.');

  let hasAlpha = false;
  const uniqueMap = new Map();
  for (const frame of frames) {
    if (frame.w !== w || frame.h !== h) gifThrow('모든 프레임의 크기가 같아야 합니다.');
    const px = frame.bytes;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) {
        hasAlpha = true;
      } else if (!palette) {
        const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
        uniqueMap.set(key, (uniqueMap.get(key) ?? 0) + 1);
      }
    }
  }

  const maxOpaque = hasAlpha ? 255 : 256;
  let opaqueColors;
  if (Array.isArray(palette) && palette.length) {
    opaqueColors = palette.slice(0, maxOpaque).map(c => [c[0] & 255, c[1] & 255, c[2] & 255]);
  } else if (uniqueMap.size === 0) {
    opaqueColors = [[0, 0, 0]];
  } else if (uniqueMap.size <= maxOpaque) {
    opaqueColors = [...uniqueMap.keys()].map(k => [(k >> 16) & 255, (k >> 8) & 255, k & 255]);
  } else if (typeof lab2OklabWuPalette === 'function') {
    const sampleSide = Math.min(256, Math.ceil(Math.sqrt(Math.min(uniqueMap.size * 4, 65536))));
    const sampleBytes = new Uint8ClampedArray(sampleSide * sampleSide * 4);
    const totalPixels = frames.length * w * h;
    const step = Math.max(1, Math.floor(totalPixels / (sampleSide * sampleSide)));
    let outIdx = 0;
    let cursor = 0;
    for (const frame of frames) {
      const px = frame.bytes;
      for (let p = 0; p < w * h && outIdx < sampleSide * sampleSide; p++) {
        if (cursor++ % step !== 0) continue;
        const o = p * 4;
        if (px[o + 3] < 128) continue;
        sampleBytes.set([px[o], px[o + 1], px[o + 2], 255], outIdx * 4);
        outIdx++;
      }
    }
    opaqueColors = lab2OklabWuPalette({ w: sampleSide, h: sampleSide, bytes: sampleBytes }, maxOpaque, {
      collapseBW: false,
      mergeThreshold: 0,
    });
  } else {
    opaqueColors = [...uniqueMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxOpaque)
      .map(([k]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255]);
  }

  if (!opaqueColors.length) opaqueColors = [[0, 0, 0]];
  const transIdx = hasAlpha ? opaqueColors.length : -1;
  const totalUsed = opaqueColors.length + (hasAlpha ? 1 : 0);
  const colorBits = Math.max(1, Math.ceil(Math.log2(Math.max(2, totalUsed))));
  const gctSize = 1 << colorBits;
  const minCodeSize = Math.max(2, colorBits);

  const palLab = typeof lab2SrgbToOklab === 'function'
    ? opaqueColors.map(([r, g, b]) => lab2SrgbToOklab(r, g, b))
    : null;
  const idxCache = new Map();
  const findColor = (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    const hit = idxCache.get(key);
    if (hit !== undefined) return hit;
    let best = 0;
    let bestD = Infinity;
    if (palLab) {
      const [L, a, ob] = lab2SrgbToOklab(r, g, b);
      for (let i = 0; i < palLab.length; i++) {
        const dL = L - palLab[i][0], da = a - palLab[i][1], db = ob - palLab[i][2];
        const d = dL * dL + da * da + db * db;
        if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
      }
    } else {
      for (let i = 0; i < opaqueColors.length; i++) {
        const dr = r - opaqueColors[i][0], dg = g - opaqueColors[i][1], db = b - opaqueColors[i][2];
        const d = dr * dr + dg * dg * 2 + db * db;
        if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
      }
    }
    idxCache.set(key, best);
    return best;
  };

  const buf = [];
  const pushStr = s => { for (let i = 0; i < s.length; i++) buf.push(s.charCodeAt(i)); };
  const pushU16 = v => { buf.push(v & 255, (v >> 8) & 255); };

  pushStr('GIF89a');
  pushU16(w);
  pushU16(h);
  buf.push(0x80 | ((colorBits - 1) << 4) | (colorBits - 1), 0, 0);
  for (let i = 0; i < gctSize; i++) {
    const c = opaqueColors[i];
    if (c) buf.push(c[0], c[1], c[2]);
    else buf.push(0, 0, 0);
  }

  // NETSCAPE2.0 무한/횟수 반복 확장
  buf.push(0x21, 0xff, 0x0b);
  pushStr('NETSCAPE2.0');
  buf.push(0x03, 0x01);
  pushU16(loop);
  buf.push(0x00);

  const disposal = hasAlpha ? 2 : 1;
  for (const frame of frames) {
    const delayCs = Math.max(2, Math.round((frame.delayMs ?? 100) / 10));
    buf.push(0x21, 0xf9, 0x04, (disposal << 2) | (hasAlpha ? 1 : 0));
    pushU16(delayCs);
    buf.push(hasAlpha ? transIdx : 0, 0x00);

    buf.push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(w);
    pushU16(h);
    buf.push(0x00);
    buf.push(minCodeSize);

    const px = frame.bytes;
    const indices = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      indices[i] = px[o + 3] < 128 ? transIdx : findColor(px[o], px[o + 1], px[o + 2]);
    }
    const encoded = gifLzwEncode(indices, minCodeSize);
    for (let i = 0; i < encoded.length; i++) buf.push(encoded[i]);
  }

  buf.push(0x3b);
  return new Uint8Array(buf);
}
