// 실험 탭(베타): 그림을 도트 크기·색 수만 골라 도트로 바꾼다. 배경 지우기를 끄면 그림 전체를 배경째 바꾼다.
// 도트 크기(원본 몇 픽셀을 한 칸으로) 또는 결과 크기(긴 변 칸 수)와 색 뽑는 방식(자동 N색 / 커스텀 팔레트)만 고른다.
// 계산(lab-core.js)은 작업자가 하고, 화면은 설정·결과 표시만 한다. 다른 탭의 결과에는 영향을 주지 않는다.

// 커스텀 팔레트 기본 16색: 옛 PC 느낌의 디지털 RGB 16색(앞 8개는 밝은 8색이라 8색만 써도 흰색·원색이 있다).
// 17번째부터는 4단계 RGB 조합으로 채운다.
const LAB_BASE16 = ['000000', '0000ff', 'ff0000', 'ff00ff', '00ff00', '00ffff', 'ffff00', 'ffffff',
  '808080', '000080', '800000', '800080', '008000', '008080', '808000', 'c0c0c0'];
const LAB_COUNTS = { auto: [8, 16, 32, 64, 256], custom: [8, 16, 32, 64] };
// 저장하고 되돌리기(설정 히스토리)에 쓰는 설정 이름
const LAB_KEYS = ['block', 'size', 'cutout', 'method', 'protect', 'repair', 'oeStrength', 'kuwahara', 'dither', 'cleanJaggies', 'selOut',
  'mode', 'count', 'palette', 'mapleMaterials', 'mapleTones', 'mapleOutline', 'mapleHueShift', 'mapleBoundary'];
const LAB_METHODS = [['average', '평균'], ['vote', '투표'], ['pixeloe', 'PixelOE'], ['snap', '격자 정렬'], ['maple', '메이플 램프']];
const LAB_OE_LEVELS = [[1, '약하게'], [2, '보통'], [3, '강하게']];
const LAB_DITHERS = [['none', '끄기'], ['bayer2', 'Bayer 2×2'], ['bayer4', 'Bayer 4×4']];
const LAB_OUTLINES = [['ink', '진한 잉크'], ['material', '재질 색'], ['none', '없음']];

function labDefaultPalette() {
  const colors = [...LAB_BASE16], levels = ['00', '55', 'aa', 'ff'];
  for (const r of levels) for (const g of levels) for (const b of levels) {
    if (colors.length < 64 && !colors.includes(r + g + b)) colors.push(r + g + b);
  }
  return colors;
}

function labInitial() {
  const saved = store.get('lab.palette', null);
  const mode = store.get('lab.mode', 'auto') === 'custom' ? 'custom' : 'auto';
  const count = store.get('lab.count', 16), size = store.get('lab.size', 0), method = store.get('lab.method', 'average');
  const dither = store.get('lab.dither', 'none');
  const between = (key, min, max, fallback) => Math.min(max, Math.max(min, Number(store.get(key, fallback)) || fallback));
  return {
    input: null,     // 이 탭에 따로 넣은 그림 { name, picture } — 없으면 도트화 탭에서 연 원본을 쓴다
    block: Math.min(32, Math.max(1, Number(store.get('lab.block', 4)) || 4)),
    size: isSize(size) ? size : 0,   // 결과 크기(긴 변 칸 수). 0이면 도트 크기대로
    cutout: store.get('lab.cutout', true) !== false,  // 배경 지우기(기본 켬)
    cut: null,       // 배경을 지운 그림 { from: 바꿀 그림, picture } — 못 지웠으면 picture가 null
    cutting: null,   // 지금 배경을 지우고 있는 그림
    method: LAB_METHODS.some(([v]) => v === method) ? method : 'average',   // 줄이는 방식
    protect: store.get('lab.protect', true) !== false,   // 투표: 작은 디테일 지키기
    repair: store.get('lab.repair', true) !== false,     // 투표·PixelOE: 외곽선 틈 메우기
    oeStrength: between('lab.oeStrength', 1, 3, 2),      // PixelOE: 윤곽 강조 강도 (1~3)
    kuwahara: store.get('lab.kuwahara', false) === true, // 전처리: 질감 정리(Kuwahara)
    dither: LAB_DITHERS.some(([v]) => v === dither) ? dither : 'none', // 디더링: none / bayer2 / bayer4
    cleanJaggies: store.get('lab.cleanJaggies', false) === true,       // 마무리: 계단 정리
    selOut: store.get('lab.selOut', false) === true,                   // 마무리: 유채색 윤곽선
    mapleMaterials: between('lab.mapleMaterials', 2, 16, 8),   // 메이플 램프: 재질 수
    mapleTones: between('lab.mapleTones', 2, 5, 3),            // 메이플 램프: 재질마다 음영 단계
    mapleOutline: LAB_OUTLINES.some(([v]) => v === store.get('lab.mapleOutline', 'ink')) ? store.get('lab.mapleOutline', 'ink') : 'ink',
    mapleHueShift: store.get('lab.mapleHueShift', true) !== false,
    mapleBoundary: store.get('lab.mapleBoundary', true) !== false,
    mode,
    count: LAB_COUNTS[mode].includes(count) ? count : 16,
    palette: Array.isArray(saved) && saved.length === 64 && saved.every(c => /^[0-9a-f]{6}$/.test(c)) ? saved : labDefaultPalette(),
    result: null,    // { w, h, bytes }
    running: null,   // 작업자에게 맡긴 계산 표(설정이 바뀌면 지난 결과는 버린다)
    status: '',
  };
}

function labDefaults() {
  return {
    block: 4, size: 0, cutout: true, method: 'average', protect: true, repair: true,
    oeStrength: 2, kuwahara: false, dither: 'none', cleanJaggies: false, selOut: false,
    mode: 'auto', count: 16, palette: labDefaultPalette(),
    mapleMaterials: 8, mapleTones: 3, mapleOutline: 'ink', mapleHueShift: true, mapleBoundary: true,
  };
}

function resetLabSettings() {
  if (state.operation) return;
  rememberSettings('lab');
  Object.assign(state.lab, labDefaults());
  for (const k of LAB_KEYS) store.set('lab.' + k, state.lab[k]);
  labReset();
  state.notice = '실험 탭 설정을 기본값으로 되돌렸습니다.';
  update();
}

const labSource = () => state.lab.input?.picture ?? state.original;
let labSourceSeq = 1;
let labSentSourceId = 0;
function labSourceId(picture) {
  if (!picture._labId) picture._labId = labSourceSeq++;
  return picture._labId;
}

function setLab(key, value) {
  if (state.operation) return;
  const lab = state.lab;
  rememberSettings('lab');
  lab[key] = value;
  if (key === 'mode' && !LAB_COUNTS[value].includes(lab.count)) lab.count = 64;
  for (const k of LAB_KEYS) store.set('lab.' + k, lab[k]);
  labReset();
  state.notice = null;
  update();
}

/** 결과를 비워 다음 그리기 때 다시 계산하게 한다. 아직 계산 중인 지난 결과는 받아도 버린다. */
function labReset() {
  state.lab.result = null;
  state.lab.running = null;
  retouchReset('lab');
}

function setLabInput(picture, name) {
  if (state.operation) return;
  state.lab.input = picture ? { picture, name } : null;
  labReset();
  update();
}

/** 배경 지우기: 작업자에게서 캐릭터만 남긴 그림을 받아 둔다(같은 그림은 한 번만). 못 지우면 그림 전체를 쓴다. */
async function labCutout(raw) {
  const lab = state.lab;
  if (lab.cutting === raw) return;
  lab.cutting = raw;
  await null;   // 화면을 그리는 도중에 불리므로, 그리기가 끝난 뒤에 요청한다
  lab.cut = { from: raw, picture: await labCutoutPicture(raw, '배경 지우는 중') };
  if (lab.cutting === raw) lab.cutting = null;
  update();
}

/** 작업자에게 배경을 지운 그림을 받는다. 못 지우면 null(오류 문구는 띄우지 않는다). */
async function labCutoutPicture(raw, label) {
  const data = new Uint8Array(raw.bytes.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = raw.bytes[i + 3];
    data[i] = Math.floor((raw.bytes[i] * a + 127) / 255);
    data[i + 1] = Math.floor((raw.bytes[i + 1] * a + 127) / 255);
    data[i + 2] = Math.floor((raw.bytes[i + 2] * a + 127) / 255);
    data[i + 3] = a;
  }
  try {
    return (await engine.request('cutout', { image: { w: raw.w, h: raw.h, data } }, label, [data.buffer])).subject;
  } catch {
    state.error = null;
    return null;
  }
}


/** 커스텀 팔레트(16진수 글자)를 [r, g, b] 목록으로 */
const labPaletteRGB = lab => lab.palette.slice(0, lab.count)
  .map(hex => [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]);

/** 작업자에 넘길 실험 탭 설정. 결과 크기를 골랐으면 긴 변이 그 칸 수가 되게 묶는다(원본이 더 작으면 원본 크기 그대로). */
function labOptions(source, lab = state.lab) {
  const maple = lab.method === 'maple';
  return { wanted: lab.size ? Math.max(1, Math.max(source.w, source.h) / lab.size) : lab.block,
    autoSize: !lab.size,
    method: lab.method, protect: lab.protect, repair: lab.repair, oeStrength: lab.oeStrength,
    kuwahara: lab.kuwahara, dither: lab.dither, cleanJaggies: lab.cleanJaggies, selOut: lab.selOut,
    count: lab.count,
    palette: lab.mode === 'custom' && !maple ? labPaletteRGB(lab) : null,
    maple: { materials: lab.mapleMaterials, tones: lab.mapleTones, outline: lab.mapleOutline, hueShift: lab.mapleHueShift, boundary: lab.mapleBoundary } };
}

/** 여러 장: 지금 실험 탭 설정(배경 지우기 포함)으로 모두 바꿔 고른 폴더에 저장 배율대로 저장한다. 이 탭의 그림·결과는 그대로 둔다. */
async function labBatch(files) {
  if (state.busy) return;
  const snapshot = settingsOf('lab');
  const folder = await pickBatchFolder();
  if (!folder) return;
  const scale = state.exportScale, cutout = snapshot.cutout, failed = [];
  let saved = 0;
  state.notice = null;
  for (const [k, file] of files.entries()) {
    const label = `실험 탭 여러 장 변환 중 (${k + 1}/${files.length}) · ${file.name}`;
    try {
      state.operation = label; state.error = null; update();
      const raw = await loadPictureFile(file);
      const source = (cutout && await labCutoutPicture(raw, label)) || raw;
      // 설정은 시작할 때 고정하고, 축소 비율은 각 그림 크기에 맞춰 계산한다. 'labBatch'는 화면의 실험 탭 계산에 밀려 버려지지 않는다.
      const done = await engine.request('labBatch', { source, options: labOptions(source, snapshot) }, label, [source.bytes.buffer]);
      const picture = scaled({ w: done.w, h: done.h, bytes: done.bytes }, scale);
      const blob = await encodePNG(picture);
      await desktop.writeToFolder(outputName(file.name, 'lab', done, scale), new Uint8Array(await blob.arrayBuffer()));
      saved++;
    } catch (error) {
      console.error(error);
      failed.push(file.name);
    }
  }
  state.operation = null;
  state.error = null;
  state.notice = `실험 탭 여러 장 변환: ${saved}장을 '${folder}' 폴더에 저장했습니다` + (failed.length ? ` · 실패 ${failed.length}장 (${failed.join(', ')})` : '');
  update();
}

/** 지금 설정으로 결과를 다시 만든다(그림이 없거나 이미 계산 중이면 아무것도 안 함). 계산은 작업자가 한다. */
function labRun() {
  const lab = state.lab, raw = labSource();
  if (!raw || lab.running) return;
  // 배경 지우기: 지운 그림이 아직 없으면 받아 온 뒤에 다시 불린다.
  if (lab.cutout && lab.cut?.from !== raw) { labCutout(raw); return; }
  const source = lab.cutout && lab.cut.picture ? lab.cut.picture : raw;
  const backdrop = !lab.cutout ? '' : lab.cut.picture ? ' · 배경 지움' : ' · 배경을 지우지 못해 그림 전체를 변환';
  const longSide = Math.max(source.w, source.h), maple = lab.method === 'maple';
  const options = labOptions(source), wanted = options.wanted;
  const sourceId = labSourceId(source);
  const needsSource = labSentSourceId !== sourceId;
  const ticket = lab.running = { options };
  // 화면을 그리는 도중에 불리므로, 그리기가 끝난 뒤에 맡긴다. 실패하면 설정을 바꿀 때까지 다시 시도하지 않는다.
  Promise.resolve().then(() => {
    const payload = needsSource ? { sourceId, source, options } : { sourceId, options };
    labSentSourceId = sourceId;
    engine.submit('lab', payload, '실험 탭 도트 계산 중', done => {
      if (lab.running !== ticket) return;
      lab.running = null;
      lab.result = { w: done.w, h: done.h, bytes: done.bytes };
      const how = options.method === 'snap' && !lab.size
        ? (done.detected ? `자동 감지 격자 ${done.gridW.toFixed(1)}×${done.gridH.toFixed(1)}px` : `격자 미감지 → 도트 크기 ${lab.block}px 기준 정렬`)
        : lab.size
        ? `긴 변 ${lab.size}칸에 맞춤${longSide < lab.size ? ' (원본이 더 작아 원본 크기 그대로)' : ''}`
        : `도트 크기 ${lab.block}px${done.scale > wanted ? ` (큰 그림이라 한 변 ${LAB_MAX_SIDE}칸으로 맞춤)` : ''}`;
      const m = options.maple;
      const oeLabel = ['', '약하게', '보통', '강하게'][options.oeStrength] ?? '보통';
      const ditherLabel = options.dither === 'bayer2' ? ' · Bayer 2×2' : options.dither === 'bayer4' ? ' · Bayer 4×4' : '';
      const polish = `${options.kuwahara && options.method !== 'snap' ? ' · 질감 정리' : ''}`
        + `${!maple ? ditherLabel : ''}`
        + `${!maple && options.cleanJaggies && done.cleaned ? ` · 계단 정리 ${done.cleaned}칸` : ''}`
        + `${!maple && options.selOut && done.tinted ? ` · 유채색 윤곽선 ${done.tinted}칸` : ''}`;
      const way = maple ? ` · 메이플 램프 · 재질 ${done.materials}개 · 음영 ${m.tones}단계 · 윤곽선 ${LAB_OUTLINES.find(([v]) => v === m.outline)[1]}`
          + `${m.hueShift ? ' · 휴 시프트' : ''}${m.boundary ? ' · 재질 경계선' : ''}${done.specks ? ` · 외톨이 음영 점 ${done.specks}칸 정리` : ''}`
        : options.method === 'vote' ? ` · 투표 방식${options.protect ? ` · 디테일 지킴 ${done.kept}칸` : ''}${options.repair ? ` · 외곽선 틈 메움 ${done.mended}칸` : ''}`
        : options.method === 'pixeloe' ? ` · PixelOE(${oeLabel})${options.repair ? ` · 외곽선 틈 메움 ${done.mended}칸` : ''}`
        : options.method === 'snap' ? ' · 격자 자동 정렬'
        : '';
      const colors = maple ? `${done.used}색 사용` : `${lab.mode === 'custom' ? '커스텀 팔레트' : '자동 추출'} ${lab.count}색 중 ${done.used}색 사용`;
      lab.status = `실험(베타) · ${done.w}×${done.h} px${backdrop}${way}${polish} · ${how} · ${colors}`;
    });
  });
}

function labControls() {
  const lab = state.lab, source = labSource(), off = !source || Boolean(state.operation), maple = lab.method === 'maple';
  const { min, max, step } = SETTINGS.size;
  const choices = sizeChoices();
  const count = el('select', { disabled: off, onchange: event => setLab('count', Number(event.target.value)) },
    ...LAB_COUNTS[lab.mode].map(v => el('option', { value: String(v), textContent: `${v}색`, selected: v === lab.count })));
  count.setAttribute('aria-label', '팔레트 색 수');
  const applyLabSize = wanted => {
    if (!Number.isFinite(wanted) || wanted <= 0) { setLab('size', 0); return; }
    const v = Math.min(max, Math.max(min, min + Math.round((wanted - min) / step) * step));
    if (v !== lab.size) setLab('size', v);
  };
  const size = el('select', { disabled: off, onchange: event => applyLabSize(Number(event.target.value)) },
    el('option', { value: '0', textContent: '도트 크기대로', selected: !lab.size }),
    ...(lab.size && !choices.includes(lab.size) ? [el('option', { value: String(lab.size), textContent: `직접 입력 (긴 변 ${lab.size}칸)`, selected: true })] : []),
    ...choices.map(v => el('option', { value: String(v), textContent: `긴 변 ${v}칸`, selected: v === lab.size })));
  size.setAttribute('aria-label', '결과 크기');
  const sizeInput = el('input', { type: 'number', min, max, step, value: lab.size ? String(lab.size) : '', placeholder: '자동', disabled: off,
    title: `${min} ~ ${max} 사이 숫자를 넣고 Enter(비우면 도트 크기대로).`,
    onchange: () => applyLabSize(sizeInput.value === '' ? 0 : Number(sizeInput.value)) });
  sizeInput.onkeydown = event => { if (event.key === 'Enter') sizeInput.blur(); };
  sizeInput.setAttribute('aria-label', '실험 탭 결과 크기 직접 입력(긴 변 px)');
  const swatches = lab.mode === 'custom' && !maple && el('div', { className: 'swatches' },
    ...lab.palette.slice(0, lab.count).map((hex, k) => {
      const input = el('input', { type: 'color', value: '#' + hex, title: `${k + 1}번 색 #${hex} — 눌러서 바꾸기`, disabled: Boolean(state.operation),
        onchange: () => setLab('palette', lab.palette.map((c, j) => (j === k ? input.value.slice(1).toLowerCase() : c))) });
      input.setAttribute('aria-label', `팔레트 ${k + 1}번 색`);
      return input;
    }));
  return el('div', { className: 'stack' },
    row(el('span', { textContent: '바꿀 그림:' }),
      el('span', { className: 'muted', textContent: lab.input ? `넣은 그림 '${lab.input.name}' (${lab.input.picture.w}×${lab.input.picture.h})`
        : state.original ? `도트화 탭에서 연 원본 (${state.original.w}×${state.original.h})` : '없음 — 이미지를 넣거나 열어 주세요' }),
      el('button', { type: 'button', textContent: '다른 이미지 넣기…', disabled: Boolean(state.busy), onclick: () => pickFile('lab') }),
      lab.input && el('button', { type: 'button', textContent: '넣은 그림 빼기', disabled: Boolean(state.operation), onclick: () => setLabInput(null) }),
      toggle('배경 지우기', lab.cutout, v => setLab('cutout', v), off,
        '캐릭터만 남기고 배경을 지운 뒤 도트로 바꿉니다. 끄면 그림 전체를 배경째 바꿉니다. 배경이 복잡한 그림은 처음 한 번 배경 분리 AI 파일을 받습니다.'),
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', textContent: '기본값으로', disabled: Boolean(state.operation), title: '실험 탭 설정을 기본값으로 되돌립니다(Ctrl+Z로 취소 가능).', onclick: resetLabSettings })),
    row(labelled('결과 크기', el('span', { className: 'size-input' }, size, el('span', { className: 'size-side', textContent: '직접' }), sizeInput)),
      Object.assign(stepper(`도트 크기 ${lab.block}px`, lab.block, 1, 32, 1, v => setLab('block', v), off || Boolean(lab.size)),
        lab.method === 'snap' ? { title: '격자 정렬에서 결과 크기가 도트 크기대로일 때는 숨은 격자를 먼저 자동 감지하고, 못 찾으면 이 크기 기준으로 정렬합니다.' } : {}),
      !maple && labelled('색 뽑는 방식', segmented([['auto', '자동 추출'], ['custom', '커스텀 팔레트']], lab.mode, v => setLab('mode', v), off, '색 뽑는 방식')),
      !maple && tip(lab.mode === 'custom'
        ? '커스텀 팔레트: 정해 둔 색만 씁니다. 색 칸을 눌러 바꾸세요. 여러 그림의 색감을 맞추거나 옛 게임 느낌을 낼 때 좋고, 원본과 색이 많이 달라질 수 있습니다.'
        : '자동 추출: 그림에 쓰인 색과 가장 가까운 색을 골라 원본 색감을 유지합니다. 도트 크기는 원본 몇 픽셀을 한 칸으로 묶을지입니다(클수록 칸이 굵어짐). 결과 크기를 고르면 도트 크기 대신 긴 변을 그 칸 수에 맞춥니다.'),
      !maple && labelled('팔레트 색 수', count)),
    row(labelled('줄이는 방식', segmented(LAB_METHODS, lab.method, v => setLab('method', v), off, '줄이는 방식')),
      lab.method === 'vote' && toggle('작은 디테일 지키기', lab.protect, v => setLab('protect', v), off,
        '칸보다 가는 선이나 눈 하이라이트처럼 작고 둘레와 밝기가 뚜렷이 다른 부분이 투표에서 져서 사라지지 않게 합니다.'),
      (lab.method === 'vote' || lab.method === 'pixeloe') && toggle('외곽선 틈 메우기', lab.repair, v => setLab('repair', v), off,
        '배경을 지운 그림에서, 어두운 바깥 외곽선이 한 칸만 밝게 끊긴 곳을 옆 외곽선 색으로 메웁니다. 어두운 외곽선이 없는 그림은 건드리지 않습니다.'),
      lab.method === 'pixeloe' && labelled('윤곽 강조', segmented(LAB_OE_LEVELS, lab.oeStrength, v => setLab('oeStrength', v), off, '윤곽 강조 강도')),
      lab.method === 'snap' && el('span', { className: 'muted', textContent: 'AI 그림·깨진 도트의 격자 간격을 자동 복원' }),
      tip(maple
        ? '메이플 램프: 비슷한 색을 재질로 묶고, 재질마다 밝기 단계(음영 램프)와 색 있는 윤곽선을 만듭니다. 게임 스킨처럼 명암과 색이 살아납니다.'
        : lab.method === 'pixeloe'
        ? 'PixelOE: 축소하기 전에 대비가 뚜렷한 가는 선과 하이라이트를 살짝 넓힌 뒤 축소해 32~64px 작은 도트에서도 눈·입이 뭉개지지 않습니다.'
        : lab.method === 'snap'
        ? '격자 정렬: Gemini·OpenAI 등이 만든 도트풍 이미지나 어긋난 스프라이트의 숨은 격자 간격을 자동으로 찾아 1:1 정격자 도트로 복원합니다(결과 크기를 도트 크기대로 두면 자동 감지).'
        : lab.method === 'vote'
        ? '투표: 칸마다 가장 넓은 색 영역을 고르고, 색은 그 영역의 원본 색으로 칠합니다. 경계가 탁해지지 않습니다.'
        : '평균: 칸 안의 색을 섞습니다. 부드럽지만 경계가 탁해질 수 있습니다.')),
    row(
      lab.method !== 'snap' && toggle('질감 정리', lab.kuwahara, v => setLab('kuwahara', v), off,
        '축소 전에 Kuwahara 필터로 경계선은 지킨 채 붓질·JPEG 노이즈를 매끈하게 정리합니다.'),
      !maple && labelled('디더링', segmented(LAB_DITHERS, lab.dither, v => setLab('dither', v), off, '오더드 디더링')),
      !maple && toggle('계단 정리', lab.cleanJaggies, v => setLab('cleanJaggies', v), off,
        '대각선 외곽선에 불필요하게 낀 L자 모서리 겹픽셀(doubles)을 지워 매끈한 1px 선으로 만듭니다.'),
      !maple && toggle('유채색 윤곽선', lab.selOut, v => setLab('selOut', v), off,
        '바깥 검은 외곽선을 맞닿은 안쪽 색 계열의 어두운 색으로 바꿉니다(좌상단 광원 반영, 눈·입 안쪽 선 유지).')),
    maple && row(
      stepper(`재질 ${lab.mapleMaterials}개`, lab.mapleMaterials, 2, 16, 1, v => setLab('mapleMaterials', v), off),
      stepper(`음영 ${lab.mapleTones}단계`, lab.mapleTones, 2, 5, 1, v => setLab('mapleTones', v), off),
      labelled('윤곽선', segmented(LAB_OUTLINES, lab.mapleOutline, v => setLab('mapleOutline', v), off, '윤곽선 스타일'))),
    maple && row(
      toggle('휴 시프트', lab.mapleHueShift, v => setLab('mapleHueShift', v), off,
        '그림자 쪽은 보라·파랑 쪽으로, 밝은 쪽은 노랑 쪽으로 색상을 살짝 돌리고 어두운 단계의 채도를 올립니다. 무채색 재질은 그대로입니다.'),
      toggle('재질 경계선', lab.mapleBoundary, v => setLab('mapleBoundary', v), off,
        '색이 크게 다른 재질 두 덩어리가 맞닿는 곳에도 선을 그어 옷·머리·장식을 나눕니다. 작은 하이라이트·볼터치에는 긋지 않습니다.'),
      tip('재질 수가 많을수록 색이 세밀해지고, 음영 단계가 많을수록 명암이 부드럽습니다. 혼자 튀는 음영 점은 자동으로 정리합니다.')),
    swatches && row(swatches, el('button', { type: 'button', textContent: '기본 색으로', disabled: Boolean(state.operation), onclick: () => setLab('palette', labDefaultPalette()) })));
}
