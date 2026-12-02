// Electron 개발판과 윈도우·맥 설치판에서 크기 프리셋·직접 손보기를 확인한다.
const featuresExpression = `(async () => {
  const status = () => document.querySelector('.status')?.textContent ?? '';
  const resultCanvas = () => document.querySelector('canvas[aria-label="결과"]');
  const ready = () => !document.getElementById('save').disabled && !document.querySelector('.spinner');
  const waitFor = async predicate => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (document.querySelector('.status.error')) throw new Error(status());
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('기능 확인 시간 초과: ' + status());
  };

  // 1. 결과 크기 프리셋 칩 (64)
  const chip = [...document.querySelectorAll('.size-chips button')].find(b => b.textContent === '64');
  chip.click();
  await waitFor(() => ready() && status().includes('64×64') && resultCanvas()?.width === 64 && resultCanvas()?.height === 64);
  const chip64 = resultCanvas().width === 64 && resultCanvas().height === 64;

  // 2. 정사각형 / 가로×세로 토글
  document.querySelector('.size-link').click();
  await waitFor(() => Boolean(document.querySelector('[aria-label="결과 세로 크기(px)"]')));
  const rectToggle = Boolean(document.querySelector('[aria-label="결과 세로 크기(px)"]'));
  document.querySelector('.size-link').click();
  await waitFor(() => !document.querySelector('[aria-label="결과 세로 크기(px)"]'));

  // 3. 직접 손보기 켜고 끄기
  document.querySelector('.retouch-toggle').click();
  await waitFor(() => Boolean(document.querySelector('.retouch-bar') && document.querySelector('canvas.retouch-canvas')));
  const retouchOn = Boolean(document.querySelector('.retouch-bar') && document.querySelector('canvas.retouch-canvas'));
  document.querySelector('.retouch-toggle').click();
  await waitFor(() => !document.querySelector('.retouch-bar'));
  const retouchOff = !document.querySelector('.retouch-bar');

  return { chip64, rectToggle, retouchOn, retouchOff };
})()`;

const featuresExpected = {
  chip64: true,
  rectToggle: true,
  retouchOn: true,
  retouchOff: true,
};

module.exports = { featuresExpression, featuresExpected };
