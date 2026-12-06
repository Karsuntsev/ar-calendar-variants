// Подсказка при старте — «Наведите камеру на генплан».
// Показывается после запуска AR и скрывается при первом обнаружении маркера
// (см. reality.imagefound в marker-session.ts). Состав: рамка-видоискатель с угловыми
// скобками, анимированная линия сканирования, иконка fit_image в центре и
// бумажная плашка с текстом. Линия и акцент — красные (атлас #BD1A22).
//
// DOM и стили создаёт самостоятельно (как model-loader.ts / model-menu.ts),
// чтобы не зависеть от index.html.

import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'

// Wait two seconds so brief occlusions do not distract from the model.
export const HOLD_HINT_DELAY_MS = 2000

const STYLES = `
.world-hold-hint {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    max-width: calc(100vw - 32px);
    box-sizing: border-box;
    z-index: 90;
    pointer-events: none;
    user-select: none;
}
.world-hold-hint[hidden] { display: none; }
.scan-hint {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 90;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
}
.scan-hint__content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 26px;
    opacity: 0;
    transform: translateY(14px);
    transition: opacity 0.45s ease, transform 0.45s ease;
}
.scan-hint.scan-hint--visible .scan-hint__content {
    opacity: 1;
    transform: translateY(0);
}
.scan-hint__frame {
    position: relative;
    width: min(74vw, 290px);
    height: min(58vw, 220px);
    display: flex;
    align-items: center;
    justify-content: center;
    animation: scan-hint-breathe 2.8s ease-in-out infinite;
}
.scan-hint__corner {
    position: absolute;
    width: 36px;
    height: 36px;
    border: 2.5px solid rgba(255, 255, 255, 0.92);
    filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.35));
}
.scan-hint__corner--tl {
    top: 0;
    left: 0;
    border-right: none;
    border-bottom: none;
    border-top-left-radius: 12px;
}
.scan-hint__corner--tr {
    top: 0;
    right: 0;
    border-left: none;
    border-bottom: none;
    border-top-right-radius: 12px;
}
.scan-hint__corner--bl {
    bottom: 0;
    left: 0;
    border-right: none;
    border-top: none;
    border-bottom-left-radius: 12px;
}
.scan-hint__corner--br {
    bottom: 0;
    right: 0;
    border-left: none;
    border-top: none;
    border-bottom-right-radius: 12px;
}
.scan-hint__scanline {
    position: absolute;
    left: 12%;
    right: 12%;
    height: 2px;
    border-radius: 2px;
    background: linear-gradient(90deg, transparent, #bd1a22 30%, #ff8b90 50%, #bd1a22 70%, transparent);
    box-shadow: 0 0 14px rgba(189, 26, 34, 0.85);
    animation: scan-hint-sweep 2.8s ease-in-out infinite;
}
/* Иконка fit_image в центре рамки — подсказка «кадрируй в эти границы» */
.scan-hint__fit {
    position: absolute;
    color: rgba(255, 255, 255, 0.85);
    filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.35));
}
.scan-hint__label {
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 14px;
    font-weight: 500;
    letter-spacing: 0.3px;
    text-align: center;
    background: var(--ui-paper);
    padding: 10px 18px;
    border-radius: 14px;
    box-shadow: var(--ui-shadow-soft);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
}
@keyframes scan-hint-sweep {
    0%, 100% { top: 14%; }
    50% { top: 84%; }
}
@keyframes scan-hint-breathe {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.045); }
}
`

export const createScanHint = () => {
    injectStyles('scan-hint', STYLES)

    const hint = document.createElement('div')
    hint.className = 'scan-hint'
    hint.setAttribute('role', 'status')
    hint.setAttribute('aria-label', 'Наведите камеру на генплан')

    const content = document.createElement('div')
    content.className = 'scan-hint__content'

    // Рамка-видоискатель: 4 угловые скобки + линия сканирования
    const frame = document.createElement('div')
    frame.className = 'scan-hint__frame'

    ;['tl', 'tr', 'bl', 'br'].forEach((pos) => {
        const corner = document.createElement('span')
        corner.className = `scan-hint__corner scan-hint__corner--${pos}`
        frame.appendChild(corner)
    })

    const scanline = document.createElement('div')
    scanline.className = 'scan-hint__scanline'
    frame.appendChild(scanline)

    // Иконка fit_image в центре — «впиши генплан в эти границы»
    const fit = document.createElement('span')
    fit.className = 'scan-hint__fit'
    fit.innerHTML = icon('fit_image', { size: 40 })
    frame.appendChild(fit)

    const label = document.createElement('div')
    label.className = 'scan-hint__label'
    label.textContent = 'Наведите камеру на генплан'

    content.appendChild(frame)
    content.appendChild(label)
    hint.appendChild(content)
    document.body.appendChild(hint)
    const holdHint = document.createElement('div')
    holdHint.className = 'world-hold-hint scan-hint__label'
    holdHint.setAttribute('role', 'status')
    holdHint.hidden = true
    document.body.appendChild(holdHint)
    let holdingSince: number | null = null
    let holdingKey: string | null = null
    let visible = false

    return {
        element: hint,
        show() {
            visible = true
            // rAF даёт браузеру отрисовать элемент до добавления класса,
            // иначе fade-in-переход не сработает
            requestAnimationFrame(() => { if (visible) hint.classList.add('scan-hint--visible') })
        },
        hide() {
            visible = false
            hint.classList.remove('scan-hint--visible')
        },
        updateHold({ holding, limited, enabled, markerKey, now }: {
            holding: boolean
            limited: boolean
            enabled: boolean
            markerKey: string | null
            now: number
        }) {
            if (!holding || holdingSince === null || holdingKey !== markerKey) holdingSince = holding ? now : null
            holdingKey = markerKey
            const text = limited ? 'Наведите камеру на лист'
                : holding && holdingSince !== null && now - holdingSince > HOLD_HINT_DELAY_MS
                    ? 'Лист вне кадра — модель удерживается' : ''
            holdHint.hidden = !enabled || !text
            if (holdHint.hidden) return
            if (holdHint.textContent !== text) holdHint.textContent = text
            // Sit above the actual facade panel/dock, not over their buttons.
            let top = window.innerHeight
            document.querySelectorAll<HTMLElement>('.app-ui__dock-wrap, .model-menu--visible')
                .forEach(element => { top = Math.min(top, element.getBoundingClientRect().top) })
            holdHint.style.bottom = `${Math.max(0, window.innerHeight - top) + 8}px`
        },
        destroy() {
            visible = false
            hint.remove()
            holdHint.remove()
        },
    }
}
