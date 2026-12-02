// 실험실 2: Elastic Grid · Oklab Wu · 가짜 도트 복구 · GIF 움짤 · AI 부분 리터치 · 영역 보호 · 색면 정리 · AI 부위 선택
const LAB2_MODES = [
  ['elastic', '탄성 격자·Oklab'],
  ['gridfix', '가짜 도트 복구'],
  ['gif', 'GIF 움짤'],
  ['airetouch', 'AI 부분 리터치'],
  ['protect', '중요 영역 보호'],
  ['flatten', '색면 정리'],
  ['ai', 'AI로 부위 선택'],
];

const LAB2_DITHER_OPTS = [
  ['none', '끄기'],
  ['bayer4', 'Bayer 4×4'],
  ['bayer8', 'Bayer 8×8'],
  ['blue-noise', 'Blue Noise'],
  ['atkinson', 'Atkinson'],
  ['floyd-steinberg', 'Floyd-Steinberg'],
];

const lab2Initial = () => ({
  mode: 'elastic',
  input: null,
  gifInput: null, // { name, bytes, w, h, frameCount, previewUrl }
  results: {},
  rectangles: [],
  mask: null,
  imageId: 0,
  size: '100',
  colors: '24',
  radius: '3',
  localEffect: 'protect',
  // 탄성 격자·Oklab
  elasticGrid: true,
  contrastExpansion: true,
  quantizer: 'wu',
  collapseBW: true,
  dither: 'none',
  ditherStrength: '0.5',
  customPalette: null,
  customPaletteName: '',
  // 가짜 도트 복구
  gridAuto: true,
  manualStep: '4',
  gridColors: '0',
  // GIF 움짤
  gifSize: '80',
  gifColors: '24',
  gifDither: 'none',
  gifSharedPalette: true,
  // AI 부분 리터치
  aiProvider: 'gemini',
  aiPrompt: '눈 하이라이트를 또렷하게 살리고 끊긴 검은 외곽선을 이어 주세요.',
  aiLockPalette: true,
  aiManualMode: false,
  aiManualJson: '{"note":"하이라이트 1픽셀 찍기","ops":[{"op":"draw_pixel","x":0,"y":0,"color":"#ffffff"}]}',
  aiTarget: null,
  aiUndo: [],
  aiRedo: [],
  aiLog: [],
});

function lab2RevokeGifUrls(lab) {
  if (lab.gifInput?.previewUrl) URL.revokeObjectURL(lab.gifInput.previewUrl);
  if (lab.results?.gif?.gifUrl) URL.revokeObjectURL(lab.results.gif.gifUrl);
}

function lab2SetInput(picture, name) {
  const lab = state.lab2;
  if (lab.results?.gif?.gifUrl) URL.revokeObjectURL(lab.results.gif.gifUrl);
  delete lab.results.gif;
  Object.assign(lab, {
    input: { picture, name },
    results: {},
    rectangles: [],
    mask: null,
    imageId: lab.imageId + 1,
    aiTarget: picture.w <= 250 && picture.h <= 250 ? { w: picture.w, h: picture.h, bytes: new Uint8ClampedArray(picture.bytes) } : null,
    aiUndo: [],
    aiRedo: [],
    aiLog: [],
  });
  if (typeof retouchReset === 'function') retouchReset('lab2');
  state.error = state.notice = null;
}

function lab2SetGifInput(bytes, name) {
  const lab = state.lab2;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const decoded = gifDecode(u8);
  lab2RevokeGifUrls(lab);
  const previewUrl = URL.createObjectURL(new Blob([u8], { type: 'image/gif' }));
  lab.gifInput = {
    name,
    bytes: u8,
    w: decoded.w,
    h: decoded.h,
    frameCount: decoded.frames.length,
    previewUrl,
  };
  lab.input = { picture: decoded.frames[0], name };
  lab.results = {};
  lab.rectangles = [];
  lab.mask = null;
  lab.imageId += 1;
  if (typeof retouchReset === 'function') retouchReset('lab2');
  state.error = null;
  state.notice = `GIF 로드됨 · ${decoded.w}×${decoded.h} · ${decoded.frames.length}프레임`;
}

async function lab2LoadPaletteFile(file) {
  const text = await file.text();
  const parsed = lab2ParsePaletteFile(text);
  if (!parsed.length) {
    state.error = '팔레트 파일(.hex/.gpl/.pal)에서 색을 찾지 못했습니다.';
    update();
    return;
  }
  const lab = state.lab2;
  lab.customPalette = parsed;
  lab.customPaletteName = `${file.name} (${parsed.length}색)`;
  delete lab.results.elastic;
  state.error = null;
  state.notice = `팔레트 불러옴: ${lab.customPaletteName}`;
  update();
}

function lab2SavePaletteHex() {
  const lab = state.lab2;
  const pal = lab.results.elastic?.palette ?? lab.customPalette;
  if (!pal?.length) return;
  const text = lab2ExportHexPalette(pal);
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'dotmaker-palette.hex';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  state.notice = `팔레트 ${pal.length}색을 .hex로 내보냈습니다.`;
  update();
}

async function lab2SaveOutputGif() {
  const gif = state.lab2.results.gif;
  if (!gif?.gifBytes) return;
  const baseName = (state.lab2.gifInput?.name || activeFileName('lab2') || '도트움짤').replace(/\.[^.]+$/, '');
  const suggestedName = `${baseName}-도트-${gif.w}x${gif.h}.gif`;
  const blob = new Blob([gif.gifBytes], { type: 'image/gif' });
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        id: 'dotmaker-gif-save',
        suggestedName,
        types: [{ description: 'GIF 애니메이션', accept: { 'image/gif': ['.gif'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      state.notice = `GIF를 저장했습니다 · ${suggestedName}`;
      update();
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = suggestedName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  state.notice = `GIF를 저장했습니다 · ${suggestedName}`;
  update();
}

function lab2SyncAiTarget(fromPicture, label = '가져온 그림') {
  const lab = state.lab2;
  if (!fromPicture) return;
  if (fromPicture.w > 250 || fromPicture.h > 250) {
    state.error = `AI 부분 리터치는 250×250px 이하 도트 그림만 다룹니다(지금 ${fromPicture.w}×${fromPicture.h}px).`;
    return;
  }
  lab.aiTarget = { w: fromPicture.w, h: fromPicture.h, bytes: new Uint8ClampedArray(fromPicture.bytes) };
  lab.aiUndo = [];
  lab.aiRedo = [];
  lab.aiLog = [`대상 설정: ${label} (${fromPicture.w}×${fromPicture.h})`];
  lab.results.airetouch = {
    picture: lab.aiTarget,
    status: `편집 준비 · ${fromPicture.w}×${fromPicture.h}px`,
  };
  state.error = null;
}

function lab2EnsureAiTarget() {
  const lab = state.lab2;
  if (lab.aiTarget) return lab.aiTarget;
  // AI 리터치는 도트 크기(250px 이하) 그림만 대상으로 삼는다. 큰 원본을 보내면 좌표 눈금 그림이 수천 px로 커진다.
  const small = picture => (picture && picture.w <= 250 && picture.h <= 250 ? picture : null);
  const candidate = small(lab.results.elastic?.picture)
    ?? small(lab.results.gridfix?.picture)
    ?? (typeof rawResult === 'function' ? small(rawResult('dot')) ?? small(rawResult('lab')) : null)
    ?? small(lab.input?.picture);
  if (candidate) lab2SyncAiTarget(candidate, '현재 이미지');
  return lab.aiTarget;
}

function lab2ApplyOpsToTarget(parsed) {
  const lab = state.lab2;
  const target = lab2EnsureAiTarget();
  if (!target) {
    state.error = '먼저 도트화 결과나 이미지를 넣어 주세요.';
    update();
    return;
  }
  const palette = lab.customPalette ?? lab.results.elastic?.palette ?? null;
  const applied = lab2ApplyAiOps(target, parsed.ops, {
    lockPalette: lab.aiLockPalette && Boolean(palette?.length),
    palette,
  });
  if (!applied.changedPixels) {
    state.notice = '적용된 픽셀 변화가 없습니다(명령 좌표나 색상을 확인해 주세요).';
    update();
    return;
  }
  lab.aiUndo.push({ changes: applied.changes, note: parsed.note || `명령 ${applied.appliedOps}개` });
  lab.aiRedo = [];
  lab.aiTarget = applied.picture;
  const summary = `${parsed.note ? parsed.note + ' · ' : ''}명령 ${applied.appliedOps}개 · ${applied.changedPixels}px 수정`;
  lab.aiLog.unshift(summary);
  if (lab.aiLog.length > 8) lab.aiLog.pop();
  lab.results.airetouch = {
    picture: lab.aiTarget,
    status: `${lab.aiTarget.w}×${lab.aiTarget.h}px · ${summary}`,
  };
  state.notice = summary;
  state.error = null;
}

function lab2AiStep(back) {
  const lab = state.lab2;
  const from = back ? lab.aiUndo : lab.aiRedo;
  const to = back ? lab.aiRedo : lab.aiUndo;
  if (!from.length || !lab.aiTarget) return false;
  const entry = from.pop();
  lab.aiTarget = lab2UndoAiChanges(lab.aiTarget, entry.changes, back);
  to.push(entry);
  lab.results.airetouch = {
    picture: lab.aiTarget,
    status: `${lab.aiTarget.w}×${lab.aiTarget.h}px · ${back ? '되돌림' : '다시 적용'}: ${entry.note}`,
  };
  state.notice = `${back ? '되돌림' : '다시 적용'}: ${entry.note}`;
  update();
  return true;
}

async function lab2RunAiRetouch() {
  const lab = state.lab2;
  if (state.busy) return;
  const target = lab2EnsureAiTarget();
  if (!target) {
    state.error = '먼저 이미지를 열거나 도트화 탭 결과를 가져와 주세요.';
    update();
    return;
  }
  if (lab.aiManualMode) {
    try {
      const parsed = lab2ParseAiOps(lab.aiManualJson);
      lab2ApplyOpsToTarget(parsed);
    } catch (error) {
      state.error = error.message;
    }
    update();
    return;
  }
  const provider = lab.aiProvider;
  const key = await cloudKey.get(provider);
  if (!key) {
    state.error = `${CLOUD[provider].name} API 키가 없습니다. 'AI 보정' 탭에서 키를 저장하거나 '로컬 JSON 명령 모드'를 켜세요.`;
    update();
    return;
  }
  if (!lab.aiPrompt.trim()) {
    state.error = 'AI에게 시킬 수정 내용을 입력해 주세요.';
    update();
    return;
  }
  const palette = lab.customPalette ?? lab.results.elastic?.palette ?? lab2OklabWuPalette(target, 24, { collapseBW: false, mergeThreshold: 0 });
  state.operation = `${CLOUD[provider].name} AI 부분 리터치 생성 중`;
  state.error = state.notice = null;
  update();
  try {
    const parsed = await cloudAiRetouch(provider, key, {
      picture: target,
      reference: lab.input?.picture ?? state.original ?? null,
      instruction: lab.aiPrompt.trim(),
      palette,
      lockPalette: lab.aiLockPalette,
    });
    lab2ApplyOpsToTarget(parsed);
  } catch (error) {
    state.error = error.message;
  } finally {
    state.operation = null;
    update();
  }
}

async function lab2Run() {
  const lab = state.lab2;
  if (state.busy) return;
  const { mode, input, rectangles, mask, localEffect } = lab;
  const integerIn = (value, min, max) => /^\d+$/.test(String(value)) && +value >= min && +value <= max;

  if (mode === 'airetouch') return lab2RunAiRetouch();

  if (mode === 'gif') {
    if (!lab.gifInput?.bytes) {
      state.error = '먼저 .gif 파일을 열어 주세요.';
      update();
      return;
    }
    if (!integerIn(lab.gifSize, 16, 200) || !integerIn(lab.gifColors, 2, 64)) {
      state.error = 'GIF 긴 변은 16~200px, 색 수는 2~64로 입력해 주세요.';
      update();
      return;
    }
    state.notice = null;
    try {
      const copyBuf = lab.gifInput.bytes.slice().buffer;
      const options = {
        size: +lab.gifSize,
        colors: +lab.gifColors,
        dither: lab.gifDither,
        ditherStrength: Number(lab.ditherStrength) || 0.5,
        sharedPalette: lab.gifSharedPalette,
        elastic: lab.elasticGrid,
        contrastExpansion: lab.contrastExpansion ? 1 : 0,
        collapseBW: lab.collapseBW,
        customPalette: lab.customPalette,
      };
      const res = await engine.request('lab2Gif', { gifBytes: copyBuf, options }, 'GIF 프레임 도트화 중', [copyBuf]);
      const outU8 = new Uint8Array(res.gifBytes);
      if (lab.results.gif?.gifUrl) URL.revokeObjectURL(lab.results.gif.gifUrl);
      const gifUrl = URL.createObjectURL(new Blob([outU8], { type: 'image/gif' }));
      lab.results.gif = {
        picture: res.previewFrame,
        gifBytes: outU8,
        gifUrl,
        w: res.w,
        h: res.h,
        frameCount: res.frameCount,
        colors: res.colors,
        status: `GIF ${res.w}×${res.h}px · ${res.frameCount}프레임 · ${res.colors}색 (${res.ms}ms)`,
      };
    } catch (error) {
      state.error = error.message;
    }
    update();
    return;
  }

  if (!input) return;

  if (mode === 'elastic') {
    if (!integerIn(lab.size, 16, 250) || !integerIn(lab.colors, 2, 64)) {
      state.error = '긴 변은 16~250px, 색 수는 2~64로 입력해 주세요.';
      update();
      return;
    }
    state.notice = null;
    try {
      const options = {
        size: +lab.size,
        colors: +lab.colors,
        elastic: lab.elasticGrid,
        contrastExpansion: lab.contrastExpansion ? 1 : 0,
        quantizer: lab.quantizer,
        collapseBW: lab.collapseBW,
        dither: lab.dither,
        ditherStrength: Number(lab.ditherStrength) || 0.5,
        customPalette: lab.customPalette,
      };
      const res = await engine.request('lab2Elastic', { source: input.picture, options }, '탄성 격자·Oklab 도트화 중');
      if (typeof retouchReset === 'function') retouchReset('lab2');
      lab.results.elastic = {
        picture: res.picture,
        palette: res.palette,
        moved: res.moved,
        status: `${res.picture.w}×${res.picture.h}px · ${res.colors}색 · 탄성 이동 ${res.moved}곳`,
      };
    } catch (error) {
      state.error = error.message;
    }
    update();
    return;
  }

  if (mode === 'gridfix') {
    const manualStep = lab.gridAuto ? 0 : Number(lab.manualStep);
    if (!lab.gridAuto && (!Number.isFinite(manualStep) || manualStep < 2 || manualStep > 40)) {
      state.error = '직접 격자 간격은 2~40px 사이로 입력해 주세요.';
      update();
      return;
    }
    const gridColors = Number(lab.gridColors) || 0;
    if (gridColors !== 0 && (gridColors < 2 || gridColors > 64)) {
      state.error = '후처리 색 수는 0(유지) 또는 2~64로 입력해 주세요.';
      update();
      return;
    }
    state.notice = null;
    try {
      const options = {
        manualStep,
        colors: gridColors,
        quantizer: lab.quantizer,
        collapseBW: lab.collapseBW,
      };
      const res = await engine.request('lab2GridFix', { source: input.picture, options }, '다중 탐지기 격자 복구 중');
      if (typeof retouchReset === 'function') retouchReset('lab2');
      lab.results.gridfix = {
        picture: res.picture,
        stepX: res.stepX,
        stepY: res.stepY,
        consensus: res.consensus,
        confidence: res.confidence,
        status: `${res.cols}×${res.rows}px 복원 · 간격 ${res.stepX}×${res.stepY}px · 합의 ${res.consensus} (${res.confidence})`,
      };
    } catch (error) {
      state.error = error.message;
    }
    update();
    return;
  }

  // 기존 실험실 2 모드 (protect / flatten / ai)
  const effect = mode === 'ai' ? localEffect : mode;
  if (!integerIn(lab.size, 16, 250) || !integerIn(lab.colors, 2, 64)) {
    state.error = '긴 변은 16~250px, 색 수는 2~64로 입력해 주세요.';
    update();
    return;
  }
  if (effect === 'flatten' && !integerIn(lab.radius, 1, 12)) {
    state.error = '색면 정리 반경은 1~12px로 입력해 주세요.';
    update();
    return;
  }
  if ((mode === 'protect' && !rectangles.length) || (mode === 'ai' && !mask)) return;
  state.notice = null;
  try {
    const options = {
      mode: effect,
      size: +lab.size,
      colors: +lab.colors,
      radius: +lab.radius,
      region: mode === 'ai' ? mask : null,
      local: mode === 'ai',
    };
    const { picture, colors } = await engine.request('lab2', {
      source: input.picture,
      options,
      rectangles: mode === 'protect' ? rectangles : null,
    }, '실험실 2 도트화 중');
    if (typeof retouchReset === 'function') retouchReset('lab2');
    lab.results[mode] = { picture, status: `${picture.w}×${picture.h}px · ${colors}색` };
  } catch (error) {
    state.error = error.message;
  }
  update();
}

async function lab2Select(point) {
  const lab = state.lab2;
  if (state.busy) return;
  state.notice = null;
  const source = lab.input.picture;
  const [x, y] = point.map(Math.floor);
  if (!source.bytes[(y * source.w + x) * 4 + 3]) {
    state.error = '투명 배경 위가 아닌 캐릭터 안쪽을 눌러 주세요.';
    update();
    return;
  }
  try {
    const { mask } = await engine.request('samSelect', { source, imageId: lab.imageId, point }, 'AI 부위 선택 준비 중');
    lab.mask = mask;
    delete lab.results.ai;
    state.notice = '부위를 선택했습니다. 적용할 효과를 고르고 ‘도트화’를 누르세요.';
  } catch (error) {
    state.error = error.message;
  }
  update();
}

function lab2Controls() {
  const lab = state.lab2, { mode } = lab, busy = Boolean(state.busy);
  const change = (key, value) => {
    if (key === 'localEffect' && lab[key] !== value) delete lab.results.ai;
    lab[key] = value;
    state.notice = state.error = null;
    update();
  };
  const modes = segmented(LAB2_MODES, mode, value => change('mode', value), busy, '실험실 2 변환 방식');
  const input = (key, label, min, max, step = 1) => labelled(label, el('input', {
    type: 'number', min, max, step, value: lab[key], disabled: busy,
    oninput: event => { lab[key] = event.target.value; },
  }));
  const reuse = state.original && el('button', {
    type: 'button', disabled: busy, textContent: '도트화 탭 원본 가져오기',
    onclick: () => { lab2SetInput(state.original, state.fileName); update(); },
  });

  if (mode === 'elastic') {
    const ditherSelect = labelled('디더링', el('select', {
      disabled: busy,
      'aria-label': '실험실 2 디더링',
      onchange: event => change('dither', event.target.value),
    }, ...LAB2_DITHER_OPTS.map(([v, t]) => el('option', { value: v, textContent: t, selected: lab.dither === v }))));

    const palLoad = el('button', {
      type: 'button', disabled: busy, textContent: '팔레트 파일(.hex/.gpl/.pal)…',
      onclick: () => {
        const inp = el('input', { type: 'file', accept: '.hex,.gpl,.pal,.txt' });
        inp.onchange = () => { if (inp.files[0]) lab2LoadPaletteFile(inp.files[0]); };
        inp.click();
      },
    });
    const palClear = lab.customPalette && el('button', {
      type: 'button', disabled: busy, textContent: '고정 팔레트 끔',
      onclick: () => { lab.customPalette = null; lab.customPaletteName = ''; delete lab.results.elastic; update(); },
    });
    const activePal = lab.customPalette ?? lab.results.elastic?.palette ?? null;
    const palExport = activePal?.length && el('button', {
      type: 'button', disabled: busy, textContent: '.hex 내보내기', onclick: lab2SavePaletteHex,
    });
    const swatches = activePal?.length && el('div', { className: 'lab2-pal' },
      ...activePal.slice(0, 32).map(([r, g, b]) => el('span', {
        className: 'lab2-swatch',
        style: `background:rgb(${r},${g},${b})`,
        title: `rgb(${r},${g},${b})`,
      })),
      activePal.length > 32 && el('span', { className: 'note', textContent: `+${activePal.length - 32}` }));

    const run = el('button', {
      type: 'button', className: 'primary', textContent: '도트화', onclick: lab2Run, disabled: busy || !lab.input,
    });
    return el('div', { className: 'stack' },
      row(modes),
      row(
        input('size', '긴 변(px)', 16, 250),
        input('colors', '색 수', 2, 64),
        ditherSelect,
        lab.dither !== 'none' && input('ditherStrength', '디더링 강도', 0.1, 1, 0.1),
        run,
        reuse,
      ),
      row(
        toggle('탄성 격자', lab.elasticGrid, v => change('elasticGrid', v), busy, '셀 경계를 원본의 미세한 선 위치에 맞춰 당겨 줍니다.'),
        toggle('고대비 디테일 보존', lab.contrastExpansion, v => change('contrastExpansion', v), busy, '눈 하이라이트 등 작은 고대비 점을 축소 전 살짝 확장해 소실을 막습니다.'),
        toggle('Oklab Wu 양자화', lab.quantizer === 'wu', v => change('quantizer', v ? 'wu' : 'rgb'), busy, '인간 시각 기반 Oklab 색공간에서 Wu 분산 최소화 양자화를 씁니다.'),
        toggle('근접 흑백 정리', lab.collapseBW, v => change('collapseBW', v), busy, '무채색에 가까운 아주 밝은/어두운 노이즈를 순백/가장 어두운 색으로 모읍니다.'),
        palLoad, palClear, palExport,
        lab.customPaletteName && el('span', { className: 'lab2-badge', textContent: lab.customPaletteName }),
      ),
      swatches,
      el('p', { className: 'note', textContent: 'raster_to_pixel 방식의 Elastic Grid, 고대비 점 보호, Oklab Wu 양자화와 Blue Noise·Atkinson·Floyd-Steinberg 디더링을 조합해 테스트합니다.' }),
    );
  }

  if (mode === 'gridfix') {
    const run = el('button', {
      type: 'button', className: 'primary', textContent: '격자 복구 실행', onclick: lab2Run, disabled: busy || !lab.input,
    });
    const res = lab.results.gridfix;
    return el('div', { className: 'stack' },
      row(modes),
      row(
        toggle('자동 간격 합의', lab.gridAuto, v => change('gridAuto', v), busy, '자기상관·런렝스·이동 비유사도 3종 탐지기로 비정수 도트 간격을 자동 찾습니다.'),
        !lab.gridAuto && input('manualStep', '격자 크기(px)', 2, 40, 0.25),
        input('gridColors', '후처리 색 수(0=유지)', 0, 64),
        toggle('근접 흑백 정리', lab.collapseBW, v => change('collapseBW', v), busy),
        run,
        reuse,
      ),
      res && row(el('span', { className: 'lab2-badge', textContent: `감지 간격 ${res.stepX}×${res.stepY}px · 합의 ${res.consensus} · 신뢰도 ${res.confidence}` })),
      el('p', { className: 'note', textContent: 'AI 생성기나 비정수 배율 업스케일로 뭉개진 가짜 도트 그림에서 숨은 격자를 찾아 원본 해상도로 복원합니다(Retro-Diffusion pixel-art-fixer 방식).' }),
    );
  }

  if (mode === 'gif') {
    const pickGif = el('button', {
      type: 'button', disabled: busy, textContent: 'GIF 파일 열기…',
      onclick: () => {
        const inp = el('input', { type: 'file', accept: '.gif,image/gif' });
        inp.onchange = async () => {
          const f = inp.files?.[0];
          if (!f) return;
          try {
            const buf = new Uint8Array(await f.arrayBuffer());
            lab2SetGifInput(buf, f.name);
          } catch (error) {
            state.error = error.message;
          }
          update();
        };
        inp.click();
      },
    });
    const ditherSelect = labelled('디더링', el('select', {
      disabled: busy,
      'aria-label': 'GIF 디더링',
      onchange: event => change('gifDither', event.target.value),
    }, ...LAB2_DITHER_OPTS.map(([v, t]) => el('option', { value: v, textContent: t, selected: lab.gifDither === v }))));
    const run = el('button', {
      type: 'button', className: 'primary', textContent: 'GIF 도트화', onclick: lab2Run, disabled: busy || !lab.gifInput,
    });
    const saveGif = lab.results.gif?.gifBytes && el('button', {
      type: 'button', disabled: busy, textContent: 'GIF 저장…', onclick: lab2SaveOutputGif,
    });
    return el('div', { className: 'stack' },
      row(modes),
      row(
        pickGif,
        input('gifSize', '긴 변(px)', 16, 200),
        input('gifColors', '색 수', 2, 64),
        ditherSelect,
        toggle('프레임 공통 팔레트', lab.gifSharedPalette, v => change('gifSharedPalette', v), busy, '모든 프레임이 한 팔레트를 공유해 색 깜빡임을 막습니다.'),
        run,
        saveGif,
      ),
      lab.gifInput && row(el('span', { className: 'lab2-badge', textContent: `입력: ${lab.gifInput.name} (${lab.gifInput.w}×${lab.gifInput.h}, ${lab.gifInput.frameCount}프레임)` })),
      el('p', { className: 'note', textContent: 'GIF89a 프레임을 분해해 공통 팔레트·탄성 격자로 일괄 도트화한 뒤 투명 배경 유지 움짤로 다시 묶습니다.' }),
    );
  }

  if (mode === 'airetouch') {
    const dotRes = typeof rawResult === 'function' ? (rawResult('dot') ?? rawResult('lab')) : null;
    const importDot = dotRes && el('button', {
      type: 'button', disabled: busy, textContent: '도트화 결과 가져오기',
      onclick: () => { lab2SyncAiTarget(dotRes, '도트화 결과'); update(); },
    });
    const importLab2 = (lab.results.elastic?.picture || lab.results.gridfix?.picture) && el('button', {
      type: 'button', disabled: busy, textContent: '탄성/복구 결과 가져오기',
      onclick: () => { lab2SyncAiTarget(lab.results.elastic?.picture ?? lab.results.gridfix?.picture, '실험실 2 결과'); update(); },
    });
    const provSelect = labelled('모델', el('select', {
      disabled: busy || lab.aiManualMode,
      'aria-label': 'AI 리터치 제공자',
      onchange: event => change('aiProvider', event.target.value),
    },
      el('option', { value: 'gemini', textContent: `Gemini 2.5 Flash${cloudKey.tail('gemini') ? ' (키 있음)' : ' (키 없음)'}`, selected: lab.aiProvider === 'gemini' }),
      el('option', { value: 'openai', textContent: `OpenAI GPT-4o${cloudKey.tail('openai') ? ' (키 있음)' : ' (키 없음)'}`, selected: lab.aiProvider === 'openai' }),
    ));
    const undoBtn = el('button', {
      type: 'button', disabled: busy || !lab.aiUndo.length, textContent: `되돌리기 (${lab.aiUndo.length})`,
      onclick: () => lab2AiStep(true),
    });
    const redoBtn = el('button', {
      type: 'button', disabled: busy || !lab.aiRedo.length, textContent: `다시 하기 (${lab.aiRedo.length})`,
      onclick: () => lab2AiStep(false),
    });
    const run = el('button', {
      type: 'button', className: 'primary',
      textContent: lab.aiManualMode ? 'JSON 명령 적용' : 'AI 리터치 실행',
      onclick: lab2RunAiRetouch,
      disabled: busy || (!lab.aiTarget && !lab.input && !dotRes),
    });
    const promptInput = !lab.aiManualMode && el('input', {
      type: 'text', className: 'wide', value: lab.aiPrompt, disabled: busy,
      placeholder: '예: 눈 하이라이트를 찍고 끊긴 외곽선을 이어 줘',
      'aria-label': 'AI 부분 리터치 지시',
      oninput: event => { lab.aiPrompt = event.target.value; },
    });
    const jsonArea = lab.aiManualMode && el('textarea', {
      className: 'lab2-json', value: lab.aiManualJson, disabled: busy,
      'aria-label': 'AI 도구 JSON 입력',
      oninput: event => { lab.aiManualJson = event.target.value; },
    });

    return el('div', { className: 'stack' },
      row(modes),
      row(importDot, importLab2, reuse, provSelect,
        toggle('팔레트 잠금', lab.aiLockPalette, v => change('aiLockPalette', v), busy, '기존 이미지 팔레트 안의 색만 사용해 색감이 틀어지지 않게 합니다.'),
        toggle('로컬 JSON 명령 모드', lab.aiManualMode, v => change('aiManualMode', v), busy, 'API 키 없이 draw_pixel·draw_line·flood_fill·color_swap JSON을 직접 테스트합니다.'),
        undoBtn, redoBtn),
      row(promptInput, jsonArea, run),
      lab.aiLog.length > 0 && row(el('span', { className: 'lab2-badge', textContent: lab.aiLog[0] })),
      el('p', { className: 'note', textContent: '그림을 새로 그리지 않고 좌표 기반 픽셀 도구(draw_pixel, draw_line, flood_fill 등)만 실행해 원본 격자를 100% 유지합니다.' }),
    );
  }

  // 기존 protect / flatten / ai 모드
  const effects = mode === 'ai' && segmented([['protect', '선택 부위 보호'], ['flatten', '선택 부위 색면 정리']],
    lab.localEffect, value => change('localEffect', value), busy, '선택 부위 처리 방식');
  const hasSelection = mode === 'protect' ? lab.rectangles.length > 0 : mode === 'ai' && Boolean(lab.mask);
  const clear = hasSelection && el('button', {
    type: 'button', textContent: '선택 지우기', disabled: busy,
    onclick: () => {
      if (mode === 'protect') lab.rectangles = [];
      else lab.mask = null;
      delete lab.results[mode];
      state.notice = state.error = null;
      update();
    },
  });
  const run = el('button', {
    type: 'button', className: 'primary', textContent: '도트화', onclick: lab2Run,
    disabled: busy || !lab.input || (mode !== 'flatten' && !hasSelection),
  });
  const hints = {
    protect: '눈·입·장식처럼 남기고 싶은 부위를 원본 위에서 드래그하세요. 여러 곳을 표시할 수 있습니다.',
    flatten: '원본에서 색면 안의 잔색을 먼저 정리합니다. 반경이 클수록 강하게 정리됩니다.',
    ai: '원본에서 머리카락이나 후드 안쪽을 클릭하세요. 첫 사용 시 MobileSAM 모델 약 45MB와 공통 AI 실행 파일을 받습니다.',
  };
  return el('div', { className: 'stack' },
    row(modes),
    effects && row(effects),
    row(
      input('size', '긴 변(px)', 16, 250),
      input('colors', '색 수', 2, 64),
      (mode === 'flatten' || (mode === 'ai' && lab.localEffect === 'flatten')) && input('radius', '정리 반경(px)', 1, 12),
      run, clear, reuse,
    ),
    el('p', { className: 'note', textContent: hints[mode] }),
  );
}

function lab2Pointer(canvas, event) {
  const bounds = canvas.getBoundingClientRect();
  const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
  const x = (event.clientX - (bounds.left + (bounds.width - canvas.width * scale) / 2)) / scale;
  const y = (event.clientY - (bounds.top + (bounds.height - canvas.height * scale) / 2)) / scale;
  return [x, y];
}

function lab2Preview() {
  const lab = state.lab2;
  const { mode, input, results } = lab;

  if (mode === 'gif') {
    if (!lab.gifInput) {
      return el('button', {
        type: 'button', className: 'empty drop',
        onclick: () => {
          const inp = el('input', { type: 'file', accept: '.gif,image/gif' });
          inp.onchange = async () => {
            const f = inp.files?.[0];
            if (!f) return;
            try { lab2SetGifInput(new Uint8Array(await f.arrayBuffer()), f.name); } catch (e) { state.error = e.message; }
            update();
          };
          inp.click();
        },
      }, el('strong', { textContent: 'GIF 파일을 여기에 놓으세요' }), el('span', { textContent: '또는 눌러서 .gif 애니메이션 고르기' }));
    }
    const origSec = preview(`원본 GIF · ${lab.gifInput.name}`, input?.picture, false, null, {
      sizeText: `${lab.gifInput.w} × ${lab.gifInput.h} px · ${lab.gifInput.frameCount}프레임`,
    });
    const origFrame = origSec.querySelector('.frame');
    origFrame.replaceChildren(el('img', { className: 'lab2-gif-img', src: lab.gifInput.previewUrl, alt: '원본 GIF' }));

    const gifRes = results.gif;
    const resSec = preview('도트 GIF 결과', gifRes?.picture, true, null, {
      sizeText: gifRes ? `${gifRes.w} × ${gifRes.h} px · ${gifRes.frameCount}프레임` : '',
    });
    if (gifRes?.gifUrl) {
      resSec.querySelector('.frame').replaceChildren(el('img', { className: 'lab2-gif-img', src: gifRes.gifUrl, alt: '도트 GIF 결과' }));
    }
    return el('div', { className: 'previews' }, origSec, resSec);
  }

  if (mode === 'airetouch') {
    const target = lab2EnsureAiTarget();
    if (!target) {
      return el('button', { type: 'button', className: 'empty drop', onclick: () => $('file').click() },
        el('strong', { textContent: '이미지를 놓거나 도트화 결과를 가져오세요' }), el('span', { textContent: '먼저 도트화 탭에서 변환하거나 파일을 여세요' }));
    }
    const refPic = input?.picture ?? state.original ?? target;
    return el('div', { className: 'previews' },
      preview('참고 원본', refPic, refPic.w <= 250 && refPic.h <= 250),
      preview('결과', target, true));
  }

  if (!input) {
    return el('button', { type: 'button', className: 'empty drop', onclick: () => $('file').click() },
      el('strong', { textContent: '이미지를 여기에 놓으세요' }), el('span', { textContent: '또는 눌러서 이미지 고르기' }));
  }

  const source = input.picture;
  const original = preview(input.name ? `원본 · ${input.name}` : '원본', source, false);
  const canvas = original.querySelector('canvas');
  if (mode === 'protect' || mode === 'ai') canvas.classList.add('select-region');

  const context = canvas.getContext('2d');
  const paint = drag => {
    context.putImageData(new ImageData(new Uint8ClampedArray(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength), source.w, source.h), 0, 0);
    if (mode !== 'protect') return;
    context.fillStyle = 'rgba(78, 210, 255, 0.26)';
    context.strokeStyle = '#42d5ff';
    context.lineWidth = Math.max(1, Math.max(source.w, source.h) / 350);
    for (const [x0, y0, x1, y1] of drag ? [...lab.rectangles, drag] : lab.rectangles) {
      context.fillRect(x0, y0, x1 - x0, y1 - y0);
      context.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
  };
  if (mode === 'protect') {
    paint();
    let start = null;
    const area = (a, b, max) => [Math.max(0, Math.floor(Math.min(a, b))), Math.min(max, Math.floor(Math.max(a, b)) + 1)];
    const box = event => {
      const [x, y] = lab2Pointer(canvas, event);
      const [x0, x1] = area(start[0], x, source.w), [y0, y1] = area(start[1], y, source.h);
      return [x0, y0, x1, y1];
    };
    canvas.onpointerdown = event => {
      if (state.busy || event.button !== 0 || !event.isPrimary) return;
      const [x, y] = lab2Pointer(canvas, event);
      if (x < 0 || x >= source.w || y < 0 || y >= source.h) return;
      start = [x, y];
      canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = event => { if (start && event.isPrimary) paint(box(event)); };
    canvas.onpointercancel = () => { start = null; paint(); };
    canvas.onpointerup = event => {
      if (!start || !event.isPrimary) return;
      lab.rectangles.push(box(event));
      start = null;
      delete results.protect;
      state.notice = state.error = null;
      update();
    };
  } else if (mode === 'ai') {
    if (lab.mask) {
      const pixels = context.getImageData(0, 0, source.w, source.h);
      for (let i = 0; i < lab.mask.length; i++) {
        if (!lab.mask[i]) continue;
        const p = i * 4;
        pixels.data[p] *= 0.62;
        pixels.data[p + 1] = pixels.data[p + 1] * 0.62 + 74;
        pixels.data[p + 2] = pixels.data[p + 2] * 0.62 + 97;
      }
      context.putImageData(pixels, 0, 0);
    }
    canvas.onclick = event => {
      const [x, y] = lab2Pointer(canvas, event);
      if (x < 0 || x >= source.w || y < 0 || y >= source.h) return;
      lab2Select([x, y]);
    };
  }

  const base = results[mode]?.picture ?? null;
  const shown = base ? (typeof retouchResult === 'function' ? retouchResult('lab2', base) : base) : null;
  const showing = Boolean(state.compare && shown && source);
  const actions = shown ? [compareButton(showing), retouchToggleButton(base)] : [];
  const after = showing
    ? preview('원본 (같은 자리)', source, false, actions, { displaySize: shown, smooth: true, sizeText: `${shown.w} × ${shown.h} px 자리` })
    : preview('결과', shown, true, actions, { retouchBase: retouch.active ? base : null });

  return el('div', { className: 'previews' }, original, after);
}
