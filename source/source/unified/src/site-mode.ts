// Режим «Примерка»: здание ставится в реальном мире в масштабе 1:1 («как
// построят»), без чертежа-маркера.
//
// Сценарий: пользователь включает режим, наводит перекрестие на место
// установки и касается экрана — здание встаёт по направлению взгляда на
// выбранном расстоянии в реальном размере (1 единица GLB = 1 м; у моделей из
// inbox/ это так). Дальше здание можно обнести вокруг себя и отодвинуть
// (перетаскивание / ползунок расстояния), повернуть двумя пальцами или
// кнопками, поправить масштаб мира, уровень земли и включить фигурку-эталон
// 1,75 м. «Переставить» возвращает в шаг установки.
//
// Почему не «луч в точку касания»: на 100–200 м ошибка наклона телефона в 1°
// даёт смещение точки на земле в метры, а hitTest по облаку точек на асфальте
// пуст. Поэтому позиция задаётся устойчивыми величинами: направление взгляда и
// расстояние в метрах; высота берётся зондом уровня земли вблизи (hitTest по
// нижней части кадра), с запасным вариантом «высота телефона».
//
// Якорь, масштаб и координаты. Модель в GLB — Y-up, но внутри anchorGroup она
// повёрнута на Rx(+90°) (см. applyAnchorTransform), поэтому в мире модель
// ставит кватернион Ry(yaw)·Rx(−90°) — как выравнивание в pin-mode.ts.
// Масштаб мира задаёт anchorGroup.scale = «единиц мира на метр»: модель для
// примерки переведена в «сырой» масштаб 1:1 (applyRawModelTransform в
// model-anchor-update.ts), опубликованная привязка к чертежу не трогается.
// Центр подошвы — источник истины (center, мировые координаты): обход здания
// пользователем позицию не меняет, двигают только жесты и ползунки.
//
// Солнце: свой невидимый якорь (sunAnchor) с постоянным поворотом Rx(−90°),
// чтобы дуга солнца не вертелась вместе с поворотом здания.
//
// DOM (перекрестие, подсказка, панель) и жесты — по образцу pin-mode.ts.

import * as THREE from 'three'
import { injectStyles } from './ui-styles.js'
import { icon } from './icons.js'
import { createSiteReference } from './site-reference.js'
import {
    readSiteFigureVisible,
    readSiteWorldPerMeter,
    saveSiteFigureVisible,
    saveSiteWorldPerMeter,
} from './app-preferences.js'
import type { Buildings, MarkerHandler, ModelBbox, ModelRegistry } from './types.js'
import type { XrHitTestResult } from './xr8.js'

// Органы управления: диапазоны и шаги
const DISTANCE_MIN = 5
const DISTANCE_MAX = 400
const SCALE_MIN = 0.3
const SCALE_MAX = 3
const LEVEL_STEP = 0.5
const LEVEL_MAX = 20
const YAW_STEP = 15

// Запас от подошвы до пользователя при первичной постановке, м
const INSET_METERS = 3

// Запасной уровень земли: высота телефона над полом, м (когда hitTest пуст)
const CAMERA_HEIGHT_FALLBACK = 1.5

// Зонд уровня земли: результаты дальше этого расстояния в уровень не берём
// (скорее всего это не пол внизу, а точка на стене или дереве)
const GROUND_PROBE_MAX_DISTANCE = 40

// Жесты
const TAP_MS = 300
const TAP_MOVE_PX = 12
const DRAG_AZIMUTH_PER_SCREEN = Math.PI * 0.9
const DRAG_DISTANCE_RATE = 1.6

// Подсказка
const HINT_DURATION = 8000

// Высота фигурки-эталона, м — только для подписи в панели
const FIGURE_HEIGHT = 1.75

// Элементы интерфейса — по ним жесты постановки не работают
const UI_SELECTOR = [
    '.site-panel',
    '.site-chip',
    '.app-ui',
    '.sun-menu',
    '.info-menu',
    '.project-sheet',
    '.model-menu',
    '.pin-hint',
    '.pin-demo',
    '.pin-facades',
    '.scan-hint',
    '.model-loader',
].join(', ')

const STYLES = `
.site-reticle {
    position: fixed;
    left: 50%;
    top: 50%;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    z-index: 92;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.25s ease;
}
.site-reticle.site-reticle--visible { opacity: 1; }
.site-reticle__ring {
    position: absolute;
    inset: 0;
    border: 1.5px solid rgba(255, 255, 255, 0.9);
    border-radius: 50%;
    box-shadow: 0 1px 6px rgba(0, 0, 0, 0.45);
}
.site-reticle__dot {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 5px;
    height: 5px;
    margin: -2.5px 0 0 -2.5px;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85);
}

.site-hint {
    position: fixed;
    left: 50%;
    top: calc(70px + env(safe-area-inset-top, 0px));
    transform: translate(-50%, -8px);
    z-index: 138;
    max-width: min(420px, 88vw);
    padding: 10px 16px;
    border-radius: 12px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow-soft);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.35;
    text-align: center;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.25s ease, transform 0.25s ease;
    user-select: none;
    -webkit-user-select: none;
}
.site-hint.site-hint--visible { opacity: 1; transform: translate(-50%, 0); }

.site-panel {
    position: fixed;
    left: 50%;
    bottom: calc(120px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%) translateY(120%);
    z-index: 100;
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(380px, 92vw);
    max-height: calc(100vh - 220px);
    overflow-y: auto;
    padding: 14px 16px 16px;
    box-sizing: border-box;
    border-radius: 20px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 13px;
    opacity: 0;
    pointer-events: none;
    transition: transform 0.3s ease, opacity 0.3s ease;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
}
.site-panel.site-panel--visible {
    transform: translateX(-50%) translateY(0);
    opacity: 1;
    pointer-events: auto;
}
.site-panel[hidden] { display: none; }
/* Строки и селекты прячутся атрибутом hidden: display у .site-panel__row
   перебивал бы атрибут, поэтому явное правило */
.site-panel [hidden] { display: none !important; }
.site-panel,
.site-panel * { -webkit-tap-highlight-color: transparent; }

.site-panel__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.site-panel__title {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 16px;
    font-weight: 700;
}
.site-panel__title svg { width: 20px; height: 20px; display: block; }
/* Кнопка сворачивания панели: панель уходит, остаётся плашка внизу.
   Выход из режима — только кнопкой «Примерка» в доке (вход/выход), чтобы
   случайный тап по панели не терял поставленное здание */
.site-panel__collapse {
    width: 36px;
    height: 36px;
    padding: 8px;
    border: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--ui-ink);
    cursor: pointer;
}
.site-panel__collapse:active { background: var(--ui-chip); color: var(--ui-accent); }
.site-panel__collapse svg { width: 20px; height: 20px; display: block; }

.site-panel__row {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.site-panel__row--inline {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}
.site-panel__label {
    font-size: 12px;
    font-weight: 500;
    color: var(--ui-ink-soft);
}
.site-panel__value {
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.site-panel__slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    margin: 0;
    border-radius: 2px;
    background: rgba(20, 20, 20, 0.18);
    outline: none;
    touch-action: none;
}
.site-panel__slider::-webkit-slider-thumb {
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
.site-panel__slider::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border: 0;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
    cursor: pointer;
}
.site-panel__slider-row {
    display: flex;
    align-items: center;
    gap: 10px;
}
.site-panel__scale-sizes {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--ui-ink-soft);
}
.site-panel select {
    width: 100%;
    min-height: 40px;
    border: 1px solid var(--ui-hairline);
    border-radius: 9px;
    padding: 8px 10px;
    background: var(--ui-paper-solid);
    color: var(--ui-ink);
    font: inherit;
    font-family: var(--ui-font);
}
.site-panel__buttons {
    display: flex;
    align-items: center;
    gap: 6px;
}
.site-btn {
    flex: 0 0 auto;
    min-width: 40px;
    min-height: 40px;
    padding: 0 12px;
    border: 0;
    border-radius: 10px;
    background: rgba(20, 20, 20, 0.07);
    color: var(--ui-ink);
    font: inherit;
    font-family: var(--ui-font);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    touch-action: manipulation;
}
.site-btn:active { background: var(--ui-chip); color: var(--ui-accent); }
.site-btn:disabled { color: var(--ui-muted); pointer-events: none; }
.site-btn--grow { flex: 1 1 auto; }
.site-btn--primary {
    min-height: 46px;
    margin-top: 2px;
    background: var(--ui-accent);
    color: #fff;
    font-size: 14px;
    letter-spacing: 0.4px;
    text-transform: uppercase;
}
.site-btn--primary:active { background: var(--ui-accent-strong); color: #fff; }
.site-panel__check {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    cursor: pointer;
}
.site-panel__check input {
    width: 18px;
    height: 18px;
    accent-color: var(--ui-accent);
}
.site-panel__meta {
    font-size: 12px;
    color: var(--ui-ink-soft);
    font-variant-numeric: tabular-nums;
    line-height: 1.45;
    white-space: pre-line;
}
.site-panel__divider {
    height: 1px;
    background: var(--ui-hairline);
    margin: 2px 0;
}
/* Подробности (объект, слайдеры, габариты) прячутся в шаге установки: панель
   компактная и не закрывает перекрестие, которым наводят место */
.site-panel--placing .site-panel__details {
    display: none;
}

/* Плашка свёрнутой панели: панель прячется, у земли остаётся узкая полоса,
   тап по которой разворачивает панель обратно. Выход из режима — кнопка
   дока, поэтому плашка «Выйти» не содержит */
.site-chip {
    position: fixed;
    left: 50%;
    bottom: calc(120px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%) translateY(140%);
    z-index: 100;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 14px 0 8px;
    min-height: 44px;
    border: 0;
    border-radius: 999px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: transform 0.3s ease, opacity 0.3s ease;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
}
.site-chip.site-chip--visible {
    transform: translateX(-50%) translateY(0);
    opacity: 1;
    pointer-events: auto;
}
.site-chip[hidden] { display: none; }
.site-chip svg { width: 18px; height: 18px; display: block; flex: 0 0 auto; }
.site-chip:active { color: var(--ui-accent); }
.site-chip__meta {
    color: var(--ui-ink-soft);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
`

// Формат числа с русской запятой
const fmt = (value: number, digits = 1) =>
    value.toFixed(digits).replace('.', ',')

// Точка под пикселем кадра: X, Y — доли [0,1], (0,0) — левый верхний угол.
// null — hitTest недоступен или ничего не нашёл. Предпочитаем ближайшую
// точку: у горизонта могут быть дальние ложные попадания.
const hitPoint = (
    results: XrHitTestResult[] | null | undefined,
    groundLimit: boolean
): THREE.Vector3 | null => {
    if (!results || results.length === 0) return null
    let best: XrHitTestResult | null = null
    let bestDistance = Infinity
    for (const item of results) {
        const position = item?.position
        if (!position ||
            !Number.isFinite(position.x) ||
            !Number.isFinite(position.y) ||
            !Number.isFinite(position.z)) continue
        if (groundLimit &&
            Number.isFinite(item.distance) &&
            item.distance > GROUND_PROBE_MAX_DISTANCE) continue
        const distance = Number.isFinite(item.distance) ? item.distance : Infinity
        if (!best || distance < bestDistance) {
            best = item
            bestDistance = distance
        }
    }
    return best
        ? new THREE.Vector3(best.position.x, best.position.y, best.position.z)
        : null
}

export interface SiteModeOptions {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    registry?: ModelRegistry
    buildings?: Buildings
    // XR8.XrController.hitTest(x, y, types) — точка по кадру камеры
    hitTest?: ((x: number, y: number, types: string[]) => XrHitTestResult[]) | null
    // В списке панели выбран другой объект (композиция загружает его модель)
    onObjectRequest?: ((projectId: string) => void) | null
    // В панели выбран другой вариант модели (стрелки/меню «Фасады»)
    onModelRequest?: ((modelId: string) => void) | null
    // Постановка изменилась: композиция обновляет тень солнца и подсказки
    onPlacementChange?: ((handler: MarkerHandler) => void) | null
    // Панель свёрнута/развёрнута (композиция прячет подсказки, если нужно)
    onCollapsedChange?: ((collapsed: boolean) => void) | null
}

export const createSiteMode = ({
    scene,
    camera,
    registry = {},
    buildings = {},
    hitTest = null,
    onObjectRequest = null,
    onModelRequest = null,
    onPlacementChange = null,
    onCollapsedChange = null,
}: SiteModeOptions) => {
    injectStyles('site-mode', STYLES)

    // ── Объекты сцены ─────────────────────────────────────────────────────
    const reference = createSiteReference({ scene })

    // Кольцо-маркер точки установки
    const ringGroup = new THREE.Group()
    const ringMaterial = new THREE.MeshBasicMaterial({
        color: 0xbd1a22,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        toneMapped: false,
    })
    const ringGeometry = new THREE.RingGeometry(0.78, 1, 48)
    const dotGeometry = new THREE.CircleGeometry(0.08, 20)
    const ringMesh = new THREE.Mesh(ringGeometry, ringMaterial)
    ringMesh.name = 'site-ring'
    ringMesh.rotation.x = -Math.PI / 2
    const dotMesh = new THREE.Mesh(dotGeometry, ringMaterial)
    dotMesh.name = 'site-ring-dot'
    dotMesh.rotation.x = -Math.PI / 2
    ringGroup.add(ringMesh, dotMesh)
    ringGroup.visible = false
    scene.add(ringGroup)

    // Контур подошвы: тонкая рамка по габаритам здания — в шаге установки
    // видно, куда и какого размера встанет дом, не перекрывая обзор
    const outlinePoints = [
        new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 0, -1),
        new THREE.Vector3(1, 0, 1), new THREE.Vector3(-1, 0, 1),
    ]
    const outlineGeometry = new THREE.BufferGeometry().setFromPoints(outlinePoints)
    const outlineMaterial = new THREE.LineBasicMaterial({
        color: 0xbd1a22, transparent: true, opacity: 0.95, toneMapped: false,
    })
    const outline = new THREE.LineLoop(outlineGeometry, outlineMaterial)
    outline.name = 'site-outline'
    outline.visible = false
    scene.add(outline)

    // Невидимый якорь солнца: постоянные мировые оси (Rx(−90°) переводит
    // локальный Z-up дуги в мировой верх, см. sun.ts) без поворота здания
    const sunAnchor = new THREE.Group()
    sunAnchor.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
    scene.add(sunAnchor)

    // ── DOM ───────────────────────────────────────────────────────────────
    const reticle = document.createElement('div')
    reticle.className = 'site-reticle'
    reticle.setAttribute('aria-hidden', 'true')
    reticle.innerHTML =
        '<span class="site-reticle__ring"></span><span class="site-reticle__dot"></span>'
    document.body.appendChild(reticle)

    const hintEl = document.createElement('div')
    hintEl.className = 'site-hint'
    hintEl.setAttribute('role', 'status')
    document.body.appendChild(hintEl)

    const panel = document.createElement('div')
    panel.className = 'site-panel'
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', 'Примерка')
    panel.hidden = true

    const header = document.createElement('div')
    header.className = 'site-panel__header'
    const title = document.createElement('p')
    title.className = 'site-panel__title'
    title.innerHTML = icon('site', { size: 20 }) + '<span>Примерка</span>'
    const collapseBtn = document.createElement('button')
    collapseBtn.type = 'button'
    collapseBtn.className = 'site-panel__collapse'
    collapseBtn.setAttribute('aria-label', 'Свернуть панель')
    collapseBtn.title = 'Свернуть панель'
    collapseBtn.innerHTML = icon('chevron_down', { size: 20 })
    header.append(title, collapseBtn)
    panel.appendChild(header)

    // «Подробности» — всё, что нужно после постановки; в шаге установки
    // (перекрестие) они прячутся, чтобы панель не закрывала цель
    const details = document.createElement('div')
    details.className = 'site-panel__details'

    // Объект
    const objectRow = document.createElement('div')
    objectRow.className = 'site-panel__row'
    const objectLabel = document.createElement('label')
    objectLabel.className = 'site-panel__label'
    objectLabel.textContent = 'Объект'
    const objectSelect = document.createElement('select')
    objectSelect.setAttribute('aria-label', 'Объект для примерки')
    objectRow.append(objectLabel, objectSelect)
    details.appendChild(objectRow)

    // Вариант модели (если их несколько)
    const variantRow = document.createElement('div')
    variantRow.className = 'site-panel__row'
    const variantLabel = document.createElement('label')
    variantLabel.className = 'site-panel__label'
    variantLabel.textContent = 'Вариант'
    const variantSelect = document.createElement('select')
    variantSelect.setAttribute('aria-label', 'Вариант модели')
    variantRow.append(variantLabel, variantSelect)
    variantRow.hidden = true
    details.appendChild(variantRow)

    // Расстояние
    const distanceRow = document.createElement('div')
    distanceRow.className = 'site-panel__row'
    const distanceHead = document.createElement('div')
    distanceHead.className = 'site-panel__row--inline'
    const distanceLabel = document.createElement('span')
    distanceLabel.className = 'site-panel__label'
    distanceLabel.textContent = 'Расстояние до здания'
    const distanceValue = document.createElement('span')
    distanceValue.className = 'site-panel__value'
    distanceHead.append(distanceLabel, distanceValue)
    const distanceSlider = document.createElement('input')
    distanceSlider.type = 'range'
    distanceSlider.className = 'site-panel__slider'
    distanceSlider.min = String(DISTANCE_MIN)
    distanceSlider.max = String(DISTANCE_MAX)
    distanceSlider.step = '1'
    distanceSlider.setAttribute('aria-label', 'Расстояние до здания, метры')
    distanceRow.append(distanceHead, distanceSlider)
    details.appendChild(distanceRow)

    // Масштаб мира
    const scaleRow = document.createElement('div')
    scaleRow.className = 'site-panel__row'
    const scaleHead = document.createElement('div')
    scaleHead.className = 'site-panel__row--inline'
    const scaleLabel = document.createElement('span')
    scaleLabel.className = 'site-panel__label'
    scaleLabel.textContent = 'Масштаб мира'
    const scaleValue = document.createElement('span')
    scaleValue.className = 'site-panel__value'
    scaleHead.append(scaleLabel, scaleValue)
    const scaleSliderRow = document.createElement('div')
    scaleSliderRow.className = 'site-panel__slider-row'
    const scaleSlider = document.createElement('input')
    scaleSlider.type = 'range'
    scaleSlider.className = 'site-panel__slider'
    scaleSlider.min = String(SCALE_MIN)
    scaleSlider.max = String(SCALE_MAX)
    scaleSlider.step = '0.01'
    scaleSlider.setAttribute('aria-label', 'Масштаб мира')
    const scaleReset = document.createElement('button')
    scaleReset.type = 'button'
    scaleReset.className = 'site-btn'
    scaleReset.textContent = '1:1'
    scaleReset.title = 'Вернуть 1:1 — одна единица мира равна метру'
    scaleSliderRow.append(scaleSlider, scaleReset)
    const scaleSizes = document.createElement('div')
    scaleSizes.className = 'site-panel__scale-sizes'
    scaleSizes.innerHTML =
        `<span>${Math.round(SCALE_MIN * 100)} %</span>` +
        `<span>${Math.round(SCALE_MAX * 100)} %</span>`
    scaleRow.append(scaleHead, scaleSliderRow, scaleSizes)
    details.appendChild(scaleRow)

    // Уровень земли
    const levelRow = document.createElement('div')
    levelRow.className = 'site-panel__row site-panel__row--inline'
    const levelLabel = document.createElement('span')
    levelLabel.className = 'site-panel__label'
    levelLabel.textContent = 'Уровень земли'
    const levelButtons = document.createElement('div')
    levelButtons.className = 'site-panel__buttons'
    const levelDown = document.createElement('button')
    levelDown.type = 'button'
    levelDown.className = 'site-btn'
    levelDown.textContent = '−'
    levelDown.setAttribute('aria-label', 'Опустить здание')
    const levelValue = document.createElement('span')
    levelValue.className = 'site-panel__value'
    const levelUp = document.createElement('button')
    levelUp.type = 'button'
    levelUp.className = 'site-btn'
    levelUp.textContent = '+'
    levelUp.setAttribute('aria-label', 'Поднять здание')
    levelButtons.append(levelDown, levelValue, levelUp)
    levelRow.append(levelLabel, levelButtons)
    details.appendChild(levelRow)

    // Поворот
    const yawRow = document.createElement('div')
    yawRow.className = 'site-panel__row site-panel__row--inline'
    const yawLabel = document.createElement('span')
    yawLabel.className = 'site-panel__label'
    yawLabel.textContent = 'Поворот'
    const yawButtons = document.createElement('div')
    yawButtons.className = 'site-panel__buttons'
    const yawLeft = document.createElement('button')
    yawLeft.type = 'button'
    yawLeft.className = 'site-btn'
    yawLeft.textContent = `−${YAW_STEP}°`
    yawLeft.setAttribute('aria-label', 'Повернуть здание влево')
    const yawValue = document.createElement('span')
    yawValue.className = 'site-panel__value'
    const yawRight = document.createElement('button')
    yawRight.type = 'button'
    yawRight.className = 'site-btn'
    yawRight.textContent = `+${YAW_STEP}°`
    yawRight.setAttribute('aria-label', 'Повернуть здание вправо')
    yawButtons.append(yawLeft, yawValue, yawRight)
    yawRow.append(yawLabel, yawButtons)
    details.appendChild(yawRow)

    // Фигурка-эталон
    const figureRow = document.createElement('label')
    figureRow.className = 'site-panel__check'
    const figureInput = document.createElement('input')
    figureInput.type = 'checkbox'
    figureRow.append(figureInput,
        document.createTextNode(`Фигурка человека ${fmt(FIGURE_HEIGHT, 2)} м — эталон масштаба`))
    details.appendChild(figureRow)

    details.appendChild(Object.assign(document.createElement('div'), {
        className: 'site-panel__divider',
    }))

    const metaEl = document.createElement('div')
    metaEl.className = 'site-panel__meta'
    details.appendChild(metaEl)

    panel.appendChild(details)

    const replaceBtn = document.createElement('button')
    replaceBtn.type = 'button'
    replaceBtn.className = 'site-btn site-btn--primary site-btn--grow'
    replaceBtn.textContent = 'Переставить'
    panel.appendChild(replaceBtn)

    document.body.appendChild(panel)

    // Плашка свёрнутой панели: узкая полоса у земли, тап разворачивает
    // панель обратно. Выход из режима — только кнопка «Примерка» в доке
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'site-chip'
    chip.hidden = true
    chip.setAttribute('aria-label', 'Развернуть панель примерки')
    chip.innerHTML = icon('site', { size: 18 }) +
        '<span>Примерка</span>' +
        '<span class="site-chip__meta"></span>'
    const chipMeta = chip.querySelector<HTMLSpanElement>('.site-chip__meta')!
    document.body.appendChild(chip)

    // ── Состояние ─────────────────────────────────────────────────────────
    type Phase = 'off' | 'placing' | 'placed'
    let phase: Phase = 'off'
    let handler: MarkerHandler | null = null
    // Габариты модели в метрах (anchorGroup локальные оси = метры)
    let bbox: ModelBbox = { centerX: 0, centerY: 0, width: 1, depth: 1, height: 1 }

    // Единиц мира на метр: 1 — «единица мира = метр» по умолчанию,
    // уточняется слайдером и хранится на устройстве
    let worldPerMeter = readSiteWorldPerMeter()
    let figureVisible = readSiteFigureVisible()

    // Центр подошвы в мире — источник истины постановки
    const center = new THREE.Vector3()
    let yaw = 0
    let levelOffset = 0
    // Мировая высота земли и признак, что её дал зонд (а не высота телефона)
    let groundY = 0
    let groundFromHitTest = false

    // Последнее выбранное расстояние (для ползунка и постановки), метры
    let distance = 30

    let panelVisible = false
    // Панель свёрнута в плашку: постановка и модель остаются как есть,
    // выход из режима — только кнопкой дока
    let collapsed = false
    let hintTimer: ReturnType<typeof setTimeout> | null = null
    let readoutTimer = 0

    // Временные объекты — без аллокаций в кадре
    const tmpDir = new THREE.Vector3()
    const forward = new THREE.Vector3()
    const cameraGround = new THREE.Vector3()
    const delta = new THREE.Vector3()
    const qSpin = new THREE.Quaternion()
    const qTilt = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0), -Math.PI / 2)
    const UP = new THREE.Vector3(0, 1, 0)

    // ── Подсказки ─────────────────────────────────────────────────────────
    const hint = (text: string, duration = HINT_DURATION) => {
        hintEl.textContent = text
        hintEl.classList.add('site-hint--visible')
        clearTimeout(hintTimer ?? undefined)
        if (duration > 0) {
            hintTimer = setTimeout(
                () => hintEl.classList.remove('site-hint--visible'), duration)
        }
    }

    const hideHint = () => {
        clearTimeout(hintTimer ?? undefined)
        hintEl.classList.remove('site-hint--visible')
    }

    // ── Геометрия постановки ──────────────────────────────────────────────

    // Направление взгляда по горизонтали; null — телефон смотрит почти
    // вертикально (азимут в таком ракурсе неустойчив)
    const aim = (): number | null => {
        forward.set(0, 0, -1).applyQuaternion(camera.quaternion)
        if (Math.abs(forward.y) > 0.85) return null
        return Math.atan2(forward.x, forward.z)
    }

    // Точка на земле под телефоном (для отсчёта расстояния и азимута)
    const readCameraGround = () => {
        cameraGround.set(camera.position.x, groundY, camera.position.z)
        return cameraGround
    }

    const minDistance = () =>
        Math.max(DISTANCE_MIN,
            Math.hypot(bbox.width, bbox.depth) / 2 + INSET_METERS)

    // Азимут от пользователя к текущему центру — запасное направление, когда
    // телефон смотрит почти вертикально (aim() → null)
    const currentAzimuth = (): number => {
        readCameraGround()
        const dx = center.x - cameraGround.x
        const dz = center.z - cameraGround.z
        return Math.hypot(dx, dz) > 1e-4 ? Math.atan2(dx, dz) : 0
    }

    const defaultDistance = () => THREE.MathUtils.clamp(
        Math.max(minDistance() + 5,
            Math.min(1.2 * Math.max(bbox.width, bbox.depth), 150)),
        DISTANCE_MIN, DISTANCE_MAX)

    // Горизонтальное расстояние от телефона до центра — в метрах
    const currentDistanceMeters = () => {
        readCameraGround()
        return Math.hypot(center.x - cameraGround.x, center.z - cameraGround.z) /
            worldPerMeter
    }

    // Перенести центр на новое расстояние/азимут от текущего положения
    const moveTo = (nextDistanceMeters: number, azimuth: number | null,
        from: THREE.Vector3 | null = null): boolean => {
        const source = from ?? readCameraGround()
        const dir = azimuth === null ? null : tmpDir.set(Math.sin(azimuth), 0, Math.cos(azimuth))
        if (!dir) return false
        const nextDistance = THREE.MathUtils.clamp(
            nextDistanceMeters, minDistance(), DISTANCE_MAX)
        center.copy(source)
            .addScaledVector(dir, nextDistance * worldPerMeter)
        center.y = groundY
        distance = nextDistance
        return true
    }

    // Повернуть центр вокруг текущего положения пользователя (обход)
    const orbit = (deltaAzimuth: number) => {
        readCameraGround()
        delta.copy(center).sub(cameraGround)
        delta.y = 0
        delta.applyAxisAngle(UP, deltaAzimuth)
        center.copy(cameraGround).add(delta)
        center.y = groundY
    }

    // Подтянуть/отодвинуть по расстоянию от пользователя
    const pushPull = (factor: number) => {
        readCameraGround()
        delta.copy(center).sub(cameraGround)
        delta.y = 0
        const length = delta.length()
        const wanted = THREE.MathUtils.clamp(
            length * factor, minDistance() * worldPerMeter, DISTANCE_MAX * worldPerMeter)
        if (length > 1e-4) {
            delta.multiplyScalar(wanted / length)
        } else {
            // Центр совпал с пользователем (крайний случай): отодвигаем по
            // направлению взгляда на минимальную дистанцию
            const azimuth = aim() ?? 0
            delta.set(Math.sin(azimuth), 0, Math.cos(azimuth)).multiplyScalar(wanted)
        }
        center.copy(cameraGround).add(delta)
        center.y = groundY
        distance = wanted / worldPerMeter
    }

    // ── Применение позы ───────────────────────────────────────────────────
    // sync:false — только сцена, без обновления панели (вызывается в кадре
    // при выборе места, где DOM обновлять каждый кадр не нужно)
    const apply = (sync = true) => {
        if (!handler) return
        // Уровень земли с поправкой пользователя (метры -> мировые единицы)
        center.y = groundY + levelOffset * worldPerMeter
        handler.anchorGroup.position.copy(center)
        handler.anchorGroup.quaternion.copy(qSpin.setFromAxisAngle(UP, yaw))
            .multiply(qTilt)
        handler.anchorGroup.scale.setScalar(worldPerMeter)
        // В шаге установки здание прячем: дом в 100+ метров закрыл бы собой
        // всю землю, и целиться перекрестием было бы некуда. Видны только
        // контур подошвы и кольцо — а само здание появляется по касанию,
        // и дальше его уже можно двигать, поворачивать и уточнять
        const placing = phase === 'placing'
        handler.anchorGroup.visible = !placing

        sunAnchor.position.copy(center)
        sunAnchor.updateMatrixWorld()

        reference.place({
            point: center,
            yaw,
            worldPerMeter,
            width: bbox.width,
            depth: bbox.depth,
        })
        reference.setVisible(figureVisible && !placing)

        // Кольцо-маркер, контур подошвы и перекрестие — только в шаге
        // установки: после постановки они только заслоняют здание
        reticle.classList.toggle('site-reticle--visible', placing)
        ringGroup.visible = placing
        if (placing) {
            const worldRadius = THREE.MathUtils.clamp(
                0.04 * currentDistanceMeters() * worldPerMeter, 0.5, 8)
            ringGroup.scale.setScalar(worldRadius)
            ringGroup.position.copy(center)
            ringGroup.position.y += 0.02 * worldPerMeter
        }
        outline.visible = placing
        if (placing) {
            outline.scale.set(
                Math.max(1, bbox.width) / 2 * worldPerMeter,
                1,
                Math.max(1, bbox.depth) / 2 * worldPerMeter)
            outline.position.copy(center)
            outline.position.y += 0.03 * worldPerMeter
            outline.quaternion.setFromAxisAngle(UP, yaw)
        }

        if (sync) syncPanel()
        if (onPlacementChange) onPlacementChange(handler)
    }

    // Зонд уровня земли по нижней части кадра: hitTest по облаку точек.
    // Возвращает высоту или null (асфальт, даль, нет фич).
    const probeGround = (): number | null => {
        if (!hitTest) return null
        for (const [x, y] of [[0.5, 0.8], [0.5, 0.65], [0.35, 0.8], [0.65, 0.8]]) {
            let results: XrHitTestResult[] = []
            try {
                results = hitTest(x, y, ['FEATURE_POINT']) || []
            } catch {
                results = []
            }
            const point = hitPoint(results, true)
            if (point) return point.y
        }
        return null
    }

    // Постановка по текущему взгляду: центр — по азимуту на выбранном или
    // расчётном расстоянии; уровень земли уточняется зондом.
    const place = () => {
        if (phase !== 'placing' || !handler) return
        const azimuth = aim()
        if (azimuth === null) {
            hint('Наведите телефон вперёд: по вертикали вниз место не выбрать')
            return
        }
        const probe = probeGround()
        if (probe !== null) {
            groundY = probe
            groundFromHitTest = true
        }
        if (!moveTo(distance, azimuth)) return
        phase = 'placed'
        syncPanelMode()
        apply()
        hint(groundFromHitTest
            ? 'Здание поставлено. Отойдите, чтобы увидеть его целиком'
            : `Уровень земли взят по высоте телефона (${fmt(CAMERA_HEIGHT_FALLBACK)} м): ` +
                'если место ровное и здание «висит», поправьте «Уровень земли»')
    }

    // Вернуться в шаг установки: цель — место, куда смотрит перекрестие.
    // Панель разворачивается: пользователю нужна кнопка «Поставить» и
    // подсказка шага, а не свёрнутая плашка
    const startPlacing = () => {
        if (phase === 'off' || !handler) return
        if (collapsed) setCollapsed(false)
        phase = 'placing'
        // Расстояние до центра сохраняем, чтобы вид не «прыгал»
        const current = currentDistanceMeters()
        if (Number.isFinite(current) && current > 0) distance = current
        distance = THREE.MathUtils.clamp(distance, minDistance(), DISTANCE_MAX)
        // Держим кольцо под перекрестием; если взгляд вертикальный — по
        // текущему направлению на центр, чтобы кольцо не прыгало вбок
        moveTo(distance, aim() ?? currentAzimuth())
        syncPanelMode()
        apply()
        hint('Наведите перекрестие на место установки и коснитесь экрана')
    }

    // Зонд уровня земли и начало отсчёта для новой постановки
    const resetGround = () => {
        const probe = probeGround()
        if (probe !== null) {
            groundY = probe
            groundFromHitTest = true
        } else {
            groundY = camera.position.y - CAMERA_HEIGHT_FALLBACK * worldPerMeter
            groundFromHitTest = false
        }
    }

    // ── Панель ────────────────────────────────────────────────────────────
    const objectName = (projectId: string) =>
        buildings[projectId]?.name || projectId

    const buildObjectSelect = () => {
        objectSelect.replaceChildren()
        Object.keys(registry)
            .sort((a, b) => objectName(a).localeCompare(objectName(b), 'ru'))
            .forEach((key) => objectSelect.add(new Option(objectName(key), key)))
        if (handler) objectSelect.value = handler.name
    }

    const buildVariantSelect = () => {
        if (!handler || handler.models.length < 2) {
            variantRow.hidden = true
            return
        }
        variantRow.hidden = false
        variantSelect.replaceChildren()
        handler.models.forEach((model) =>
            variantSelect.add(new Option(model.label || model.id, model.id)))
        variantSelect.value = handler.currentModelId || handler.models[0].id
    }

    const syncPanel = () => {
        if (!handler) return
        const meters = currentDistanceMeters()
        const rounded = Math.max(1, Math.round(meters))
        // Минимум ползунка — от габаритов: для дома в сотни метров ближе
        // подходить нельзя (окажешься внутри), и низ шкалы это учитывает
        const min = Math.round(minDistance())
        if (distanceSlider.min !== String(Math.min(min, DISTANCE_MAX))) {
            distanceSlider.min = String(Math.min(min, DISTANCE_MAX))
        }
        // Ползунок не дёргаем, пока пользователь его тянет
        if (document.activeElement !== distanceSlider) {
            distanceSlider.value = String(THREE.MathUtils.clamp(
                rounded, min, DISTANCE_MAX))
        }
        distanceValue.textContent = `${rounded} м`
        if (document.activeElement !== scaleSlider) {
            scaleSlider.value = String(THREE.MathUtils.clamp(
                worldPerMeter, SCALE_MIN, SCALE_MAX))
        }
        scaleValue.textContent = `${Math.round(worldPerMeter * 100)} %`
        levelValue.textContent =
            `${levelOffset >= 0 ? '+' : '−'}${fmt(Math.abs(levelOffset))} м`
        yawValue.textContent =
            `${((Math.round(THREE.MathUtils.radToDeg(yaw)) % 360) + 360) % 360}°`
        figureInput.checked = figureVisible
        syncMeta()
        syncChip()
    }

    // Габариты, эталон и происхождение уровня земли — одной строкой
    const syncMeta = () => {
        metaEl.textContent =
            `Габариты ${Math.round(bbox.width)} × ${Math.round(bbox.depth)} м, ` +
            `высота ${Math.round(bbox.height)} м\n` +
            `Эталон рядом со зданием — ${fmt(FIGURE_HEIGHT, 2)} м ` +
            `(${Math.round(bbox.height / FIGURE_HEIGHT)}× роста человека)\n` +
            (groundFromHitTest
                ? 'Уровень земли — по облаку точек'
                : `Уровень земли — по высоте телефона (${fmt(CAMERA_HEIGHT_FALLBACK)} м)`)
    }

    // Панель: развёрнута (panelVisible && !collapsed), свёрнута в плашку
    // (collapsed) или совсем скрыта (вне режима, а также когда место уступают
    // панелям «Солнце»/«Информация» — тогда плашка тоже прячется, чтобы не
    // висеть под чужой панелью)
    const setPanelVisible = (visible: boolean) => {
        panelVisible = !!visible && phase !== 'off'
        if (!panelVisible) {
            panel.classList.remove('site-panel--visible')
            panel.hidden = true
            chip.classList.remove('site-chip--visible')
            chip.hidden = true
            return
        }
        if (collapsed) {
            panel.classList.remove('site-panel--visible')
            panel.hidden = true
            chip.hidden = false
            requestAnimationFrame(() => {
                if (panelVisible && collapsed) chip.classList.add('site-chip--visible')
            })
            return
        }
        chip.classList.remove('site-chip--visible')
        chip.hidden = true
        if (panel.hidden) {
            panel.hidden = false
            requestAnimationFrame(() => {
                if (panelVisible && phase !== 'off' && !collapsed) {
                    panel.classList.add('site-panel--visible')
                }
            })
        } else {
            panel.classList.add('site-panel--visible')
        }
    }

    // Свернуть/развернуть панель. Свёрнутая панель — только плашка у земли:
    // здание, фигурка-эталон и тень видны целиком; выход из режима — кнопка
    // дока, поэтому случайное сворачивание ничего не теряет
    const setCollapsed = (value: boolean) => {
        if (phase === 'off') return
        collapsed = !!value
        syncChip()
        setPanelVisible(panelVisible)
        if (onCollapsedChange) onCollapsedChange(collapsed)
    }

    // Текст плашки: расстояние до центра и текущий масштаб
    const syncChip = () => {
        if (phase === 'off') return
        const meters = Math.max(1, Math.round(currentDistanceMeters()))
        const percent = Math.round(worldPerMeter * 100)
        chipMeta.textContent = `${meters} м · ${percent} %`
        chip.setAttribute('aria-label',
            `Развернуть панель примерки: до здания ${meters} м, масштаб ${percent} %`)
    }

    // Класс фазы: в шаге установки панель компактная (без подробностей),
    // после постановки — полная
    const syncPanelMode = () => {
        panel.classList.toggle('site-panel--placing', phase === 'placing')
        replaceBtn.textContent = phase === 'placing' ? 'Поставить' : 'Переставить'
    }

    // ── Жесты ─────────────────────────────────────────────────────────────
    const pointers = new Map<number, { x: number; y: number }>()
    let tapCandidate:
        { id: number; x: number; y: number; time: number; moved: boolean; multi: boolean } | null = null
    let drag: { id: number; x: number; y: number; active: boolean } | null = null
    let twist: { idA: number; idB: number; angle: number; yaw: number } | null = null

    const isUiTarget = (node: EventTarget | null) =>
        node instanceof Element &&
        (!!node.closest(UI_SELECTOR) ||
            !!node.closest('input, select, textarea, button'))

    const pointerAngle = () => {
        const values = Array.from(pointers.values())
        return Math.atan2(values[1].y - values[0].y, values[1].x - values[0].x)
    }

    const pointerDistance = () => {
        const values = Array.from(pointers.values())
        return Math.max(1, Math.hypot(values[1].x - values[0].x, values[1].y - values[0].y))
    }

    // Два пальца: поворот — от угла начала жеста, дистанция — от базы
    // (жест не накапливает дрожание)
    let pinch: { yaw: number; distance: number; span: number } | null = null

    const onPointerDown = (event: PointerEvent) => {
        if (phase === 'off') return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        if (pointers.size === 0) {
            if (isUiTarget(event.target)) return
            tapCandidate = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                time: performance.now(),
                moved: false,
                multi: false,
            }
            drag = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                active: false,
            }
        } else {
            if (tapCandidate) tapCandidate.multi = true
            drag = null
        }
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (pointers.size === 2) {
            const ids = Array.from(pointers.keys())
            twist = { idA: ids[0], idB: ids[1], angle: pointerAngle(), yaw }
            pinch = { yaw, distance, span: pointerDistance() }
        }
    }

    const onPointerMove = (event: PointerEvent) => {
        if (phase === 'off') return
        const previous = pointers.get(event.pointerId)
        if (!previous) return
        const current = { x: event.clientX, y: event.clientY }

        const moved = Math.hypot(current.x - previous.x, current.y - previous.y)
        if (tapCandidate && tapCandidate.id === event.pointerId &&
            Math.hypot(current.x - tapCandidate.x, current.y - tapCandidate.y) > TAP_MOVE_PX) {
            tapCandidate.moved = true
        }

        if (pointers.size >= 2 && twist && pinch) {
            if (twist.idA === event.pointerId || twist.idB === event.pointerId) {
                pointers.set(event.pointerId, current)
                yaw = twist.yaw + (pointerAngle() - twist.angle)
                const factor = pinch.span / pointerDistance()
                if (Number.isFinite(factor) && factor > 0) {
                    moveTo(pinch.distance * factor, currentAzimuth())
                }
                apply()
                event.preventDefault()
                return
            }
        }

        if (pointers.size === 1 && drag && drag.id === event.pointerId) {
            // Жест становится перетаскиванием только после порога: иначе
            // дрожание пальца при тапе уводило бы здание и срывало установку
            if (!drag.active && tapCandidate?.moved) drag.active = true
            if (drag.active && phase === 'placed') {
                const width = Math.max(1, window.innerWidth)
                const height = Math.max(1, window.innerHeight)
                // «Схватить землю»: палец вправо — здание вправо (обход
                // вокруг пользователя), вверх — отодвинуть, вниз — приблизить
                orbit(-(current.x - drag.x) / width * DRAG_AZIMUTH_PER_SCREEN)
                pushPull(Math.exp(-(current.y - drag.y) / height * DRAG_DISTANCE_RATE))
                drag.x = current.x
                drag.y = current.y
                apply()
            }
            event.preventDefault()
        }

        pointers.set(event.pointerId, current)
    }

    const onPointerUp = (event: PointerEvent) => {
        if (phase === 'off') return
        pointers.delete(event.pointerId)
        if (pointers.size < 2) {
            twist = null
            pinch = null
        }
        if (pointers.size === 0) drag = null

        if (!tapCandidate || tapCandidate.id !== event.pointerId) return
        const tap = tapCandidate
        tapCandidate = null
        if (event.type === 'pointercancel') return
        const duration = performance.now() - tap.time
        if (tap.moved || tap.multi || duration >= TAP_MS) return
        if (phase !== 'placing') return
        place()
    }

    const onPointerCancel = (event: PointerEvent) => {
        if (!pointers.has(event.pointerId)) return
        pointers.delete(event.pointerId)
        if (pointers.size < 2) {
            twist = null
            pinch = null
        }
        if (pointers.size === 0) drag = null
        if (tapCandidate && tapCandidate.id === event.pointerId) tapCandidate = null
    }

    let attached = false
    const attach = () => {
        if (attached) return
        attached = true
        window.addEventListener('pointerdown', onPointerDown)
        window.addEventListener('pointermove', onPointerMove, { passive: false })
        window.addEventListener('pointerup', onPointerUp)
        window.addEventListener('pointercancel', onPointerCancel)
    }

    const detach = () => {
        if (!attached) return
        attached = false
        window.removeEventListener('pointerdown', onPointerDown)
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
    }

    // ── Органы панели ─────────────────────────────────────────────────────
    collapseBtn.addEventListener('click', () => setCollapsed(true))

    chip.addEventListener('click', () => setCollapsed(false))

    objectSelect.addEventListener('change', () => {
        const key = objectSelect.value
        if (key && onObjectRequest) onObjectRequest(key)
    })

    variantSelect.addEventListener('change', () => {
        const id = variantSelect.value
        if (id && onModelRequest) onModelRequest(id)
    })

    distanceSlider.addEventListener('input', () => {
        if (phase === 'off') return
        // Ползунок задаёт расстояние от пользователя по текущему направлению
        // на центр (а не по взгляду): тянуть его, глядя в сторону, — нормально
        moveTo(Number(distanceSlider.value), currentAzimuth())
        apply()
    })

    scaleSlider.addEventListener('input', () => {
        worldPerMeter = THREE.MathUtils.clamp(
            Number(scaleSlider.value) || worldPerMeter, SCALE_MIN, SCALE_MAX)
        saveSiteWorldPerMeter(worldPerMeter)
        apply()
    })

    scaleReset.addEventListener('click', () => {
        worldPerMeter = 1
        saveSiteWorldPerMeter(worldPerMeter)
        apply()
    })

    levelDown.addEventListener('click', () => {
        levelOffset = THREE.MathUtils.clamp(levelOffset - LEVEL_STEP, -LEVEL_MAX, LEVEL_MAX)
        apply()
    })

    levelUp.addEventListener('click', () => {
        levelOffset = THREE.MathUtils.clamp(levelOffset + LEVEL_STEP, -LEVEL_MAX, LEVEL_MAX)
        apply()
    })

    yawLeft.addEventListener('click', () => {
        yaw -= THREE.MathUtils.degToRad(YAW_STEP)
        apply()
    })

    yawRight.addEventListener('click', () => {
        yaw += THREE.MathUtils.degToRad(YAW_STEP)
        apply()
    })

    figureInput.addEventListener('change', () => {
        figureVisible = figureInput.checked
        saveSiteFigureVisible(figureVisible)
        apply()
    })

    replaceBtn.addEventListener('click', () => {
        // В шаге установки кнопка фиксирует место (как тап по экрану),
        // после постановки — возвращает в шаг установки
        if (phase === 'placing') place()
        else startPlacing()
    })

    // ── Кадр ──────────────────────────────────────────────────────────────
    const update = (frameDelta: number) => {
        if (phase === 'off') return
        const dt = Math.min(Number(frameDelta) || 0, 0.05)

        if (phase === 'placing' && handler) {
            const azimuth = aim()
            if (azimuth === null) {
                ringGroup.visible = false
            } else {
                moveTo(distance, azimuth)
                // Панель в кадре не синхронизируем: пока пользователь целится,
                // меняется только кольцо (расстояние и углы те же)
                apply(false)
            }
        }

        reference.update(camera)

        // Отсчёт до центра — не чаще 4 раз в секунду. Плашку обновляем
        // вместе с числом на панели: она дублирует те же метры и масштаб
        readoutTimer += dt
        if (readoutTimer >= 0.25 && handler) {
            readoutTimer = 0
            const meters = Math.round(currentDistanceMeters())
            distanceValue.textContent = `${meters} м`
            syncChip()
        }
    }

    // ── Включение, смена объекта, выключение ──────────────────────────────
    const setState = (
        nextHandler: MarkerHandler,
        nextBbox: ModelBbox,
        options: { worldPerMeter?: number; keepPlacement?: boolean } = {}
    ) => {
        const samePlacement = options.keepPlacement === true && handler !== null
        handler = nextHandler
        bbox = nextBbox
        if (Number.isFinite(options.worldPerMeter) && (options.worldPerMeter as number) > 0) {
            worldPerMeter = THREE.MathUtils.clamp(
                options.worldPerMeter as number, SCALE_MIN, SCALE_MAX)
        }
        if (!samePlacement) {
            yaw = 0
            levelOffset = 0
        }
        buildObjectSelect()
        buildVariantSelect()
        if (!samePlacement) {
            // Новая постановка: точка перед пользователем
            resetGround()
            distance = defaultDistance()
            moveTo(distance, aim() ?? currentAzimuth())
        } else if (phase !== 'off') {
            // Место на площадке сохраняется, но у нового объекта мог оказаться
            // другой габарит: если здание накрыло бы пользователя — отодвигаем
            // по текущему направлению на минимальную дистанцию
            const azimuth = currentAzimuth()
            const current = currentDistanceMeters()
            moveTo(Math.max(current, minDistance()), azimuth)
        }
    }

    const enable = (
        nextHandler: MarkerHandler,
        nextBbox: ModelBbox,
        options: { worldPerMeter?: number } = {}
    ) => {
        setState(nextHandler, nextBbox, options)
        phase = 'placing'
        collapsed = false
        attach()
        reticle.classList.add('site-reticle--visible')
        setPanelVisible(true)
        syncPanelMode()
        hint('Наведите перекрестие на место установки и коснитесь экрана')
        apply()
    }
    const keyCleanup = () => {
        clearTimeout(hintTimer ?? undefined)
        hintTimer = null
    }

    const disable = () => {
        if (phase === 'off') return
        phase = 'off'
        detach()
        keyCleanup()
        reticle.classList.remove('site-reticle--visible')
        hideHint()
        setPanelVisible(false)
        collapsed = false
        ringGroup.visible = false
        reference.setVisible(false)
        handler = null
        pointers.clear()
        tapCandidate = null
        drag = null
        twist = null
        pinch = null
    }

    // Смена варианта модели внутри объекта: постановка та же, габариты новые
    const refreshModel = (nextBbox: ModelBbox) => {
        if (phase === 'off' || !handler) return
        bbox = nextBbox
        distance = THREE.MathUtils.clamp(distance, minDistance(), DISTANCE_MAX)
        buildVariantSelect()
        apply()
    }

    // Смена объекта (выбран в списке панели): постановка пересобирается
    // целиком, метка на объекте ставится заново
    const setObject = (
        nextHandler: MarkerHandler,
        nextBbox: ModelBbox,
        options: { worldPerMeter?: number; keepPlacement?: boolean } = {}
    ) => {
        if (phase === 'off') return
        setState(nextHandler, nextBbox, options)
        apply()
    }

    return {
        enable,
        disable,
        update,
        refreshModel,
        setObject,
        setPanelVisible,
        setCollapsed,
        isActive: () => phase !== 'off',
        isPlacing: () => phase === 'placing',
        isCollapsed: () => collapsed,
        getHandler: () => handler,
        getSunAnchor: () => sunAnchor,
        // Радиус тени и высота модели в мировых единицах (для sunRig)
        getShadowMetrics: () => handler
            ? {
                radius: handler.groundShadow.radius * worldPerMeter,
                height: bbox.height * worldPerMeter,
            }
            : null,
        resetPlacement: startPlacing,
        hint,
        destroy() {
            disable()
            scene.remove(sunAnchor)
            scene.remove(ringGroup)
            scene.remove(outline)
            ringGeometry.dispose()
            dotGeometry.dispose()
            ringMaterial.dispose()
            outlineGeometry.dispose()
            outlineMaterial.dispose()
            reference.destroy()
            reticle.remove()
            hintEl.remove()
            panel.remove()
            chip.remove()
        },
    }
}

export type SiteMode = ReturnType<typeof createSiteMode>
