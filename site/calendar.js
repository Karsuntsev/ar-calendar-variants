(() => {
  const image = document.getElementById('image');
  const motion = document.getElementById('motion');
  const dates = document.getElementById('dates');
  const dateToggle = document.getElementById('date-toggle');
  function applyDateVisibility() {
    dates.hidden = !dateToggle.checked;
  }
  dateToggle.addEventListener('change', applyDateVisibility);
  applyDateVisibility();
  const dialog = document.getElementById('story');
  const audio = document.getElementById('audio');
  const audioStatus = document.getElementById('audio-status');
  const source = document.getElementById('source');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const catalogue = new Map(stories.map(story => [story.id, story]));
  const media = typeof offlineMedia === 'undefined' ? null : offlineMedia;
  const animated = media?.animated ?? './calendar-motion.webp';
  const still = media?.still ?? './calendar-static.webp';
  let running = !reducedMotion.matches;
  let playbackVersion = 0;
  let trigger = null;

  function applyMotion() {
    image.src = running ? animated : still;
    document.body.classList.toggle('paused', !running);
    motion.textContent = running ? 'Остановить анимацию' : 'Запустить анимацию';
  }

  motion.addEventListener('click', () => {
    running = !running;
    applyMotion();
  });
  reducedMotion.addEventListener('change', event => {
    running = !event.matches;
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

  function showStory(story, from) {
    trigger = from;
    document.getElementById('story-date').textContent = story.day
      ? `${story.day} января ${story.year} года` : 'Большой театр · Январь';
    document.getElementById('story-title').textContent = story.heading;
    document.getElementById('story-body').textContent = story.text;
    source.href = story.source;
    source.textContent = story.sourceName;
    audioStatus.hidden = true;
    audio.src = media?.voice[story.id] ?? `./audio/${story.id}.mp3?voice=2`;
    dialog.showModal();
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
