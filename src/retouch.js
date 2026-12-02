// 직접 손보기(간단 픽셀 리터치): 변환 결과 위에서 눈·입·잔픽셀 몇 칸만 바로 수정한다.
// 순수 픽셀 편집 함수(선 보간·채우기·색 치환·Undo/Redo 적용)와 화면 도구줄·캔버스 입력을 함께 둔다.

const RETOUCH_TOOLS = [
  ['pencil', '연필 (B)', '1픽셀씩 칠합니다. 드래그하면 끊김 없이 이어집니다. Alt+클릭으로 색 추출.'],
  ['eraser', '지우개 (E)', '칸을 투명하게 지웁니다.'],
  ['eyedropper', '스포이드 (I)', '그림의 색을 찍어 브러시 색으로 가져옵니다.'],
  ['fill', '채우기 (F)', '같은 색으로 이어진 영역을 한 번에 칠합니다.'],
  ['swap', '색 치환 (R)', '찍은 색과 같은 모든 칸을 브러시 색으로 한꺼번에 바꿉니다.'],
];
const RETOUCH_HISTORY_LIMIT = 100;

/** #rrggbb → [r, g, b, 255] */
function retouchHexToRgba(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return [0, 0, 0, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

/** (r, g, b) → '#rrggbb' */
function retouchRgbaToHex(r, g, b) {
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

/** 브레젠험 직선: 빠른 드래그에서도 두 점 사이의 모든 픽셀 좌표를 빠짐없이 돌려준다. */
function retouchLinePoints(x0, y0, x1, y1) {
  const pts = [];
  let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = err * 2;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return pts;
}

const retouchSameColor = (bytes, off, rgba) => bytes[off] === rgba[0] && bytes[off + 1] === rgba[1] && bytes[off + 2] === rgba[2] && bytes[off + 3] === rgba[3];

/**
 * 4방향 채우기(Flood Fill): 시작 칸과 같은 RGBA로 이어진 영역을 newRGBA로 바꿀 변경 목록을 만든다.
 * 각 항목: [pixelIndex, oldR, oldG, oldB, oldA, newR, newG, newB, newA]
 */
function retouchFloodFill(bytes, w, h, startX, startY, newRGBA) {
  if (startX < 0 || startY < 0 || startX >= w || startY >= h) return [];
  const startIdx = startY * w + startX, o0 = startIdx * 4;
  const target = [bytes[o0], bytes[o0 + 1], bytes[o0 + 2], bytes[o0 + 3]];
  if (target[0] === newRGBA[0] && target[1] === newRGBA[1] && target[2] === newRGBA[2] && target[3] === newRGBA[3]) return [];
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  seen[startIdx] = 1;
  stack[sp++] = startIdx;
  const changes = [];
  while (sp > 0) {
    const idx = stack[--sp], x = idx % w, y = (idx / w) | 0;
    changes.push([idx, target[0], target[1], target[2], target[3], newRGBA[0], newRGBA[1], newRGBA[2], newRGBA[3]]);
    if (x > 0 && !seen[idx - 1] && retouchSameColor(bytes, (idx - 1) * 4, target)) { seen[idx - 1] = 1; stack[sp++] = idx - 1; }
    if (x + 1 < w && !seen[idx + 1] && retouchSameColor(bytes, (idx + 1) * 4, target)) { seen[idx + 1] = 1; stack[sp++] = idx + 1; }
    if (y > 0 && !seen[idx - w] && retouchSameColor(bytes, (idx - w) * 4, target)) { seen[idx - w] = 1; stack[sp++] = idx - w; }
    if (y + 1 < h && !seen[idx + w] && retouchSameColor(bytes, (idx + w) * 4, target)) { seen[idx + w] = 1; stack[sp++] = idx + w; }
  }
  return changes;
}

/** 색 치환: 그림 전체에서 targetRGBA와 같은 모든 칸을 newRGBA로 바꿀 변경 목록을 만든다. */
function retouchColorSwap(bytes, w, h, targetRGBA, newRGBA) {
  if (targetRGBA[0] === newRGBA[0] && targetRGBA[1] === newRGBA[1] && targetRGBA[2] === newRGBA[2] && targetRGBA[3] === newRGBA[3]) return [];
  const total = w * h, changes = [];
  for (let idx = 0; idx < total; idx++) {
    const off = idx * 4;
    if (retouchSameColor(bytes, off, targetRGBA)) {
      changes.push([idx, targetRGBA[0], targetRGBA[1], targetRGBA[2], targetRGBA[3], newRGBA[0], newRGBA[1], newRGBA[2], newRGBA[3]]);
    }
  }
  return changes;
}

/** 변경 목록을 bytes에 적용(reverse=true이면 되돌리기). */
function retouchApplyChanges(bytes, changes, reverse = false) {
  for (let k = 0; k < changes.length; k++) {
    const c = changes[k], off = c[0] * 4;
    if (reverse) {
      bytes[off] = c[1]; bytes[off + 1] = c[2]; bytes[off + 2] = c[3]; bytes[off + 3] = c[4];
    } else {
      bytes[off] = c[5]; bytes[off + 1] = c[6]; bytes[off + 2] = c[7]; bytes[off + 3] = c[8];
    }
  }
}

/** 현재 그림에서 가장 많이 쓰인 불투명 색 상위 limit개('#rrggbb')를 뽑아 빠른 스와치로 보여 준다. */
function retouchTopColors(picture, limit = 16) {
  if (!picture) return [];
  const px = picture.bytes, counts = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([key]) => '#' + key.toString(16).padStart(6, '0'));
}

// ───────────── 화면 상태 및 캔버스 연결(브라우저 환경에서만 사용)
const retouch = {
  active: false,
  tool: 'pencil',
  color: '#1d1514',
  mirror: false,
  layers: { dot: null, lab: null, lab2: null, repair: null }, // { base, w, h, bytes, undo, redo, swatches }
  hudEl: null,
  canvasEl: null,
};

function retouchLayer(stage, basePicture, create = false) {
  if (!basePicture || !['dot', 'lab', 'lab2', 'repair'].includes(stage)) return null;
  const existing = retouch.layers[stage];
  if (existing && existing.base === basePicture) return existing;
  if (!create) return null;
  const layer = {
    base: basePicture,
    w: basePicture.w,
    h: basePicture.h,
    bytes: new Uint8ClampedArray(basePicture.bytes),
    undo: [],
    redo: [],
    swatches: retouchTopColors(basePicture, 14),
  };
  retouch.layers[stage] = layer;
  return layer;
}

/** 탭의 기본 결과에 직접 손보기 수정본이 있으면 그 그림을 돌려준다. */
function retouchResult(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  if (layer && layer.undo.length > 0) return { w: layer.w, h: layer.h, bytes: layer.bytes };
  return basePicture;
}

function retouchReset(stage) {
  if (stage) retouch.layers[stage] = null;
  else retouch.layers = { dot: null, lab: null, lab2: null, repair: null };
}

function retouchCountEdits(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  return layer ? layer.undo.length : 0;
}

function retouchHasUndo(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  return Boolean(layer && layer.undo.length > 0);
}

function retouchHasRedo(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  return Boolean(layer && layer.redo.length > 0);
}

function retouchFlushCanvas(layer) {
  const canvas = retouch.canvasEl;
  if (!canvas || !canvas.isConnected || !layer || canvas.width !== layer.w || canvas.height !== layer.h) return;
  canvas.getContext('2d').putImageData(new ImageData(layer.bytes, layer.w, layer.h), 0, 0);
}

function retouchStep(stage, basePicture, back) {
  const layer = retouchLayer(stage, basePicture, false);
  if (!layer) return false;
  const from = back ? layer.undo : layer.redo;
  if (!from.length) return false;
  const changes = from.pop();
  retouchApplyChanges(layer.bytes, changes, back);
  (back ? layer.redo : layer.undo).push(changes);
  retouchFlushCanvas(layer);
  retouchSyncBar(stage, basePicture);
  return true;
}

function retouchClearEdits(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  if (!layer || !layer.undo.length) return;
  // 초기화 자체도 Ctrl+Z로 되돌릴 수 있게 한 번의 변경으로 기록한다.
  const base = basePicture.bytes, cur = layer.bytes, changes = [];
  for (let idx = 0; idx < layer.w * layer.h; idx++) {
    const o = idx * 4;
    if (cur[o] !== base[o] || cur[o + 1] !== base[o + 1] || cur[o + 2] !== base[o + 2] || cur[o + 3] !== base[o + 3]) {
      changes.push([idx, cur[o], cur[o + 1], cur[o + 2], cur[o + 3], base[o], base[o + 1], base[o + 2], base[o + 3]]);
    }
  }
  if (!changes.length) return;
  retouchApplyChanges(cur, changes, false);
  layer.undo.push(changes);
  if (layer.undo.length > RETOUCH_HISTORY_LIMIT) layer.undo.shift();
  layer.redo = [];
  retouchFlushCanvas(layer);
  retouchSyncBar(stage, basePicture);
}

function retouchSetColor(hex) {
  retouch.color = hex.toLowerCase();
  const picker = document.querySelector('.retouch-bar input[type=color]');
  if (picker && picker.value.toLowerCase() !== retouch.color) picker.value = retouch.color;
  const hexLabel = document.querySelector('.retouch-color-hex');
  if (hexLabel) hexLabel.textContent = retouch.color.toUpperCase();
  for (const sw of document.querySelectorAll('.retouch-swatch')) {
    sw.classList.toggle('active', sw.dataset.hex === retouch.color);
  }
}

function retouchSetTool(tool) {
  retouch.tool = tool;
  const bar = document.querySelector('.retouch-bar');
  if (bar) {
    for (const btn of bar.querySelectorAll('.retouch-tools button')) {
      btn.setAttribute('aria-checked', String(btn.dataset.tool === tool));
    }
  }
  if (retouch.canvasEl) retouch.canvasEl.dataset.tool = tool;
}

function retouchSyncBar(stage, basePicture) {
  const layer = retouchLayer(stage, basePicture, false);
  const undoBtn = document.querySelector('.retouch-undo');
  const redoBtn = document.querySelector('.retouch-redo');
  const clearBtn = document.querySelector('.retouch-clear');
  const badge = document.querySelector('.retouch-badge');
  const n = layer?.undo.length ?? 0;
  if (undoBtn) undoBtn.disabled = n === 0;
  if (redoBtn) redoBtn.disabled = (layer?.redo.length ?? 0) === 0;
  if (clearBtn) clearBtn.disabled = n === 0;
  if (badge) badge.textContent = n > 0 ? `손본 기록 ${n}건` : '';
}

function retouchToggleButton(basePicture) {
  const edited = retouchCountEdits(state.stage, basePicture);
  const btn = el('button', {
    type: 'button',
    className: 'compare retouch-toggle',
    textContent: retouch.active ? '손보기 끝' : (edited ? `직접 손보기 (${edited})` : '직접 손보기'),
    title: '결과 그림의 픽셀을 연필·지우개·스포이드·채우기·색 치환으로 직접 다듬습니다.',
    onclick: () => {
      retouch.active = !retouch.active;
      if (retouch.active && state.compare) state.compare = false;
      if (retouch.active && state.view.zoom === 'fit' && basePicture && Math.max(basePicture.w, basePicture.h) <= 128) {
        // 작은 그림을 손볼 때 격자가 잘 보이도록 자동으로 확대 안내(기존 배율 유지)
      }
      update();
    },
  });
  btn.setAttribute('aria-pressed', String(retouch.active));
  return btn;
}

function retouchBar(stage, basePicture) {
  if (!retouch.active || !basePicture) return null;
  const layer = retouchLayer(stage, basePicture, true);
  const swatches = layer.swatches.length ? layer.swatches : retouchTopColors(basePicture, 14);
  if (!retouch.color && swatches[0]) retouch.color = swatches[0];

  const tools = el('div', { className: 'segmented retouch-tools' });
  tools.setAttribute('role', 'radiogroup');
  tools.setAttribute('aria-label', '직접 손보기 도구');
  for (const [id, label, title] of RETOUCH_TOOLS) {
    const b = el('button', { type: 'button', textContent: label, title, onclick: () => retouchSetTool(id) });
    b.dataset.tool = id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(id === retouch.tool));
    tools.append(b);
  }

  const picker = el('input', { type: 'color', value: retouch.color, title: '브러시 색 고르기',
    oninput: () => retouchSetColor(picker.value) });
  picker.setAttribute('aria-label', '브러시 색');
  const hexLabel = el('span', { className: 'retouch-color-hex', textContent: retouch.color.toUpperCase() });

  const swatchRow = el('div', { className: 'retouch-swatches' },
    ...swatches.map(hex => {
      const b = el('button', { type: 'button', className: 'retouch-swatch' + (hex === retouch.color ? ' active' : ''),
        title: `${hex.toUpperCase()} 선택`, onclick: () => { retouchSetColor(hex); if (retouch.tool === 'eraser' || retouch.tool === 'eyedropper') retouchSetTool('pencil'); } });
      b.dataset.hex = hex;
      b.style.background = hex;
      return b;
    }));

  const mirror = toggle('좌우 대칭 (M)', retouch.mirror, v => { retouch.mirror = v; }, false,
    '캔버스 가운데를 기준으로 좌우 대칭으로 함께 칠하거나 지웁니다.');

  const undoBtn = el('button', { type: 'button', className: 'retouch-undo', textContent: '되돌리기', disabled: !layer.undo.length,
    title: 'Ctrl/⌘+Z', onclick: () => retouchStep(stage, basePicture, true) });
  const redoBtn = el('button', { type: 'button', className: 'retouch-redo', textContent: '다시 하기', disabled: !layer.redo.length,
    title: 'Ctrl/⌘+Shift+Z 또는 Ctrl+Y', onclick: () => retouchStep(stage, basePicture, false) });
  const clearBtn = el('button', { type: 'button', className: 'retouch-clear', textContent: '초기화', disabled: !layer.undo.length,
    title: '직접 손본 내용을 모두 원래 변환 결과로 되돌립니다.', onclick: () => retouchClearEdits(stage, basePicture) });
  const badge = el('span', { className: 'muted retouch-badge', textContent: layer.undo.length ? `손본 기록 ${layer.undo.length}건` : '' });
  const hud = el('span', { className: 'retouch-hud', textContent: '캔버스 위에 마우스를 올리면 좌표·색 표시' });
  retouch.hudEl = hud;

  return el('div', { className: 'retouch-bar' },
    row(tools, el('span', { className: 'retouch-color-pick' }, picker, hexLabel), mirror,
      undoBtn, redoBtn, clearBtn, badge, el('span', { className: 'spacer' }), hud),
    swatchRow.childNodes.length ? row(el('span', { className: 'view-label', textContent: '그림 색' }), swatchRow,
      tip('Alt+클릭으로 색을 바로 뽑고, 가운데 버튼(또는 우클릭) 드래그로 확대 화면을 이동할 수 있습니다.')) : null);
}

/** 결과 캔버스에 직접 손보기 포인터 입력을 붙인다. */
function retouchAttach(canvas, stage, basePicture) {
  retouch.canvasEl = canvas;
  if (!retouch.active || !basePicture) return;
  const layer = retouchLayer(stage, basePicture, true);
  canvas.classList.add('retouch-canvas');
  canvas.dataset.tool = retouch.tool;

  const pixelAt = event => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left) * layer.w / rect.width);
    const y = Math.floor((event.clientY - rect.top) * layer.h / rect.height);
    if (x < 0 || y < 0 || x >= layer.w || y >= layer.h) return null;
    return [x, y];
  };

  const updateHud = pt => {
    if (!retouch.hudEl) return;
    if (!pt) { retouch.hudEl.textContent = ''; return; }
    const [x, y] = pt, o = (y * layer.w + x) * 4, a = layer.bytes[o + 3];
    retouch.hudEl.textContent = a === 0
      ? `(${x}, ${y}) · 투명`
      : `(${x}, ${y}) · ${retouchRgbaToHex(layer.bytes[o], layer.bytes[o + 1], layer.bytes[o + 2]).toUpperCase()}${a < 255 ? ` α${a}` : ''}`;
  };

  const pickColor = (x, y) => {
    const o = (y * layer.w + x) * 4;
    if (layer.bytes[o + 3] === 0) return false;
    retouchSetColor(retouchRgbaToHex(layer.bytes[o], layer.bytes[o + 1], layer.bytes[o + 2]));
    return true;
  };

  let drawing = false, lastPt = null, strokeMap = null, paintRgba = null;

  const paintPoint = (x, y) => {
    const coords = retouch.mirror ? [[x, y], [layer.w - 1 - x, y]] : [[x, y]];
    let changed = false;
    for (const [px, py] of coords) {
      if (px < 0 || py < 0 || px >= layer.w || py >= layer.h) continue;
      const idx = py * layer.w + px, o = idx * 4;
      if (retouchSameColor(layer.bytes, o, paintRgba)) continue;
      if (!strokeMap.has(idx)) {
        strokeMap.set(idx, [layer.bytes[o], layer.bytes[o + 1], layer.bytes[o + 2], layer.bytes[o + 3]]);
      }
      layer.bytes[o] = paintRgba[0]; layer.bytes[o + 1] = paintRgba[1]; layer.bytes[o + 2] = paintRgba[2]; layer.bytes[o + 3] = paintRgba[3];
      changed = true;
    }
    return changed;
  };

  const commit = changes => {
    if (!changes.length) return;
    layer.undo.push(changes);
    if (layer.undo.length > RETOUCH_HISTORY_LIMIT) layer.undo.shift();
    layer.redo = [];
    retouchFlushCanvas(layer);
    retouchSyncBar(stage, basePicture);
  };

  canvas.addEventListener('pointermove', event => {
    const pt = pixelAt(event);
    updateHud(pt);
    if (!drawing || !pt) return;
    let changed = false;
    for (const [x, y] of retouchLinePoints(lastPt[0], lastPt[1], pt[0], pt[1])) {
      if (paintPoint(x, y)) changed = true;
    }
    lastPt = pt;
    if (changed) retouchFlushCanvas(layer);
  });

  canvas.addEventListener('pointerleave', () => { if (!drawing) updateHud(null); });

  canvas.addEventListener('pointerdown', event => {
    // 가운데·오른쪽 버튼 또는 Space 누른 채 드래그는 패닝에 양보한다.
    if (event.button !== 0 || spaceHeld) return;
    const pt = pixelAt(event);
    if (!pt) return;
    event.preventDefault();
    event.stopPropagation();
    const [x, y] = pt;

    if (event.altKey || retouch.tool === 'eyedropper') {
      if (pickColor(x, y) && !event.altKey) retouchSetTool('pencil');
      return;
    }

    const rgba = retouch.tool === 'eraser' ? [0, 0, 0, 0] : retouchHexToRgba(retouch.color);
    if (retouch.tool === 'fill') {
      const changes = retouchFloodFill(layer.bytes, layer.w, layer.h, x, y, rgba);
      if (changes.length) {
        retouchApplyChanges(layer.bytes, changes, false);
        commit(changes);
      }
      return;
    }
    if (retouch.tool === 'swap') {
      const o = (y * layer.w + x) * 4;
      const target = [layer.bytes[o], layer.bytes[o + 1], layer.bytes[o + 2], layer.bytes[o + 3]];
      const changes = retouchColorSwap(layer.bytes, layer.w, layer.h, target, rgba);
      if (changes.length) {
        retouchApplyChanges(layer.bytes, changes, false);
        commit(changes);
      }
      return;
    }

    // 연필 / 지우개 드래그 시작
    drawing = true;
    lastPt = pt;
    strokeMap = new Map();
    paintRgba = rgba;
    canvas.setPointerCapture?.(event.pointerId);
    if (paintPoint(x, y)) retouchFlushCanvas(layer);
  });

  const finishStroke = () => {
    if (!drawing) return;
    drawing = false;
    const changes = [];
    for (const [idx, old] of strokeMap) {
      const o = idx * 4;
      if (old[0] !== layer.bytes[o] || old[1] !== layer.bytes[o + 1] || old[2] !== layer.bytes[o + 2] || old[3] !== layer.bytes[o + 3]) {
        changes.push([idx, old[0], old[1], old[2], old[3], layer.bytes[o], layer.bytes[o + 1], layer.bytes[o + 2], layer.bytes[o + 3]]);
      }
    }
    strokeMap = null;
    commit(changes);
  };

  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);
}

/** 직접 손보기 단축키(B/E/I/F/R/M). 처리했으면 true. */
function retouchHandleKey(key) {
  if (!retouch.active) return false;
  const map = { b: 'pencil', e: 'eraser', i: 'eyedropper', f: 'fill', r: 'swap' };
  if (map[key]) { retouchSetTool(map[key]); return true; }
  if (key === 'm') {
    retouch.mirror = !retouch.mirror;
    const cb = document.querySelector('.retouch-bar input[type=checkbox]');
    if (cb) cb.checked = retouch.mirror;
    return true;
  }
  return false;
}
