const PAPER_WIDTH = 1000;
const PAPER_HEIGHT = 1414;
const MARGIN = 50;
const ARTWORK_PADDING = 10;
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTH_NAME = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const FONT = '"Calendar Paper", Arial, sans-serif';

export const DEFAULT_PAPER_LAYOUT = Object.freeze({
  accent: '#244b3b',
  background: '#ffffff',
  frame: true,
  imageWidth: .64,
  titleSize: 84,
});

export const PAPER_LAYOUT_LIMITS = Object.freeze({
  imageWidth: Object.freeze({ min: .50, max: .76 }),
  titleSize: Object.freeze({ min: 46, max: 104 }),
});

const isColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const within = (value, { min, max }, fallback) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function normalizePaperLayout(layout = {}) {
  const { title, accent, background, frame, imageWidth, titleSize } = layout ?? {};
  return {
    title: typeof title === 'string' ? title.trim() : '',
    accent: isColor(accent) ? accent : DEFAULT_PAPER_LAYOUT.accent,
    background: isColor(background) ? background : DEFAULT_PAPER_LAYOUT.background,
    frame: typeof frame === 'boolean' ? frame : DEFAULT_PAPER_LAYOUT.frame,
    imageWidth: within(imageWidth, PAPER_LAYOUT_LIMITS.imageWidth, DEFAULT_PAPER_LAYOUT.imageWidth),
    titleSize: within(titleSize, PAPER_LAYOUT_LIMITS.titleSize, DEFAULT_PAPER_LAYOUT.titleSize),
  };
}

export function buildCalendarPaper(settings = {}, imageAspect = 4 / 3) {
  if (!Number.isFinite(imageAspect) || imageAspect <= 0) throw new Error('Некорректные пропорции маркера.');
  const month = Number.isInteger(settings.month) && settings.month >= 1 && settings.month <= 12 ? settings.month : 1;
  const year = Number.isInteger(settings.year) && settings.year >= 1900 && settings.year <= 9999 ? settings.year : 2027;
  const layout = normalizePaperLayout(settings.layout);
  const date = new Date(Date.UTC(year, month - 1, 1));
  const lowerMonth = MONTH_NAME.format(date);
  const monthLabel = lowerMonth.charAt(0).toUpperCase() + lowerMonth.slice(1);
  const firstDay = (date.getUTCDay() + 6) % 7;
  const numDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const rows = Math.ceil((firstDay + numDays) / 7);
  const title = layout.title || monthLabel;
  const width = Math.min(layout.imageWidth * PAPER_WIDTH, 705 * imageAspect);
  const marker = { x: MARGIN, y: 205, width, height: width / imageAspect };
  const artwork = {
    x: marker.x - ARTWORK_PADDING,
    y: marker.y - ARTWORK_PADDING,
    width: marker.width + 2 * ARTWORK_PADDING,
    height: marker.height + 2 * ARTWORK_PADDING,
  };
  const sidebar = {
    x: marker.x + marker.width + 24,
    y: marker.y,
    width: PAPER_WIDTH - MARGIN - (marker.x + marker.width + 24),
  };
  const qrSize = Math.min(196, sidebar.width);
  const qr = { x: sidebar.x, y: sidebar.y + 48, width: qrSize, height: qrSize };
  const gridTop = Math.max(722, marker.y + marker.height + 56);
  const rowHeight = Math.min(78, (PAPER_HEIGHT - MARGIN - 40 - gridTop) / rows);
  return {
    width: PAPER_WIDTH, height: PAPER_HEIGHT, layout, monthLabel, title, year,
    firstDay, numDays, rows, marker, artwork, sidebar, qr, gridTop, rowHeight,
  };
}

let fontReady;
export function loadCalendarPaperFont() {
  if (typeof FontFace === 'undefined' || !document.fonts) return Promise.resolve();
  if (fontReady) return fontReady;
  const fontFiles = [
    ['noto-sans-cyrillic-wght-normal.woff2', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['noto-sans-latin-wght-normal.woff2', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'],
  ];
  fontReady = Promise.all(fontFiles.map(async ([name, unicodeRange]) => {
    const url = new URL('./paper-font/' + name, import.meta.url);
    const face = new FontFace('Calendar Paper', 'url("' + url.href + '")', { weight: '100 900', unicodeRange });
    document.fonts.add(await face.load());
  })).then(() => undefined, () => undefined);
  return fontReady;
}

function luminance(color) {
  const toLinear = (component) => component <= .04045 ? component / 12.92 : ((component + .055) / 1.055) ** 2.4;
  const rgb = color.slice(1).match(/../g).map((hex) => toLinear(parseInt(hex, 16) / 255));
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
}

function type(ctx, text, x, y, { color, size, weight = 400, maxWidth, align = 'left' }) {
  ctx.font = weight + ' ' + size + 'px ' + FONT;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  if (maxWidth === undefined) ctx.fillText(text, x, y);
  else ctx.fillText(text, x, y, maxWidth);
}

function line(ctx, x1, y1, x2, y2, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawMarker(ctx, image, { x, y, width, height }, rotated) {
  ctx.save();
  ctx.translate(x + width / 2, y + height / 2);
  if (rotated) {
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(image, -height / 2, -width / 2, height, width);
  } else {
    ctx.drawImage(image, -width / 2, -height / 2, width, height);
  }
  ctx.restore();
}

function inkColors(background, accent) {
  const backgroundLuminance = luminance(background);
  const accentLuminance = luminance(accent);
  const ink = backgroundLuminance > .28 ? '#1d2722' : '#ffffff';
  const contrast = (Math.max(accentLuminance, backgroundLuminance) + .05) /
    (Math.min(accentLuminance, backgroundLuminance) + .05);
  return { ink, accent: contrast >= 3 ? accent : ink, weekend: backgroundLuminance > .25 ? '#914733' : '#f7bead' };
}

function drawFramedMarker(ctx, paper, image, rotated, accent) {
  const { layout, marker } = paper;
  drawMarker(ctx, image, marker, rotated);
  if (layout.frame) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(marker.x - 6, marker.y - 6, marker.width + 12, marker.height + 12);
  }
}

export function drawCalendarIntro(canvas, { paper, image, rotated = false }) {
  const { artwork, layout } = paper;
  const scale = canvas.width / artwork.width;
  canvas.height = Math.round(artwork.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать переход изображения.');
  ctx.setTransform(scale, 0, 0, canvas.height / artwork.height,
    -artwork.x * scale, -artwork.y * canvas.height / artwork.height);
  ctx.imageSmoothingQuality = 'high';
  drawFramedMarker(ctx, paper, image, rotated, inkColors(layout.background, layout.accent).accent);
}

function drawGrid(ctx, paper, { ink, accent, weekend }) {
  const { gridTop, rowHeight, rows, firstDay, numDays, width } = paper;
  const gridWidth = width - MARGIN * 2;
  const columnWidth = gridWidth / 7;
  const headerBottom = gridTop + 40;
  line(ctx, MARGIN, headerBottom, width - MARGIN, headerBottom, accent, 2);
  for (let column = 0; column < 7; column++) {
    const x = MARGIN + (column + .5) * columnWidth;
    type(ctx, WEEKDAYS[column], x, gridTop + 25,
      { color: column > 4 ? weekend : accent, size: 24, weight: 650, align: 'center' });
  }
  ctx.save();
  for (let row = 0; row < rows; row++) {
    const y = headerBottom + (row + 1) * rowHeight;
    ctx.globalAlpha = .25;
    line(ctx, MARGIN, y, width - MARGIN, y, ink, 1.2);
    ctx.globalAlpha = 1;
    for (let column = 0; column < 7; column++) {
      const day = row * 7 + column - firstDay + 1;
      if (day > 0 && day <= numDays) {
        type(ctx, String(day), MARGIN + (column + .5) * columnWidth, y - rowHeight / 2 + 11,
          { color: column > 4 ? weekend : ink, size: 32, weight: 550, align: 'center' });
      }
    }
  }
  ctx.restore();
}

// `image` is the unmodified tracker crop as emitted by the marker compiler.
// `rotated` undoes the compiler's input rotation for both the paper and AR canvas.
export function drawCalendarPaper(canvas, { settings, image, rotated = false, drawQr, ar = false } = {}) {
  const naturalWidth = image?.naturalWidth ?? image?.width;
  const naturalHeight = image?.naturalHeight ?? image?.height;
  if (!(naturalWidth > 0 && naturalHeight > 0)) throw new Error('Не загружено печатное изображение.');
  const paper = buildCalendarPaper(settings, rotated ? naturalHeight / naturalWidth : naturalWidth / naturalHeight);
  const { layout, marker, sidebar, qr, title, year, width, height } = paper;
  const scale = canvas.width / width;
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать макет календаря.');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  const background = ar ? '#ffffff' : layout.background;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  const colors = inkColors(background, layout.accent);
  const { ink, accent } = colors;
  type(ctx, title, MARGIN, 127,
    { color: accent, size: layout.titleSize, weight: 740, maxWidth: width - 260 });
  type(ctx, String(year), width - MARGIN, 127,
    { color: ink, size: 40, weight: 500, align: 'right' });
  line(ctx, MARGIN, 159, width - MARGIN, 159, accent, 3);

  if (!ar) {
    drawFramedMarker(ctx, paper, image, rotated, accent);
    type(ctx, 'Откройте WebAR', sidebar.x, sidebar.y + 25,
      { color: accent, size: 34, weight: 700, maxWidth: sidebar.width });
    if (drawQr) drawQr(ctx, qr);
    const instructions = ['Сканируйте QR-код.', 'Наведите камеру', 'на рисунок в рамке.'];
    instructions.forEach((text, index) => {
      type(ctx, !layout.frame && index === 2 ? 'на рисунок.' : text, sidebar.x, qr.y + qr.height + 34 + index * 31,
        { color: ink, size: 23, maxWidth: sidebar.width });
    });
  }
  if (settings?.subjectLabel) {
    type(ctx, settings.subjectLabel, MARGIN, marker.y + marker.height + 29,
      { color: ink, size: 20, maxWidth: width - 2 * MARGIN });
  }
  drawGrid(ctx, paper, colors);
  return paper;
}
