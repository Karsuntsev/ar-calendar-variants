// Панель «Информация о проекте»: картинка здания и сведения о нём.
// Открывается кнопкой «инфо» в шапке (app-ui.ts), данные приходят из
// config/buildings.json (собирается импортом из inbox/<здание>/info.json).
//
// Как собирается содержимое (см. mergeBuildingInfo):
//   - данные здания — поля записи buildings.json, кроме name/variants;
//   - активный фасад (id текущей модели) перекрывает только те поля, которые
//     заданы в variants[modelId], остальное берётся у здания;
//   - строка «Фасад» добавляется, когда у активного фасада есть свои данные:
//     сразу видно, что выбран не основной вариант;
//   - картинка: фасада -> здания -> заглушка с иконкой.
//
// Внешний вид — бумажная панель, акцент #BD1A22, иконки из icons.ts,
// токены — ui-theme.ts. DOM и стили создаёт самостоятельно (как sun-menu.ts).
// Открывается/закрывается кнопкой «инфо»; с панелью «Солнце» и меню «Фасады»
// делит одно место (см. menu-coordinator.ts).

import { injectStyles } from './ui-styles.js'
import type { Buildings, ModelRegistry } from './types.js'
import { icon } from './icons.js'
import type { BuildingInfo, FacadeInfo } from './types.js'

const STYLES = `
.info-menu [hidden] {display:none!important}
.info-menu__project {display:flex;flex-direction:column;gap:6px;margin:0 0 14px;font-size:12px;color:#777}
.info-menu__project select {width:100%;min-height:44px;box-sizing:border-box;padding:8px;background:#fff;color:#141414;border:1px solid #dedcdf;border-radius:3px;font:inherit;font-size:14px}
.info-menu__facts {margin:16px 0}
.info-menu__facts div {padding:10px 0;border-top:1px solid #e6e4e6}
.info-menu__facts dt {color:#777;font-size:12px}
.info-menu__facts dd {margin:3px 0 0;font-size:14px}
.info-menu__document {display:block;padding:12px;background:#f5f4f5;color:#141414;text-decoration:none;border-radius:3px;min-height:44px;box-sizing:border-box}
.info-menu {
    position: fixed;
    left: 50%;
    /* выезжает из-под шапки, у которой кнопка «инфо» (высота шапки ~74px) */
    top: calc(76px + env(safe-area-inset-top, 0px));
    transform: translateX(-50%) translateY(-12px);
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(400px, 94vw);
    /* Панель не выше экрана: заголовок закреплён, содержимое скроллится */
    max-height: calc(100dvh - 76px - var(--ar-panel-space-bottom, 110px) - env(safe-area-inset-top, 0px));
    overflow: hidden;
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
    visibility: hidden;
    pointer-events: none;
    transition: transform 0.3s ease, opacity 0.3s ease, visibility 0s linear 0.3s;
    user-select: none;
    -webkit-user-select: none;
}
.info-menu.info-menu--visible {
    transform: translateX(-50%) translateY(0);
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition: transform 0.3s ease, opacity 0.3s ease;
}
/* Стандартная синяя подсветка тапа (Android/Chrome) — не нужна */
.info-menu,
.info-menu * {
    -webkit-tap-highlight-color: transparent;
}
.info-menu__header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
/* Тело панели: картинка, строки и описание. Скроллится, когда контент
   не помещается в экран; листается только по вертикали — как «Солнце»
   (page-gestures.ts) */
.info-menu__body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
}
.info-menu__title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
}
.info-menu__close {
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
.info-menu__close:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
.info-menu__close svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
/* --- Картинка здания (или заглушка) --- */
/* Рамка облегает саму картинку: у обёртки нет подложки и лишней ширины,
   изображение центрируется и скругляется по своим углам. Потолки по ширине
   панели и высоте — широкие панорамы и высокие кадры влезают целиком */
.info-menu__image {
    flex: 0 0 auto;
    display: flex;
    justify-content: center;
}
.info-menu__image img {
    display: block;
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 220px;
    border-radius: 14px;
}
.info-menu__image[hidden],
.info-menu__placeholder[hidden] {
    display: none;
}
.info-menu__placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 120px;
    padding: 22px 16px;
    box-sizing: border-box;
    border-radius: 14px;
    background: rgba(20, 20, 20, 0.06);
    color: var(--ui-ink-soft);
}
.info-menu__placeholder svg {
    width: 34px;
    height: 34px;
    display: block;
    opacity: 0.6;
}
.info-menu__placeholder span {
    font-size: 12.5px;
    text-align: center;
}
/* --- Строки «подпись → значение» --- */
.info-menu__rows {
    display: flex;
    flex-direction: column;
}
.info-menu__row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
    padding: 8px 0;
    border-bottom: 1px solid var(--ui-hairline);
}
.info-menu__row:last-child {
    border-bottom: 0;
}
.info-menu__row[hidden] {
    display: none;
}
.info-menu__label {
    flex: 0 0 auto;
    color: var(--ui-ink-soft);
    font-size: 12.5px;
}
.info-menu__value {
    text-align: right;
    font-weight: 500;
    overflow-wrap: anywhere;
}
/* Фасад — активный вариант, а не здание: акцентная пометка */
.info-menu__value--facade {
    color: var(--ui-accent);
}
.info-menu__description {
    margin: 0;
    color: var(--ui-ink);
    font-size: 13px;
    line-height: 1.45;
    white-space: pre-line;
}
.info-menu__description[hidden] {
    display: none;
}
/* Пустое состояние: маркер не найден или нет данных */
.info-menu__empty {
    margin: 0;
    padding: 2px 0;
    color: var(--ui-ink-soft);
    font-size: 12.5px;
    line-height: 1.45;
}
.info-menu__empty[hidden] {
    display: none;
}
`

// Подписи строк карточки: порядок — как в концепции интерфейса.
const ROW_LABELS: Array<{ field: keyof FacadeInfo; label: string }> = [
    { field: 'address', label: 'Адрес' },
    { field: 'architect', label: 'Архитектор' },
    { field: 'stage', label: 'Стадия' },
    { field: 'modelDate', label: 'Дата модели' },
    { field: 'version', label: 'Версия' },
]

const asText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

// Сливает данные здания и активного фасада: поля варианта перекрывают
// одноимённые поля здания, остальное берётся у здания. Функция чистая —
// удобна и для тестов, и для перерисовки при смене модели.
export const mergeBuildingInfo = (
    building: BuildingInfo | null,
    modelId: string | null,
    facadeLabel: string | null = null
) => {
    const merged: FacadeInfo = {}
    if (building) {
        ROW_LABELS.forEach(({ field }) => {
            const value = asText(building[field])
            if (value) merged[field] = value
        })
        const description = asText(building.description)
        if (description) merged.description = description
        const image = asText(building.image)
        if (image) merged.image = image
    }

    const variant = modelId && building?.variants ? building.variants[modelId] : undefined
    let hasFacade = false
    if (variant) {
        // Перекрытие: заданные поля варианта заменяют поля здания целиком
        ROW_LABELS.forEach(({ field }) => {
            const value = asText(variant[field])
            if (value) merged[field] = value
        })
        const description = asText(variant.description)
        if (description) merged.description = description
        const image = asText(variant.image)
        if (image) merged.image = image
        hasFacade = Object.values(variant).some((value) => asText(value))
    }

    return {
        name: building ? asText(building.name) : '',
        rows: ROW_LABELS,
        values: merged,
        description: merged.description || '',
        image: merged.image || '',
        document: building?.document || '',
        facts: building?.facts || [],
        // «Фасад» показываем, когда у активного варианта есть свои данные:
        // панель явно говорит, что открыт не основной вариант
        facade: hasFacade ? asText(facadeLabel) : '',
    }
}

export type InfoMenuContent = ReturnType<typeof mergeBuildingInfo>

// Создаёт панель. onClose() — при закрытии крестиком.
export const createInfoMenu = ({ onClose = null }: { onClose?: (() => void) | null } = {}) => {
    injectStyles('info-menu', STYLES)
    const root = document.createElement('div')
    root.className = 'info-menu'
    root.id = 'ar-info-menu'
    root.inert = true
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', 'Информация о проекте')

    // --- Заголовок ---
    const header = document.createElement('div')
    header.className = 'info-menu__header'

    const title = document.createElement('p')
    title.className = 'info-menu__title'
    title.textContent = 'Информация'
    header.appendChild(title)

    const closeBtn = document.createElement('button')
    closeBtn.className = 'info-menu__close'
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', 'Закрыть')
    closeBtn.innerHTML = icon('close')
    header.appendChild(closeBtn)

    root.appendChild(header)

    // Тело панели: всё, кроме заголовка; скроллится, когда не помещается
    const body = document.createElement('div')
    body.className = 'info-menu__body'
    let projects: Buildings = {}
    let registry: ModelRegistry = {}
    let selectedProjectId: string | null = null
    let focusBefore: HTMLElement | null = null
    const projectLabel = document.createElement('label')
    projectLabel.className = 'info-menu__project'
    projectLabel.textContent = 'Объект'
    projectLabel.hidden = true
    const projectSelect = document.createElement('select')
    projectSelect.setAttribute('aria-label', 'Объект')
    projectLabel.appendChild(projectSelect)
    body.appendChild(projectLabel)

    // --- Картинка: <img> либо заглушка с иконкой ---
    const imageWrap = document.createElement('div')
    imageWrap.className = 'info-menu__image'
    const img = document.createElement('img')
    img.alt = 'Фотография здания'
    imageWrap.appendChild(img)

    const placeholder = document.createElement('div')
    placeholder.className = 'info-menu__placeholder'
    placeholder.innerHTML = icon('gallery', { size: 34 }) + '<span>Изображение не добавлено</span>'

    body.appendChild(imageWrap)
    body.appendChild(placeholder)

    // --- Строки данных ---
    const rowsWrap = document.createElement('div')
    rowsWrap.className = 'info-menu__rows'

    // Строка «Объект» — название здания (из info.json или техническое имя
    // маркера, когда данных нет)
    const objectRow = document.createElement('div')
    objectRow.className = 'info-menu__row'
    objectRow.hidden = true
    const objectLabelEl = document.createElement('span')
    objectLabelEl.className = 'info-menu__label'
    objectLabelEl.textContent = 'Объект'
    const objectValueEl = document.createElement('span')
    objectValueEl.className = 'info-menu__value'
    objectRow.append(objectLabelEl, objectValueEl)
    rowsWrap.appendChild(objectRow)

    const rowEls = new Map<keyof FacadeInfo, HTMLDivElement>()
    ROW_LABELS.forEach(({ field, label }) => {
        const row = document.createElement('div')
        row.className = 'info-menu__row'
        row.hidden = true

        const labelEl = document.createElement('span')
        labelEl.className = 'info-menu__label'
        labelEl.textContent = label

        const valueEl = document.createElement('span')
        valueEl.className = 'info-menu__value'

        row.append(labelEl, valueEl)
        rowsWrap.appendChild(row)
        rowEls.set(field, row)
    })

    // Строка «Фасад» — после полей здания, выделена акцентом
    const facadeRow = document.createElement('div')
    facadeRow.className = 'info-menu__row'
    facadeRow.hidden = true
    const facadeLabelEl = document.createElement('span')
    facadeLabelEl.className = 'info-menu__label'
    facadeLabelEl.textContent = 'Фасад'
    const facadeValueEl = document.createElement('span')
    facadeValueEl.className = 'info-menu__value info-menu__value--facade'
    facadeRow.append(facadeLabelEl, facadeValueEl)
    rowsWrap.appendChild(facadeRow)

    body.appendChild(rowsWrap)

    const descriptionEl = document.createElement('p')
    descriptionEl.className = 'info-menu__description'
    body.appendChild(descriptionEl)
    const factsEl = document.createElement('dl')
    factsEl.className = 'info-menu__facts'
    body.appendChild(factsEl)
    const documentEl = document.createElement('a')
    documentEl.className = 'info-menu__document'
    documentEl.textContent = 'Открыть презентацию PDF ↗'
    documentEl.target = '_blank'
    documentEl.rel = 'noopener noreferrer'
    body.appendChild(documentEl)

    const emptyEl = document.createElement('p')
    emptyEl.className = 'info-menu__empty'
    body.appendChild(emptyEl)

    root.appendChild(body)

    document.body.appendChild(root)

    // Причина пустого состояния: пока маркер не найден — подсказка, при
    // найденном маркере без данных — «информация не добавлена»
    const emptyText = 'Наведите камеру на генплан'

    // Текущий src картинки: не перезаписываем его зря (перерисовка панели
    // при смене фасада не должна мигать загрузкой)
    let imageUrl: string | null = null

    const setImage = (url: string, alt: string) => {
        if (imageUrl === url) return
        imageUrl = url
        img.src = url
        img.alt = alt || 'Фотография здания'
        imageWrap.hidden = false
        placeholder.hidden = true
    }

    const showPlaceholder = () => {
        imageUrl = null
        img.removeAttribute('src')
        imageWrap.hidden = true
        placeholder.hidden = false
    }

    // Картинка не загрузилась — показываем заглушку, панель не ломается
    img.addEventListener('error', () => {
        if (!img.getAttribute('src')) return
        showPlaceholder()
    })

    // Перерисовка по готовому содержимому (mergeBuildingInfo)
    const render = (content: InfoMenuContent) => {
        // «Объект» — имя здания всегда, когда оно есть
        objectRow.hidden = !content.name
        objectValueEl.textContent = content.name

        // Строки: пустые скрыты
        ROW_LABELS.forEach(({ field }) => {
            const row = rowEls.get(field)!
            const value = content.values[field]
            row.hidden = !value
            if (value) row.querySelector('.info-menu__value')!.textContent = value
        })

        facadeRow.hidden = !content.facade
        facadeValueEl.textContent = content.facade

        descriptionEl.hidden = !content.description
        descriptionEl.textContent = content.description
        factsEl.replaceChildren()
        factsEl.hidden = !content.facts.length
        for (const fact of content.facts) {
            const row = document.createElement('div')
            const label = document.createElement('dt')
            const value = document.createElement('dd')
            label.textContent = fact.label
            value.textContent = fact.value
            row.append(label, value)
            factsEl.appendChild(row)
        }
        const documentUrl = assetUrl(content.document)
        documentEl.hidden = !documentUrl
        if (documentUrl) documentEl.href = documentUrl
        else documentEl.removeAttribute('href')

        // Пустое состояние — когда совсем нет данных: у маркера без info.json
        // остаётся только строка «Объект», поэтому объясняем, почему пусто
        const hasData = Boolean(
            content.image || content.description || content.document || content.facts.length ||
            ROW_LABELS.some(({ field }) => content.values[field]) || content.facade
        )
        emptyEl.hidden = hasData
        if (!hasData) {
            emptyEl.textContent = content.name
                ? `Подробная информация о «${content.name}» не добавлена`
                : emptyText
        }

        // Картинка: варианта -> здания -> заглушка
        const image = assetUrl(content.image)
        if (image) setImage(image, content.name || 'Фотография здания')
        else showPlaceholder()
    }

    const hide = () => {
        root.classList.remove('info-menu--visible')
        root.inert = true
        if (root.contains(document.activeElement)) focusBefore?.focus()
    }

    const assetUrl = (value: string) => {
        if (!value || value.startsWith('/') || /^[a-z]+:/i.test(value)) return null
        try {
            const base = new URL(import.meta.env.BASE_URL, location.href)
            const url = new URL(value, base)
            return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url.href : null
        } catch { return null }
    }
    const selectProject = () => {
        const building = selectedProjectId ? projects[selectedProjectId] || null : null
        const models = selectedProjectId ? registry[selectedProjectId] || [] : []
        const model = models.find(value => value.isDefault) || models[0]
        const content = mergeBuildingInfo(building, model?.id || null, model?.label || null)
        if (!content.name && selectedProjectId) content.name = selectedProjectId
        render(content)
    }
    projectSelect.addEventListener('change', () => {
        selectedProjectId = projectSelect.value || null
        selectProject()
    })
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); hide(); onClose?.() }
    })

    closeBtn.addEventListener('click', () => {
        hide()
        if (onClose) onClose()
    })

    return {
        element: root,

        show() {
            // Панель показывается заново — прокрутка с прошлого раза не
            // должна оставаться (длинный контент начинается с начала)
            body.scrollTop = 0
            focusBefore = document.activeElement as HTMLElement
            root.inert = false
            root.classList.add('info-menu--visible')
            closeBtn.focus()
        },
        hide,
        isVisible: () => root.classList.contains('info-menu--visible'),
        getSelectedProjectId: () => selectedProjectId,
        setProjects(nextProjects: Buildings, nextRegistry: ModelRegistry) {
            projects = nextProjects
            registry = nextRegistry
            projectSelect.replaceChildren(new Option('Выберите объект', ''))
            for (const id of Object.keys(registry).sort((a,b) => (projects[a]?.name || a).localeCompare(projects[b]?.name || b, 'ru'))) {
                projectSelect.add(new Option(projects[id]?.name || id, id))
            }
            projectLabel.hidden = !Object.keys(registry).length
            const requested = new URLSearchParams(location.search).get('object')
            selectedProjectId = requested && Object.hasOwn(registry, requested) ? requested : null
            projectSelect.value = selectedProjectId || ''
            selectProject()
        },

        // Показать карточку по данным здания + активного фасада. modelId — id
        // текущей модели (ключ variants), facadeLabel — её подпись из меню
        // «Фасады»; fallbackName — отображаемое имя, когда info.json нет
        // (техническое имя маркера). Панель может быть закрыта — содержимое
        // обновится к следующему открытию.
        setContent(
            building: BuildingInfo | null,
            {
                modelId = null,
                facadeLabel = null,
                fallbackName = '',
                projectId = null,
            }: { modelId?: string | null; facadeLabel?: string | null; fallbackName?: string; projectId?: string | null } = {}
        ) {
            if (projectId) { selectedProjectId = projectId; projectSelect.value = projectId }
            const content = mergeBuildingInfo(building, modelId, facadeLabel)
            if (!content.name && fallbackName) content.name = fallbackName
            render(content)
        },

        destroy() {
            root.remove()
            rowEls.clear()
        },
    }
}

export type InfoMenu = ReturnType<typeof createInfoMenu>
