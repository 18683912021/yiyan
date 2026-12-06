function enableSubtitleDemo() {
  const video = document.getElementById('field-video');
  if (!video || !video.textTracks) return;

  const demo = video.closest('figure');
  const start = demo.querySelector('.demo-start');
  const preview = demo.querySelector('.poster-caption');
  const error = demo.querySelector('.demo-error');
  const modes = demo.querySelector('.caption-modes');
  const options = Array.from(modes.querySelectorAll('button'), button => ({
    button,
    track: document.getElementById(button.getAttribute('aria-controls')).track,
  }));

  function reflectTracks() {
    for (const { button, track } of options) {
      button.setAttribute('aria-pressed', String(track.mode === 'showing'));
    }
    preview.hidden = start.hidden || !options.some(option => option.track.mode === 'showing');
    preview.querySelector('[lang="en"]').hidden = options[0].track.mode !== 'showing';
  }

  for (const option of options) {
    option.button.addEventListener('click', () => {
      for (const { track } of options) {
        track.mode = track === option.track ? 'showing' : 'disabled';
      }
      reflectTracks();
    });
  }

  function dismissPreview() {
    video.controls = true;
    start.hidden = true;
    preview.hidden = true;
  }

  function showError() {
    dismissPreview();
    error.hidden = false;
  }

  start.addEventListener('click', async () => {
    try {
      video.controls = true;
      await video.play();
      video.focus({ preventScroll: true });
    } catch (cause) {
      if (cause.name !== 'AbortError') showError();
    }
  });
  video.addEventListener('play', dismissPreview);
  video.addEventListener('seeked', () => { if (video.currentTime > 0) dismissPreview(); });
  video.addEventListener('error', showError);
  video.querySelector('source').addEventListener('error', showError);
  video.textTracks.addEventListener('change', reflectTracks);

  video.controls = false;
  start.hidden = false;
  modes.hidden = false;
  options[0].track.mode = 'showing';
  options[1].track.mode = 'disabled';
  reflectTracks();
  if (video.error) showError();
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
