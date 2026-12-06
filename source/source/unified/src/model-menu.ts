// Меню выбора модели — нижняя панель с кнопками-превью моделей.
// Показывается при обнаружении маркера; после потери маркера остаётся
// видимым, чтобы модель можно было переключать. Меню создаётся по одному
// на маркер, но одновременно показывается только одно (см. menu-coordinator.ts).
// Каждая кнопка содержит превью-картинку (или заглушку, если thumbnail === null)
// и подпись. Активная модель подсвечивается акцентом атласа.
//
// Внешний вид — бумажная панель, акцент #BD1A22; иконки и токены — из
// icons.ts / ui-theme.ts. DOM и стили создаёт самостоятельно, чтобы быть
// независимым от index.html.

import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'

const STYLES = `
.model-menu {
    position: fixed;
    left: 50%;
    /* выше нижнего дока app-ui и точек-индикаторов, чтобы не перекрывать их */
    bottom: calc(120px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%) translateY(120%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    background: var(--ui-paper);
    border-radius: 18px;
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow);
    color: var(--ui-ink);
    z-index: 100;
    max-width: 92vw;
    transition: transform 0.3s ease, opacity 0.3s ease;
    opacity: 0;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    box-sizing: border-box;
}
.model-menu.model-menu--visible {
    transform: translateX(-50%) translateY(0);
    opacity: 1;
    pointer-events: auto;
}
/* Стандартная синяя подсветка тапа (Android/Chrome) — не нужна */
.model-menu,
.model-menu * {
    -webkit-tap-highlight-color: transparent;
}
.model-menu__title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.5px;
    text-transform: uppercase;
    opacity: 0.75;
    margin: 0;
}
.model-menu__title svg {
    width: 16px;
    height: 16px;
    display: block;
}
.model-menu__list {
    display: flex;
    gap: 10px;
    overflow-x: auto;
    scrollbar-width: none;
    max-width: 86vw;
    padding: 2px;
    /* Список листается вбок; вертикальные жесты (и зум страницы) не нужны */
    touch-action: pan-x;
}
.model-menu__list::-webkit-scrollbar {
    display: none;
}
.model-btn {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 8px;
    border: 2px solid transparent;
    border-radius: 12px;
    background: rgba(20, 20, 20, 0.05);
    cursor: pointer;
    transition: background 0.2s, border-color 0.2s, transform 0.1s;
    color: var(--ui-ink);
    font-family: var(--ui-font);
}
.model-btn:active {
    transform: scale(0.94);
}
/* Активная модель — рамка и подпись акцентом атласа */
.model-btn--active {
    border-color: var(--ui-accent);
    background: rgba(189, 26, 34, 0.08);
    color: var(--ui-accent);
}
.model-btn__thumb {
    width: 56px;
    height: 56px;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(20, 20, 20, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
}
.model-btn__thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
}
/* Заглушка превью — когда thumbnail === null */
.model-btn__thumb-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 24px;
    color: rgba(20, 20, 20, 0.4);
    background: linear-gradient(135deg, #f2f2f2, #e4e4e4);
}
.model-btn__label {
    font-size: 11px;
    font-weight: 500;
    max-width: 72px;
    text-align: center;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
`

import type { ModelOption } from './types.js'

// Создаёт превью-элемент: <img> если есть thumbnail, иначе заглушку.
const createThumbnail = (model: ModelOption) => {
    if (model.thumbnail) {
        const img = document.createElement('img')
        img.src = model.thumbnail
        img.alt = model.label
        img.loading = 'lazy'
        return img
    }
    const placeholder = document.createElement('div')
    placeholder.className = 'model-btn__thumb-placeholder'
    // Первая буква названия как заглушка
    placeholder.textContent = (model.label || model.id || '?').charAt(0).toUpperCase()
    return placeholder
}

// Создаёт меню для списка моделей маркера.
// onSwitch(modelOption) вызывается при клике на кнопку модели.
export const createModelMenu = (models: ModelOption[], onSwitch: (model: ModelOption) => void) => {
    injectStyles('model-menu', STYLES)

    const menu = document.createElement('div')
    menu.className = 'model-menu'
    menu.setAttribute('aria-label', 'Выбор модели')

    const title = document.createElement('p')
    title.className = 'model-menu__title'
    title.innerHTML = icon('gallery', { size: 16 }) + '<span>Фасады</span>'
    menu.appendChild(title)

    const list = document.createElement('div')
    list.className = 'model-menu__list'

    const buttons = new Map<string, HTMLButtonElement>()

    models.forEach((model) => {
        const btn = document.createElement('button')
        btn.className = 'model-btn'
        btn.type = 'button'
        btn.dataset.modelId = model.id

        const thumbWrap = document.createElement('div')
        thumbWrap.className = 'model-btn__thumb'
        thumbWrap.appendChild(createThumbnail(model))
        btn.appendChild(thumbWrap)

        const label = document.createElement('span')
        label.className = 'model-btn__label'
        label.textContent = model.label || model.id
        btn.appendChild(label)

        btn.addEventListener('click', () => {
            onSwitch(model)
        })

        list.appendChild(btn)
        buttons.set(model.id, btn)
    })

    menu.appendChild(list)
    document.body.appendChild(menu)

    return {
        element: menu,
        // Подсветка активной модели
        setActive(modelId: string | null) {
            buttons.forEach((btn, id) => {
                btn.classList.toggle('model-btn--active', id === modelId)
            })
        },
        show() {
            menu.classList.add('model-menu--visible')
        },
        hide() {
            menu.classList.remove('model-menu--visible')
        },
        destroy() {
            menu.remove()
            buttons.clear()
        },
    }
}
