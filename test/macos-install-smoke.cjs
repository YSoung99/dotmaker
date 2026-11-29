// macOS 러너에서 ZIP 번들을 풀고 설치된 Electron 앱(DotMaker.app)의 결과와 새 기능을 확인한다.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { mkdtempSync, existsSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { version } = require('../package.json');
const { expression, expected } = require('./outline-scenario.cjs');
const { dotResizeExpression, dotResizeExpected } = require('./dot-resize-scenario.cjs');
const { featuresExpression, featuresExpected } = require('./features-scenario.cjs');

async function findPage(debugPortFile, app) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (app.exitCode !== null) throw new Error(`설치한 앱이 먼저 종료되었습니다 (${app.exitCode}).`);
    try {
      const [port] = readFileSync(debugPortFile, 'utf8').split(/\r?\n/);
      const reply = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      const pages = await reply.json();
      const page = pages.find(target => target.type === 'page' && target.url.startsWith('file:'));
      if (page) return page;
    } catch { /* 앱이 뜨고 검사 포트가 열릴 때까지 기다린다. */ }
    await delay(250);
  }
  throw new Error('설치한 앱의 화면을 찾지 못했습니다.');
}

async function evaluate(socket, script) {
  const response = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Electron 화면 확인 시간 초과')), 20000);
    socket.addEventListener('message', function onMessage(event) {
      const message = JSON.parse(event.data);
      if (message.id !== 1) return;
      socket.removeEventListener('message', onMessage);
      clearTimeout(timeout);
      if (message.error || message.result.exceptionDetails) reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
      else resolve(message.result.result.value);
    });
  });
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: script, returnByValue: true, awaitPromise: true } }));
  return response;
}

async function main() {
  assert.equal(process.platform, 'darwin');
  const root = mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'dotmaker-mac-installed-'));
  const destination = path.join(root, 'app');
  const profile = path.join(root, 'profile');
  const archive = path.resolve('release', `DotMaker-${version}-mac-arm64.zip`);
  execFileSync('ditto', ['-x', '-k', archive, destination], { stdio: 'inherit', timeout: 120000 });
  const executable = path.join(destination, 'DotMaker.app', 'Contents', 'MacOS', 'DotMaker');
  assert.ok(existsSync(executable), `맥 앱 실행 파일을 찾지 못했습니다: ${executable}`);

  const app = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--disable-gpu'], { stdio: 'ignore' });
  const started = new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  let socket;
  try {
    await started;
    const page = await findPage(path.join(profile, 'DevToolsActivePort'), app);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Electron 검사 포트 연결 시간 초과')), 5000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Electron 검사 포트 접속 실패')); }, { once: true });
    });

    const checks = await evaluate(socket, `(async () => {
      const pixels = await ${expression};
      const toggle = document.getElementById('choose-save-location');
      return {
        version: document.getElementById('version').textContent,
        pixels,
        saveLocationHidden: Boolean(toggle?.hidden),
      };
    })()`);
    assert.deepEqual(checks, { version, pixels: expected, saveLocationHidden: true });

    const dotResize = await evaluate(socket, dotResizeExpression);
    assert.deepEqual(dotResize, dotResizeExpected);
    console.log('맥 설치판 도트 축소 방식 검증 통과', dotResize);

    const features = await evaluate(socket, featuresExpression);
    assert.deepEqual(features, featuresExpected);
    console.log('맥 설치판 새 기능·실험실 검증 통과', features);
    console.log('맥 APP 설치 및 실행 검증 통과', checks);
  } finally {
    socket?.close();
    if (app.exitCode === null) {
      app.kill();
      await Promise.race([new Promise(resolve => app.once('exit', resolve)), delay(2000)]);
      if (app.exitCode === null) app.kill('SIGKILL');
    }
    try { rmSync(root, { recursive: true, force: true }); } catch { /* 정리 실패는 무시 */ }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
