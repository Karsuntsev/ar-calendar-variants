// Кнопка «Скриншот»: отдача кадра AR-сцены пользователю.
// Сам захват выполняет scene-setup.ts (нужен движок) и передаёт сюда функцию
// captureFrame() -> Promise<base64 JPEG>. Модуль превращает base64 в файл,
// показывает предпросмотр с кнопками «Сохранить» (скачивание в Загрузки) и
// «Поделиться» (Web Share API, если доступен), а также вспышку кадра и тосты.
//
// Внешний вид — по атласу: кнопки и тосты бумажные, иконки из icons.ts
// (save / share / close / check / warning), акцент #BD1A22. Токены — ui-theme.ts.
// DOM и стили создаёт самостоятельно (как scan-hint.ts / model-menu.ts).

import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'
import { pauseAr, resumeAr, HOLD_SHARE } from './ar-lifecycle.js'

const STYLES = `
.screenshot-flash {
    position: fixed;
    inset: 0;
    z-index: 150;
    background: #fff;
    opacity: 0;
    pointer-events: none;
}
.screenshot-flash.screenshot-flash--on {
    animation: screenshot-flash 0.45s ease-out;
}
@keyframes screenshot-flash {
    0% { opacity: 0; }
    15% { opacity: 0.85; }
    100% { opacity: 0; }
}
/* Тост — бумажный чип с иконкой (check / warning) */
.screenshot-toast {
    position: fixed;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%) scale(0.95);
    z-index: 170;
    display: flex;
    align-items: center;
    gap: 9px;
    max-width: 80vw;
    padding: 12px 18px;
    border-radius: 14px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 13.5px;
    font-weight: 500;
    text-align: left;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.25s ease, transform 0.25s ease;
}
.screenshot-toast svg {
    width: 20px;
    height: 20px;
    flex: 0 0 auto;
    display: block;
}
.screenshot-toast--visible {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
}
/* Ошибка — акцентная плашка, как warning в атласе */
.screenshot-toast--error {
    background: var(--ui-accent);
    color: #fff;
}
.screenshot-view {
    position: fixed;
    inset: 0;
    z-index: 160;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 18px;
    padding: 24px;
    box-sizing: border-box;
    background: rgba(0, 0, 0, 0.72);
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 0.25s ease, visibility 0s linear 0.25s;
    -webkit-tap-highlight-color: transparent;
}
.screenshot-view.screenshot-view--visible {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition: opacity 0.25s ease;
}
.screenshot-view__img {
    max-width: min(86vw, 420px);
    max-height: 58vh;
    border-radius: 14px;
    background: #111;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}
.screenshot-view__actions {
    display: flex;
    gap: 10px;
}
/* Кнопки — по атласу: иконка + подпись, бумага, акцент */
.screenshot-view__btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
    min-height: 48px;
    padding: 0 20px;
    border: 0;
    border-radius: 13px;
    background: var(--ui-paper);
    color: var(--ui-ink);
    font: inherit;
    font-family: var(--ui-font);
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.4px;
    text-transform: uppercase;
    cursor: pointer;
    transition: background 0.2s, color 0.2s, transform 0.1s;
}
.screenshot-view__btn[hidden] {
    display: none;
}
.screenshot-view__btn svg {
    width: 20px;
    height: 20px;
    display: block;
}
.screenshot-view__btn:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
    transform: scale(0.97);
}
/* Главное действие — заливка акцентом */
.screenshot-view__btn--primary {
    background: var(--ui-accent);
    color: #fff;
}
.screenshot-view__btn--primary:active {
    background: var(--ui-accent-strong);
    color: #fff;
}
.screenshot-view__close {
    position: absolute;
    top: calc(12px + env(safe-area-inset-top, 0px));
    right: 14px;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--ui-paper);
    box-shadow: var(--ui-shadow-soft);
    color: var(--ui-ink);
    cursor: pointer;
    transition: background 0.2s, color 0.2s, transform 0.1s;
}
.screenshot-view__close svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
.screenshot-view__close:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
    transform: scale(0.94);
}
`

// Пауза перед скрытием тоста, мс
const TOAST_DURATION = 2200

// base64 (без data:-префикса) -> Blob
const base64ToBlob = (base64: string, type = 'image/jpeg') => {
    const chars = atob(base64)
    const bytes = new Uint8Array(chars.length)
    for (let i = 0; i < chars.length; i += 1) bytes[i] = chars.charCodeAt(i)
    return new Blob([bytes], { type })
}

// Имя здания -> безопасная часть имени файла
const sanitizeName = (value: unknown) => String(value || '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)

const timestamp = (date: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

const makeFileName = (name: unknown) => {
    const base = sanitizeName(name)
    return `ar-buildings${base ? `-${base}` : ''}-${timestamp(new Date())}.jpg`
}

// Создаёт механизм скриншота. captureFrame() бросает ошибку, если кадр
// получить не удалось.
export const createScreenshot = ({
    captureFrame,
}: {
    captureFrame: () => Promise<string>
}) => {
    injectStyles('screenshot', STYLES)

    // --- Вспышка и тост ---
    const flash = document.createElement('div')
    flash.className = 'screenshot-flash'
    document.body.appendChild(flash)

    const toast = document.createElement('div')
    toast.className = 'screenshot-toast'
    toast.setAttribute('role', 'status')
    document.body.appendChild(toast)

    let toastTimer: ReturnType<typeof setTimeout> | null = null
    const showToast = (text: string, isError = false) => {
        toast.innerHTML = icon(isError ? 'warning' : 'check', { size: 20 }) +
            `<span>${text}</span>`
        toast.classList.toggle('screenshot-toast--error', isError)
        toast.classList.add('screenshot-toast--visible')
        clearTimeout(toastTimer ?? undefined)
        toastTimer = setTimeout(() => {
            toast.classList.remove('screenshot-toast--visible')
        }, TOAST_DURATION)
    }

    // Перезапуск анимации: снять класс, форсировать пересчёт, включить заново
    const playFlash = () => {
        flash.classList.remove('screenshot-flash--on')
        void flash.offsetWidth
        flash.classList.add('screenshot-flash--on')
    }

    // --- Предпросмотр: сохранить или поделиться ---
    const view = document.createElement('div')
    view.className = 'screenshot-view'
    view.setAttribute('role', 'dialog')
    view.setAttribute('aria-label', 'Скриншот')

    const closeBtn = document.createElement('button')
    closeBtn.className = 'screenshot-view__close'
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', 'Закрыть')
    closeBtn.innerHTML = icon('close')
    view.appendChild(closeBtn)

    const img = document.createElement('img')
    img.className = 'screenshot-view__img'
    img.alt = 'Скриншот'
    view.appendChild(img)

    const actions = document.createElement('div')
    actions.className = 'screenshot-view__actions'

    const saveBtn = document.createElement('button')
    saveBtn.className = 'screenshot-view__btn screenshot-view__btn--primary'
    saveBtn.type = 'button'
    saveBtn.innerHTML = icon('save', { size: 20 }) + '<span>Сохранить</span>'
    actions.appendChild(saveBtn)

    const shareBtn = document.createElement('button')
    shareBtn.className = 'screenshot-view__btn'
    shareBtn.type = 'button'
    shareBtn.innerHTML = icon('share', { size: 20 }) + '<span>Поделиться</span>'
    shareBtn.hidden = true
    actions.appendChild(shareBtn)

    view.appendChild(actions)
    document.body.appendChild(view)

    // current — blob/file открытого предпросмотра, previewUrl — его blob-URL
    let current: { blob: Blob; file: File } | null = null
    let previewUrl: string | null = null

    const closeView = () => {
        view.classList.remove('screenshot-view--visible')
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl)
            previewUrl = null
        }
        img.removeAttribute('src')
        current = null
        busy = false
    }

    // Скачивание blob-ссылки: на Android файл уходит в «Загрузки»
    const download = (blob: Blob, fileName: string) => {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = fileName
        link.style.display = 'none'
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    let busy = false

    saveBtn.addEventListener('click', () => {
        if (!current) return
        download(current.blob, current.file.name)
        showToast('Файл сохранён в «Загрузки»')
        closeView()
    })

    shareBtn.addEventListener('click', async () => {
        if (!current) return
        // Системный лист «Поделиться» уводит страницу в фон, браузер гасит
        // камеру. Пауза на время листа — чтобы движок не остался без потока
        // (см. ar-lifecycle.ts). Если приложение свернут прямо из листа,
        // паузу дополнительно удержит visibilitychange, а возобновление
        // подождёт возвращения страницы.
        pauseAr(HOLD_SHARE)
        try {
            await navigator.share({ files: [current.file] })
            closeView()
        } catch (err) {
            // Отмена пользователем — оставляем предпросмотр открытым
            if (err && (err as { name?: string }).name === 'AbortError') return
            console.warn('[AR] Web Share не сработал:', err)
            showToast('Не удалось поделиться', true)
        } finally {
            resumeAr(HOLD_SHARE)
        }
    })

    closeBtn.addEventListener('click', closeView)
    view.addEventListener('click', (event) => {
        if (event.target === view) closeView()
    })

    const take = async ({ name }: { name?: string | null } = {}) => {
        if (busy) return
        busy = true
        try {
            // Захват кадра AR (камера + модель). Разрешение — как на экране
            const base64 = await captureFrame()
            if (!base64) throw new Error('пустой кадр')

            const blob = base64ToBlob(base64)
            const file = new File([blob], makeFileName(name), { type: 'image/jpeg' })

            // Кнопка «Поделиться» — только если браузер умеет делиться файлами
            let canShare = false
            try {
                canShare = typeof navigator.canShare === 'function' &&
                    typeof navigator.share === 'function' &&
                    navigator.canShare({ files: [file] })
            } catch {
                canShare = false
            }

            current = { blob, file }
            shareBtn.hidden = !canShare
            previewUrl = URL.createObjectURL(blob)
            img.src = previewUrl
            playFlash()
            view.classList.add('screenshot-view--visible')
        } catch (err) {
            console.error('[AR] Не удалось сделать скриншот:', err)
            showToast('Не удалось сделать скриншот', true)
            busy = false
        }
    }

    return {
        element: flash,
        take,
        destroy() {
            clearTimeout(toastTimer ?? undefined)
            if (previewUrl) URL.revokeObjectURL(previewUrl)
            flash.remove()
            toast.remove()
            view.remove()
        },
    }
}
