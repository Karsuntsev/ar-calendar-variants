const form = document.querySelector('.controls');
const monthField = document.querySelector('#month');
const addressField = document.querySelector('#edition-url');
const printButton = document.querySelector('#print');
const status = document.querySelector('#status');
const sheet = document.querySelector('.sheet');
const qr = document.querySelector('#qr');
const edition = new URL('../', location.href);
const current = new URL(location.href);
let months = {};
let layout;
let request = 0;

async function loadJson(relative) {
  const response = await fetch(new URL(relative, edition), { cache: 'no-cache' });
  if (!response.ok) throw new Error('Не удалось загрузить печатный лист.');
  return response.json();
}

function isLayout(value) {
  const { width, height, qr: area } = value ?? {};
  const positiveInteger = (number) => Number.isInteger(number) && number > 0;
  return positiveInteger(width) && positiveInteger(height) && area &&
    Number.isInteger(area.x) && area.x >= 0 && Number.isInteger(area.y) && area.y >= 0 &&
    positiveInteger(area.width) && area.width === area.height &&
    area.x + area.width <= width && area.y + area.height <= height;
}

function qrTarget(address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Укажите HTTPS-адрес WebAR, доступный на телефоне.');
  }
  url.searchParams.set('month', monthField.value);
  url.hash = '';
  return url;
}

function updateQr() {
  if (!layout) return;
  const address = addressField.value.trim();
  qr.hidden = true;
  qr.replaceChildren();
  printButton.disabled = false;
  if (!address) {
    status.textContent = 'Для печати с QR-кодом укажите HTTPS-адрес WebAR.';
    return;
  }
  try {
    const target = qrTarget(address);
    const code = window.qrcode(0, 'M');
    code.addData(target.href);
    code.make();
    qr.innerHTML = code.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
    qr.hidden = false;
    status.textContent = '';
  } catch {
    printButton.disabled = true;
    status.textContent = 'Проверьте HTTPS-адрес WebAR, доступный на телефоне.';
  }
}

async function showMonth(month) {
  const ticket = ++request;
  const item = months[month];
  if (!item) return;
  layout = undefined;
  printButton.disabled = true;
  status.textContent = 'Загружается печатный лист…';
  sheet.hidden = true;
  const image = new Image();
  image.src = new URL(`content/${month}/paper-print.jpg`, edition);
  image.alt = `${item.title}. ${item.building || 'Архитектурный календарь'}`;
  try {
    const [data] = await Promise.all([loadJson(`content/${month}/layout.json`), image.decode()]);
    if (ticket !== request) return;
    if (!isLayout(data) || image.naturalWidth !== data.width || image.naturalHeight !== data.height) {
      throw new Error('Размер изображения не совпадает с макетом.');
    }
    layout = data;
    const { width, height, qr: area } = layout;
    qr.style.left = `${100 * area.x / width}%`;
    qr.style.top = `${100 * area.y / height}%`;
    qr.style.width = `${100 * area.width / width}%`;
    qr.style.height = `${100 * area.height / height}%`;
    sheet.replaceChildren(image, qr);
    document.title = `${item.title} · печатный лист A3`;
    sheet.hidden = false;
    current.searchParams.set('month', month);
    history.replaceState(null, '', current);
    updateQr();
  } catch (error) {
    if (ticket !== request) return;
    status.textContent = error.message || 'Не удалось подготовить печатный лист.';
  }
}

async function start() {
  const manifest = await loadJson('config/months.json');
  if (manifest.schema !== 1 || !manifest.months || typeof manifest.months !== 'object') {
    throw new Error('Список месяцев недоступен.');
  }
  const available = Object.entries(manifest.months).filter(([id, item]) =>
    /^(0[1-9]|1[0-2])$/.test(id) && Number(id) === item?.month && typeof item.title === 'string').sort();
  if (!available.length) throw new Error('Список месяцев пуст.');
  months = Object.fromEntries(available);
  monthField.replaceChildren(...available.map(([id, item]) => new Option(item.title, id)));
  monthField.disabled = false;
  const choice = current.searchParams.get('month');
  monthField.value = Object.hasOwn(months, choice) ? choice : available[0][0];
  addressField.value = current.searchParams.get('ar') ?? (edition.protocol === 'https:' ? new URL('../', edition).href : '');
  await showMonth(monthField.value);
}

monthField.addEventListener('change', () => showMonth(monthField.value));
addressField.addEventListener('input', updateQr);
form.addEventListener('submit', (event) => {
  event.preventDefault();
  updateQr();
});
printButton.addEventListener('click', () => {
  updateQr();
  if (!printButton.disabled) window.print();
});
start().catch((error) => { status.textContent = error.message || 'Не удалось открыть календарь.'; });
