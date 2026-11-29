// Electron 개발판과 윈도우·맥 설치판에서 크기 프리셋·직접 손보기·실험실 새 알고리즘을 확인한다.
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
  const findToggle = text => [...document.querySelectorAll('label.toggle')].find(l => l.textContent.includes(text))?.querySelector('input');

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

  // 4. 실험 탭 새 알고리즘 (오프라인 동작 확인: 배경 지우기 끔)
  document.querySelector('[data-stage="lab"]').click();
  await waitFor(() => Boolean(findToggle('배경 지우기')));
  const cutout = findToggle('배경 지우기');
  if (cutout.checked) cutout.click();
  await waitFor(() => ready() && Boolean(resultCanvas()));

  const labMethods = [...document.querySelectorAll('[aria-label="줄이는 방식"] button')];
  labMethods.find(b => b.textContent === 'PixelOE').click();
  await waitFor(() => ready() && Boolean(resultCanvas()) && status().includes('PixelOE'));
  const labPixelOE = resultCanvas().width > 0 && resultCanvas().height > 0 && status().includes('PixelOE');

  findToggle('계단 정리').click();
  await waitFor(() => ready() && Boolean(resultCanvas()));
  findToggle('유채색 윤곽선').click();
  await waitFor(() => ready() && Boolean(resultCanvas()));
  const labPolish = resultCanvas().width > 0 && resultCanvas().height > 0 && !document.querySelector('.status.error');

  [...document.querySelectorAll('[aria-label="줄이는 방식"] button')].find(b => b.textContent === '격자 정렬').click();
  await waitFor(() => ready() && Boolean(resultCanvas()) && status().includes('격자 자동 정렬'));
  const labSnap = resultCanvas().width > 0 && resultCanvas().height > 0 && status().includes('격자 자동 정렬');

  document.querySelector('[data-stage="dot"]').click();
  await waitFor(() => Boolean(document.querySelector('.size-link')));

  return { chip64, rectToggle, retouchOn, retouchOff, labPixelOE, labPolish, labSnap };
})()`;

const featuresExpected = {
  chip64: true,
  rectToggle: true,
  retouchOn: true,
  retouchOff: true,
  labPixelOE: true,
  labPolish: true,
  labSnap: true,
};

module.exports = { featuresExpression, featuresExpected };
