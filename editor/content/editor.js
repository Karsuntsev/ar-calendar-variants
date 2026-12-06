(() => {
  const form = document.getElementById('form');
  const status = document.getElementById('status');
  const select = document.getElementById('cards');
  const details = document.getElementById('card-details');
  const save = document.getElementById('save');
  const fields = ['motion', 'ar', 'voice', 'dates'];
  const storyFields = ['heading', 'year', 'text', 'sourceName', 'source'];
  const field = name => form.elements.namedItem(name);
  let state;

  function populate(next) {
    state = next;
    field('title').value = state.data.title;
    field('instructions').value = state.data.instructions;
    for (const key of fields) field(key).checked = state.data.features[key];
    select.replaceChildren(new Option('Оставить карточки как есть', ''), new Option('＋ Добавить карточку', 'new'),
      ...state.data.stories.map(row => new Option(row.day ? `${row.day} января · ${row.heading}` : row.heading, row.id)));
    details.hidden = true;
    for (const key of ['poster', 'animation', 'audio']) field(key).value = '';
    document.getElementById('sheet-fields').disabled = false;
    document.getElementById('story-fields').disabled = false;
    save.disabled = false;
  }

  select.addEventListener('change', () => {
    const story = state.data.stories.find(row => row.id === select.value);
    details.hidden = !select.value;
    for (const key of storyFields) field(key).value = story?.[key] ?? '';
    field('audio').value = '';
  });

  async function responseData(response) {
    const value = await response.json().catch(() => null);
    if (!response.ok || !value) throw new Error(value?.error || 'Редактор не смог прочитать ответ.');
    return value;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const body = new FormData();
    const story = select.value ? { id: select.value, ...Object.fromEntries(storyFields.map(key => [key, field(key).value])) } : null;
    body.set('settings', JSON.stringify({
      revision: state.revision, title: field('title').value, instructions: field('instructions').value,
      features: Object.fromEntries(fields.map(key => [key, field(key).checked])), story,
    }));
    for (const key of ['poster', 'animation', ...(story ? ['audio'] : [])]) {
      if (field(key).files[0]) body.set(key, field(key).files[0]);
    }
    save.disabled = true;
    status.textContent = 'Сохраняются настройки и автономный показ…';
    try {
      populate(await responseData(await fetch('../content-data', { method: 'POST', body })));
      status.textContent = 'Сохранено. Можно открыть календарь или скачать обновлённый показ.';
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  });

  fetch('../content-data').then(responseData).then(value => {
    populate(value);
    status.textContent = 'Настройки загружены.';
  }).catch(error => { status.textContent = error.message; });
})();
