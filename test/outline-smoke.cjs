// 맥·윈도우 CI의 Electron에서 도트화 화면과 작업자 결과를 함께 확인한다.
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');
const { expression, expected } = require('./outline-scenario.cjs');
const { dotResizeExpression, dotResizeExpected } = require('./dot-resize-scenario.cjs');
const { featuresExpression, featuresExpected } = require('./features-scenario.cjs');

app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'dotmaker-outline-smoke-')));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_details, reply) => reply({ cancel: true }));
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await window.loadFile(path.join(__dirname, '..', 'dist', '도트메이커.html'));
  const checks = await window.webContents.executeJavaScript(expression);
  assert.deepEqual(checks, expected);
  console.log('검정 테두리 겹침 Electron 검증 통과', checks);
  const dotResize = await window.webContents.executeJavaScript(dotResizeExpression);
  assert.deepEqual(dotResize, dotResizeExpected);
  console.log('도트 축소 방식 Electron 검증 통과', dotResize);
  const features = await window.webContents.executeJavaScript(featuresExpression);
  assert.deepEqual(features, featuresExpected);
  console.log('새 기능·실험실 Electron 검증 통과', features);
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
