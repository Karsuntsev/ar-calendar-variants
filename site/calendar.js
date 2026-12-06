(() => {
  const image = document.getElementById('image');
  const video = document.getElementById('motion-video');
  const motion = document.getElementById('motion');
  const dates = document.getElementById('dates');
  const dateToggle = document.getElementById('date-toggle');
  const { stories, features, assets } = calendarContent;
  const media = typeof offlineMedia === 'undefined' ? null : offlineMedia;
  const base = (path) => './' + path;
  const animated = media?.animation ?? base(assets.animation);
  const still = media?.poster ?? base(assets.poster);
  const usesVideo = assets.animation.endsWith('.mp4');
  document.getElementById('page-title').textContent = calendarContent.title;
  document.title = calendarContent.title + ' — Архитектурный календарь';
  document.getElementById('instructions').textContent = media || !features.ar
    ? calendarContent.instructions.replace('Нажмите на фасад, чтобы открыть AR. ', '')
    : calendarContent.instructions;
  document.querySelectorAll('[data-ar], [data-requires-server]').forEach(control => {
    control.hidden = Boolean(media) || !features.ar;
  });
  document.getElementById('date-option').hidden = !features.dates;
  motion.hidden = !features.motion;
  function applyDateVisibility() {
    dates.hidden = !features.dates || !dateToggle.checked;
  }
  dateToggle.addEventListener('change', applyDateVisibility);
  applyDateVisibility();
  const dialog = document.getElementById('story');
  const audio = document.getElementById('audio');
  const audioStatus = document.getElementById('audio-status');
  const source = document.getElementById('source');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const catalogue = new Map(stories.map(story => [story.id, story]));
  let running = features.motion && !reducedMotion.matches;
  let playbackVersion = 0;
  let trigger = null;

  function applyMotion() {
    image.src = running && !usesVideo ? animated : still;
    video.hidden = !(running && usesVideo);
    if (video.hidden) {
      if (video.hasAttribute('src')) video.pause();
    } else {
      video.muted = true;
      if (video.getAttribute('src') !== animated) video.src = animated;
      video.play().catch(() => { video.hidden = true; });
    }
    document.body.classList.toggle('paused', !running);
    motion.textContent = running ? 'Остановить анимацию' : 'Запустить анимацию';
  }

  motion.addEventListener('click', () => {
    running = !running;
    applyMotion();
  });
  reducedMotion.addEventListener('change', event => {
    running = features.motion && !event.matches;
    applyMotion();
  });
  image.addEventListener('error', () => {
    if (running) {
      running = false;
      applyMotion();
    }
  });

  for (const story of stories.filter(record => record.day)) {
    const position = story.day + 3;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hotspot date';
    button.dataset.story = story.id;
    button.style.left = `${(71 + (position % 7) * 50.85) / 670 * 100}%`;
    button.style.top = `${(726 + Math.floor(position / 7) * 36.2) / 924 * 100}%`;
    button.setAttribute('aria-label', `${story.day} января. ${story.heading}`);
    dates.append(button);
  }
  const extra = document.getElementById('extra-stories');
  for (const story of stories.filter(record => record.id.startsWith('note-'))) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'control';
    button.dataset.story = story.id;
    button.textContent = story.heading;
    extra.append(button);
  }
  extra.hidden = !extra.childElementCount;

  function showStory(story, from) {
    trigger = from;
    document.getElementById('story-date').textContent = story.day
      ? `${story.day} января${story.year ? ' ' + story.year + ' года' : ''}` : calendarContent.title;
    document.getElementById('story-title').textContent = story.heading;
    document.getElementById('story-body').textContent = story.text;
    source.hidden = !story.source;
    source.href = story.source || '#';
    source.textContent = story.sourceName || 'Источник';
    audioStatus.hidden = true;
    audio.hidden = !features.voice || !story.audio;
    dialog.showModal();
    if (audio.hidden) return;
    audio.src = media?.audio[story.id] ?? base(story.audio);
    const version = ++playbackVersion;
    audio.play().catch(() => {
      if (version !== playbackVersion || !dialog.open) return;
      audioStatus.hidden = false;
      audioStatus.textContent = 'Для запуска озвучки нажмите кнопку воспроизведения.';
    });
  }

  document.querySelectorAll('[data-story]').forEach(button => {
    button.addEventListener('click', () => showStory(catalogue.get(button.dataset.story), button));
  });
  document.getElementById('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    ++playbackVersion;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    trigger?.focus();
    trigger = null;
  });
  audio.addEventListener('play', () => { audioStatus.hidden = true; });
  audio.addEventListener('error', () => {
    if (!dialog.open || !audio.getAttribute('src')) return;
    audioStatus.hidden = false;
    audioStatus.textContent = 'Запись не загрузилась. Текст истории доступен выше.';
  });
  applyMotion();
})();
