// Панель «Солнце» по атласу интерфейса: время суток и освещение модели.
// Прототип: слайдер 00:00–24:00 двигает солнце, «Дата» и декоративные
// переключатели — как в концепте. Сама логика света — в sun.ts; панель только
// сообщает выбранное время через onChange.
//
// Внешний вид — бумажная панель, акцент #BD1A22, иконки из icons.ts
// (close / clock / calendar / morning / day / evening), токены — ui-theme.ts.
//
// Открывается/закрывается кнопкой «Солнце» в нижнем доке (см. menu-coordinator.ts).
// DOM и стили создаёт самостоятельно (как scan-hint.ts / model-menu.ts).

import { DAY_MINUTES, DEFAULT_SUN_MINUTES } from './sun.js'
import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'

const STYLES = `
.sun-menu {
    position: fixed;
    left: 50%;
    /* выше нижнего дока app-ui и точек-индикаторов, как меню «Фасады» */
    bottom: calc(120px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%) translateY(120%);
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: min(360px, 92vw);
    max-height: calc(100vh - 220px);
    overflow-y: auto;
    padding: 16px;
    box-sizing: border-box;
    border-radius: 20px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 13px;
    box-shadow: var(--ui-shadow);
    z-index: 100;
    opacity: 0;
    pointer-events: none;
    transition: transform 0.3s ease, opacity 0.3s ease;
    user-select: none;
    -webkit-user-select: none;
    /* Панель листается только по вертикали: горизонтальный жест и зум
       страницы внутри неё не нужны (см. page-gestures.ts) */
    touch-action: pan-y;
}
.sun-menu.sun-menu--visible {
    transform: translateX(-50%) translateY(0);
    opacity: 1;
    pointer-events: auto;
}
/* Стандартная синяя подсветка тапа (Android/Chrome) — не нужна */
.sun-menu,
.sun-menu * {
    -webkit-tap-highlight-color: transparent;
}
.sun-menu__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.sun-menu__title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
}
.sun-menu__close {
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--ui-ink);
    cursor: pointer;
    transition: background 0.2s, color 0.2s;
}
.sun-menu__close:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
.sun-menu__close svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
.sun-menu__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}
.sun-menu__label {
    font-size: 13px;
    font-weight: 500;
}
.sun-menu__pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    padding: 4px 10px;
    border-radius: 9px;
    background: rgba(20, 20, 20, 0.06);
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.sun-menu__pill svg {
    width: 15px;
    height: 15px;
    display: block;
    opacity: 0.75;
}
.sun-menu__slider-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: -6px;
}
.sun-menu__slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    margin: 0;
    border-radius: 2px;
    background: rgba(20, 20, 20, 0.18);
    outline: none;
    /* Ползунок перетаскивается пальцем; пусть жест не уходит в прокрутку
       панели и не считается зумом страницы */
    touch-action: none;
}
.sun-menu__slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 18px;
    height: 18px;
    border: 0;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
    cursor: pointer;
}
.sun-menu__slider::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border: 0;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
    cursor: pointer;
}
.sun-menu__scale {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--ui-ink-soft);
}
.sun-menu__check {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 12.5px;
    color: var(--ui-ink);
}
.sun-menu__check svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
    flex: 0 0 auto;
}
/* Декоративные пункты прототипа — приглушены (как «числа» в концепте) */
.sun-menu__check--disabled {
    opacity: 0.55;
}
.sun-menu__presets {
    display: flex;
    gap: 8px;
}
.sun-menu__preset {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-height: 56px;
    padding: 8px 4px;
    border: 0;
    border-radius: 12px;
    background: rgba(20, 20, 20, 0.06);
    color: var(--ui-ink);
    font: inherit;
    font-family: var(--ui-font);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.2s, color 0.2s;
}
.sun-menu__preset svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
.sun-menu__preset:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
.sun-menu__preset--active {
    background: var(--ui-accent);
    color: #fff;
}
`
// Диапазоны подсветки пресетов по времени суток
const PRESET_RANGES = {
    morning: [300, 660],
    day: [660, 960],
    evening: [960, 1260],
}

type PresetId = keyof typeof PRESET_RANGES

// Пресеты по концепту: подпись -> время в минутах и иконка из атласа
const PRESETS: Array<{ id: PresetId; label: string; icon: string; minutes: number }> = [
    { id: 'morning', label: 'Утро', icon: 'morning', minutes: 540 },
    { id: 'day', label: 'День', icon: 'day', minutes: 780 },
    { id: 'evening', label: 'Вечер', icon: 'evening', minutes: 1080 },
]

// Минуты -> "HH:MM" (1440 показываем как 24:00)
const formatTime = (minutes: number) => {
    const total = Math.round(minutes)
    const h = Math.floor(total / 60)
    const m = total % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// Текущая дата в формате концепта: «20 сентября 2026»
const formatDate = (date: Date) =>
    date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
        .replace(' г.', '')

// Создаёт панель. onChange({ minutes }) вызывается при смене времени,
// onClose() — при закрытии крестиком.
export const createSunMenu = ({
    time = DEFAULT_SUN_MINUTES,
    date = null,
    onChange = null,
    onClose = null,
}: {
    time?: number
    date?: Date | null
    onChange?: ((values: { minutes: number }) => void) | null
    onClose?: (() => void) | null
} = {}) => {
    injectStyles('sun-menu', STYLES)

    let minutes = Math.max(0, Math.min(DAY_MINUTES, time))

    const root = document.createElement('div')
    root.className = 'sun-menu'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', 'Солнце')

    // --- Заголовок ---
    const header = document.createElement('div')
    header.className = 'sun-menu__header'

    const title = document.createElement('p')
    title.className = 'sun-menu__title'
    title.textContent = 'Солнце'
    header.appendChild(title)

    const closeBtn = document.createElement('button')
    closeBtn.className = 'sun-menu__close'
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', 'Закрыть')
    closeBtn.innerHTML = icon('close')
    header.appendChild(closeBtn)

    root.appendChild(header)

    // --- Время: подпись + значение, слайдер, шкала ---
    const timeRow = document.createElement('div')
    timeRow.className = 'sun-menu__row'

    const timeLabel = document.createElement('span')
    timeLabel.className = 'sun-menu__label'
    timeLabel.textContent = 'Время'
    timeRow.appendChild(timeLabel)

    const timePill = document.createElement('span')
    timePill.className = 'sun-menu__pill'
    timePill.innerHTML = icon('clock', { size: 15 }) + '<span></span>'
    timeRow.appendChild(timePill)

    root.appendChild(timeRow)

    const sliderBlock = document.createElement('div')
    sliderBlock.className = 'sun-menu__slider-block'

    const slider = document.createElement('input')
    slider.className = 'sun-menu__slider'
    slider.type = 'range'
    slider.min = '0'
    slider.max = String(DAY_MINUTES)
    slider.step = '5'
    slider.setAttribute('aria-label', 'Время суток')
    sliderBlock.appendChild(slider)

    const scale = document.createElement('div')
    scale.className = 'sun-menu__scale'
    ;['00:00', '24:00'].forEach((text) => {
        const span = document.createElement('span')
        span.textContent = text
        scale.appendChild(span)
    })
    sliderBlock.appendChild(scale)

    root.appendChild(sliderBlock)

    // --- Дата (декоративная) ---
    const dateRow = document.createElement('div')
    dateRow.className = 'sun-menu__row'
    dateRow.setAttribute('aria-disabled', 'true')

    const dateLabel = document.createElement('span')
    dateLabel.className = 'sun-menu__label'
    dateLabel.textContent = 'Дата'
    dateRow.appendChild(dateLabel)

    const datePill = document.createElement('span')
    datePill.className = 'sun-menu__pill'
    datePill.innerHTML = icon('calendar', { size: 15 }) +
        `<span>${formatDate(date || new Date())}</span>`
    dateRow.appendChild(datePill)

    root.appendChild(dateRow)

    // --- Переключатели (декоративные, как в концепте) ---
    // Иконки атласа checkbox_off/checkbox_on; не кликаются и приглушены.
    const makeCheck = (label: string, checked: boolean) => {
        const wrap = document.createElement('div')
        wrap.className = 'sun-menu__check sun-menu__check--disabled'
        wrap.setAttribute('aria-disabled', 'true')
        wrap.innerHTML = icon(checked ? 'checkbox_on' : 'checkbox_off') +
            `<span>${label}</span>`
        return wrap
    }

    root.appendChild(makeCheck('Реальное направление солнца', true))
    root.appendChild(makeCheck('Автоматическое движение', false))

    // --- Пресеты времени ---
    const presets = document.createElement('div')
    presets.className = 'sun-menu__presets'

    const presetButtons = new Map<PresetId, HTMLButtonElement>()
    PRESETS.forEach(({ id, label, icon: iconId, minutes: presetMinutes }) => {
        const btn = document.createElement('button')
        btn.className = 'sun-menu__preset'
        btn.type = 'button'
        btn.innerHTML = icon(iconId) + `<span>${label}</span>`
        btn.addEventListener('click', () => setTime(presetMinutes))
        presets.appendChild(btn)
        presetButtons.set(id, btn)
    })

    root.appendChild(presets)
    document.body.appendChild(root)

    // Активный пресет — по текущему времени суток
    const updatePresets = () => {
        presetButtons.forEach((btn, id) => {
            const [from, to] = PRESET_RANGES[id]
            const active = minutes >= from && minutes < to
            btn.classList.toggle('sun-menu__preset--active', active)
        })
    }

    // Единая точка смены времени: слайдер, пресеты, внешний setTime.
    // silent — обновить только UI (при инициализации, без onChange).
    function setTime(value: number, { silent = false }: { silent?: boolean } = {}) {
        minutes = Math.max(0, Math.min(DAY_MINUTES, Number(value) || 0))
        slider.value = String(minutes)
        timePill.querySelector('span')!.textContent = formatTime(minutes)
        updatePresets()
        if (!silent && onChange) onChange({ minutes })
    }

    slider.addEventListener('input', () => setTime(Number(slider.value)))

    closeBtn.addEventListener('click', () => {
        hide()
        if (onClose) onClose()
    })

    function show() {
        root.classList.add('sun-menu--visible')
    }

    function hide() {
        root.classList.remove('sun-menu--visible')
    }

    setTime(minutes, { silent: true })

    return {
        element: root,
        show,
        hide,
        isVisible: () => root.classList.contains('sun-menu--visible'),
        getTime: () => minutes,
        setTime(value: number, options?: { silent?: boolean }) {
            setTime(value, options)
        },
        destroy() {
            root.remove()
            presetButtons.clear()
        },
    }
}
