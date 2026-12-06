function enableSubtitleDemo() {
  const demo = document.querySelector('.demo');
  const play = demo.querySelector('.play');
  const mode = demo.querySelector('.mode');
  const seek = demo.querySelector('.seek');
  const time = demo.querySelector('#demo-time');
  const english = demo.querySelector('.subtitle-en');
  const chinese = demo.querySelector('.subtitle-zh');
  const duration = Number(seek.max);
  const cues = [
    [0, 'The first light', '第一缕晨光'],
    [1.3, 'The first light reaches', '第一缕晨光落在'],
    [2.4, 'The first light reaches the ridge.', '第一缕晨光落在山脊上。'],
    [5, 'Down in the valley,', '山谷里，'],
    [6.3, 'Down in the valley, the forest', '山谷里的森林'],
    [7.6, 'Down in the valley, the forest is still in shadow.', '山谷里的森林还笼罩在阴影中。'],
    [10, 'As the air warms,', '随着空气变暖，'],
    [11.5, 'As the air warms, the mist begins', '随着空气变暖，薄雾开始'],
    [12.9, 'As the air warms, the mist begins to lift.', '随着空气变暖，薄雾开始消散。'],
  ];
  let elapsed = 0;
  let startedAt = 0;
  let timer = null;

  function setPlayLabel(label, icon) {
    play.querySelector('span').textContent = label;
    play.querySelector('use').setAttribute('href', icon);
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    setPlayLabel(elapsed >= duration ? '重播字幕' : '播放字幕', '#i-play');
  }

  function render(seconds) {
    elapsed = Math.min(seconds, duration);
    let cue = cues[0];
    for (const next of cues) {
      if (next[0] > elapsed) break;
      cue = next;
    }
    if (english.textContent !== cue[1]) {
      english.textContent = cue[1];
      chinese.textContent = cue[2];
    }
    const label = '0:' + String(Math.floor(elapsed)).padStart(2, '0');
    time.textContent = label;
    seek.value = String(elapsed);
    seek.setAttribute('aria-valuetext', label + '，共 15 秒');
    seek.style.setProperty('--played', (100 * elapsed / duration) + '%');
    if (elapsed >= duration) pause();
  }

  play.addEventListener('click', () => {
    if (timer !== null) {
      render((performance.now() - startedAt) / 1000);
      pause();
      return;
    }
    render(elapsed >= duration ? 0 : elapsed);
    startedAt = performance.now() - elapsed * 1000;
    timer = setInterval(() => render((performance.now() - startedAt) / 1000), 100);
    setPlayLabel('暂停字幕', '#i-pause');
  });

  seek.addEventListener('input', () => {
    render(Number(seek.value));
    startedAt = performance.now() - elapsed * 1000;
    if (timer === null) pause();
  });

  mode.addEventListener('click', () => {
    english.hidden = !english.hidden;
    mode.setAttribute('aria-pressed', String(english.hidden));
    mode.title = english.hidden ? '恢复双语字幕' : '仅显示译文';
    mode.querySelector('span').textContent = english.hidden ? '仅译文' : '双语';
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && timer !== null) pause();
  });

  seek.setAttribute('aria-valuetext', '0:00，共 15 秒');
  demo.querySelector('.demo-static').hidden = true;
  demo.querySelector('.transport').hidden = false;
}

function enableScreenshotTabs() {
  const list = document.querySelector('.gallery-tabs');
  const tabs = Array.from(list.querySelectorAll('a'));
  const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
  list.setAttribute('role', 'tablist');

  function select(index) {
    tabs.forEach((tab, i) => {
      const active = i === index;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[i].hidden = !active;
    });
  }

  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels[i].id);
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', event => {
      event.preventDefault();
      select(i);
    });
    tab.addEventListener('keydown', event => {
      let next;
      switch (event.key) {
        case 'ArrowRight': next = (i + 1) % tabs.length; break;
        case 'ArrowLeft': next = (i + tabs.length - 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      select(next);
      tabs[next].focus();
    });
  });

  function selectLinkedPanel() {
    const linked = tabs.findIndex(tab => tab.hash === location.hash);
    if (linked >= 0) select(linked);
  }
  select(0);
  selectLinkedPanel();
  window.addEventListener('hashchange', selectLinkedPanel);
}

enableSubtitleDemo();
enableScreenshotTabs();
