// Реестр иконок интерфейса по атласу (private/design/Atlas.jpg).
// Форматы атласа: сетка 24x24, обводка (не заливка) 1.7 px, скруглённые
// концы, цвет — currentColor (внешний вид задаёт тема: обычное / активное /
// нажатие / недоступно, см. ui-theme.ts).
//
// icon(id) -> строка с inline-SVG; iconEl(id) -> готовый <svg>-элемент.
// Набор намеренно неполный: добавлены только иконки, которые использует
// интерфейс сейчас. Остальные из атласа (zoom_in/out, fullscreen,
// drawer_open/close, toggle_*, visibility, step_*) добавляются сюда по мере
// появления кнопок — форматы те же.

const STROKE = 1.7

// Иконки: id -> внутренняя разметка SVG. Все координаты — в сетке 24x24.
export const ICONS = {
    // --- Док и шапка ---
    pin:
        '<path d="M20 10.2c0 5.3-8 11.3-8 11.3s-8-6-8-11.3a8 8 0 1 1 16 0Z"/>' +
        '<circle cx="12" cy="10" r="3"/>',
    camera:
        '<rect x="2.5" y="6.5" width="19" height="13.5" rx="2.5"/>' +
        '<path d="M8.5 6.5 10 4h4l1.5 2.5"/>' +
        '<circle cx="12" cy="13.2" r="3.6"/>',
    sun:
        '<circle cx="12" cy="12" r="3.7"/>' +
        '<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2"/>' +
        '<path d="m5.2 5.2 1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/>',
    reset:
        '<path d="M20 12a8 8 0 1 1-2.3-5.6"/>' +
        '<path d="M20 3.5V8h-4.5"/>',
    layers:
        '<path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/>' +
        '<path d="m3 12 9 4.5L21 12"/>' +
        '<path d="m3 16.5 9 4.5 9-4.5"/>',
    view:
        '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/>' +
        '<path d="M4 7.5 12 12l8-4.5"/>' +
        '<path d="M12 12v9"/>',
    info:
        '<circle cx="12" cy="12" r="9"/>' +
        '<path d="M12 11v5.5"/>' +
        '<circle cx="12" cy="7.6" r="0.5" fill="currentColor" stroke="none"/>',
    settings:
        '<circle cx="12" cy="12" r="3.1"/>' +
        '<path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z"/>',

    // --- Навигация ---
    close: '<path d="M6 6 18 18M18 6 6 18"/>',
    chevron_left: '<path d="M15 5 8 12l7 7"/>',
    chevron_right: '<path d="M9 5l7 7-7 7"/>',
    chevron_up: '<path d="M5 15l7-7 7 7"/>',
    chevron_down: '<path d="M5 9l7 7 7-7"/>',

    // --- Солнце и панель ---
    morning:
        '<path d="M3 18h18"/>' +
        '<path d="M7 18a5 5 0 0 1 10 0"/>' +
        '<path d="M12 8V5M6.5 10.5 4.8 8.8M17.5 10.5l1.7-1.7"/>',
    day:
        '<circle cx="12" cy="12" r="3.7"/>' +
        '<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2"/>' +
        '<path d="m5.2 5.2 1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/>',
    evening:
        '<path d="M3 18h18"/>' +
        '<path d="M7 18a5 5 0 0 1 10 0"/>' +
        '<path d="M12 3v6.5M9 6.5 12 9.5l3-3"/>',
    calendar:
        '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/>' +
        '<path d="M3.5 9.5h17M8 3.5v3M16 3.5v3"/>',
    clock:
        '<circle cx="12" cy="12" r="8.5"/>' +
        '<path d="M12 7.5V12l3 2"/>',
    checkbox_off: '<rect x="4.5" y="4.5" width="15" height="15" rx="3"/>',
    checkbox_on:
        '<rect x="4.5" y="4.5" width="15" height="15" rx="3"/>' +
        '<path d="m8 12 2.6 2.6L16 9.2"/>',

    // --- Действия ---
    save:
        '<path d="M12 3.5v10.5"/>' +
        '<path d="m7.5 10 4.5 4.5 4.5-4.5"/>' +
        '<path d="M4.5 16.5v1.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-1.5"/>',
    share:
        '<circle cx="6" cy="12" r="2.4"/>' +
        '<circle cx="17.5" cy="6.5" r="2.4"/>' +
        '<circle cx="17.5" cy="17.5" r="2.4"/>' +
        '<path d="M8.1 10.9 15.4 7.6M8.1 13.1l7.3 3.3"/>',
    copy:
        '<rect x="3.5" y="3.5" width="12" height="12" rx="2.5"/>' +
        '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/>',
    json:
        '<path d="M9.5 3.5C7.8 3.5 7 4.7 7 6.2v1.9c0 1.5-.8 2.4-2 3 1.2.6 2 1.5 2 3v1.9c0 1.5.8 2.7 2.5 2.7"/>' +
        '<path d="M14.5 20.5c1.7 0 2.5-1.2 2.5-2.7v-1.9c0-1.5.8-2.4 2-3-1.2-.6-2-1.5-2-3V6.2c0-1.5-.8-2.7-2.5-2.7"/>',
    calibrate:
        '<path d="M4 6h3M11 6h9"/>' +
        '<circle cx="9" cy="6" r="2"/>' +
        '<path d="M4 12h9M17 12h3"/>' +
        '<circle cx="15" cy="12" r="2"/>' +
        '<path d="M4 18h3M11 18h9"/>' +
        '<circle cx="9" cy="18" r="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    warning:
        '<path d="M12 4 2.9 19.1a1 1 0 0 0 .9 1.5h16.4a1 1 0 0 0 .9-1.5L12 4Z"/>' +
        '<path d="M12 10v4"/>' +
        '<circle cx="12" cy="17.3" r="0.5" fill="currentColor" stroke="none"/>',
    gallery:
        '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/>' +
        '<circle cx="8.5" cy="9.5" r="1.6"/>' +
        '<path d="m5 17 4.5-4.5 3.5 3.5 2.5-2.5L20 17"/>',
    site:
        '<path d="M4 20h16"/>' +
        '<path d="M9 20V10.5h6V20"/>' +
        '<path d="M12 3.5v4"/>' +
        '<path d="m10 5.5 2 2 2-2"/>',

    // --- Калибровка ---
    move:
        '<path d="M12 3v18M3 12h18"/>' +
        '<path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
    rotate:
        '<path d="M4 12a8 8 0 1 0 2.3-5.6"/>' +
        '<path d="M4 3.5V8h4.5"/>',
    scale:
        '<path d="M4 20 20 4"/>' +
        '<path d="M13 4h7v7"/>' +
        '<path d="M4 13v7h7"/>',
    offset_x:
        '<path d="M4 12h16"/>' +
        '<path d="m7.5 8.5-3.5 3.5 3.5 3.5M16.5 8.5l3.5 3.5-3.5 3.5"/>',
    offset_y:
        '<path d="M12 4v16"/>' +
        '<path d="m8.5 7.5 3.5-3.5 3.5 3.5M8.5 16.5l3.5 3.5 3.5-3.5"/>',
    fit_image:
        '<path d="M8 3.5H5.5A2 2 0 0 0 3.5 5.5V8M16 3.5h2.5a2 2 0 0 1 2 2V8M20.5 16v2.5a2 2 0 0 1-2 2H16M8 20.5H5.5a2 2 0 0 1-2-2V16"/>' +
        '<rect x="9" y="9" width="6" height="6" rx="1.2"/>',
}

// Собирает SVG-строку иконки. size — сторона в px (по умолчанию 22, размер
// атласа), className — дополнительные классы, label — подпись для скринридера
// (без него svg декоративна и скрыта от ассистивных технологий).
export const icon = (
    id: string,
    { size = 22, className = '', label = '' }: {
        size?: number
        className?: string
        label?: string
    } = {}
) => {
    const inner = (ICONS as Record<string, string>)[id]
    if (!inner) return ''
    const cls = className ? ` class="${className}"` : ''
    const a11y = label
        ? ` role="img" aria-label="${label}"`
        : ' aria-hidden="true"'
    return `<svg${cls}${a11y} viewBox="0 0 24 24" width="${size}" height="${size}" ` +
        `fill="none" stroke="currentColor" stroke-width="${STROKE}" ` +
        `stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`
}

// Готовый <svg>-элемент — для случаев, когда удобнее вставить узел, а не строку.
export const iconEl = (id: string, options?: Parameters<typeof icon>[1]) => {
    const wrap = document.createElement('span')
    wrap.style.display = 'contents'
    wrap.innerHTML = icon(id, options)
    return wrap.firstElementChild
}
