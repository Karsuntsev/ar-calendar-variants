// UI-каркас приложения: компактная подпись проекта сверху и нижний док.
// Нижняя панель содержит четыре действия: солнце, сброс, информация, настройки.
// Нажатия кнопок уходят наружу
// через onAction(id) — логика панелей живёт в ar-scene.ts.
// Название текущего здания приходит извне через setBuilding() (см. ar-scene.ts).
//
// Внешний вид — по атласу: бумажная панель, чёрные иконки, акцент #BD1A22
// (активное и нажатие), недоступное — серое. Иконки берутся из icons.ts,
// токены — из ui-theme.ts. Шапка остаётся белым текстом поверх камеры: у неё
// нет подложки, а белый с тенью читается на любом кадре (см. план).
//
// DOM и стили создаёт самостоятельно (как scan-hint.ts / model-menu.ts),
// чтобы не зависеть от index.html.

import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'
import { DAY_NIGHT_ENABLED, SITE_MODE_ENABLED } from './feature-flags.js'

const STYLES = `
.app-ui {
    position: fixed;
    inset: 0;
    z-index: 95;
    opacity: 0;
    visibility: hidden;
    transition: opacity 0.45s ease, visibility 0s linear 0.45s;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    font-family: var(--ui-font);
}
.app-ui.app-ui--visible {
    opacity: 1;
    visibility: visible;
    transition: opacity 0.45s ease;
}
/* Стандартная синяя подсветка тапа (Android/Chrome) — не нужна:
   у кнопок свои состояния нажатия */
.app-ui,
.app-ui * {
    -webkit-tap-highlight-color: transparent;
}
/* --- Шапка: белый текст поверх камеры --- */
.app-ui__header {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: calc(8px + env(safe-area-inset-top, 0px)) calc(12px + env(safe-area-inset-right, 0px)) 0 calc(12px + env(safe-area-inset-left, 0px));
    box-sizing: border-box;
    pointer-events: none;
}
.app-ui__meta {
    display: flex;
    flex-direction: column;
    gap: 0;
    min-width: 0;
    max-width: 100%;
    text-shadow: 0 1px 8px rgba(0, 0, 0, 0.5);
}
.app-ui__title {
    margin: 0;
    color: #fff;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.2px;
    line-height: 1.2;
}
.app-ui__subtitle {
    color: var(--ui-ink);
    background: rgba(255, 255, 255, 0.88);
    width: max-content;
    max-width: 100%;
    padding: 0 4px;
    box-sizing: border-box;
    border-radius: 3px;
    text-shadow: none;
    font-size: 12px;
    line-height: 16px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.app-ui__version {
    display: none;
}
/* Пока здание не распознано, подпись и версия не показываются */
.app-ui__subtitle[hidden],
.app-ui__version[hidden] {
    display: none;
}
/* Постоянные кнопки справа от инструментов; свайп дока их не затрагивает. */
.app-ui__actions {
    flex: 0 0 auto;
    display: flex;
    gap: 2px;
    padding-left: 4px;
    border-left: 1px solid var(--ui-hairline);
    pointer-events: auto;
}
.app-ui__icon-btn {
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 9px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--ui-ink);
    cursor: pointer;
    transition: background 0.2s, color 0.2s, transform 0.1s;
}
.app-ui__icon-btn:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
    transform: scale(0.94);
}
/* активное состояние — как в доке: акцент без подложки */
.app-ui__icon-btn--active {
    color: var(--ui-accent);
}
.app-ui__icon-btn svg {
    width: 20px;
    height: 20px;
    display: block;
}
.app-ui__dock-wrap {
    position: absolute;
    left: 50%;
    bottom: calc(8px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    width: min(420px, calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    display: flex;
    flex-direction: column;
    gap: 4px;
    pointer-events: auto;
}
.app-ui__dots {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    height: 8px;
    pointer-events: none;
}
.app-ui__dots[hidden] {
    display: none;
}
.app-ui__dot {
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.45);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    transition: width 0.25s ease, background 0.25s ease;
}
.app-ui__dot--active {
    width: 14px;
    background: rgba(255, 255, 255, 0.95);
}
/* Одна невысокая панель для инструментов, информации и настроек. */
.app-ui__toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 14px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow);
    color: var(--ui-ink);
}
.app-ui__dock {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: clip;
    border-radius: 9px;
    touch-action: none;
}
.app-ui__dock-track {
    display: flex;
    width: calc(var(--pages, 1) * 100%);
    transition: transform 0.28s ease;
    will-change: transform;
}
.app-ui__dock-page {
    flex: 0 0 calc(100% / var(--pages, 1));
    display: flex;
    align-items: stretch;
    justify-content: center;
    padding: 0;
    box-sizing: border-box;
}
.app-ui__dock-btn {
    flex: 0 0 calc(100% / var(--cols, 1));
    min-width: 0;
    min-height: 44px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ui-ink);
    font: inherit;
    font-family: var(--ui-font);
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.2px;
    line-height: 1.15;
    text-align: center;
    cursor: pointer;
    transition: background 0.2s, color 0.2s;
}
/* нажатие — акцент на сером чипе */
.app-ui__dock-btn:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
/* активный пункт — акцент */
.app-ui__dock-btn--active {
    color: var(--ui-accent);
}
.app-ui__dock-btn svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
.app-ui__dock-label {display:none}
.app-ui button:focus-visible {outline:2px solid var(--ui-accent);outline-offset:-2px}
.app-ui__dock-btn--disabled,
.app-ui__dock-btn:disabled {
    color: var(--ui-muted);
    pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
    .app-ui__dock-track {
        transition: none;
    }
}
`

// Название приложения в шапке — постоянно; название и версия здания
// подставляются через setBuilding().
const DEFAULT_TITLE = 'AR Buildings'

// Страницы нижнего дока по концепции интерфейса: id уходит в onAction(id);
// порядок = порядок кнопок слева направо. «Примерка» показывается только при
// включённом флаге (feature-flags.ts); при выключенном её нет ни на dev,
// ни в сборке.
const ALL_PAGES = [
    [
        { id: 'site', label: 'Примерка', icon: 'site' },
        { id: 'sun', label: 'Солнце', icon: 'sun' },
        { id: 'reset', label: 'Сброс', icon: 'reset' },
        { id: 'info', label: 'Информация', icon: 'info' },
        { id: 'settings', label: 'Настройки', icon: 'settings' },
    ],
]

const DEFAULT_PAGES = ALL_PAGES.map((page) =>
    page.filter((item) => (item.id !== 'site' || SITE_MODE_ENABLED) &&
        (item.id !== 'sun' || DAY_NIGHT_ENABLED)))

// Порог переключения страницы — доля ширины дока на момент отпускания.
const SWIPE_THRESHOLD = 0.25
// Порог распознавания горизонтального свайпа, px: меньше — считаем тапом.
const SWIPE_LOCK_PX = 8
// Сопротивление при перетаскивании за пределами страниц.
const EDGE_RESISTANCE = 0.35

// Создаёт UI-каркас. Все параметры опциональны: title — название приложения,
// subtitle/version — начальные название и версия здания (обычно пустые — их
// позже задаёт setBuilding() по данным распознанного маркера), pages — массив
// страниц дока, каждая страница — массив кнопок { id, label, icon }.
// onAction(id) вызывается при нажатии кнопки дока или шапки.
export const createAppUi = ({
    title = DEFAULT_TITLE,
    subtitle = '',
    version = '',
    pages = DEFAULT_PAGES,
    onAction = null,
}: {
    title?: string
    subtitle?: string
    version?: string
    pages?: ReadonlyArray<ReadonlyArray<{ id: string; label: string; icon: string }>>
    onAction?: ((id: string) => void) | null
} = {}) => {
    injectStyles('app-ui', STYLES)

    const pageList = pages.filter((page) => page.length > 0)
    const pagesCount = Math.max(pageList.length, 1)
    const maxCols = Math.max(1, ...pageList.map((page) => page.length))

    const asText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
    const initialSubtitle = asText(subtitle)
    const initialVersion = asText(version)

    const root = document.createElement('div')
    root.className = 'app-ui'

    // --- Шапка: короткая подпись проекта ---
    const header = document.createElement('header')
    header.className = 'app-ui__header'

    const meta = document.createElement('div')
    meta.className = 'app-ui__meta'

    const titleEl = document.createElement('h1')
    titleEl.className = 'app-ui__title'
    titleEl.textContent = title
    meta.appendChild(titleEl)

    const subtitleEl = document.createElement('div')
    subtitleEl.className = 'app-ui__subtitle'
    subtitleEl.textContent = initialSubtitle
    subtitleEl.hidden = !initialSubtitle
    meta.appendChild(subtitleEl)

    const versionEl = document.createElement('div')
    versionEl.className = 'app-ui__version'
    versionEl.textContent = initialVersion
    versionEl.hidden = !initialVersion
    meta.appendChild(versionEl)

    header.appendChild(meta)

    const panelButtons = new Map<string, HTMLButtonElement>()

    root.appendChild(header)

    // --- Нижний док: постраничный, переключается свайпом ---
    const dockWrap = document.createElement('div')
    dockWrap.className = 'app-ui__dock-wrap'

    const dots = document.createElement('div')
    dots.className = 'app-ui__dots'
    dots.setAttribute('aria-hidden', 'true')
    dots.hidden = pagesCount < 2
    dockWrap.appendChild(dots)

    const toolbar = document.createElement('div')
    toolbar.className = 'app-ui__toolbar'

    const dock = document.createElement('nav')
    dock.className = 'app-ui__dock'
    dock.setAttribute('aria-label', 'Инструменты')
    dock.style.setProperty('--cols', String(maxCols))

    const track = document.createElement('div')
    track.className = 'app-ui__dock-track'
    track.style.setProperty('--pages', String(pagesCount))
    dock.appendChild(track)

    const buttons = new Map<string, HTMLButtonElement>()
    const dotsEls: HTMLSpanElement[] = []
    const pageElements: HTMLDivElement[] = []

    pageList.forEach((page) => {
        const pageEl = document.createElement('div')
        pageEl.className = 'app-ui__dock-page'
        page.forEach((item) => {
            const btn = document.createElement('button')
            btn.className = 'app-ui__dock-btn'
            btn.type = 'button'
            btn.dataset.action = item.id
            btn.setAttribute('aria-label', item.label)
            btn.title = item.label
            if (item.id === 'info' || item.id === 'settings') {
                btn.setAttribute('aria-controls', item.id === 'info' ? 'ar-info-menu' : 'project-sheet')
                btn.setAttribute('aria-expanded', 'false')
                panelButtons.set(item.id, btn)
            }
            btn.innerHTML = icon(item.icon) +
                `<span class="app-ui__dock-label">${item.label}</span>`
            btn.addEventListener('click', () => {
                if (onAction) onAction(item.id)
            })
            pageEl.appendChild(btn)
            buttons.set(item.id, btn)
        })
        track.appendChild(pageEl)
        pageElements.push(pageEl)

        const dot = document.createElement('span')
        dot.className = 'app-ui__dot'
        dots.appendChild(dot)
        dotsEls.push(dot)
    })

    toolbar.appendChild(dock)
    dockWrap.appendChild(toolbar)
    root.appendChild(dockWrap)
    document.body.appendChild(root)

    // --- Переключение страниц ---
    let pageIndex = 0
    let drag: {
        id: number
        startX: number
        startY: number
        dx: number
        // dy в объект никогда не записывался (баг-наследие JS: undefined -> NaN,
        // вертикальный жест не распознавался); порт поведения не меняет
        dy?: number
        locked: boolean
        width: number
    } | null = null
    let swiped = false

    const setPage = (index: number, animate = true) => {
        pageIndex = Math.max(0, Math.min(pagesCount - 1, index))
        // A focused button on the previous page must not scroll the clipped
        // swipe area or stay reachable to keyboard/screen-reader navigation.
        pageElements.forEach((page,i)=>{
            page.inert=i!==pageIndex
            page.setAttribute('aria-hidden',String(i!==pageIndex))
        })
        dock.scrollLeft=0
        const width = dock.clientWidth
        track.style.transition = animate ? '' : 'none'
        track.style.transform = `translateX(${-pageIndex * width}px)`
        if (!animate) {
            // Форсируем пересчёт стилей, чтобы следующий свайп снова анимировался
            void track.offsetWidth
            track.style.transition = ''
        }
        dotsEls.forEach((dot, i) => {
            dot.classList.toggle('app-ui__dot--active', i === pageIndex)
        })
        dock.setAttribute('aria-label', pagesCount > 1 ? `Инструменты, страница ${pageIndex + 1} из ${pagesCount}` : 'Инструменты')
    }

    const endDrag = (event?: PointerEvent) => {
        if (!drag || (event && event.pointerId !== drag.id)) return
        const { dx, width, locked } = drag
        drag = null
        if (!locked) return
        const threshold = width * SWIPE_THRESHOLD
        let next = pageIndex
        if (dx <= -threshold) next += 1
        else if (dx >= threshold) next -= 1
        setPage(next)
        // click после pointerup прилетает раньше таймера — флаг успеет сработать
        setTimeout(() => { swiped = false }, 0)
    }

    dock.addEventListener('pointerdown', (event) => {
        if (pagesCount < 2) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        drag = {
            id: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            dx: 0,
            locked: false,
            width: dock.clientWidth,
        }
        swiped = false
    })

    dock.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.id) return
        drag.dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!drag.locked) {
            if (Math.abs(drag.dx) < SWIPE_LOCK_PX) return
            // Вертикальный жест — не свайп дока
            if (Math.abs(drag.dy!) > Math.abs(drag.dx)) {
                drag = null
                return
            }
            drag.locked = true
            swiped = true
            if (dock.setPointerCapture) dock.setPointerCapture(event.pointerId)
            track.style.transition = 'none'
        }
        event.preventDefault()
        const min = -(pagesCount - 1) * drag.width
        let x = -pageIndex * drag.width + drag.dx
        if (x > 0) x *= EDGE_RESISTANCE
        else if (x < min) x = min + (x - min) * EDGE_RESISTANCE
        track.style.transform = `translateX(${x}px)`
    })

    dock.addEventListener('pointerup', endDrag)
    dock.addEventListener('pointercancel', endDrag)

    // Клик после свайпа не должен срабатывать как нажатие кнопки
    dock.addEventListener('click', (event) => {
        if (!swiped) return
        event.stopPropagation()
        event.preventDefault()
    }, true)

    dock.addEventListener('contextmenu', (event) => event.preventDefault())

    // Пересчёт позиции трека при изменении ширины дока
    const updatePanelSpace = () => {
        const bottom = window.innerHeight - dockWrap.getBoundingClientRect().top + 8
        document.documentElement.style.setProperty('--ar-panel-space-bottom', `${Math.max(0, bottom)}px`)
    }
    const dockObserver = new ResizeObserver(updatePanelSpace)
    dockObserver.observe(dockWrap)
    const onResize = () => { setPage(pageIndex, false); updatePanelSpace() }
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)

    setPage(0, false)
    requestAnimationFrame(updatePanelSpace)

    return {
        element: root,
        setHeaderActive(id:string|null) {
            panelButtons.forEach((button,key)=>{
                button.setAttribute('aria-expanded',String(key===id))
                button.classList.toggle('app-ui__dock-btn--active',key===id)
            })
        },

        // Название и версия текущего здания (из config/buildings.json).
        // Пустое название скрывает подпись, пустая версия — версию.
        setBuilding({ name, version }: { name?: string; version?: string } = {}) {
            const nameText = asText(name)
            const versionText = asText(version)
            subtitleEl.textContent = nameText
            subtitleEl.hidden = !nameText
            versionEl.textContent = versionText
            versionEl.hidden = !versionText
        },

        // Подсветка активного пункта дока (для будущей логики панелей)
        setActive(id: string | null) {
            buttons.forEach((btn, key) => {
                btn.classList.toggle('app-ui__dock-btn--active', key === id)
            })
        },

        // Подсветка активной кнопки панели («инфо»/«настройки») — акцентом
        setActionActive(id: string | null) {
            panelButtons.forEach((btn, key) => {
                btn.classList.toggle('app-ui__dock-btn--active', key === id)
            })
        },

        // Текущая страница дока (для отладки и будущей логики)
        setPage(index: number, animate = true) {
            setPage(index, animate)
        },
        getPage() {
            return pageIndex
        },

        show() {
            // rAF даёт браузеру отрисовать элемент до добавления класса,
            // иначе fade-in-переход не сработает
            requestAnimationFrame(() => root.classList.add('app-ui--visible'))
        },
        hide() {
            root.classList.remove('app-ui--visible')
        },
        destroy() {
            dockObserver.disconnect()
            window.removeEventListener('resize', onResize)
            window.removeEventListener('orientationchange', onResize)
            root.remove()
            buttons.clear()
        },
    }
}
