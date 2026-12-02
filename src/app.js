// 도트메이커 화면. 변환·AI는 작업자(worker.js)가 하고, 여기서는 열기·설정·미리보기·저장·설명서만 한다.
const VERSION = '__VERSION__';  // tools/build.mjs가 package.json의 버전을 넣는다
const STAGES = {
  // instruction: 탭 위 한 줄 안내, detail: ⓘ에 마우스를 올리면 보이는 자세한 설명
  dot: { name: '도트화', instruction: '캐릭터를 원하는 크기의 투명 PNG로 바꿉니다.' },
  repair: { name: 'AI 보정', instruction: '클라우드 AI로 캐릭터를 도트 그림으로 다시 그립니다(내 API 키 필요).',
    detail: '클라우드 AI(PixelLab·Gemini·OpenAI)에 캐릭터를 보내 도트 그림으로 다시 그립니다. 쓰려면 그 서비스의 내 API 키가 필요합니다.' },
  lab: { name: '실험', instruction: '도트 크기와 색 수만 골라 그림을 도트로 바꿉니다.',
    detail: '베타: 도트 크기와 색 수만 골라 그림을 도트로 바꿉니다. 배경 지우기를 끄면 그림 전체를 배경째 바꿉니다. 다른 탭의 결과에는 영향을 주지 않습니다.' },
  lab2: { name: '실험실 2', instruction: '작은 디테일을 보호하거나 원본의 색면을 정리해 도트로 바꿉니다.' },
  help: { name: '설명서' },
};

// 도트화 탭은 방식마다 안내가 다르다(없으면 STAGES.dot).
const DOT_GUIDES = {
  faithful: { instruction: '원본의 선 굵기와 명암을 살려 도트로 바꿉니다.',
    detail: '원본 한 장을 열면 선 굵기와 명암을 살려 투명 PNG 크기에 맞춥니다. 원본에서 바로 격자 칸마다 색을 읽습니다.' },
  dpid: { instruction: '작은 장식과 선을 살리며 부드럽게 축소합니다.' },
  ssim: { instruction: '작은 칸에서도 주변 대비를 살려 눈·입·장식이 읽히게 축소합니다.' },
  adaptive: { instruction: '원본의 색과 경계를 따라 축소합니다. 큰 그림에서는 시간이 더 걸립니다.' },
  mks: { instruction: '윤곽이 부드럽게 이어지도록 줄이면서 가는 선을 살립니다.' },
};

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem('dotmaker.' + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('dotmaker.' + key, JSON.stringify(value)); } catch { /* 저장 못 해도 동작에는 지장 없음 */ } },
};

const ZOOM_STEPS = ['fit', 1, 2, 4, 8, 16];

// 마지막에 쓰던 도트화 설정과 결과 크기를 다음에도 쓴다(없어진 항목·형식이 다른 값은 기본값으로).
function savedSettings() {
  const base = defaultSettings(), saved = store.get('settings', {}) ?? {};
  for (const key of Object.keys(base)) if (typeof saved[key] === typeof base[key]) base[key] = saved[key];
  if (!dotMethodName(base.method)) base.method = 'faithful';
  if (!['auto', 'ai', 'keep'].includes(base.background)) base.background = 'auto';
  if (!['auto', 'strong', 'light', 'off'].includes(base.upscale)) base.upscale = 'auto';
  if (!['off', 'custom', ...Object.keys(PALETTES)].includes(base.palette)) base.palette = 'off';
  if (![0, 8, 16, 24, 32].includes(base.autoColors)) base.autoColors = 0;
  base.outlineStack = outlineStackLayers(base.outlineStack) / 10;
  return base;
}
function savedView() {
  const v = store.get('view', {}) ?? {};
  return {
    zoom: ZOOM_STEPS.includes(v.zoom) ? v.zoom : 'fit',
    grid: v.grid === true,
    bg: ['checker', 'white', 'black'].includes(v.bg) ? v.bg : 'checker',
  };
}
/** 저장된 숫자 설정: 숫자가 아니면 기본값, 범위 밖이면 끝값, 간격에 맞춰 반올림. */
function savedNumber(key, fallback, min, max, step) {
  const v = store.get(key, fallback);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v / step) * step)) : fallback;
}
const savedSize = (key = 'size') => String(isSize(store.get(key, null)) ? store.get(key, null) : SETTINGS.size.initial);
const initialLink = store.get('linkSize', true) !== false;
const initialW = savedSize('size');

const state = {
  stage: 'dot',
  width: initialW,
  height: initialLink ? initialW : savedSize('height'),
  linkSize: initialLink, // 정사각형 고정(끄면 가로·세로 따로 입력)
  settings: savedSettings(),
  compare: false,   // 결과 자리에 원본을 같은 위치·크기로 보여 준다
  view: savedView(),  // 미리보기 확대·격자·배경
  aligned: null,    // 비교용 원본 그림(결과 칸에 맞춘 것). 그림이나 크기가 바뀌면 다시 만든다
  notice: null,     // 여러 장 저장·복사 결과 안내
  lab: labInitial(),  // 실험 탭(베타) — lab.js
  lab2: lab2Initial(),
  retryWhole: null, // 캐릭터 분리에 실패한 파일(‘분리 없이 그대로 변환’ 버튼용)
  exportScale: [1, 2, 4, 8].includes(store.get('exportScale', 1)) ? store.get('exportScale', 1) : 1,
  chooseSaveLocation: store.get('chooseSaveLocation', true) !== false,
  original: null,   // 원본 미리보기 { w, h, bytes }
  product: null,    // { reduced, dotted, status } — 그림은 { w, h, bytes }
  jev: null,        // JEV 결과 창 { focus, rows, picks, base } 또는 키 설정 창 { settings: true }
  jevApplied: false,
  fileName: null,
  workerBusy: null,
  operation: null,
  get busy() { return this.workerBusy ?? this.operation; },
  set busy(label) { this.workerBusy = label; },
  error: null,
  aiFiles: null,    // 저장된 AI 파일 id 목록(설명서 탭)
  aiMessage: '',
  cloud: {          // AI 보정(클라우드). 고른 서비스와 설정은 다음에도 기억한다.
    provider: ['pixellab', 'gemini', 'openai'].includes(store.get('cloud.provider', 'pixellab')) ? store.get('cloud.provider', 'pixellab') : 'pixellab',
    faithful: store.get('cloud.faithful', true),
    strength: savedNumber('cloud.strength', 300, 0, 600, 50),
    quality: ['low', 'medium', 'high'].includes(store.get('cloud.quality', 'medium')) ? store.get('cloud.quality', 'medium') : 'medium',
    model: store.get('cloud.model', 'sunburst') === 'flare' ? 'flare' : 'sunburst',   // OpenAI: Flare(빠름) / Sunburst(정밀)
    mode: store.get('cloud.mode', 'redraw') === 'correct' ? 'correct' : 'redraw',  // PixelLab: 다시 그리기 / 다듬기
    fix: Math.round(savedNumber('cloud.fix', 0.1, 0, 1, 0.01) * 100) / 100,             // 다듬기 강도 0~1
    editingKey: false,
    input: null,    // 따로 넣은 그림 { name, picture } — 있으면 도트화 탭 대신 이 그림을 보낸다
    result: null,   // { ai, final, pixel, status }
  },
};
const $ = id => document.getElementById(id);
let spaceHeld = false;
let spaceCompareBackup = false;

// ───────────── 작업자와 일 순서
// 일은 하나씩 보낸다. 기다리는 일 중 새 일이 덮어쓰는 것(같은 종류의 다시 그리기 등)은 버려서 마지막 설정만 계산한다.
const engine = (() => {
  const code = document.querySelector('script[data-app]').textContent;
  const shared = code.slice(code.indexOf('/*SHARED-START*/'), code.indexOf('/*SHARED-END*/'));
  const source = `const nativeAdaptiveAvailable = ${Boolean(desktop?.resizeAdaptive)};\n` + shared + '\n' + $('worker-src').textContent;
  // 진행 소식 없이 이만큼 지나면 작업자가 멈춘 것으로 보고 다시 띄운다. AI·그림 열기처럼 오래 걸릴 수 있는 일은 넉넉히.
  const LIGHT_JOBS = new Set(['subject', 'jev', 'jevStrokes', 'jevFills']);
  const watchdogMs = type => (LIGHT_JOBS.has(type) ? 120000 : 300000);
  const CANCELLED = '새 작업이 들어와 진행 중이던 작업을 취소했습니다.';
  let worker = null, running = null, waiting = [], nextId = 1, timer = 0;
  let lastOpen = null, crashes = 0; // 마지막으로 연 그림(다시 띄운 뒤 다시 열기용), 연달아 죽은 횟수
  const arm = () => {
    clearTimeout(timer);
    if (running) timer = setTimeout(() => restart('작업이 너무 오래 응답하지 않아 작업자를 다시 시작했습니다.'), watchdogMs(running.type));
  };
  const pump = () => {
    if (running || waiting.length === 0) return;
    running = waiting.shift();
    state.busy = running.label;
    state.error = null;
    update();
    worker.postMessage({ id: running.id, type: running.type, ...running.payload }, running.transfer ?? []);
    arm();
  };
  const done = () => { clearTimeout(timer); running = null; if (waiting.length === 0) state.busy = null; pump(); update(); };
  const enqueue = job => {
    if (!worker) { state.error = '이 브라우저에서 작업자를 시작하지 못했습니다. 크롬·엣지 최신 버전으로 열어 주세요.'; update(); job.fail?.(state.error); return; }
    const drops = { open: ['open', 'resize', 'redot'], resize: ['resize', 'redot'], redot: ['redot'], lab: ['lab'] }[job.type] ?? [];
    const cancelled = waiting.filter(other => drops.includes(other.type));
    waiting = waiting.filter(other => !drops.includes(other.type));
    for (const other of cancelled) other.fail?.('새 작업이 들어와 대기 중이던 작업을 취소했습니다.');
    // 돌고 있는 일도 새 일이 덮어쓰면 작업자에게 멈추라고 알린다(다음 진행 단계에서 멈춘다).
    if (running && drops.includes(running.type) && !running.cancelSent) {
      running.cancelSent = true;
      worker.postMessage({ type: 'cancel', id: running.id });
    }
    waiting.push({ id: nextId++, ...job });
    if (running) { state.busy = job.label; updateStatus(); }
    pump();
  };
  const receive = ({ data }) => {
    if (data.type === 'adaptive-native') {
      // 프로그램 본체가 줄이는 동안에는 작업자가 진행 소식을 보낼 수 없으니 감시를 멈춘다.
      const target = worker;
      clearTimeout(timer);
      const reply = message => { if (target !== worker) return; arm(); target.postMessage(message, message.bytes ? [message.bytes.buffer] : []); };
      desktop.resizeAdaptive(data.source, data.width, data.height)
        .then(bytes => reply({ type: 'adaptive-native-response', requestId: data.requestId, bytes }))
        .catch(error => reply({ type: 'adaptive-native-response', requestId: data.requestId, error: error.message }));
      return;
    }
    if (!running || data.id !== running.id) return;
    if (data.type === 'progress') { arm(); state.busy = data.label; updateStatus(); return; }
    if (!running.recovery) crashes = 0;
    if (data.type === 'cancelled') running.fail?.(CANCELLED);
    else if (data.type === 'error') { state.error = data.message; running.fail?.(data.message, data); }
    else {
      if (running.type === 'open') lastOpen = running.payload;
      running.apply(data);
    }
    done();
  };
  const startWorker = () => {
    if (typeof labSentSourceId !== 'undefined') labSentSourceId = 0;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      worker = new Worker(url);
      worker.onmessage = receive;
      worker.onerror = event => { event.preventDefault(); restart(`${Errors.render} (${event.message})`); };
    } catch (error) {
      console.error(error);
      worker = null;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  /** 작업자가 죽거나 멈추면 새로 띄운다. 기다리던 일은 모두 실패로 알리고, 화면이 바쁨 상태에 갇히지 않게 한다. */
  const restart = message => {
    clearTimeout(timer);
    worker?.terminate();
    const failed = [running, ...waiting].filter(Boolean);
    running = null;
    waiting = [];
    state.workerBusy = null;
    state.error = message;
    startWorker();
    for (const job of failed) job.fail?.(message);
    // 새 작업자에는 열어 둔 그림이 없으니 한 번만 다시 연다(연달아 죽으면 되풀이하지 않는다).
    if (lastOpen && worker && ++crashes <= 1) reopenAfterRestart(lastOpen);
    update();
  };
  startWorker();
  return {
    submit(type, payload, label, apply, fail, transfer) { enqueue({ type, payload, label, apply, fail, transfer }); },
    /** 작업자를 다시 띄운 뒤 그림을 다시 여는 일(이 일이 성공해도 연달아 죽은 횟수를 지우지 않는다). */
    recover(payload, label, apply) { enqueue({ type: 'open', payload, label, apply, recovery: true }); },
    /** 결과를 기다릴 수 있는 요청(실패하면 오류 문구로 거부) */
    request(type, payload, label, transfer) {
      return new Promise((resolve, reject) => this.submit(type, payload, label, resolve, message => reject(new Error(message)), transfer));
    },
    /** 저장된 AI 파일을 지울 때 작업자가 메모리에 올린 AI 세션도 놓게 한다. */
    clearAI() { worker?.postMessage({ type: 'clearAI' }); },
  };
})();

// ───────────── 이미지 읽기·저장
async function decode(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'default' });
  } catch {
    throw new DotError(Errors.read);
  }
  const { width: w, height: h } = bitmap;
  let straight;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    straight = context.getImageData(0, 0, w, h).data;
  } finally {
    bitmap.close();
  }
  // 맥 CGImage처럼 프리멀티플라이 바이트로 바꾼다.
  const data = new Uint8Array(straight.length);
  for (let i = 0; i < straight.length; i += 4) {
    const a = straight[i + 3];
    data[i] = Math.floor((straight[i] * a + 127) / 255);
    data[i + 1] = Math.floor((straight[i + 1] * a + 127) / 255);
    data[i + 2] = Math.floor((straight[i + 2] * a + 127) / 255);
    data[i + 3] = a;
  }
  const limited = limitSize({ w, h, data });
  // 축소되지 않았으면 이미 얻은 straight RGBA를 그대로 재사용해 불필요한 역변환·복사를 없앤다.
  return limited.data === data
    ? { w, h, data, straight }
    : { ...limited, straight: Raster.fromPremultiplied(limited.data, limited.w, limited.h).straightBytes() };
}

// 그림마다 한 번만 바이트를 캔버스에 올려 두고, 다시 그릴 때는 그 캔버스를 복사한다(화면을 다시 그릴 때마다 바이트를 복사하지 않게).
const renderedPictures = new WeakMap();

/** 그림을 새 캔버스로(호출할 때마다 새 캔버스라 화면 여러 곳에 붙이거나 고쳐 그려도 서로 영향이 없다). */
function toCanvas(picture) {
  let source = renderedPictures.get(picture);
  if (!source || source.width !== picture.w || source.height !== picture.h) {
    source = document.createElement('canvas');
    source.width = picture.w;
    source.height = picture.h;
    const bytes = new Uint8ClampedArray(picture.bytes.buffer, picture.bytes.byteOffset, picture.w * picture.h * 4);
    source.getContext('2d').putImageData(new ImageData(bytes, picture.w, picture.h), 0, 0);
    renderedPictures.set(picture, source);
  }
  const canvas = document.createElement('canvas');
  canvas.width = picture.w;
  canvas.height = picture.h;
  canvas.getContext('2d').drawImage(source, 0, 0);
  return canvas;
}

/** 정수배 확대: 한 픽셀을 k×k 칸으로 그대로 늘린다(번짐 없음). */
function scaled(picture, k) {
  if (k <= 1) return picture;
  const w = picture.w * k, h = picture.h * k, src = new Uint32Array(picture.bytes.buffer, picture.bytes.byteOffset, picture.w * picture.h), out = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = src[((y / k) | 0) * picture.w + ((x / k) | 0)];
  return { w, h, bytes: new Uint8ClampedArray(out.buffer) };
}

async function writePNG(picture, suggestedName) {
  const blob = await encodePNG(picture);
  if (desktop?.saveResultPNG) {
    const chooseLocation = state.chooseSaveLocation;
    const saved = await desktop.saveResultPNG(suggestedName, new Uint8Array(await blob.arrayBuffer()),
      chooseLocation, chooseLocation ? store.get('lastSaveFolder', null) : null);
    if (saved) {
      if (chooseLocation) store.set('lastSaveFolder', saved.folder);
      state.notice = `PNG를 저장했습니다 · ${saved.name}`;
    }
    return;
  }
  if (window.showSaveFilePicker) {
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        id: 'dotmaker-save', suggestedName,
        types: [{ description: 'PNG 이미지', accept: { 'image/png': ['.png'] } }],
      });
    } catch (error) {
      if (error.name === 'AbortError') return;
      handle = null;
    }
    if (handle) {
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = suggestedName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

// ───────────── 동작
function dimensions() {
  const ok = v => /^\d+$/.test(v) && Number(v) >= 16 && Number(v) <= 250;
  if (!ok(state.width) || !ok(state.height)) {
    state.error = Errors.dimensions;
    update();
    return null;
  }
  return [Number(state.width), Number(state.height)];
}

let submittedSettings = null;
const applyProduct = data => {
  retouchReset('dot');
  state.product = { reduced: data.reduced, dotted: data.dotted, status: data.status };
};

// 새 버전 알림: 깃허브의 최신 릴리스가 지금 버전보다 높으면 위쪽에 받기 링크를 보여 준다(실패하면 조용히 넘어감).
// 프로그램이 스스로 업데이트할 수 있으면(윈도우 설치판·리눅스 AppImage) 켤 때 프로그램 본체가 확인하고 물으므로,
// 여기서는 '업데이트 확인' 버튼만 둔다.
async function checkUpdate() {
  try {
    if (await window.dotmakerDesktop?.updateSupported?.()) {
      $('version').after(el('button', { type: 'button', className: 'update-check', textContent: '업데이트 확인',
        title: '새 버전이 있는지 지금 확인합니다. 있으면 프로그램 안에서 받아 설치합니다.', onclick: () => window.dotmakerDesktop.checkForUpdates() }));
      return;
    }
    const reply = await fetch(`https://api.github.com/repos/${SETTINGS.repository}/releases/latest`, { signal: AbortSignal.timeout(8000) });
    if (!reply.ok) return;
    const latest = String((await reply.json()).tag_name || '').replace(/^v/, '');
    const parts = v => v.split('.').map(Number);
    const [a, b] = [parts(latest), parts(VERSION)];
    if (a.length !== 3 || a.some(Number.isNaN)) return;
    const newer = a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
    if (!newer) return;
    $('version').after(el('a', { className: 'update', href: `https://github.com/${SETTINGS.repository}/releases/latest`, target: '_blank', rel: 'noopener', textContent: `새 버전 ${latest} 받기` }));
  } catch { /* 인터넷이 없거나 깃허브가 응답하지 않으면 알림 없이 넘어간다 */ }
}

function applyOpened(data, original, name) {
  applyProduct(data);
  state.jevApplied = false;
  state.original = { w: original.w, h: original.h, bytes: original.straight ?? Raster.fromPremultiplied(original.data, original.w, original.h).straightBytes() };
  state.fileName = name;
  state.cloud.result = null;
  retouchReset('repair');
  labReset();
  state.aligned = null;
  state.compare = false;
  if (state.stage !== 'help') state.stage = 'dot';
}

/** 한 장이면 열고, 여러 장이면 지금 설정으로 모두 바꿔 고른 폴더에 저장한다(실험 탭에서는 실험 탭 설정으로). */
function openFiles(files) {
  const images = files.filter(f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name));
  if (!images.length || state.busy) return;
  if (state.stage === 'lab2' || state.stage === 'repair') loadTabFile(images[0], state.stage);
  else if (images.length > 1) (state.stage === 'lab' ? labBatch : batch)(images);
  else if (state.stage === 'lab') loadTabFile(images[0], 'lab');
  else open(images[0]);
}

async function pickBatchFolder() {
  if (!desktop?.pickFolder) {
    // 웹에서는 폴더에 여러 장을 저장할 수 없다. 조용히 무시하지 않고 알린다.
    state.notice = '여러 장을 한 번에 변환하는 기능은 데스크톱 프로그램에서만 됩니다. 웹에서는 한 장씩 열어 주세요.';
    update();
    return null;
  }
  state.operation = '저장할 폴더 선택 중';
  update();
  try {
    const folder = await desktop.pickFolder();
    if (folder) return folder;
  } catch (error) {
    console.error(error);
    state.error = '저장할 폴더를 열지 못했습니다.';
  }
  state.operation = null;
  update();
  return null;
}

async function batch(files) {
  const size = dimensions();
  if (!size || state.busy) return;
  const folder = await pickBatchFolder();
  if (!folder) return;
  const settings = { ...state.settings }, scale = state.exportScale, failed = [];
  let saved = 0;
  state.notice = null;
  for (const [k, file] of files.entries()) {
    const label = `여러 장 도트화 중 (${k + 1}/${files.length}) · ${file.name}`;
    try {
      state.operation = label; state.error = null; update();
      const decoded = await decode(file);
      const original = { w: decoded.w, h: decoded.h, data: decoded.data };
      const data = await engine.request('batchDot', { original, w: size[0], h: size[1], settings }, label, [original.data.buffer]);
      const picture = scaled(data.dotted, scale);
      const blob = await encodePNG(picture);
      await desktop.writeToFolder(outputName(file.name, 'dot', data.dotted, scale), new Uint8Array(await blob.arrayBuffer()));
      saved++;
    } catch (error) {
      console.error(error);
      failed.push(file.name);
    }
  }
  state.operation = null;
  state.error = null;
  state.notice = `여러 장 도트화: ${saved}장을 '${folder}' 폴더에 저장했습니다` + (failed.length ? ` · 실패 ${failed.length}장 (${failed.join(', ')})` : '');
  update();
}

/** whole: 캐릭터 분리(배경 지우기)를 건너뛰고 그림 전체를 그대로 변환한다. */
async function open(file, whole = false) {
  if (!file || state.busy) return;
  const size = dimensions();
  if (!size) return;
  state.notice = null;
  state.retryWhole = null;
  state.busy = '이미지 읽는 중';
  state.error = null;
  update();
  let original;
  try {
    original = await decode(file);
  } catch (error) {
    state.busy = null;
    state.error = error.message;
    update();
    return;
  }
  const settings = { ...state.settings };
  submittedSettings = settings;
  const payload = { original: { w: original.w, h: original.h, data: original.data }, w: size[0], h: size[1], settings, whole };
  engine.submit('open', payload, whole ? '그림 전체를 그대로 변환 중' : '원본에서 캐릭터 분리 중',
    data => { applyOpened(data, original, file.name); syncAfterOpen(payload); },
    // 캐릭터 분리에 실패하면 그냥 끝내지 않고, 분리 없이 그대로 변환할지 고르게 한다.
    (message, data) => { if (data?.canSkip) state.retryWhole = file; });
}

/** 그림을 여는 동안 바꾼 크기·설정을 연 뒤에 적용한다(처음 열 때는 결과가 없어 바로 다시 그리지 못한다). */
function syncAfterOpen(payload) {
  submittedSettings = payload.settings;
  if (String(payload.w) !== state.width || String(payload.h) !== state.height) resize();
  else redot();
}

/** 작업자를 새로 띄우면 작업자 쪽 원본이 사라지므로, 화면에 보이는 그림을 같은 원본으로 다시 연다(탭·비교 상태는 그대로). */
function reopenAfterRestart(payload) {
  if (!state.product) return;
  engine.recover(payload, '작업자에 문제가 생겨 다시 시작했습니다 · 그림을 다시 여는 중', data => {
    applyProduct(data);
    state.aligned = null;
    if (state.compare) loadAligned();
    syncAfterOpen(payload);
  });
}

function resize() {
  const size = dimensions();
  if (!state.product || !size) return;
  const settings = { ...state.settings };
  submittedSettings = settings;
  engine.submit('resize', { w: size[0], h: size[1], settings }, '캐릭터 축소 중', data => { applyProduct(data); state.aligned = null; if (state.compare) loadAligned(); });
}

function redot() {
  if (!state.product || JSON.stringify(submittedSettings) === JSON.stringify(state.settings)) return;
  const settings = { ...state.settings };
  const label = '도트화 설정 적용 중';
  submittedSettings = settings;
  engine.submit('redot', { settings }, label, data => {
    applyProduct(data);
    state.aligned = null;
    if (state.compare) loadAligned();
  });
}

/** 직접 손보기 전의 기본 변환 결과. */
function rawResult(stage = state.stage) {
  if (stage === 'lab') return state.lab.result;
  if (stage === 'lab2') return state.lab2.results[state.lab2.mode]?.picture ?? null;
  if (stage === 'repair' && !state.product) return state.cloud.result?.final ?? null;
  if (!state.product) return null;
  if (stage === 'reduce') return state.product.reduced;
  if (stage === 'dot') return state.product.dotted;
  if (stage === 'repair') return state.cloud.result?.final ?? null;
  return null;
}

/** 현재 탭의 최종 결과(직접 손보기 수정본이 있으면 반영). */
function result(stage = state.stage) {
  return retouchResult(stage, rawResult(stage));
}

// ───────────── AI 보정(클라우드)
/** PixelLab 다듬기: 지금 도트화 결과를 크기 그대로 보내 정리받는다. */
async function runCorrect() {
  if (state.busy) return;
  const before = state.cloud.input?.picture ?? result('dot'), strength = state.cloud.fix;
  if (before.w * before.h > 1024 * 1024) { state.error = 'PixelLab 다듬기는 1024×1024 넓이까지입니다. 더 작은 도트 그림을 넣어 주세요.'; update(); return; }
  if (!confirm(`${state.cloud.input ? `넣은 그림 '${state.cloud.input.name}'` : '지금 도트화 결과'}(${before.w}×${before.h})를 PixelLab(api.pixellab.ai)로 보내 다듬기를 합니다.\n요금: PixelLab이 정하며 결과에 표시됩니다 (내 API 키 계정에 청구)\n\n계속할까요?`)) return;
  state.cloud.result = null;
  retouchReset('repair');
  state.operation = `PixelLab이 다듬는 중 (강도 ${strength.toFixed(2)})`;
  state.error = null;
  update();
  try {
    const corrected = await cloudCorrect(await cloudKey.get('pixellab'), before, strength);
    const image = await decode(corrected.blob);
    const final = { w: image.w, h: image.h, bytes: image.straight };
    const cost = corrected.cost !== null && corrected.cost !== undefined ? ` · 이번 요금 $${Number(corrected.cost).toFixed(4)}` : '';
    state.cloud.result = { ai: before, final, pixel: true, corrected: true, status: `PixelLab 다듬기 · 강도 ${strength.toFixed(2)} · ${final.w}×${final.h}${cost}` };
  } catch (error) {
    state.error = error instanceof CloudError ? error.message : `다듬기를 하지 못했습니다. (${error.message})`;
  }
  state.operation = null;
  update();
}

function setCloud(key, value) {
  if (state.operation) return;
  state.cloud[key] = value;
  if (['provider', 'faithful', 'strength', 'quality', 'model', 'mode', 'fix'].includes(key)) store.set('cloud.' + key, value);
  update();
}

const correcting = () => state.cloud.provider === 'pixellab' && state.cloud.mode === 'correct';

async function runCloud() {
  const id = state.cloud.provider, info = CLOUD[id], input = state.cloud.input;
  if (!(state.product || input) || !cloudKey.tail(id) || state.busy) return;
  if (correcting()) return runCorrect();
  const size = state.product ? [state.product.dotted.w, state.product.dotted.h] : dimensions();
  if (!size) return;
  if (!confirm(`${input ? `넣은 그림 '${input.name}'` : '캐릭터 그림'}을(를) ${info.name}(${info.host})로 보내 AI 보정을 합니다.\n요금: ${info.price} (내 API 키 계정에 청구)\n\n계속할까요?`)) return;
  state.cloud.result = null;
  retouchReset('repair');
  state.operation = 'AI 보정 준비 중';
  state.error = null;
  update();
  try {
    const subject = input ? input.picture : (await engine.request('subject', {}, `${info.name}에 보낼 그림 준비 중`)).subject;
    state.operation = `${info.name}가 그리는 중 (보통 몇 초~1분)`;
    state.error = null;
    update();
    const painted = await cloudPaint(id, await cloudKey.get(id), subject, size, state.cloud);
    const decoded = await decode(painted.blob);
    const ai = { w: decoded.w, h: decoded.h, bytes: decoded.straight };
    const image = { w: decoded.w, h: decoded.h, data: decoded.data };
    const done = await engine.request('cloud', { image, w: size[0], h: size[1], settings: { ...state.settings }, pixel: painted.pixel },
      painted.pixel ? 'AI 도트 그림 배경 지우는 중' : 'AI 그림을 도트화하는 중', [image.data.buffer]);
    const cost = painted.cost !== null && painted.cost !== undefined ? ` · 이번 요금 $${Number(painted.cost).toFixed(4)}` : '';
    state.cloud.result = { ai, final: done.final, pixel: painted.pixel, status: `${info.name}${id === 'openai' ? ` ${state.cloud.model === 'flare' ? 'Flare' : 'Sunburst'} · 품질 ${{ low: '낮음', medium: '보통', high: '높음' }[state.cloud.quality]}` : ''} · ${done.status}${cost}` };
  } catch (error) {
    state.error = error instanceof CloudError ? error.message : `AI 보정을 하지 못했습니다. (${error.message})`;
  }
  state.operation = null;
  update();
}

/** 현재 탭이 다루는 원본 파일 이름(실험·실험실 2·AI 보정 탭에 따로 넣은 그림이 있으면 그 이름). */
function activeFileName(stage = state.stage) {
  if (stage === 'lab') return state.lab.input?.name ?? state.fileName;
  if (stage === 'lab2') return state.lab2.input?.name ?? state.fileName;
  if (stage === 'repair') return state.cloud.input?.name ?? state.fileName;
  return state.fileName;
}

function outputName(fileName, stage, picture, scale) {
  const base = fileName ? fileName.replace(/\.[^.]+$/, '') : '도트그림';
  return `${base}-${STAGES[stage].name}-${picture.w}x${picture.h}${scale > 1 ? `-${scale}배` : ''}.png`;
}

/** 지금 탭의 결과를 저장 배율대로 클립보드에 복사한다. */
async function copyResult() {
  const picture = result();
  if (!picture || state.busy) return;
  try {
    const blob = await encodePNG(scaled(picture, state.exportScale));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    state.notice = `결과를 복사했습니다 (${picture.w * state.exportScale}×${picture.h * state.exportScale})`;
  } catch (error) {
    console.error(error);
    state.error = '결과를 복사하지 못했습니다.';
  }
  update();
}

/** 비교용 원본: 캐릭터를 결과와 같은 자리·크기로 놓은 그림(reduceDirect와 같은 배치). */
async function loadAligned() {
  if (state.aligned || !state.product) return;
  const { w, h } = state.product.dotted;
  try {
    const method = state.settings.method, product = state.product;
    const { subject } = await engine.request('subject', {}, '비교할 원본 준비 중');
    if (state.product !== product || state.settings.method !== method) return;
    const margin = 4;
    const scale = Math.min((w - margin) / subject.w, (h - margin) / subject.h);
    const sw = Math.max(1, Math.round(subject.w * scale)), sh = Math.max(1, Math.round(subject.h * scale));
    const k = Math.max(1, Math.round(1200 / Math.max(w, h)));
    const canvas = document.createElement('canvas');
    canvas.width = w * k; canvas.height = h * k;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(toCanvas(subject), Math.trunc((w - sw) / 2) * k, Math.trunc((h - sh) / 2) * k, sw * k, sh * k);
    state.aligned = { w: canvas.width, h: canvas.height, bytes: context.getImageData(0, 0, canvas.width, canvas.height).data };
  } catch (error) {
    console.error(error);
    state.compare = false;
  }
  update();
}

function toggleCompare() {
  state.compare = !state.compare;
  if (state.compare && retouch.active) retouch.active = false;
  update();
  if (state.compare && state.stage === 'dot') loadAligned();
}

async function save() {
  const picture = result();
  if (!picture || state.busy) return;
  const scale = state.exportScale;
  const name = outputName(activeFileName(), state.stage, picture, scale);
  const nativeSave = Boolean(desktop?.saveResultPNG);
  if (nativeSave) {
    state.notice = state.error = null;
    state.operation = 'PNG 저장 중';
    update();
  }
  try {
    await writePNG(scaled(picture, scale), name);
  } catch (error) {
    state.error = 'PNG를 저장하지 못했습니다.';
    console.error(error);
    if (!nativeSave) update();
  } finally {
    if (nativeSave) {
      state.operation = null;
      update();
    }
  }
}

function setSetting(key, value) {
  if (state.operation) return;
  rememberSettings('dot');
  state.settings = { ...state.settings, [key]: value };
  store.set('settings', state.settings);
  state.notice = null;
  state.jevApplied = false;
  update();
  redot();
}

function resetDotSettings() {
  if (state.operation) return;
  rememberSettings('dot');
  state.settings = defaultSettings();
  state.width = state.height = String(SETTINGS.size.initial);
  state.linkSize = true;
  store.set('settings', state.settings);
  store.set('size', SETTINGS.size.initial);
  store.set('height', SETTINGS.size.initial);
  store.set('linkSize', true);
  state.aligned = null;
  state.jevApplied = false;
  state.notice = '도트화 설정을 기본값으로 되돌렸습니다.';
  update();
  if (state.product) {
    if (state.product.dotted.w !== SETTINGS.size.initial || state.product.dotted.h !== SETTINGS.size.initial) resize();
    else redot();
  }
}

// ───────────── 되돌리기(설정 히스토리)
// 도트화·실험 탭의 설정 변경(도트화 결과 크기 포함)을 탭마다 기억해 Ctrl/⌘+Z로 되돌리고 Ctrl/⌘+Shift+Z 또는 Ctrl+Y로 다시 한다.
const settingsHistory = { dot: { undo: [], redo: [] }, lab: { undo: [], redo: [] } };
const HISTORY_LIMIT = 100;

const settingsOf = tab => (tab === 'dot'
  ? { settings: { ...state.settings }, width: state.width, height: state.height, linkSize: state.linkSize }
  : Object.fromEntries(LAB_KEYS.map(k => [k, state.lab[k]])));

/** 설정을 바꾸기 직전에 부른다. 새로 바꾸면 '다시 하기'할 것은 버린다. */
function rememberSettings(tab) {
  const history = settingsHistory[tab];
  history.undo.push(settingsOf(tab));
  if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
  history.redo = [];
}

function restoreSettings(tab, saved) {
  if (tab === 'dot') {
    const { settings, width, height, linkSize = true } = saved;
    const changedSize = width !== state.width || height !== state.height;
    state.settings = settings;
    state.width = width;
    state.height = height;
    state.linkSize = linkSize;
    store.set('settings', settings);
    store.set('size', Number(width));
    store.set('height', Number(height));
    store.set('linkSize', linkSize);
    if (changedSize) state.aligned = null;
    state.notice = null;
    state.jevApplied = false;
    update();
    if (changedSize) resize(); else redot();
    return;
  } else {
    Object.assign(state.lab, saved);
    for (const k of LAB_KEYS) store.set('lab.' + k, state.lab[k]);
    labReset();
  }
  state.notice = null;
  update();
}

/** back: 되돌리기(아니면 다시 하기). 지금 탭이 도트화·실험이 아니거나 기록이 없으면 아무것도 안 한다. */
function stepSettings(back) {
  if (state.operation) return;
  const history = settingsHistory[state.stage];
  const from = back ? history?.undo : history?.redo;
  if (!from?.length) return;
  (back ? history.redo : history.undo).push(settingsOf(state.stage));
  restoreSettings(state.stage, from.pop());
}

/** 글자를 입력하는 칸(입력칸·글상자)에 포커스가 있는지. 이때는 브라우저 기본 되돌리기를 쓴다. */
const typing = () => document.activeElement?.matches('textarea, [contenteditable], input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]):not([type=range])');

// ───────────── AI 파일(설명서 탭)
/** 저장소 이름(작업자 ai.js와 같은 규칙): sha256을 붙여 파일 목록이 바뀌면 예전 파일을 쓰지 않는다. */
const storeKey = id => `${id}:${AI_FILES[id].sha256}`;

/** 지금 목록에 없는 저장 파일을 지운다. 예전 이름(sha256 없이 id만)으로 저장된 파일은 내용이 맞으면 새 이름으로 옮긴다. */
async function pruneAIFiles(keys, current) {
  const remove = key => fileStore.run('readwrite', s => s.delete(key));
  for (const key of keys) {
    if (current.has(key)) continue;
    try {
      if (AI_FILES[key] && !current.has(storeKey(key))) {
        const bytes = await fileStore.get(key);
        if (bytes && await matchesHash(key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))) await fileStore.put(storeKey(key), bytes);
      }
      await remove(key);
    } catch (error) {
      console.error(error);
    }
  }
}

async function refreshAIFiles() {
  const current = new Set(Object.keys(AI_FILES).map(storeKey));
  let keys = await fileStore.keys();
  if (keys.some(key => !current.has(key))) {
    await pruneAIFiles(keys, current);
    keys = await fileStore.keys();
  }
  state.aiFiles = keys;
  if (state.stage === 'help') update();
}

async function importAIFiles(files) {
  const saved = [], unknown = [];
  state.aiMessage = 'AI 파일 넣는 중…';
  update();
  for (const file of files) {
    const id = identifyAIFile(file.size);
    if (!id) { unknown.push(file.name); continue; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!(await matchesHash(id, bytes))) { unknown.push(`${file.name}(크기는 같지만 내용이 원본과 다름)`); continue; }
      await fileStore.put(storeKey(id), bytes);
      saved.push(AI_FILES[id].name);
    } catch (error) {
      console.error(error);
      unknown.push(`${file.name}(저장 실패)`);
    }
  }
  state.aiMessage = [saved.length ? `넣었습니다: ${saved.join(', ')}` : '',
    unknown.length ? `알 수 없는 파일이라 건너뛰었습니다: ${unknown.join(', ')} — 아래 표의 파일을 그대로(크기가 같게) 받아 주세요.` : ''].filter(Boolean).join(' / ');
  await refreshAIFiles();
}

async function clearAIFiles() {
  if (!confirm('저장된 AI 파일을 모두 지울까요? 다시 쓰려면 다시 받아야 합니다.')) return;
  await fileStore.clear().catch(() => {});
  engine.clearAI();
  state.aiMessage = '저장된 AI 파일을 지웠습니다. 메모리에 올라가 있던 AI도 지금 하던 일이 끝나면 놓습니다.';
  await refreshAIFiles();
}

// ───────────── 화면 조각
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
  return node;
};

function preview(title, picture, pixelated, action = null, opts = {}) {
  const sizeText = opts.sizeText ?? (picture ? `${picture.w} × ${picture.h} px` : '');
  const head = el('header', {}, el('h3', { textContent: title }), ...(Array.isArray(action) ? action : [action]),
    picture && el('span', { className: 'size', textContent: sizeText }));
  const frame = el('div', { className: 'frame' });
  frame.dataset.bg = state.view.bg;
  if (picture) {
    const canvas = toCanvas(picture);
    canvas.className = opts.smooth ? 'smooth' : (pixelated ? 'pixelated' : '');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', title);
    if (pixelated || opts.displaySize) pixelFrame(frame, canvas, opts.displaySize ?? picture, opts);
    else frame.append(canvas);
    if (opts.retouchBase) retouchAttach(canvas, state.stage, opts.retouchBase);
  }
  return el('section', { className: 'preview' }, head, frame);
}

// 미리보기 칸 크기 감시는 하나만 두고 칸마다 다시 맞출 함수를 붙인다. 화면에서 빠진 칸은 감시를 끊는다.
let activePixelLayouts = [];
const frameLayouts = new WeakMap();
const frameObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (target.isConnected) frameLayouts.get(target)?.();
    else frameObserver.unobserve(target);
  }
});

/** 도트 그림 미리보기: 확대(맞춤은 3배 이상이면 칸이 고르게 정수배로)·픽셀 격자·Ctrl+휠 확대·드래그 이동. */
function pixelFrame(frame, canvas, display, opts = {}) {
  const wrap = el('div', { className: 'pixwrap' }, canvas);
  frame.classList.add('pix');
  frame.append(wrap);
  const layout = () => {
    if (!frame.isConnected) return;
    let k = state.view.zoom;
    if (k === 'fit') {
      const fit = Math.min((frame.clientWidth - 30) / display.w, (frame.clientHeight - 30) / display.h);
      // 3배 이상 키울 수 있으면 정수배로(칸이 고르게), 그보다 작으면 칸을 가득 채운다(너무 작아지지 않게).
      k = fit >= 3 ? Math.floor(fit) : Math.max(fit, 0.05);
    }
    wrap.style.width = `${display.w * k}px`;
    wrap.style.height = `${display.h * k}px`;
    wrap.style.setProperty('--cell', `${k}px`);
    wrap.classList.toggle('grid', state.view.grid && k >= 4);
    const canPan = frame.scrollWidth > frame.clientWidth + 1 || frame.scrollHeight > frame.clientHeight + 1;
    frame.classList.toggle('pannable', canPan && !opts.retouchBase);
  };
  activePixelLayouts.push(layout);
  frameLayouts.set(frame, layout);
  frameObserver.observe(frame);

  // Ctrl/⌘ + 휠로 확대/축소 (제자리 갱신)
  frame.addEventListener('wheel', event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    stepZoom(event.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  // 드래그 패닝: 평소엔 왼쪽 드래그, 직접 손보기 중에는 가운데/오른쪽 버튼 또는 Space+왼쪽 드래그
  let pan = null;
  frame.addEventListener('pointerdown', event => {
    const canStart = opts.retouchBase
      ? (event.button === 1 || event.button === 2 || (event.button === 0 && spaceHeld))
      : (event.button === 0 || event.button === 1);
    if (!canStart) return;
    if (frame.scrollWidth <= frame.clientWidth + 1 && frame.scrollHeight <= frame.clientHeight + 1) return;
    event.preventDefault();
    pan = { x: event.clientX, y: event.clientY, left: frame.scrollLeft, top: frame.scrollTop };
    frame.classList.add('panning');
    frame.setPointerCapture?.(event.pointerId);
  });
  frame.addEventListener('pointermove', event => {
    if (!pan) return;
    frame.scrollLeft = pan.left - (event.clientX - pan.x);
    frame.scrollTop = pan.top - (event.clientY - pan.y);
  });
  const endPan = () => {
    if (!pan) return;
    pan = null;
    frame.classList.remove('panning');
  };
  frame.addEventListener('pointerup', endPan);
  frame.addEventListener('pointercancel', endPan);
  if (opts.retouchBase) frame.addEventListener('contextmenu', event => event.preventDefault());
}

/** 보기 설정(확대·격자·배경)을 DOM/캔버스를 재생성하지 않고 제자리에서 즉시 반영한다. */
function applyViewInPlace() {
  const v = state.view;
  for (const frame of document.querySelectorAll('.frame')) frame.dataset.bg = v.bg;
  for (const layout of activePixelLayouts) layout();
  const bar = document.querySelector('.view-bar');
  if (!bar) return;
  for (const b of bar.querySelectorAll('[data-zoom]')) b.setAttribute('aria-checked', String(b.dataset.zoom === String(v.zoom)));
  const gridCb = bar.querySelector('input[type=checkbox]');
  if (gridCb) gridCb.checked = v.grid;
  for (const b of bar.querySelectorAll('[data-bg]')) b.setAttribute('aria-checked', String(b.dataset.bg === v.bg));
}

function setView(key, value) {
  state.view[key] = value;
  store.set('view', state.view);
  applyViewInPlace();
}

function stepZoom(dir) {
  const idx = ZOOM_STEPS.indexOf(state.view.zoom);
  const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + dir));
  if (ZOOM_STEPS[next] !== state.view.zoom) setView('zoom', ZOOM_STEPS[next]);
}

/** 미리보기 위 '보기' 줄: 확대, 격자, 배경. 고른 값은 다음에 켤 때도 그대로. */
function viewBar() {
  const v = state.view;
  const zoomGroup = segmented(ZOOM_STEPS.map(z => [z, z === 'fit' ? '맞춤' : `${z}×`]), v.zoom, z => setView('zoom', z), false, '확대');
  [...zoomGroup.children].forEach((b, i) => { b.dataset.zoom = String(ZOOM_STEPS[i]); });
  const bgOpts = [['checker', '체커'], ['white', '흰색'], ['black', '검정']];
  const bgGroup = segmented(bgOpts, v.bg, b => setView('bg', b), false, '배경');
  [...bgGroup.children].forEach((b, i) => { b.dataset.bg = bgOpts[i][0]; });
  const bar = row(el('span', { className: 'view-label', textContent: '보기' }),
    zoomGroup,
    toggle('격자 (G)', v.grid, g => setView('grid', g), false, '도트 칸마다 선을 그어 보여 줍니다(한 칸이 4px 이상으로 보일 때). 저장되는 그림에는 들어가지 않습니다.'),
    labelled('배경', bgGroup),
    tip('Ctrl+휠 또는 +/−로 확대하고, 확대된 화면은 드래그로 이동할 수 있습니다. Space를 꾹 누르면 원본과 바로 비교합니다.'));
  bar.classList.add('view-bar');
  return bar;
}

/** ⓘ: 마우스를 올리면(또는 Tab으로 가면) 자세한 설명을 보여 준다. */
function tip(text) {
  const node = el('span', { className: 'tip', textContent: 'ⓘ', title: text, tabIndex: 0 });
  node.setAttribute('aria-label', text);
  return node;
}

function segmented(options, value, onPick, disabled = false, label = '') {
  const group = el('div', { className: 'segmented' });
  group.setAttribute('role', 'radiogroup');
  if (label) group.setAttribute('aria-label', label);
  for (const [optionValue, text] of options) {
    const button = el('button', { type: 'button', textContent: text, disabled });
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(optionValue === value));
    button.onclick = () => { if (optionValue !== value) onPick(optionValue); };
    group.append(button);
  }
  return group;
}

function stepper(text, value, min, max, step, onChange, disabled = false) {
  const minus = el('button', { type: 'button', textContent: '−', disabled: disabled || value <= min, onclick: () => onChange(Math.max(min, value - step)) });
  const plus = el('button', { type: 'button', textContent: '+', disabled: disabled || value >= max, onclick: () => onChange(Math.min(max, value + step)) });
  minus.setAttribute('aria-label', '줄이기');
  plus.setAttribute('aria-label', '늘리기');
  return el('div', { className: 'stepper' + (disabled ? ' disabled' : '') }, el('span', { textContent: text }), minus, plus);
}

const labelled = (text, control) => el('label', { className: 'field' }, el('span', { textContent: text }), control);

/** AI 업스케일(ESRGAN): 도트화 전에 원본을 4배로 키운다. 도트화·AI 보정 탭이 같은 설정을 쓴다. */
function upscaleControl() {
  const control = labelled('AI 업스케일', segmented([['auto', '자동'], ['strong', '6B'], ['light', 'v3'], ['off', '안 함']],
    state.settings.upscale, v => setSetting('upscale', v), Boolean(state.operation), 'AI 업스케일'));
  control.title = '도트화하기 전에 원본을 AI(Real-ESRGAN)로 4배 키워 흐린 선과 잡티를 정리합니다. 자동은 원본이 결과 크기의 4배보다 작을 때만 켭니다. 6B는 더 깔끔하고, v3는 더 빠릅니다.';
  return control;
}
const row = (...children) => el('div', { className: 'row' }, ...children);

function toggle(text, checked, onChange, disabled, title = '') {
  const input = el('input', { type: 'checkbox', checked, disabled, onchange: () => onChange(input.checked) });
  return el('label', { className: 'toggle', title }, input, document.createTextNode(text));
}

/** 결과 크기로 쓸 수 있는 값인지(settings.js의 범위 안, 간격에 맞음). */
function isSize(v) {
  const { min, max, step } = SETTINGS.size;
  return Number.isInteger(v) && v >= min && v <= max && (v - min) % step === 0;
}

/** 드롭다운에 보여 줄 크기 목록(표준 스프라이트 크기 + listStep 간격). */
function sizeChoices() {
  const { min, max, listStep, presets = [] } = SETTINGS.size;
  const set = new Set(presets.filter(v => v >= min && v <= max));
  for (let v = Math.max(min, 50); v <= max; v += listStep) set.add(v);
  set.add(min);
  set.add(max);
  return [...set].sort((a, b) => a - b);
}

/** 결과 크기(정사각형 또는 가로×세로 따로, 범위·간격은 settings.js). 프리셋 칩·드롭다운·직접 입력(1px 단위) 지원. */
function sizeControl(off = false) {
  const { min, max, step, presets = [] } = SETTINGS.size;
  const curW = Number(state.width), curH = Number(state.height), disabled = off || Boolean(state.busy);
  const choices = sizeChoices();
  const clamp = wanted => Math.min(max, Math.max(min, min + Math.round((wanted - min) / step) * step));
  const commitSize = (nw, nh) => {
    const sw = String(nw), sh = String(nh);
    if ((sw === state.width && sh === state.height) || state.busy) return;
    rememberSettings('dot');
    state.width = sw; state.height = sh;
    store.set('size', nw); store.set('height', nh);
    state.notice = null;
    update();
    resize();
  };
  const applyW = wanted => {
    if (!Number.isFinite(wanted)) { wInput.value = state.width; return; }
    const v = clamp(wanted);
    wInput.value = String(v);
    commitSize(v, state.linkSize ? v : curH);
  };
  const applyH = wanted => {
    if (!Number.isFinite(wanted)) { hInput.value = state.height; return; }
    const v = clamp(wanted);
    hInput.value = String(v);
    commitSize(curW, v);
  };
  const square = state.linkSize && curW === curH;
  const custom = v => el('option', { className: 'custom', value: String(v), textContent: `직접 입력 (${v}×${v})` });
  const select = el('select', { disabled, onchange: event => {
    const v = clamp(Number(event.target.value));
    if (!state.linkSize) { state.linkSize = true; store.set('linkSize', true); }
    commitSize(v, v);
  } },
    ...(square && !choices.includes(curW) ? [Object.assign(custom(curW), { selected: true })] : []),
    ...(!square ? [el('option', { className: 'custom', value: String(curW), textContent: `직사각형 (${curW}×${curH})`, selected: true })] : []),
    ...choices.map(v => el('option', { value: String(v), textContent: `${v}×${v}`, selected: square && v === curW })));
  select.setAttribute('aria-label', '결과 크기 목록');

  const wInput = el('input', { type: 'number', min, max, step, value: String(curW), disabled,
    onchange: () => applyW(wInput.value === '' ? NaN : Number(wInput.value)) });
  wInput.onkeydown = event => { if (event.key === 'Enter') wInput.blur(); };
  wInput.setAttribute('aria-label', state.linkSize ? '결과 크기 직접 입력(가로·세로 px)' : '결과 가로 크기(px)');
  wInput.title = `${min} ~ ${max} 사이 숫자를 넣고 Enter.`;
  const up = el('button', { type: 'button', textContent: '▲', disabled: disabled || curW >= max, onclick: () => applyW(Number(state.width) + step) });
  const down = el('button', { type: 'button', textContent: '▼', disabled: disabled || curW <= min, onclick: () => applyW(Number(state.width) - step) });
  up.setAttribute('aria-label', '결과 크기 1 늘리기');
  down.setAttribute('aria-label', '결과 크기 1 줄이기');

  const hInput = !state.linkSize && el('input', { type: 'number', min, max, step, value: String(curH), disabled,
    onchange: () => applyH(hInput.value === '' ? NaN : Number(hInput.value)) });
  if (hInput) {
    hInput.onkeydown = event => { if (event.key === 'Enter') hInput.blur(); };
    hInput.setAttribute('aria-label', '결과 세로 크기(px)');
    hInput.title = `세로 크기(${min} ~ ${max}px)`;
  }

  const linkBtn = el('button', {
    type: 'button', className: 'size-link', disabled,
    textContent: state.linkSize ? '정사각형' : '가로×세로',
    title: state.linkSize ? '누르면 가로·세로 크기를 따로 입력할 수 있습니다.' : '누르면 정사각형(가로=세로)으로 맞춥니다.',
    onclick: () => {
      if (state.busy) return;
      rememberSettings('dot');
      state.linkSize = !state.linkSize;
      store.set('linkSize', state.linkSize);
      if (state.linkSize && state.height !== state.width) {
        state.height = state.width;
        store.set('height', Number(state.width));
        update();
        resize();
      } else {
        update();
      }
    },
  });
  linkBtn.setAttribute('aria-pressed', String(state.linkSize));

  const chips = presets.length > 0 && el('span', { className: 'size-chips' },
    ...presets.map(v => el('button', {
      type: 'button', textContent: String(v), disabled,
      className: square && curW === v ? 'active' : '',
      title: `${v}×${v} 크기로 바로 변경`,
      onclick: () => {
        if (!state.linkSize) { state.linkSize = true; store.set('linkSize', true); }
        commitSize(v, v);
      },
    })));

  return labelled('결과 크기', el('span', { className: 'size-input' }, select,
    wInput,
    !state.linkSize && el('span', { className: 'size-side', textContent: '×' }),
    hInput,
    state.linkSize && el('span', { className: 'size-arrows' }, up, down),
    linkBtn, chips));
}

function outlineStackControl(off) {
  const disabled = off || state.settings.hardEdge || Boolean(state.operation);
  const value = outlineStackLayers(state.settings.outlineStack) / 10;
  const bounds = { min: 0, max: 100, step: 0.1, value: String(value), disabled };
  const count = el('span', { className: 'muted' });
  const slider = el('input', { ...bounds, type: 'range', ariaLabel: '검정 테두리 겹침 슬라이더' });
  const number = el('input', { ...bounds, type: 'number', ariaLabel: '검정 테두리 겹침 퍼센트' });
  const updateCount = percent => {
    const layers = outlineStackLayers(percent);
    count.textContent = layers ? `${layers}장 겹침` : '원본 그대로';
  };
  const apply = percent => {
    if (!Number.isFinite(percent)) { number.value = String(value); return; }
    const next = outlineStackLayers(percent) / 10;
    number.value = slider.value = String(next);
    updateCount(next);
    if (next !== value) setSetting('outlineStack', next);
  };
  slider.oninput = () => { number.value = slider.value; updateCount(slider.valueAsNumber); };
  slider.onchange = () => apply(slider.valueAsNumber);
  number.onchange = () => apply(number.valueAsNumber);
  number.onkeydown = event => { if (event.key === 'Enter') number.blur(); };
  updateCount(value);
  return el('div', { className: 'field', title: state.settings.hardEdge
    ? '가장자리 반투명 없애기를 끄면 겹침을 조절할 수 있습니다.'
    : '바깥쪽 반투명 검정 계열만 제자리에서 겹칩니다. 1%는 10장, 50%는 500장입니다.' },
    el('span', { textContent: '검정 테두리 겹침' }), slider, number, el('span', { textContent: '%' }), count);
}

/** 모든 도트화 방식 공통 마무리 설정. */
function finishRow(off) {
  const s = state.settings;
  const palette = el('select', { disabled: off, onchange: event => setSetting('palette', event.target.value) },
    ...[['off', '끄기'], ...Object.entries(PALETTES).map(([id, p]) => [id, p.name]), ['custom', '직접 입력']]
      .map(([value, textContent]) => el('option', { value, textContent, selected: value === s.palette })));
  palette.setAttribute('aria-label', '팔레트 고정');
  const custom = s.palette === 'custom' && el('input', { type: 'text', className: 'palette', value: s.paletteCustom, disabled: off, spellcheck: false,
    placeholder: '예: #1a1c2c, #f4f4f4, ff77a8', onchange: event => setSetting('paletteCustom', event.target.value) });
  if (custom) custom.setAttribute('aria-label', '팔레트 색');
  const colors = el('select', { disabled: off, onchange: event => setSetting('autoColors', Number(event.target.value)) },
    ...[0, 8, 16, 24, 32].map(n => el('option', { value: String(n), textContent: n ? `${n}색` : '끄기', selected: n === s.autoColors })));
  colors.setAttribute('aria-label', '색 수 줄이기');
  return row(
    labelled('색 수 줄이기', colors),
    toggle('선 다듬기(1px)', s.pixelPerfect, v => setSetting('pixelPerfect', v), off,
      '1픽셀 선이 꺾이는 곳의 ㄴ자 모서리 칸을 빼서 계단을 매끄럽게 합니다. 손으로 찍은 도트처럼 외곽선이 깔끔해집니다.'),
    toggle('가장자리 반투명 없애기', s.hardEdge, v => setSetting('hardEdge', v), off,
      '테두리의 반투명 칸을 절반 이상 덮였으면 불투명, 아니면 투명으로 딱 자릅니다. 색 배경 위에 올려도 테두리가 흐리지 않습니다.'),
    toggle('외톨이 점 정리', s.lonePixels, v => setSetting('lonePixels', v), off,
      '둘레 어느 칸과도 색이 크게 다른 한 칸짜리 점을 둘레 색으로 바꿉니다. 선과 눈 하이라이트는 두지만, 작은 장식 점이 사라질 수 있습니다.'),
    labelled('팔레트 고정', palette), custom, outlineStackControl(off));
}

function controls(stage) {
  if (stage === 'repair') return cloudControls();
  if (stage === 'lab') return labControls();
  if (stage === 'lab2') return lab2Controls();
  const loaded = Boolean(state.product);
  const sizeRow = row(sizeControl(), upscaleControl(), el('span', { className: 'spacer' }),
    el('button', { type: 'button', textContent: '기본값으로', disabled: Boolean(state.operation),
      title: '도트화 설정과 크기를 기본값으로 되돌립니다(Ctrl+Z로 취소 가능).', onclick: resetDotSettings }));
  if (stage === 'dot') {
    // 설정은 계산 중에도 바꿀 수 있다(마지막 설정으로 다시 계산).
    const s = state.settings, off = !loaded;
    const methods = segmented(DOT_METHODS, s.method, v => setSetting('method', v), off, '도트화 방식');
    const background = labelled('배경 분리', segmented([['auto', '자동'], ['ai', 'AI 분리'], ['keep', '배경 유지']], s.background,
      v => setSetting('background', v), Boolean(state.operation), '배경 분리'));
    const methodRow = row(methods, background,
      tip('자동 분리에서 흰 몸통까지 지워지면 AI 분리를 시도하세요. 배경 유지는 원본 전체를 줄입니다.'));
    if (s.method === 'faithful') {
      return el('div', { className: 'stack' }, sizeRow, methodRow,
        row(toggle('또렷하게(작은 크기용)', s.sharpCells, v => setSetting('sharpCells', v), off,
          '칸 색을 평균 내지 않고 선 색이나 면 색 하나로 고릅니다. 작은 결과 크기에서 눈·입·무늬가 회색으로 뭉개지는 것을 줄입니다. 큰 크기에서는 선이 거칠어질 수 있습니다.'),
        toggle('바깥 외곽선 1픽셀(원본 선 색)', s.crispOutline, v => setSetting('crispOutline', v), off,
          '투명 배경 바로 앞 가장 바깥 칸만, 원본 그 자리에 선이 있으면 원본 선 색으로 칠하고 반투명과 흰 외곽선 장식, 바닥 그림자의 색과 투명도도 유지합니다.'),
        toggle('원본 색 맞추기', s.snapColors, v => setSetting('snapColors', v), off,
          '축소하면서 생긴 탁한 중간색 대신, 그 칸 원본에 실제로 있는 가장 가까운 색을 넣습니다.'),
        toggle('경계 섞인 색 정리', s.cleanBlends, v => setSetting('cleanBlends', v), off,
          '축소하면서 경계에 생긴 탁한 중간색(빨강+검정 → 자주 등)을 가까운 원래 색으로 바꿉니다. 부드러운 명암은 건드리지 않습니다.'),
        toggle('작은 입선 보존', s.preserveMouth, v => setSetting('preserveMouth', v), off,
          '눈 두 개 사이 아래의 작은 입 선(ω 등)이 회색으로 뭉개지지 않게 원본 선 색으로 살립니다.'),
        toggle('격자 위치 맞추기', s.gridPhase, v => setSetting('gridPhase', v), off,
          '원본을 칸으로 나누는 시작 위치를 9가지로 시험해, 선이 두 칸에 걸쳐 흐려지는 곳이 가장 적은 위치를 고릅니다.')),
        finishRow(off), jevControls());
    }
    return el('div', { className: 'stack' }, sizeRow, methodRow, finishRow(off), jevAutoControls());
  }
  return null;
}

/** API 키 줄: 저장돼 있으면 끝 4자리와 바꾸기·지우기, 없으면 입력칸. AI 보정 탭이 쓴다. */
function keyRow(id) {
  const c = state.cloud, info = CLOUD[id], tail = cloudKey.tail(id);
  if (tail && c.editingKey !== id) {
    return row(el('span', { textContent: `${info.name} API 키 저장됨 (…${tail})` }),
      el('button', { type: 'button', textContent: '키 바꾸기', onclick: () => setCloud('editingKey', id) }),
      el('button', { type: 'button', textContent: '키 지우기', onclick: async () => { await cloudKey.clear(id).catch(console.error); update(); } }));
  }
  const input = el('input', { type: 'password', placeholder: info.keyHint, autocomplete: 'off', spellcheck: false, className: 'key' });
  input.setAttribute('aria-label', `${info.name} API 키`);
  const saveKey = async () => {
    const value = input.value.trim();
    if (!value) return;
    input.value = '';
    const kept = await cloudKey.set(id, value);
    c.editingKey = false;
    state.notice = kept ? null : '이 컴퓨터에서 암호화 저장소를 쓸 수 없어, 키를 이번 실행 동안만 기억합니다.';
    update();
  };
  input.onkeydown = event => { if (event.key === 'Enter') saveKey(); };
  return row(input, el('button', { type: 'button', textContent: '키 저장', onclick: saveKey }),
    c.editingKey === id && el('button', { type: 'button', textContent: '취소', onclick: () => setCloud('editingKey', false) }),
    el('a', { href: info.keyPage, target: '_blank', rel: 'noopener', textContent: '키 발급 페이지 ↗' }));
}

async function loadPictureFile(file) {
  const image = await decode(file);
  return { w: image.w, h: image.h, bytes: image.straight };
}
function pickFile(stage) {
  if (state.busy) return;
  const input = el('input', { type: 'file', accept: 'image/*' });
  input.onchange = () => { if (input.files[0]) loadTabFile(input.files[0], stage); };
  input.click();
}

/** AI 보정에 보낼 그림: 도트화 탭 이미지(다시 그리기는 캐릭터 원본, 다듬기는 도트화 결과) 또는 따로 넣은 그림 */
function setCloudInput(picture, name) {
  state.cloud.input = picture ? { picture, name } : null;
  state.cloud.result = null;
  update();
}
function inputRow() {
  const c = state.cloud, busy = Boolean(state.busy);
  return row(el('span', { textContent: '보낼 그림:' }),
    el('span', { className: 'muted', textContent: c.input ? `넣은 그림 '${c.input.name}' (${c.input.picture.w}×${c.input.picture.h})`
      : state.product ? (correcting() ? '지금 도트화 결과' : '도트화 탭에서 연 이미지의 캐릭터') : '없음 — 이미지를 넣거나 열어 주세요' }),
    el('button', { type: 'button', textContent: '다른 이미지 넣기…', disabled: busy, onclick: () => pickFile('repair') }),
    c.input && el('button', { type: 'button', textContent: '넣은 그림 빼기', disabled: busy, onclick: () => setCloudInput(null) }),
    tip('이 탭에 이미지를 끌어다 놓거나 붙여넣어도 됩니다.'));
}

function cloudControls() {
  const c = state.cloud, info = CLOUD[c.provider], hasKey = Boolean(cloudKey.tail(c.provider)), busy = Boolean(state.busy);
  const options = c.provider === 'pixellab'
    ? el('div', { className: 'stack' },
      row(segmented([['redraw', '다시 그리기'], ['correct', '다듬기']], c.mode, v => setCloud('mode', v), busy, 'PixelLab 방식'),
        el('span', { className: 'muted', textContent: c.mode === 'correct'
          ? '지금 도트화 결과를 크기 그대로 보내 잔점·계단 가장자리·색을 정리합니다'
          : '캐릭터 원본을 보내 지금 크기의 도트 그림으로 새로 그립니다' })),
      c.mode === 'correct'
        ? row(stepper(`다듬기 강도 ${c.fix.toFixed(2)}`, c.fix, 0, 1, 0.05, v => setCloud('fix', Math.round(v * 100) / 100), busy),
          tip('낮을수록 잔점·가장자리만, 높을수록 많이 고쳐 그립니다(권장 0.1부터).'))
        : row(toggle('원본에 충실하게', c.faithful, v => setCloud('faithful', v), busy, 'PixelLab의 충실 모드(fixer). 끄면 AI가 도트 그림으로 새로 해석합니다.'),
          stepper(`원본 유지 ${c.strength}`, c.strength, 0, 600, 50, v => setCloud('strength', v), busy)))
    : c.provider === 'openai'
      ? row(labelled('모델', segmented([['flare', 'Flare(빠름)'], ['sunburst', 'Sunburst(정밀)']], c.model, v => setCloud('model', v), busy, 'OpenAI 모델')),
        labelled('품질', segmented([['low', '낮음'], ['medium', '보통'], ['high', '높음']], c.quality, v => setCloud('quality', v), busy, '품질')),
        el('span', { className: 'note', textContent: '두 모델은 토큰 요금이 같고, 품질이 높을수록 토큰을 많이 써서 비싸고 느립니다. 이번 요금은 받은 사용량으로 계산해 결과에 표시합니다.' }))
      : null;
  return el('div', { className: 'stack' },
    row(segmented(Object.entries(CLOUD).map(([id, v]) => [id, v.name]), c.provider, v => { c.editingKey = false; setCloud('provider', v); }, busy, 'AI 서비스'),
      el('span', { className: 'muted', textContent: info.detail })),
    keyRow(c.provider),
    options,
    // 다듬기에 따로 넣은 그림은 크기 그대로 보내므로 결과 크기를 쓰지 않는다.
    row(sizeControl(correcting() && Boolean(c.input)), upscaleControl(), tip('AI 업스케일은 다시 그린 그림을 도트화하기 전에 적용됩니다(받은 그림이 이미 도트 그림이면 쓰지 않음).')),
    inputRow(),
    row(el('button', { type: 'button', className: 'primary', textContent: 'AI 보정 실행', disabled: busy || !(state.product || c.input) || !hasKey, onclick: runCloud }),
      el('span', { className: 'note' }, `${info.host}로 전송 · ${correcting() ? '요금은' : info.price + ','} 내 키 계정에 청구`,
        tip(correcting()
          ? `실행하면 보낼 그림이 ${info.host}로 전송되고 요금이 듭니다(결과에 표시, 내 키 계정에 청구). 키는 이 컴퓨터의 암호화 저장소에 보관됩니다.`
          : `실행하면 보낼 그림이 ${info.host}로 전송되고 요금이 듭니다(${info.price}, 내 키 계정에 청구). 키는 이 컴퓨터의 암호화 저장소에 보관됩니다.`))),
  );
}

function statusLine(stage) {
  const status = el('p', { className: 'status' });
  status.setAttribute('aria-live', 'polite');
  if (state.busy) {
    status.append(el('span', { className: 'spinner' }), document.createTextNode(state.busy));
    status.firstChild.setAttribute('aria-hidden', 'true');
  } else if (state.error) {
    status.classList.add('error');
    status.textContent = state.error;
    if (state.retryWhole) {
      const file = state.retryWhole;
      status.append(el('button', { type: 'button', className: 'retry', textContent: '분리 없이 그대로 변환', onclick: () => open(file, true),
        title: '배경을 지우지 않고 그림 전체를 그대로 도트로 바꿉니다.' }));
    }
  } else if (state.notice) {
    status.textContent = state.notice;
  } else if (stage === 'dot' && state.product) {
    status.textContent = state.product.status;
  } else if (stage === 'repair' && state.cloud.result) {
    status.textContent = state.cloud.result.status;
  } else if (stage === 'lab' && state.lab.result) {
    status.textContent = state.lab.status;
  } else if (stage === 'lab2') {
    status.textContent = state.lab2.results[state.lab2.mode]?.status ?? '';
  }
  return status;
}

function compareButton(showing) {
  const btn = el('button', { type: 'button', className: 'compare', textContent: showing ? '결과 보기' : '원본 보기', onclick: toggleCompare,
    title: '결과 자리에 원본을 같은 배율·위치로 보여 줍니다. Space 키를 꾹 눌러서도 비교할 수 있습니다.' });
  btn.setAttribute('aria-pressed', String(Boolean(showing)));
  return btn;
}

function screen(stage) {
  if (stage === 'help') return helpScreen();
  const guide = (stage === 'dot' && DOT_GUIDES[state.settings.method]) || STAGES[stage];
  const page = el('div', { className: stage === 'lab2' ? 'screen lab2' : 'screen' }, el('p', { className: 'muted guide' }, guide.instruction, guide.detail && tip(guide.detail)), controls(stage));
  let retouchBase = null;
  if (stage === 'lab2') {
    const content = lab2Preview();
    if (content) page.append(content);
  } else if (stage === 'lab' && labSource()) {
    const base = rawResult('lab'), shown = result('lab');
    const labOrig = (state.lab.cutout && state.lab.cut?.picture) || labSource();
    const showing = Boolean(state.compare && shown && labOrig);
    const actions = shown ? [compareButton(showing), retouchToggleButton(base)] : [];
    const after = showing
      ? preview('원본 (같은 자리)', labOrig, false, actions, { displaySize: shown, smooth: true, sizeText: `${shown.w} × ${shown.h} px 자리` })
      : preview('결과', shown, true, actions, { retouchBase: retouch.active ? base : null });
    retouchBase = base;
    page.append(el('div', { className: 'previews' }, preview('원본', labSource(), false), after));
  } else if (stage === 'repair' && (state.product || state.cloud.input)) {
    const r = state.cloud.result, input = state.cloud.input;
    const base = rawResult('repair'), shown = result('repair');
    const showing = Boolean(state.compare && shown && r?.ai);
    const actions = shown ? [compareButton(showing), retouchToggleButton(base)] : [];
    const after = showing
      ? preview(r.corrected ? '다듬기 전 (같은 자리)' : 'AI 그림 (같은 자리)', r.ai, Boolean(r.pixel), actions, { displaySize: shown, smooth: !r.pixel, sizeText: `${shown.w} × ${shown.h} px 자리` })
      : preview('결과', shown, true, actions, { retouchBase: retouch.active ? base : null });
    retouchBase = base;
    page.append(el('div', { className: 'previews' },
      r ? preview(r.corrected ? '다듬기 전' : r.pixel ? 'AI 도트 그림' : 'AI가 그린 그림', r.ai, r.pixel)
        : preview(input ? `보낼 그림 · ${input.name}` : '보낼 그림 · 지금 도트화 결과', input ? input.picture : result('dot'), true),
      after));
  } else if (state.product && state.original) {
    // 원본 보기: 결과 자리에 원본 캐릭터를 같은 위치·배율·격자로 보여 줘, 눌러 가며 달라진 곳을 본다.
    const base = rawResult('dot'), shown = result('dot');
    const showing = Boolean(state.compare && state.aligned);
    const actions = [compareButton(showing), retouchToggleButton(base)];
    const after = showing
      ? preview('원본 (결과와 같은 자리)', state.aligned, false, actions, { displaySize: shown, smooth: true, sizeText: `${shown.w} × ${shown.h} px 자리` })
      : preview('결과', shown, true, actions, { retouchBase: retouch.active ? base : null });
    retouchBase = base;
    page.append(el('div', { className: 'previews' }, preview('원본', state.original, false), after));
  } else {
    page.append(el('button', { type: 'button', className: 'empty drop', onclick: () => $('file').click() },
      el('strong', { textContent: '캐릭터 이미지를 여기에 놓으십시오' }), el('span', { textContent: 'PNG, JPEG, WebP 등 이미지 파일 · 눌러서 고를 수도 있어요' })));
  }
  const previews = page.querySelector('.previews');
  if (previews) {
    previews.before(viewBar());
    const rbar = retouchBar(stage, retouchBase);
    if (rbar) previews.before(rbar);
  }
  page.append(statusLine(stage));
  if (state.jev) page.append(jevSheet());
  return page;
}

// ───────────── 설명서
function helpScreen() {
  if (state.aiFiles === null) refreshAIFiles();
  const stored = new Set(state.aiFiles ?? []);
  const mb = n => `${(n / 1048576).toFixed(n < 1048576 ? 2 : 0)}MB`;
  const table = el('table', { className: 'files' },
    el('thead', {}, el('tr', {}, ...['상태', '파일 이름', '크기', '용도', '받는 주소'].map(t => el('th', { textContent: t })))),
    el('tbody', {}, ...Object.entries(AI_FILES).map(([id, f]) => el('tr', {},
      el('td', { className: stored.has(storeKey(id)) ? 'ok' : 'missing', textContent: state.aiFiles === null ? '확인 중' : stored.has(storeKey(id)) ? '저장됨' : '없음' }),
      el('td', {}, el('code', { textContent: f.name }), el('div', { className: 'muted', textContent: f.title })),
      el('td', { className: 'num', textContent: mb(f.size) }),
      el('td', { textContent: f.use }),
      el('td', { className: 'url' }, el('a', { href: f.url, textContent: f.url, target: '_blank', rel: 'noopener' }))))));
  const picker = el('input', { type: 'file', multiple: true, hidden: true, onchange: () => { importAIFiles([...picker.files]); picker.value = ''; } });
  const actions = row(
    el('button', { type: 'button', className: 'primary', textContent: 'AI 파일 불러오기…', onclick: () => picker.click() }),
    el('button', { type: 'button', textContent: '저장된 AI 파일 지우기', onclick: clearAIFiles, disabled: !stored.size }),
    picker);
  const section = (title, ...body) => el('section', {}, el('h2', { textContent: title }), ...body);
  const list = items => el('ul', {}, ...items.map(t => el('li', { innerHTML: t })));
  return el('div', { className: 'screen help' },
    section('시작하기', list([
      '<b>이미지 열기…</b>를 누르거나 이미지를 창에 끌어다 놓습니다. <kbd>Ctrl</kbd>+<kbd>O</kbd> · 캡처한 그림은 <kbd>Ctrl</kbd>+<kbd>V</kbd>로 바로 붙여넣을 수 있습니다(맥은 <kbd>⌘</kbd>).',
      '<b>여러 장 한꺼번에</b>: 이미지를 여러 장 고르거나 끌어다 놓으면, 저장할 폴더를 묻고 지금 설정·크기·저장 배율로 모두 도트화해 그 폴더에 저장합니다.',
      `<b>결과 크기</b>: ${SETTINGS.size.min}×${SETTINGS.size.min} ~ ${SETTINGS.size.max}×${SETTINGS.size.max} 범위에서 표준 크기 칩·드롭다운·직접 입력(1px 단위)으로 고릅니다. <b>정사각형</b> 버튼을 누르면 가로×세로를 따로 입력할 수 있습니다. 배경은 자동으로 지우고 캐릭터를 캔버스에 맞춥니다.`,
      '<b>도트화</b> 탭: 설정을 바꾸면 바로 다시 계산합니다. 계산 중에도 설정을 바꿀 수 있고, 마지막 설정으로 결과가 나옵니다.',
      '<b>PNG 저장</b>: 지금 탭의 결과를 저장합니다. <kbd>Ctrl</kbd>+<kbd>S</kbd> · 저장 배율(1·2·4·8배)은 번짐 없이 키웁니다.',
      ...(desktop?.saveResultPNG ? ['<b>저장 위치 지정</b>: 켜면 PNG를 저장할 폴더와 파일명을 고릅니다. 다음 저장 창은 마지막으로 저장한 폴더에서 열립니다. 끄면 내 문서에 바로 저장합니다.'] : []),
      '<b>복사</b>: 지금 탭의 결과를 저장 배율대로 클립보드에 복사합니다. <kbd>Ctrl</kbd>+<kbd>C</kbd>',
      '<b>되돌리기</b>: 도트화·실험 탭의 설정·크기 변경과 직접 손보기 작업을 되돌립니다. <kbd>Ctrl</kbd>+<kbd>Z</kbd> · 다시 하기는 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> 또는 <kbd>Ctrl</kbd>+<kbd>Y</kbd>(맥은 <kbd>⌘</kbd>). 글자 입력 칸에 커서가 있을 때는 그 칸의 글자를 되돌립니다.',
      '<b>직접 손보기</b>(결과 위 버튼): 변환 결과에서 눈·입·잔픽셀을 연필(<kbd>B</kbd>)·지우개(<kbd>E</kbd>)·스포이드(<kbd>I</kbd> / <kbd>Alt</kbd>+클릭)·채우기(<kbd>F</kbd>)·색 치환(<kbd>R</kbd>)·좌우 대칭(<kbd>M</kbd>)으로 바로 다듬습니다.',
      '<b>원본 보기</b>(결과 위 버튼): 도트화·실험·AI 보정 탭 모두에서 결과 자리에 원본을 같은 배율·격자로 겹쳐 봅니다. <kbd>Space</kbd>를 꾹 누르고 있으면 잠시 원본을 비춰 봅니다.',
      '<b>보기</b>(미리보기 위): 결과를 맞춤·1×~16×로 키워 보고(<kbd>Ctrl</kbd>+휠, <kbd>+</kbd>/<kbd>-</kbd>/<kbd>0</kbd>), 드래그로 화면을 이동하며, <kbd>G</kbd>로 <b>격자</b>를 켜고 끌 수 있습니다.',
      '결과 크기·도트화 방식·AI 업스케일·체크 항목·저장 배율은 <b>다음에 켤 때도 그대로</b>입니다.',
    ])),
    section('실험 탭 (베타)', list([
      '도트 크기와 색 수만 골라 그림을 도트로 바꿉니다. 도트화 탭에서 연 원본을 쓰거나, 이 탭에 다른 그림을 넣을 수 있습니다(끌어다 놓기·붙여넣기 가능).',
      '<b>배경 지우기</b>(기본 켬): 캐릭터만 남기고 배경을 지운 뒤 도트로 바꿉니다. 끄면 <b>그림 전체를 배경째</b> 바꿉니다. 배경을 지우지 못하는 그림은 그림 전체를 바꿉니다.',
      '<b>도트 크기</b>: 원본 몇 픽셀을 한 칸으로 묶을지입니다. 결과는 원본 비율 그대로이고, 한 변이 250칸을 넘지 않게 맞춥니다.',
      `<b>결과 크기</b>: 긴 변 ${SETTINGS.size.min}~${SETTINGS.size.max}칸 중에서 고르면 원본 비율 그대로 그 크기에 맞춥니다(이때 도트 크기는 쓰지 않음). <b>도트 크기대로</b>로 두면 도트 크기를 씁니다.`,
      '<b>줄이는 방식</b>: <b>평균</b>은 칸 안의 색을 섞습니다. <b>투표</b>는 칸마다 가장 넓은 색 영역을 고르고 그 영역의 원본 색으로 칠해, 경계가 탁해지지 않고 선이 또렷합니다. <b>PixelOE</b>는 축소 전에 대비가 큰 가는 선·하이라이트를 살짝 넓혀 32~64px 작은 크기에서도 디테일을 살립니다. <b>격자 정렬</b>은 AI 그림이나 어긋난 도트의 숨은 격자 간격을 자동 복원합니다.',
      '<b>전처리·마무리</b>: <b>질감 정리</b>는 경계를 지킨 채 붓질·노이즈를 평탄화합니다. <b>디더링</b>(Bayer 2×2·4×4)은 적은 색수에서 계단 현상을 줄이고, <b>계단 정리</b>는 L자 겹픽셀을 지우며, <b>유채색 윤곽선</b>은 바깥 검은 선을 안쪽 색 계열로 입체감 있게 바꿉니다.',
      '<b>메이플 램프</b>: 비슷한 색을 재질로 묶고(재질 수 2~16), 재질마다 밝기 단계(음영 2~5단계)와 색 있는 윤곽선을 만듭니다. 게임 스킨처럼 명암과 색을 살릴 때 씁니다. <b>윤곽선</b>은 진한 잉크(한 가지 진한 고동색)·재질 색(재질마다 어두운 색)·없음 중에서 고르고, <b>휴 시프트</b>는 그림자를 보라·파랑 쪽으로 틀어 색감을 살리며, <b>재질 경계선</b>은 색이 크게 다른 재질 사이에 선을 긋습니다. 혼자 튀는 음영 점은 자동으로 정리합니다. 팔레트(색 뽑는 방식)는 쓰지 않습니다.',
      '<b>작은 디테일 지키기</b>(투표): 칸보다 가는 선과 눈 하이라이트가 사라지지 않게 합니다. <b>외곽선 틈 메우기</b>(투표): 배경을 지운 그림의 어두운 바깥 외곽선이 한 칸 끊긴 곳을 메웁니다.',
      '<b>자동 추출</b>: 그림에서 가장 가까운 8~256색을 골라 원본 색감을 유지합니다. <b>커스텀 팔레트</b>: 색 칸을 눌러 정한 색만 씁니다(기본은 옛 PC 느낌의 16색).',
      '<b>여러 장 한꺼번에</b>: 실험 탭에서 이미지를 여러 장 끌어다 놓거나 <b>이미지 열기…</b>로 여러 장 고르면, 저장할 폴더를 묻고 <b>실험 탭 설정</b>(배경 지우기·줄이는 방식·색·저장 배율)으로 모두 바꿔 그 폴더에 저장합니다.',
      '베타 기능이라 동작과 화면이 바뀔 수 있습니다.',
    ])),
    section('도트화 설정', list([
      '<b>캐릭터를 분리하지 못했을 때</b>: 오류 문구 옆의 <b>분리 없이 그대로 변환</b>을 누르면 배경을 지우지 않고 그림 전체를 그대로 도트로 바꿉니다.',
      '<b>배경 분리</b>: 자동은 밝은 배경·투명 배경을 바로 처리하고, 필요할 때 AI를 사용합니다. 흰 몸통까지 지워진 그림은 <b>AI 분리</b>로 다시 시도할 수 있습니다.',
      '<b>DPID</b> · <b>SSIM 축소</b> · <b>내용 적응형 축소</b> · <b>Magic Kernel Sharp</b>: 같은 캐릭터와 같은 배치에서 축소하는 방법을 바꿉니다. 비교표 조건으로 보려면 AI 업스케일을 <b>안 함</b>으로 고르세요.',
      '<b>또렷하게(작은 크기용)</b>(원본 보존): 칸 색을 평균 내지 않고 선 색이나 면 색 하나로 골라, 50×50처럼 작은 크기에서 눈·입·무늬가 뭉개지는 것을 줄입니다.',
      '<b>가장자리 반투명 없애기 · 외톨이 점 정리 · 팔레트 고정</b>: 모든 방식에 마지막으로 적용합니다. 팔레트 고정은 정해 둔 색만 쓰게 해 여러 그림의 색감을 맞춥니다(직접 입력은 16진수 색을 쉼표로).',
      '<b>AI 업스케일(ESRGAN)</b>: 도트화하기 전에 원본을 Real-ESRGAN으로 4배 키워 흐린 선과 잡티를 정리합니다. 자동은 원본이 결과 크기의 4배보다 작을 때만 켭니다. 6B는 더 깔끔하고, v3는 더 빠릅니다.',
      '<b>원본 보존</b>(기본): 원본 픽셀이 결과 격자 한 칸에 걸치는 넓이만큼 그대로 평균 내서, 선 굵기와 명암을 살린 투명 PNG를 만듭니다. 투명 배경 그림은 떨어진 장식까지 그대로 둡니다.',
      '<b>바깥 외곽선 1픽셀(원본 선 색)</b>(원본 보존): 투명 배경 바로 앞 가장 바깥 칸만, 원본 그 자리에 선이 있으면 원본 선 색으로 칠하고 그 바깥의 흐린 칸을 지웁니다. 흰 외곽선 장식과 발밑 그림자는 그대로 둡니다.',
      '<b>원본 색 맞추기</b>(원본 보존): 줄이면서 생긴 탁한 중간색 대신, 그 칸 원본에 실제로 있는 가장 가까운 색을 넣습니다.',
      '<b>경계 섞인 색 정리</b>(원본 보존): 줄이면서 경계에 생긴 탁한 중간색(빨강+검정 → 자주 등)을 가까운 원래 색으로 바꿉니다. 부드러운 명암은 건드리지 않습니다.',
      '<b>격자 위치 맞추기</b>(원본 보존): 원본을 칸으로 나누는 시작 위치를 9가지로 시험해, 선이 두 칸에 걸쳐 흐려지는 곳이 가장 적은 위치를 고릅니다. 결과가 한 칸 넓어질 수 있습니다.',
      '<b>색 수 줄이기</b>: 결과에 쓰인 색을 8~32색으로 줄여 도트 그림처럼 색 면을 또렷하게 합니다. <b>선 다듬기(1px)</b>: 1픽셀 선이 꺾이는 곳의 ㄴ자 모서리 칸을 빼 계단을 매끄럽게 합니다. 둘 다 모든 방식에 적용됩니다.',
      '<b>작은 입선 보존</b>(원본 보존): 눈 두 개 사이 아래의 작은 입 선(ω 등)이 회색으로 뭉개지지 않게 원본 선 색으로 살립니다.',
    ])),
    section('JEV 판정', list([
      '<b>JEV 설정</b>에 LLM Gateway API 키를 넣습니다. 키는 이 컴퓨터의 암호화 저장소에 보관됩니다.',
      '<b>JEV 부위별 진단</b>: 바깥 윤곽·안쪽 선(1픽셀/2픽셀), 머리색, 투명 테두리 띠, 바깥 외곽선, 빠진 디테일(눈·입·장식·명암)을 원본과 비교합니다.',
      '<b>JEV 섞인 색 판정</b>: 섞인 색이 몰린 4곳을 골라 그대로·가까운 색·선 색 쪽 중 무엇이 나은지 봅니다.',
      '<b>JEV 선·색 비교</b>(원본 보존): 선 처리 후보를 먼저 고르고, 그 선으로 채색 후보(원본 채색·16색·32색)를 고릅니다.',
      '<b>JEV 자동 선택</b>(그 밖의 방식): 다섯 가지 도트화 결과를 나란히 비교해 가장 나은 방식을 고릅니다.',
      'JEV가 확실하게 고른 후보는 미리 선택돼 있고, 항목마다 버튼으로 <b>직접 바꿀 수 있습니다</b>. <b>선택 적용</b>으로 그림에 반영하고, <b>적용 전으로</b>로 되돌립니다.',
      '판정할 때 배경을 분리한 원본과 후보 그림이 LLM Gateway로 전송되며, 요금은 내 키 계정에 청구됩니다. 한 번에 10~20초쯤 걸립니다.',
    ])),
    section('AI 파일',
      el('p', { innerHTML: 'AI 기능(AI 업스케일·배경 분리·부위 선택)은 처음 쓸 때 아래 파일을 <b>자동으로 받아 이 프로그램의 저장소에 보관</b>합니다(받다 끊기면 이어받음). 그다음부터는 인터넷 없이 됩니다.' }),
      el('p', { innerHTML: '<b>넣을 경로는 따로 없습니다.</b> 파일은 폴더가 아니라 프로그램 저장소(IndexedDB, 이름 <code>dotmaker-ai</code>)에 들어갑니다. 아래 <b>저장된 AI 파일 지우기</b>로 지울 수 있습니다.' }),
      el('p', { innerHTML: '<b>직접 받아 넣기</b>(인터넷이 막힌 PC 등): 아래 <b>받는 주소</b>에서 파일을 받아(열리면 오른쪽 클릭 → \'다른 이름으로 링크 저장\') 어느 폴더에 두든 상관없이, <b>AI 파일 불러오기…</b>로 한꺼번에 고르면 됩니다. 파일은 크기로 알아보니 이름이 바뀌어도 괜찮지만, 내용은 그대로여야 합니다(넣을 때 sha256으로 원본과 같은지 확인합니다).' }),
      el('p', { className: 'muted', textContent: '필요한 파일: 배경 분리 = 실행 도구 3개 + isnetis.onnx · AI 부위 선택 = 실행 도구 3개 + MobileSAM 모델 2개' }),
      el('div', { className: 'table-wrap' }, table),
      actions,
      state.aiMessage && el('p', { className: 'note', textContent: state.aiMessage })),
    section('AI 보정 (클라우드)', list([
      '<b>AI 보정</b> 탭에서 서비스를 고르고 <b>내 API 키</b>를 넣은 뒤 <b>AI 보정 실행</b>을 누릅니다. 이 탭의 <b>결과 크기</b>(도트화 탭과 같은 값)로 결과가 나옵니다. 도트화 탭 이미지 대신 <b>다른 이미지 넣기…</b>(또는 이 탭에 끌어다 놓기)로 원하는 그림을 보낼 수도 있습니다.',
      '<b>PixelLab · 다시 그리기</b>: 도트 전용 AI라 결과가 바로 도트 그림입니다(배경만 지움). \'원본에 충실하게\'와 \'원본 유지\'(0~600, 높을수록 원본에 가깝게)로 조절합니다. 약 $0.01/장.',
      '<b>PixelLab · 다듬기</b>: 지금 도트화 결과를 크기 그대로 보내 잔점·계단 가장자리·색을 정리받습니다(투명 유지). 강도 0~1, 0.1부터 올려 보세요. 요금은 결과에 표시됩니다.',
      '<b>Gemini</b>(나노 바나나 2.1, 약 $0.034/장) · <b>OpenAI</b>(GPT Image 2.5): 도트 느낌의 큰 그림을 받아 지금 도트화 설정으로 한 번 더 도트화합니다.',
      '<b>OpenAI 모델·품질</b>: <b>Flare</b>는 빠른 작은 모델, <b>Sunburst</b>는 정밀한 기본 모델입니다. 품질은 낮음·보통·높음. 요금은 쓴 토큰만큼(그림 출력 100만 토큰당 $30)이고 품질이 높을수록 토큰을 많이 써서 비쌉니다. 이번 요금은 결과에 표시됩니다.',
      '키 발급: PixelLab <code>pixellab.ai</code> 계정 · Gemini <code>aistudio.google.com/apikey</code> · OpenAI <code>platform.openai.com/api-keys</code>. 요금은 그 키의 계정에 청구됩니다(무료 사용량 없음).',
      '실행할 때마다 <b>캐릭터 그림이 그 서비스 서버로 전송</b>됩니다. 보내기 전에 받는 곳과 요금을 묻습니다. 키는 이 컴퓨터의 암호화 저장소에 보관되고(화면에는 끝 4자리만), \'키 지우기\'로 지울 수 있습니다.',
    ])),
    section('문제 해결', list([
      '<b>설치할 때 \'Windows의 PC 보호\' 창이 뜸</b>: 개발자 서명이 없는 프로그램이라 그렇습니다. <b>추가 정보 → 실행</b>을 누르세요.',
      '<b>AI 파일을 받지 못함</b>: 인터넷 연결을 확인하세요. 회사·학교처럼 막힌 곳이면 위 표의 주소에서 파일을 직접 받아 <b>AI 파일 불러오기…</b>로 넣으면 됩니다.',
      '<b>JEV 연결 오류</b>: JEV 설정의 API 키와 LLM Gateway 잔액을 확인하세요. 오류 창에 서버가 보낸 이유가 함께 나옵니다.',
      '<b>AI가 느림</b>: 그래픽카드 가속을 못 쓰면 CPU로 돌아 느립니다. 색 배경 그림은 보통 1~3초, 처음 한 번은 모델 받기로 1분쯤 걸립니다.',
      '<b>캐릭터를 분리하지 못함</b>: 캐릭터 주위에 여백이 있는 원본이나 투명 PNG가 가장 잘 됩니다.',
    ])),
    section('맥·윈도우·리눅스', list([
      '맥용·윈도우용·리눅스용(.deb·.AppImage)은 같은 코드로 만들어 기능과 결과가 같습니다.',
    ])),
    el('p', { className: 'muted', textContent: `도트메이커 ${VERSION} · 모델: skytnt/anime-seg (Apache-2.0), Real-ESRGAN (BSD-3-Clause) · 실행 도구: onnxruntime-web (MIT) · 프로그램 본체: Electron (MIT)` }),
  );
}

// ───────────── 그리기
/** 처리 중 문구만 바꾼다(모델 받기 진행률처럼 자주 바뀔 때). */
function updateStatus() {
  const status = document.querySelector('.status');
  if (!status || !state.busy) return update();
  if (status.lastChild?.nodeType === Node.TEXT_NODE && status.querySelector('.spinner')) status.lastChild.textContent = state.busy;
  else update();
}

function update() {
  // 실험 탭은 결과가 비어 있으면 먼저 만든다(저장·복사 버튼 상태가 결과를 보고 정해지므로 맨 앞에서).
  if (state.stage === 'lab' && !state.lab.result && !state.operation) labRun();
  $('open').disabled = Boolean(state.busy);
  $('scale').disabled = Boolean(state.operation);
  $('file-name').textContent = activeFileName() ?? '';
  $('save').disabled = $('copy').disabled = !result() || Boolean(state.busy);
  if (desktop?.saveResultPNG) {
    const choose = state.chooseSaveLocation;
    const toggle = $('choose-save-location');
    const folder = store.get('lastSaveFolder', null);
    toggle.disabled = Boolean(state.operation);
    toggle.setAttribute('aria-pressed', String(choose));
    toggle.firstElementChild.textContent = choose ? '켬' : '끔';
    toggle.title = choose ? `저장 창 시작 위치 · ${folder || '내 문서'}` : '내 문서에 바로 저장합니다.';
    $('save').textContent = choose ? 'PNG 저장…' : 'PNG 저장';
  }
  for (const tab of document.querySelectorAll('[data-stage]')) {
    const selected = tab.dataset.stage === state.stage;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  $('scale').value = String(state.exportScale);
  const scroll = $('panel').firstChild?.scrollTop ?? 0;
  const sheetScroll = document.querySelector('.sheet')?.scrollTop ?? 0;
  const frameScrolls = [...document.querySelectorAll('.frame.pix')].map(f => [f.scrollLeft, f.scrollTop]);
  const focus = focusedControl();
  activePixelLayouts = [];
  $('panel').replaceChildren(screen(state.stage));
  $('panel').firstChild.scrollTop = scroll;
  const sheet = document.querySelector('.sheet');
  if (sheet) sheet.scrollTop = sheetScroll;
  const nextFrames = [...document.querySelectorAll('.frame.pix')];
  if (nextFrames.length === frameScrolls.length) {
    nextFrames.forEach((f, i) => { f.scrollLeft = frameScrolls[i][0]; f.scrollTop = frameScrolls[i][1]; });
  }
  restoreFocus(focus);
}

// 화면을 다시 그리면 조작하던 칸이 새로 만들어져 키보드 포커스가 사라진다. 같은 순서·같은 종류의 칸으로 되돌린다.
const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';
function focusedControl() {
  const active = document.activeElement;
  if (!active || !$('panel').contains(active)) return null;
  return { index: [...$('panel').querySelectorAll(FOCUSABLE)].indexOf(active), tag: active.tagName, type: active.type };
}
function restoreFocus(focus) {
  if (!focus || focus.index < 0) return;
  const target = $('panel').querySelectorAll(FOCUSABLE)[focus.index];
  if (target && target.tagName === focus.tag && target.type === focus.type && !target.disabled) target.focus({ preventScroll: true });
}

// ───────────── 시작
$('version').textContent = VERSION;
checkUpdate();
cloudKey.load().then(update, console.error);
desktop?.onOpenFile?.(items => {
  const files = items.map(({ name, bytes }) => new File([bytes], name));
  if (files.length) takeFiles(files);
});
$('open').onclick = () => { if (!state.busy) $('file').click(); };
$('file').onchange = event => { openFiles([...event.target.files]); event.target.value = ''; };
$('save').onclick = save;
$('choose-save-location').hidden = !desktop?.saveResultPNG;
$('choose-save-location').onclick = () => {
  state.chooseSaveLocation = !state.chooseSaveLocation;
  store.set('chooseSaveLocation', state.chooseSaveLocation);
  update();
};
$('copy').onclick = copyResult;
$('scale').onchange = event => { state.exportScale = Number(event.target.value); store.set('exportScale', state.exportScale); };
for (const tab of document.querySelectorAll('[data-stage]')) {
  tab.onclick = () => { state.stage = tab.dataset.stage; update(); };
}
$('tabs').onkeydown = event => {
  // 화면에 있는 탭만 오간다(목록에서 뺀 실험실 2 탭으로 가지 않게).
  const order = [...document.querySelectorAll('#tabs [data-stage]')].filter(tab => !tab.hidden).map(tab => tab.dataset.stage);
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  state.stage = order[(order.indexOf(state.stage) + step + order.length) % order.length];
  update();
  document.querySelector(`[data-stage="${state.stage}"]`).focus();
};
function handleUndoRedo(back) {
  const base = rawResult();
  if (retouch.active && base && (back ? retouchHasUndo(state.stage, base) : retouchHasRedo(state.stage, base))) {
    retouchStep(state.stage, base, back);
    return;
  }
  stepSettings(back);
}
document.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'o') { event.preventDefault(); $('open').click(); }
    if (key === 's') { event.preventDefault(); save(); }
    if (key === 'z' && !typing()) { event.preventDefault(); handleUndoRedo(!event.shiftKey); }
    if (key === 'y' && !event.shiftKey && !typing()) { event.preventDefault(); handleUndoRedo(false); }
    return;
  }
  if (event.key === 'Escape') {
    if (state.jev) { state.jev = null; update(); return; }
    if (retouch.active) { retouch.active = false; update(); return; }
  }
  if (typing() || state.jev) return;
  if (event.code === 'Space' && !event.repeat) {
    spaceHeld = true;
    if (!retouch.active && result() && document.querySelector('.previews')) {
      event.preventDefault();
      spaceCompareBackup = state.compare;
      if (!state.compare) {
        state.compare = true;
        update();
        if (state.stage === 'dot' && !state.aligned) loadAligned();
      }
    }
    return;
  }
  if (key === 'g' && document.querySelector('.previews')) { event.preventDefault(); setView('grid', !state.view.grid); return; }
  if ((key === '+' || key === '=') && document.querySelector('.previews')) { event.preventDefault(); stepZoom(1); return; }
  if (key === '-' && document.querySelector('.previews')) { event.preventDefault(); stepZoom(-1); return; }
  if (key === '0' && document.querySelector('.previews')) { event.preventDefault(); setView('zoom', 'fit'); return; }
  if (retouchHandleKey(key)) event.preventDefault();
});
document.addEventListener('keyup', event => {
  if (event.code !== 'Space') return;
  spaceHeld = false;
  if (!retouch.active && state.compare !== spaceCompareBackup) {
    state.compare = spaceCompareBackup;
    update();
  }
});
window.addEventListener('blur', () => {
  if (spaceHeld) {
    spaceHeld = false;
    if (!retouch.active && state.compare !== spaceCompareBackup) {
      state.compare = spaceCompareBackup;
      update();
    }
  }
});
let dragDepth = 0;
document.addEventListener('dragenter', event => { event.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  takeFiles([...(event.dataTransfer?.files ?? [])]);
});
// 붙여넣기: 클립보드의 그림(캡처 등)을 연다. 글자 입력 칸에 붙여넣을 때는 건드리지 않는다.
document.addEventListener('paste', event => {
  const files = [...(event.clipboardData?.files ?? [])];
  if (typing() || !files.some(f => f.type.startsWith('image/'))) return;
  event.preventDefault();
  takeFiles(files.map((f, k) => (f.name && f.name !== 'image.png' ? f : new File([f], `붙여넣은 그림${files.length > 1 ? k + 1 : ''}.png`, { type: f.type }))));
});
// 복사: 글자를 고르지 않았을 때 Ctrl/Cmd+C는 결과 그림을 복사한다.
document.addEventListener('copy', event => {
  if (String(getSelection()) || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) || !result()) return;
  event.preventDefault();
  copyResult();
});
async function loadTabFile(file, stage) {
  if (state.busy) return;
  state.operation = '이미지 읽는 중';
  state.error = null;
  update();
  try {
    // 실험실 2의 GIF 움짤 모드는 첫 장면만이 아니라 모든 프레임을 읽는다.
    if (stage === 'lab2' && state.lab2.mode === 'gif' && /\.gif$/i.test(file.name)) {
      lab2SetGifInput(new Uint8Array(await file.arrayBuffer()), file.name);
      return;
    }
    const picture = await loadPictureFile(file);
    if (stage === 'lab2') { lab2SetInput(picture, file.name); state.notice = null; }
    else if (stage === 'lab') setLabInput(picture, file.name);
    else setCloudInput(picture, file.name);
  } catch (error) {
    state.error = error.message;
  } finally {
    state.operation = null;
    update();
  }
}

function takeFiles(files) {
  openFiles(files);
}
update();
