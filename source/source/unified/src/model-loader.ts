// Индикатор загрузки модели — спиннер, полоса прогресса и текст в центре
// экрана. Показывается во время загрузки GLB-модели, скрывается когда модель
// готова. Прогресс задаёт вызывающий через setProgress(fraction): если размер
// файла неизвестен (нет Content-Length), полоса бежит сама (indeterminate).
//
// Внешний вид — по атласу: акцент #BD1A22, текст — бумажный чип с чернилами.
// Независимый DOM-элемент со своими стилями.

import { injectStyles } from './ui-styles.js'

const STYLES = `
.model-loader {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    z-index: 110;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.25s ease;
}
.model-loader.model-loader--visible {
    opacity: 1;
}
.model-loader__spinner {
    width: 56px;
    height: 56px;
    border: 4px solid rgba(255, 255, 255, 0.35);
    border-top-color: var(--ui-accent);
    border-radius: 50%;
    animation: model-loader-spin 0.8s linear infinite;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
}
.model-loader__bar {
    width: 168px;
    height: 4px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.45);
    box-shadow: 0 1px 6px rgba(0, 0, 0, 0.3);
    overflow: hidden;
}
.model-loader__bar-fill {
    width: 0%;
    height: 100%;
    border-radius: 2px;
    background: var(--ui-accent);
    transition: width 0.15s linear;
}
/* Размер файла неизвестен — полоса бежит сама */
.model-loader__bar--indeterminate .model-loader__bar-fill {
    width: 40%;
    animation: model-loader-slide 1.1s ease-in-out infinite;
}
@keyframes model-loader-slide {
    0% { transform: translateX(-110%); }
    100% { transform: translateX(260%); }
}
.model-loader__text {
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.3px;
    background: var(--ui-paper);
    padding: 7px 14px;
    border-radius: 12px;
    box-shadow: var(--ui-shadow-soft);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
}
@keyframes model-loader-spin {
    to { transform: rotate(360deg); }
}
`

export const createModelLoader = () => {
    injectStyles('model-loader', STYLES)

    const loader = document.createElement('div')
    loader.className = 'model-loader'
    loader.setAttribute('aria-live', 'polite')
    loader.setAttribute('aria-label', 'Загрузка модели')

    const spinner = document.createElement('div')
    spinner.className = 'model-loader__spinner'
    loader.appendChild(spinner)

    const bar = document.createElement('div')
    bar.className = 'model-loader__bar'
    const barFill = document.createElement('div')
    barFill.className = 'model-loader__bar-fill'
    bar.appendChild(barFill)
    loader.appendChild(bar)

    const text = document.createElement('div')
    text.className = 'model-loader__text'
    loader.appendChild(text)

    document.body.appendChild(loader)

    // fraction 0..1 — известная доля загрузки; null — неизвестна (бегущая полоса)
    const setProgress = (fraction: number | null) => {
        const value = typeof fraction === 'number' && Number.isFinite(fraction) && fraction >= 0
            ? Math.min(1, fraction)
            : null
        bar.classList.toggle('model-loader__bar--indeterminate', value === null)
        if (value !== null) barFill.style.width = `${Math.round(value * 100)}%`
        text.textContent = value === null
            ? 'Загрузка модели…'
            : `Загрузка модели… ${Math.round(value * 100)}%`
    }

    setProgress(null)

    return {
        element: loader,
        // Показ всегда с чистого прогресса: проценты прошлой загрузки не мешают
        show() {
            setProgress(null)
            loader.classList.add('model-loader--visible')
        },
        hide() {
            loader.classList.remove('model-loader--visible')
        },
        setProgress,
        destroy() {
            loader.remove()
        },
    }
}
