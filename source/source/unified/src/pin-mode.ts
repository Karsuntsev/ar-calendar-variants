import {assemblyPartKey, stepAssemblyVariant} from './assembly-selection.js'
import {FLOORS_NODE} from './floors.js'
import {createFloorsPanel} from './floors-panel.js'
import {createElementSelect} from './element-select.js'
import type {MeshFacadeController} from './facade-meshes.js'
// Режим осмотра модели (двойное нажатие вне режима осмотра).
//
// Пока режим включён, marker-session.ts не применяет к anchorGroup позу маркера
// (imageupdated только запоминает её в handler.markerPose), а модель плавно
// выравнивается по осям мира: её UP смотрит в мировой UP (+Y), FORWARD — в
// мировую ось Z. Фон камеры становится чёрным, и модель рассматривают виртуальной
// камерой three.js (см. orbit-camera.ts): один палец — орбита, два пальца —
// щипок (зум), двойной тап — выделить объект модели (верхний узел glTF),
// повторный двойной тап — вернуть всю модель. Выбранный объект остаётся
// один: остальные верхние узлы и площадка тени прячутся.
//
// Вход в режим — двойной тап по экрану,
// пока модель ещё привязана к маркеру (колбэк onPinRequest из ar-scene.ts).
//
// Оси. Внутри anchorGroup модель уже повёрнута на Rx(+90°) (Y-up модели в
// Z-up маркера) и на Ry(anchor.rotationY) — см. applyAnchorTransform в
// model-assets.ts. Полный поворот модели в мире: qAnchor · Rx(90°) · Ry(yaw),
// поэтому выравнивание по осям мира — qAlign = Ry(−yaw) · Rx(−90°).
//
// Центр модели при выравнивании остаётся на месте: позиция anchorGroup
// считается так, чтобы центр габаритов не сдвинулся (модель «встаёт ровно»,
// а не уезжает вбок).
//
// Возврат: «Сброс» в ar-scene.ts — модель за
// ~0.7 с улетает на последнюю позу маркера, камера сразу отдаётся трекингу
// телефона. Пока возврат не закончился, marker-session.ts держит returningHandler,
// чтобы поза маркера не перебивала анимацию.
//
// DOM и стили создаёт сам (как scan-hint.ts / model-menu.ts).

import * as THREE from 'three'
import { injectStyles } from './ui-styles.js'
import { createOrbitCamera } from './orbit-camera.js'
import { createPinVeil } from './pin-veil.js'
import { createPinSketch } from './pin-sketch.js'
import { PIN_SKETCH_ENABLED } from './feature-flags.js'
import type { MarkerHandler } from './types.js'
import type { CastSceneFrame } from './cast-protocol.js'

// Фазы режима: off — выключен; in — выравнивание и перелёт камеры;
// active — модель выровнена, жесты работают; out — возврат на маркер
type PinPhase = 'off' | 'in' | 'active' | 'out'

// Поза орбиты (углы, дистанция и точка интереса), к которой летит камера
interface OrbitPose {
    azimuth: number
    polar: number
    distance: number
    pivot: THREE.Vector3
}

// Кадр обычной анимации (модель/камера): время и длительность
interface TimedAnimation {
    time: number
    duration: number
}

interface CameraAnimation extends TimedAnimation {
    from: OrbitPose
    to: OrbitPose
}

interface ModelAnimation extends TimedAnimation {
    apply: (u: number) => void
}

// Снимок позы камеры — с него начинается склейка на границах режима
interface CameraSnapshot {
    position: THREE.Vector3
    quaternion: THREE.Quaternion
}

interface CameraBlend extends TimedAnimation {
    from: CameraSnapshot
}

// Кандидат в тап: следим за смещением и «вторым пальцем»
interface TapCandidate {
    id: number
    x: number
    y: number
    time: number
    moved: boolean
    multi: boolean
}

// Сколько висит текстовая подсказка, мс
const HINT_DURATION = 5000

// Одна сцена мини-демо жестов, мс
const DEMO_STAGE = 2400

// Длительность перехода модели (выравнивание и возврат на маркер), с
const ALIGN_DURATION = 0.7

// Длительность перелёта камеры к объекту/модели при выделении, с
const FRAME_DURATION = 0.5

// Парадный ракурс камеры на входе: вертикаль (от +Y, 0 — сверху) и доворот
// по горизонтали от той стороны, с которой пользователь смотрел на маркер
// (модель после выравнивания стоит в исходной glTF-ориентации, UP = +Y).
// «Три четверти» вместо строго в лоб: фасад виден, но читается объём.
const ENTRY_POLAR = 1.15
const ENTRY_AZIMUTH_OFFSET = 0.35

// Запас дистанции на входе в режим: меньше 1 — камера подъезжает плотнее
// (модель крупнее, на косых ракурсах края могут чуть обрезаться)
const FIT_MARGIN = 0.5

// Запас полного кадра для наведения на габариты (вся модель после снятия
// выделения, выбранный объект) — отдельно от «парадного» FIT_MARGIN: тут
// кадр плотнее, но модель почти наверняка влезает целиком. Ниже ~0.7 края
// на косых ракурсах уже заметно обрезаются
const MODEL_FIT_MARGIN = 0.5

// Отдалять можно до двух дистанций полного кадра
const MAX_FIT_FACTOR = 2

// Ближе этой дистанции камера не подъезжает (для маленьких объектов —
// не дальше дистанции полного кадра, иначе зум обрезал бы модель)
const ZOOM_MIN_METERS = 0.1

// Двойной тап: интервал между тапами, допуск смещения и предел длины тапа
// Сдвиг двумя пальцами: вверх/вниз — точка осмотра едет по вертикали мира
// (в пределах высоты модели), влево/вправо — вбок по горизонтали экрана
// (в пределах полутора радиусов модели от центра). Модель не наклоняется,
// горизонт остаётся ровным. false — отключить.
const VERTICAL_PAN = true

const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_DIST_PX = 28
const TAP_MOVE_PX = 12
const TAP_MS = 300

// Оси выравнивания (модель -> мир) и вспомогательные оси сцены

// Тапы по этим элементам — не жесты модели, а интерфейс
const UI_SELECTOR = [
    '.pin-facades',
    '.pin-floors',
    '.el-panel',
    '.pin-sketch',
    '.pin-sketch-toggle',
    '.plan-align',
    '.info-menu',
    '.project-sheet',
    '.app-ui',
    '.calendar-ui',
    '.model-menu',
    '.sun-menu',
    '.screenshot-view',
    '.screenshot-flash',
    '.screenshot-toast',
    '.calib',
    '.pin-hint',
    '.pin-demo',
    '.model-loader',
    '.site-panel',
    '.site-chip',
    '.site-reticle',
    '.site-hint',
].join(', ')

const STYLES = `
.pin-facades {position:fixed;inset:0;z-index:105;pointer-events:none}
.pin-facades[hidden] {display:none}
.pin-facades button {position:absolute;top:50%;transform:translateY(-50%);width:44px;height:52px;padding:10px;border:0;border-radius:10px;background:var(--ui-paper);color:var(--ui-ink);box-shadow:var(--ui-shadow-soft);pointer-events:auto;touch-action:manipulation;cursor:pointer}
.pin-facades button:first-child {left:calc(12px + env(safe-area-inset-left,0px))}
.pin-facades button:last-child {right:calc(12px + env(safe-area-inset-right,0px))}
.pin-facades button:active {color:var(--ui-accent)}
.pin-facades button:focus-visible {outline:2px solid var(--ui-accent);outline-offset:3px}
.pin-facades button:disabled {opacity:.5}
.pin-facades svg {display:block;width:100%;height:100%}

/* Подсказка — бумажная плашка с чернильным текстом */
.pin-hint {
    position: fixed;
    left: 50%;
    top: calc(70px + env(safe-area-inset-top, 0px));
    transform: translate(-50%, -8px);
    z-index: 140;
    max-width: 88vw;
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
.pin-hint.pin-hint--visible {
    opacity: 1;
    transform: translate(-50%, 0);
}
.pin-demo {
    position: fixed;
    left: 50%;
    top: calc(70px + env(safe-area-inset-top, 0px));
    transform: translate(-50%, -8px);
    z-index: 139;
    width: min(300px, 86vw);
    padding: 12px 16px 10px;
    box-sizing: border-box;
    border-radius: 16px;
    background: var(--ui-paper);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: var(--ui-shadow-soft);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 0.25s ease, transform 0.25s ease, visibility 0s linear 0.25s;
    user-select: none;
    -webkit-user-select: none;
}
.pin-demo.pin-demo--run {
    opacity: 1;
    visibility: visible;
    transform: translate(-50%, 0);
    transition: opacity 0.25s ease, transform 0.25s ease;
}
.pin-demo__viewport {
    position: relative;
    height: 98px;
}
/* Сцены сменяют друг друга: одна сцена = --pin-stage, всего их три */
.pin-demo__stage {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    opacity: 0;
}
.pin-demo--run .pin-demo__stage {
    animation: pin-demo-stage var(--pin-stage, 2400ms) linear 1 forwards;
}
.pin-demo--run .pin-demo__stage--pinch {
    animation-delay: var(--pin-stage, 2400ms);
}
.pin-demo--run .pin-demo__stage--tap {
    animation-delay: calc(var(--pin-stage, 2400ms) * 2);
}
@keyframes pin-demo-stage {
    0% { opacity: 0; }
    8% { opacity: 1; }
    92% { opacity: 1; }
    100% { opacity: 0; }
}
.pin-demo__art {
    position: relative;
    width: 132px;
    height: 64px;
}
.pin-demo__svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    color: rgba(20, 20, 20, 0.4);
}
.pin-demo__finger {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 16px;
    height: 16px;
    margin: -8px 0 0 -8px;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 0 0 4px rgba(189, 26, 34, 0.18);
}
/* Вращение: один палец облетает центр, кольцо крутится */
.pin-demo__orbit {
    position: absolute;
    inset: 0;
}
.pin-demo--run .pin-demo__orbit {
    animation: pin-demo-orbit 2.6s linear infinite;
}
@keyframes pin-demo-orbit {
    to { transform: rotate(360deg); }
}
.pin-demo__finger--orbit {
    top: calc(50% - 22px);
}
.pin-demo__ring {
    transform-box: fill-box;
    transform-origin: center;
}
.pin-demo--run .pin-demo__ring {
    animation: pin-demo-ring 2.6s linear infinite;
}
@keyframes pin-demo-ring {
    to { transform: rotate(360deg); }
}
/* Щипок: два пальца расходятся и сходятся */
.pin-demo--run .pin-demo__finger--pinch-l {
    animation: pin-demo-pinch-l 1.9s ease-in-out infinite;
}
@keyframes pin-demo-pinch-l {
    0%, 100% { transform: translateX(-30px); }
    50% { transform: translateX(-8px); }
}
.pin-demo--run .pin-demo__finger--pinch-r {
    animation: pin-demo-pinch-r 1.9s ease-in-out infinite;
}
@keyframes pin-demo-pinch-r {
    0%, 100% { transform: translateX(30px); }
    50% { transform: translateX(8px); }
}
/* Двойной тап: палец и расходящиеся круги */
.pin-demo__ripple {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 16px;
    height: 16px;
    margin: -8px 0 0 -8px;
    box-sizing: border-box;
    border: 2px solid var(--ui-accent);
    border-radius: 50%;
    opacity: 0;
}
.pin-demo--run .pin-demo__ripple {
    animation: pin-demo-ripple 1.9s ease-out infinite;
}
.pin-demo--run .pin-demo__ripple--late {
    animation-delay: 0.95s;
}
@keyframes pin-demo-ripple {
    0% { transform: scale(0.6); opacity: 0.75; }
    70% { opacity: 0; }
    100% { transform: scale(2.9); opacity: 0; }
}
.pin-demo__label {
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.2;
    text-align: center;
    color: var(--ui-ink-soft);
}
/* Анимация демо показывается на всех устройствах, в том числе при
   prefers-reduced-motion: статичный фолбэк выглядел на таких телефонах как
   другая подсказка (две голые подписи), и поведение расходилось. */
`

// Сцены мини-демо: арт (точки-пальцы + SVG) и подпись. Сменяют друг друга
// один раз за вход в режим.
const DEMO_STAGES = [
    {
        id: 'orbit',
        label: '1 палец — вращать',
        art:
            '<svg class="pin-demo__svg" viewBox="0 0 132 64">' +
            '<g class="pin-demo__ring" fill="none" stroke="currentColor" stroke-width="3" ' +
            'stroke-linecap="round" stroke-dasharray="10 8">' +
            '<circle cx="66" cy="32" r="22"/>' +
            '<path d="M62 4l10 6-10 6z" fill="currentColor" stroke="none"/>' +
            '</g>' +
            '</svg>' +
            '<span class="pin-demo__orbit">' +
            '<span class="pin-demo__finger pin-demo__finger--orbit"></span>' +
            '</span>',
    },
    {
        id: 'pinch',
        label: '2 пальца — приблизить',
        art:
            '<svg class="pin-demo__svg" viewBox="0 0 132 64" fill="none" ' +
            'stroke="currentColor" stroke-width="3" stroke-linecap="round" ' +
            'stroke-linejoin="round">' +
            '<path d="M44 32H16"/><path d="M24 25l-8 7 8 7"/>' +
            '<path d="M88 32h28"/><path d="M108 25l8 7-8 7"/>' +
            '</svg>' +
            '<span class="pin-demo__finger pin-demo__finger--pinch-l"></span>' +
            '<span class="pin-demo__finger pin-demo__finger--pinch-r"></span>',
    },
    {
        id: 'tap',
        label: 'Двойной тап — выделить объект',
        art:
            '<span class="pin-demo__ripple"></span>' +
            '<span class="pin-demo__ripple pin-demo__ripple--late"></span>' +
            '<span class="pin-demo__finger"></span>',
    },
]

// Собирает элемент мини-демо; анимация включается классом pin-demo--run
const createDemoElement = () => {
    const root = document.createElement('div')
    root.className = 'pin-demo'
    root.setAttribute('role', 'status')
    root.setAttribute('aria-label',
        'Жесты: один палец вращает модель, два пальца приближают, ' +
        'двойной тап выделяет объект')
    root.style.setProperty('--pin-stage', `${DEMO_STAGE}ms`)

    const viewport = document.createElement('div')
    viewport.className = 'pin-demo__viewport'
    DEMO_STAGES.forEach(({ id, label, art }) => {
        const stage = document.createElement('div')
        stage.className = `pin-demo__stage pin-demo__stage--${id}`
        stage.innerHTML =
            `<div class="pin-demo__art">${art}</div>` +
            `<div class="pin-demo__label">${label}</div>`
        viewport.appendChild(stage)
    })
    root.appendChild(viewport)
    return root
}

// Вспомогательный элемент интерфейса? (по нему жесты модели не срабатывают).
// Кроме UI_SELECTOR-панелей тапами не считаем и любые поля ввода: preventDefault
// на pointerdown не даёт им сфокусироваться (например, код «Общего экрана»
// в «Настройках» в режиме осмотра — регрессия коммита b4af059).
const isUiTarget = (node: EventTarget | null) =>
    node instanceof Element &&
    (!!node.closest(UI_SELECTOR) || !!node.closest('input, select, textarea'))

const easeInOutCubic = (t: number) => (t < 0.5
    ? 4 * t * t * t
    : 1 - Math.pow(-2 * t + 2, 3) / 2)

// prefers-reduced-motion: переходы (выравнивание, перелёт камеры, выделение)
// не разыгрываются, а сразу показывают результат — сама навигация остаётся
const REDUCED_MOTION = !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches

// Длительность перехода с учётом prefers-reduced-motion
const motionDuration = (value: number) => (REDUCED_MOTION ? 0.01 : value)

// Кратчайший поворот азимута: 350° -> 10° идут через 0, а не наоборот
const shortestAngle = (from: number, to: number) =>
    ((to - from + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI

// Создаёт режим осмотра модели. camera и scene — сцена 8th Wall (three.js).
// onPinRequest — вход в режим привязки (двойной тап по экрану вне режима);
// обычно это togglePin из ar-scene.ts — он же решает, можно ли включать.
//
// Браузерные жесты страницы (щипок, двойной тап) здесь больше не гасятся:
// это делает глобальная защита (src/page-gestures.ts + CSS в index.html),
// а канвас с touch-action: none не отдаёт браузеру панорамирование/зум.
export const createPinMode = ({
    camera,
    scene,
    onPinRequest,
    getBackground,
}: {
    camera: THREE.PerspectiveCamera
    scene: THREE.Scene
    onPinRequest?: () => void
    getBackground?: () => THREE.Texture | null
}) => {
    injectStyles('pin-mode', STYLES)

    // Затемнение фона AR-камеры (сценный квад, см. pin-veil.ts): DOM-подложка
    // затемнила бы и модель — она рисуется в том же канвасе. Если у объекта
    // есть HDRI, после затемнения фоном проявляется она.
    const veil = createPinVeil({ scene, getBackground })

    // Подсказка (общая с ar-scene.ts)
    const hintEl = document.createElement('div')
    hintEl.className = 'pin-hint'
    hintEl.setAttribute('role', 'status')
    document.body.appendChild(hintEl)

    // Мини-демо жестов
    const demoEl = createDemoElement()
    document.body.appendChild(demoEl)

    const orbit = createOrbitCamera({ camera })

    let mode: PinPhase = 'off'

    // Текущий handler маркера (модель, габариты, поза маркера, земля)
    let handler: MarkerHandler | null = null
    let target: THREE.Object3D | null = null

    // Объект, выделенный двойным тапом, и все верхние узлы модели
    let selectedNode: THREE.Object3D | null = null
    let visibleFacades: MeshFacadeController | null = null
    let topNodes: THREE.Object3D[] = []

    // Мировая точка, в которую встал центр модели при выравнивании:
    // смена фасада ставит новую модель сюда же, чтобы картинка не уезжала
    const homeCenter = new THREE.Vector3()

    // ── Анимации ──────────────────────────────────────────────────────────
    let modelAnim: ModelAnimation | null = null
    let camAnim: CameraAnimation | null = null
    let onReturned: (() => void) | null = null

    // Склейка камеры на границах режима: движок 8th Wall каждый кадр пишет в
    // камеру позу телефона, поэтому в первом кадре входа она рывком доворачивалась
    // в центр модели, а на возврате мгновенно телепортировалась к телефону — на
    // экране модель «перепрыгивала» ещё до плавной анимации. camBlend хранит позу,
    // которую пользователь видел в момент смены режима: камера доезжает от неё
    // к позе модуля (вход) или к позе телефона (возврат) за то же время.
    let camBlend: CameraBlend | null = null

    const qTmp = new THREE.Quaternion()
    const quatTmp = new THREE.Quaternion()
    const offsetTmp = new THREE.Vector3()
    const scaleTmp = new THREE.Vector3()
    const posTmp = new THREE.Vector3()
    const boxTmp = new THREE.Box3()
    const sizeTmp = new THREE.Vector3()
    const ndcTmp = new THREE.Vector2()
    const raycaster = new THREE.Raycaster()

    // ── Жесты ─────────────────────────────────────────────────────────────
    const pointers = new Map<number, { x: number; y: number }>()
    let tapCandidate: TapCandidate | null = null
    let lastTap: { x: number; y: number; time: number } | null = null
    let pinchDistance: number | null = null
    // Пределы вертикального сдвига точки осмотра (мировая Y), задаются при входе
    let panMinY = -Infinity
    let panMaxY = Infinity
    // Центр и предел горизонтального сдвига (мировые XZ)
    const panCenter = new THREE.Vector3()
    let panRadius = Infinity
    const panRight = new THREE.Vector3()

    let hintTimer: ReturnType<typeof setTimeout> | null = null
    let demoTimer: ReturnType<typeof setTimeout> | null = null

    // Плашка-подсказка; duration = 0 — не скрывать автоматически
    const hint = (text: string, duration = HINT_DURATION) => {
        hideDemo()
        hintEl.textContent = text
        hintEl.classList.add('pin-hint--visible')
        clearTimeout(hintTimer ?? undefined)
        if (duration > 0) {
            hintTimer = setTimeout(() => hintEl.classList.remove('pin-hint--visible'), duration)
        }
    }

    const hideHint = () => {
        clearTimeout(hintTimer ?? undefined)
        hintEl.classList.remove('pin-hint--visible')
    }

    // Мини-демо жестов: проигрывается заново на каждое включение и гаснет
    // само. Перезапуск — снятием класса с форсированным reflow, иначе браузер
    // не начнёт анимацию заново.
    const showDemo = () => {
        hideHint()
        demoEl.classList.remove('pin-demo--run')
        void demoEl.offsetWidth
        demoEl.classList.add('pin-demo--run')
        clearTimeout(demoTimer ?? undefined)
        demoTimer = setTimeout(hideDemo, DEMO_STAGE * DEMO_STAGES.length)
    }

    const hideDemo = () => {
        clearTimeout(demoTimer ?? undefined)
        demoEl.classList.remove('pin-demo--run')
    }

    // ── Анимация камеры ───────────────────────────────────────────────────

    const updateCameraAnimation = (delta: number) => {
        if (!camAnim) return
        camAnim.time += delta
        const u = easeInOutCubic(Math.min(camAnim.time / camAnim.duration, 1))
        const { from, to } = camAnim
        orbit.setAngles(
            THREE.MathUtils.lerp(from.azimuth, to.azimuth, u),
            THREE.MathUtils.lerp(from.polar, to.polar, u),
        )
        orbit.setDistance(THREE.MathUtils.lerp(from.distance, to.distance, u))
        orbit.pivot.lerpVectors(from.pivot, to.pivot, u)
        if (camAnim.time >= camAnim.duration) camAnim = null
    }

    // Плавный перелёт орбиты: углы, дистанция и точка интереса
    const startCameraAnimation = (to: OrbitPose, duration: number) => {
        const from = {
            azimuth: orbit.getAzimuth(),
            polar: orbit.getPolar(),
            distance: orbit.getDistance(),
            pivot: orbit.pivot.clone(),
        }
        camAnim = {
            time: 0,
            duration: Math.max(0.01, duration),
            from,
            to: {
                azimuth: from.azimuth + shortestAngle(from.azimuth, to.azimuth),
                polar: to.polar,
                distance: to.distance,
                pivot: to.pivot.clone(),
            },
        }
    }

    // Поза камеры, которую сейчас видит пользователь: движок пишет позу
    // телефона, но наш модуль мог уже подвинуть камеру. С неё начинается
    // склейка на границе режима, чтобы картинка не прыгала.
    const snapshotCamera = (): CameraSnapshot => {
        camera.updateMatrixWorld(true)
        return {
            position: camera.position.clone(),
            quaternion: camera.quaternion.clone(),
        }
    }

    // Склейка позы на границах режима. from — снимок позы, которую пользователь
    // видел в момент смены режима, а текущая поза камеры — цель (её поставила
    // орбита при входе или движок при возврате). Камера доводится от снимка к
    // цели за время перехода, поэтому кадр не перескакивает: без этого вход
    // рывком доворачивал камеру в центр модели, а возврат мгновенно
    // телепортировал вид к телефону — на экране «прыгала» модель.
    const applyCameraBlend = (delta: number) => {
        if (!camBlend) return
        camBlend.time += delta
        const u = easeInOutCubic(Math.min(camBlend.time / camBlend.duration, 1))
        if (u < 1) {
            posTmp.copy(camera.position)
            quatTmp.copy(camera.quaternion)
            camera.position.lerpVectors(camBlend.from.position, posTmp, u)
            camera.quaternion.slerpQuaternions(camBlend.from.quaternion, quatTmp, u)
        }
        if (camBlend.time >= camBlend.duration) camBlend = null
        camera.updateMatrixWorld()
    }

    // ── Оси, рамка модели и выделение объектов ────────────────────────────

    // Убираем полный наклон модели относительно листа, чтобы в осмотре
    // её исходная вертикаль совпадала с вертикалью мира.
    const alignQuaternion = () =>
        handler?.currentModelRoot?.quaternion.clone().invert() ?? new THREE.Quaternion()

    // Верхние узлы модели — «объекты» glTF (Main, MainGlass, Ground, …).
    // Их и выделяет двойной тап. Если у модели один корень с несколькими
    // детьми (частая обёртка экспорта), объектами считаются его дети.
    const collectTopNodes = (): THREE.Object3D[] => {
        const root = handler?.currentModelRoot
        if (!root) return []
        const withMesh = (nodes: THREE.Object3D[]) => nodes.filter((child) => {
            // Группа пометок карандаша (pin-sketch.ts) и планировки/слои режима «Этажи» —
            // не части модели: их видимостью управляет floors.ts
            if (child.name === 'pin-sketch' || child.name === FLOORS_NODE) return false
            let hasMesh = false
            child.traverse((node) => {
                if ((node as THREE.Mesh).isMesh) hasMesh = true
            })
            return hasMesh
        })
        let nodes = withMesh(root.children)
        if (nodes.length === 1 && nodes[0].children.length > 1) {
            const children = withMesh(nodes[0].children)
            if (children.length > 1) nodes = children
        }
        return nodes
    }

    // Габариты поддерева в мировых координатах (для выделенного объекта)
    const objectFrame = (node: THREE.Object3D) => {
        if (handler?.anchorGroup) handler.anchorGroup.updateWorldMatrix(true, true)
        boxTmp.setFromObject(node)
        const center = boxTmp.getCenter(new THREE.Vector3())
        const radius = boxTmp.isEmpty()
            ? 1
            : Math.max(boxTmp.getSize(sizeTmp).length() / 2, 0.02)
        return { center, radius }
    }

    // Центр модели в локальных осях anchorGroup (единицах маркера). bbox
    // посчитан при загрузке (applyAnchorTransform уже применён), поэтому
    // запасной путь — измерение живого бокса в мировых координатах.
    const modelLocalCenter = () => {
        const bbox = handler?.currentBbox
        if (bbox) {
            return new THREE.Vector3(bbox.centerX, bbox.centerY, bbox.centerZ ?? bbox.height / 2)
        }
        const center = new THREE.Vector3()
        if (!handler || !target) return center
        target.updateWorldMatrix(true, true)
        boxTmp.setFromObject(handler.currentAppearGroup || target)
        if (boxTmp.isEmpty()) return center
        boxTmp.getCenter(center)
        const scale = target.getWorldScale(scaleTmp).x || 1
        return center.sub(target.position)
            .applyQuaternion(target.quaternion.clone().invert())
            .divideScalar(scale)
    }

    // Рамка всей модели: центр и радиус в мире. Из bbox (не зависит от
    // анимации появления) либо из живого бокса.
    const modelFrame = () => {
        const center = new THREE.Vector3()
        if (!handler || !target) return { center, radius: 1 }
        target.updateWorldMatrix(true, true)
        const scale = target.getWorldScale(scaleTmp).x || 1
        const bbox = handler.currentBbox
        if (bbox) {
            center.set(bbox.centerX, bbox.centerY, bbox.centerZ ?? bbox.height / 2)
                .applyMatrix4(target.matrixWorld)
            const radius = 0.5 * Math.hypot(bbox.width, bbox.depth, bbox.height) * scale
            return { center, radius: Math.max(radius, 0.05) }
        }
        boxTmp.setFromObject(handler.currentAppearGroup || target)
        if (boxTmp.isEmpty()) return { center, radius: 1 }
        boxTmp.getCenter(center)
        return { center, radius: Math.max(boxTmp.getSize(sizeTmp).length() / 2, 0.05) }
    }

    // Полуразмеры габаритной коробки модели в мировых осях для позы
    // quaternion: bbox модели (оси маркера, Z-up) поворачивается
    // выравниванием, по осям берём максимум — AABB повёрнутой коробки.
    // null — габаритов нет (зовущий остаётся на сферической оценке).
    const alignedHalfSize = (quaternion: THREE.Quaternion) => {
        const bbox = handler?.currentBbox
        if (!bbox || !target) return null
        const scale = target.getWorldScale(scaleTmp).x || 1
        const local = new THREE.Vector3()
        const half = new THREE.Vector3()
        for (let i = 0; i < 8; i++) {
            local.set(
                (i & 1) ? bbox.width / 2 : -bbox.width / 2,
                (i & 2) ? bbox.depth / 2 : -bbox.depth / 2,
                (i & 4) ? bbox.height / 2 : -bbox.height / 2,
            ).applyQuaternion(quaternion).multiplyScalar(scale)
            half.set(
                Math.max(half.x, Math.abs(local.x)),
                Math.max(half.y, Math.abs(local.y)),
                Math.max(half.z, Math.abs(local.z)),
            )
        }
        return half
    }

    // Пределы зума от дистанции полного кадра. Пока идёт вход, они ещё
    // включают текущую дистанцию камеры: телефон мог стоять от модели
    // далеко, и жёсткий предел дал бы рывок в начале перелёта. Когда
    // перелёт закончен, пределы сжимаются до стандартных (см. update).
    let lastFit = 1

    const applyLimits = (fit: number) => {
        lastFit = fit
        const min = Math.min(ZOOM_MIN_METERS, fit)
        const max = fit * MAX_FIT_FACTOR
        if (mode === 'in') {
            const distance = orbit.getDistance()
            orbit.setLimits(Math.min(min, distance), Math.max(max, distance))
        } else {
            orbit.setLimits(min, max)
        }
    }

    // Полный кадр для габаритов: дистанция, пределы зума и точка интереса
    const frameTo = (
        { center, radius }: { center: THREE.Vector3; radius: number },
        { animate = true }: { animate?: boolean } = {}
    ) => {
        const fit = orbit.fitDistance(radius)
        applyLimits(fit)
        const to = {
            azimuth: orbit.getAzimuth(),
            polar: orbit.getPolar(),
            distance: fit * MODEL_FIT_MARGIN,
            pivot: center.clone(),
        }
        if (animate) {
            startCameraAnimation(to, motionDuration(FRAME_DURATION))
        } else {
            orbit.setAngles(to.azimuth, to.polar)
            orbit.setDistance(to.distance)
            orbit.pivot.copy(to.pivot)
            orbit.apply()
        }
    }

    const assemblyControls = document.createElement('div')
    assemblyControls.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(100px + env(safe-area-inset-bottom,0px));z-index:105;display:flex;flex-direction:column;gap:6px;max-height:35vh;overflow:auto'
    assemblyControls.style.display = 'none'
    document.body.appendChild(assemblyControls)
    let controlsModel: string | null = null
    // Части сборки, у которых есть что переключать. Одна такая часть листается теми же
    // боковыми стрелками, что и фасады одиночной модели (единый вид); компактные строки —
    // только когда переключаемых частей несколько.
    const switchableParts = () => {
        const assembly = handler?.currentAssembly ? handler.currentModel?.assembly : undefined
        if (!assembly) return []
        return assembly.layers.flatMap(layer => layer.parts
            .filter(part => part.variants.length > 1)
            .map(part => ({ key: assemblyPartKey(layer.id, part.id), part })))
    }
    const syncAssemblyControls = () => {
        assemblyControls.style.display = (mode === 'in' || mode === 'active') && switchableParts().length > 1 ? 'flex' : 'none'
        const id = handler?.currentModelId || null
        if (controlsModel !== id) {assemblyControls.replaceChildren();controlsModel = id}
        if (!handler?.currentAssembly || !handler.currentModel?.assembly) return
        if (!assemblyControls.childElementCount) {
            for (const layer of handler.currentModel.assembly.layers) for (const part of layer.parts) {
                if (part.variants.length < 2) continue
                const key = assemblyPartKey(layer.id,part.id)
                const row = document.createElement('div')
                row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:10px;background:var(--ui-paper);color:var(--ui-ink);box-shadow:var(--ui-shadow-soft)'
                const label = document.createElement('span')
                label.dataset.partKey = key
                for (const direction of [-1,1]) {
                    const button = document.createElement('button')
                    button.type = 'button';button.textContent = direction < 0 ? '◀' : '▶'
                    button.setAttribute('aria-label',`${direction < 0 ? 'Предыдущий' : 'Следующий'} вариант: ${part.label}`)
                    button.style.cssText = 'border:0;background:transparent;color:inherit;padding:8px;touch-action:manipulation'
                    button.addEventListener('click',async () => {
                        const owner = handler
                        if (mode !== 'active' || !owner?.currentAssembly) return
                        const next = stepAssemblyVariant(part,owner.currentAssembly.getSelection()[key],direction)
                        button.disabled = true
                        try {
                            clearSelection({animate:false,silent:true})
                            await owner.selectAssemblyVariant(key,next)
                            if (handler === owner) {topNodes = collectTopNodes();syncAssemblyControls()}
                        } catch { hint('Не удалось загрузить вариант. Повторите.') }
                        finally {button.disabled = false}
                    })
                    if (direction < 0) row.append(button,label); else row.append(button)
                }
                assemblyControls.appendChild(row)
            }
        }
        const selection = handler.currentAssembly.getSelection()
        assemblyControls.querySelectorAll<HTMLElement>('[data-part-key]').forEach(label => {
            const key = label.dataset.partKey!
            for (const layer of handler!.currentModel!.assembly!.layers) for (const part of layer.parts) {
                if (assemblyPartKey(layer.id,part.id) === key) label.textContent = `${part.label} · ${part.variants.find(v => v.id === selection[key])?.label || ''}`
            }
        })
    }
    // Этажи (floors.ts, floors-panel.ts): у сборки — когда выделено здание (слой «Здания»),
    // у одиночной модели — сразу в осмотре
    const floorsAvailable = () => (mode === 'in' || mode === 'active') && !!handler?.currentFloors &&
        (!handler.currentModel?.assembly || selectedNode?.userData.assemblyLayer === 'buildings')
    const floorsPanel = createFloorsPanel({
        getFloors: () => handler?.currentFloors ?? null,
        isAvailable: floorsAvailable,
        canInteract: () => mode === 'active',
        beforeChange: () => elementSelect.clear(),
        onError: message => hint(message),
    })
    const syncFloorsPanel = () => floorsPanel.sync()
    const facadeArrows = document.createElement('div')
    facadeArrows.className = 'pin-facades'
    facadeArrows.setAttribute('role', 'group')
    facadeArrows.setAttribute('aria-label', 'Смена фасада')
    facadeArrows.hidden = true
    const arrowButtons: HTMLButtonElement[] = []
    // Карандаш: пометки поверх зафиксированного вида (pin-sketch.ts)
    const sketch = PIN_SKETCH_ENABLED
        ? createPinSketch({ camera, getRoot: () => handler?.currentModelRoot ?? null })
        : null
    // Выделение элемента одиночным тапом (element-select.ts) — у моделей пакета этажей
    const elementSelect = createElementSelect({
        camera,
        getRoot: () => handler?.currentModelRoot ?? null,
        getContext: () => {
            const elements = handler?.currentModel?.floors?.elements
            return handler && elements ? { object: handler.name, elementsUrl: elements } : null
        },
    })
    const syncFacadeArrows = () => {
        sketch?.setAvailable(mode === 'active')
        syncAssemblyControls()
        syncFloorsPanel()
        const facadesSwitchable = !!visibleFacades && visibleFacades.count > 1 &&
            !(selectedNode && !visibleFacades.isFacadeNode(selectedNode))
        facadeArrows.hidden = !(mode === 'in' || mode === 'active') ||
            !(facadesSwitchable || switchableParts().length === 1)
        arrowButtons.forEach(button => { button.disabled = mode !== 'active' })
    }
    const restoreTopNodes = () => {
        topNodes.forEach(node => { node.visible = true })
        visibleFacades?.applyVisibility(null)
    }
    for (const direction of [-1, 1]) {
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('aria-label', direction < 0 ? 'Предыдущий фасад' : 'Следующий фасад')
        button.title = direction < 0 ? 'Предыдущий фасад' : 'Следующий фасад'
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + (direction < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7') + '"/></svg>'
        button.addEventListener('click', async () => {
            const parts = switchableParts()
            if (mode === 'active' && parts.length === 1 && handler?.currentAssembly) {
                const owner = handler
                const assembly = owner.currentAssembly!
                const { key, part } = parts[0]
                arrowButtons.forEach(item => { item.disabled = true })
                try {
                    clearSelection({ animate: false, silent: true })
                    await owner.selectAssemblyVariant(key, stepAssemblyVariant(part, assembly.getSelection()[key], direction))
                    if (handler === owner) topNodes = collectTopNodes()
                    hideHint(); hideDemo()
                } catch { hint('Не удалось загрузить вариант. Повторите.') }
                finally { syncFacadeArrows() }
                return
            }
            if (mode !== 'active' || !visibleFacades) return
            const selectedFacade = !!selectedNode && visibleFacades.isFacadeNode(selectedNode)
            visibleFacades.step(direction)
            if (selectedFacade) {
                selectedNode = visibleFacades.getActiveNode()
                topNodes.forEach(node => { node.visible = node === selectedNode })
            }
            visibleFacades.applyVisibility(selectedNode)
            hideHint(); hideDemo()
            syncFacadeArrows()
        })
        arrowButtons.push(button)
        facadeArrows.appendChild(button)
    }
    document.body.appendChild(facadeArrows)

    // Снять выделение: вернуть видимость всем верхним узлам и земле
    const clearSelection = (
        { animate = true, silent = false }: { animate?: boolean; silent?: boolean } = {}
    ) => {
        if (!selectedNode) return false
        restoreTopNodes()
        // Снято выделение здания — этажи сворачиваются, здание снова целиком
        elementSelect.clear()
        if (handler?.currentFloors && handler.currentModel?.assembly) void handler.currentFloors.setFloor(null).catch(() => {})
        if (handler?.groundShadow) handler.groundShadow.setVisible(true)
        selectedNode = null
        syncFacadeArrows()
        if (!silent) hint('Двойной тап — выделить объект')
        if (animate) frameTo(modelFrame())
        return true
    }

    // Выделить объект: остальные верхние узлы и земля прячутся, камера
    // перелетает к габаритам объекта (видно только его)
    const selectNode = (node: THREE.Object3D | null) => {
        if (!node || node === selectedNode) return
        selectedNode = node
        topNodes.forEach((item) => { item.visible = item === node })
        visibleFacades?.applyVisibility(selectedNode)
        syncFacadeArrows()
        if (handler?.groundShadow) handler.groundShadow.setVisible(false)
        hint(handler?.currentFloors && node.userData.assemblyLayer === 'buildings'
            ? 'Здание выделено — этажи во вкладке справа. Двойной тап — вернуть всё'
            : 'Выделен объект. Двойной тап — вернуть всю модель')
        frameTo(objectFrame(node))
    }

    const pickVisibleMesh = (x: number, y: number) => {
        const root = handler?.currentModelRoot
        if (!root) return

        // Луч только по видимым мешам: скрытые части не должны ловить тап
        const meshes: THREE.Mesh[] = []
        root.traverseVisible((node) => {
            if ((node as THREE.Mesh).isMesh && node.visible && node.parent?.name !== 'pin-sketch') {
                meshes.push(node as THREE.Mesh)
            }
        })
        ndcTmp.set(
            (x / window.innerWidth) * 2 - 1,
            -(y / window.innerHeight) * 2 + 1,
        )
        camera.updateMatrixWorld()
        raycaster.setFromCamera(ndcTmp, camera)
        return raycaster.intersectObjects(meshes, false)[0]?.object
    }

    // В осмотре двойной тап выделяет верхний узел или возвращает всю модель.
    const onDoubleTap = (x: number, y: number) => {
        if (selectedNode) {
            clearSelection()
            return
        }
        if (topNodes.length < 2) {
            hint('В этой модели один объект — выделять нечего')
            return
        }
        let node = pickVisibleMesh(x, y)
        if (!node) return

        // Поднимаемся к «объекту» модели — верхнему узлу из topNodes
        while (node.parent && !topNodes.includes(node)) node = node.parent
        if (topNodes.includes(node)) selectNode(node)
    }

    // ── Перетаскивание, щипок и тапы ──────────────────────────────────────

    // Двойной тап вне режима (модель ещё на маркере) включает осмотр —
    // это та же кнопка «Привязка к плану» (togglePin в ar-scene.ts)
    const requestPin = () => {
        if (mode === 'off' && typeof onPinRequest === 'function') onPinRequest()
    }

    const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        if (isUiTarget(event.target)) return

        let gesturing = false
        if (mode === 'active') {
            gesturing = true
            hideDemo()
            hideHint()
            // Палец перебивает перелёт камеры: дальше орбита слушает жест
            camAnim = null
        }

        if (pointers.size === 0) {
            tapCandidate = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                time: performance.now(),
                moved: false,
                multi: false,
            }
        } else if (tapCandidate) {
            tapCandidate.multi = true
        }

        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

        if (gesturing && pointers.size === 2) {
            const [a, b] = Array.from(pointers.values())
            pinchDistance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
        }

        // Вне режима тапы только копим: страница и интерфейс работают обычно
        if (gesturing) event.preventDefault()
    }

    const onPointerMove = (event: PointerEvent) => {
        const prev = pointers.get(event.pointerId)
        if (!prev) return
        const current = { x: event.clientX, y: event.clientY }

        if (tapCandidate && tapCandidate.id === event.pointerId) {
            const moved = Math.hypot(current.x - tapCandidate.x, current.y - tapCandidate.y)
            if (moved > TAP_MOVE_PX) tapCandidate.moved = true
        }

        if (mode !== 'active') return

        // Один палец — орбита; два — щипок (зум)
        if (pointers.size === 1) {
            orbit.rotate(current.x - prev.x, current.y - prev.y,
                window.innerWidth, window.innerHeight)
            pointers.set(event.pointerId, current)
        } else if (pointers.size >= 2) {
            const [a0, b0] = Array.from(pointers.values())
            pointers.set(event.pointerId, current)
            const [a, b] = Array.from(pointers.values())
            const distance = Math.hypot(a.x - b.x, a.y - b.y)
            if (pinchDistance && distance > 1) {
                orbit.setDistance(orbit.getDistance() * (pinchDistance / distance))
            }
            pinchDistance = distance
            if (VERTICAL_PAN) {
                // Середина пальцев сдвинулась на dy пикселей — модель едет за
                // пальцами: точка осмотра смещается по вертикали мира на столько
                // же метров в плоскости точки (высота кадра = 2·d·tan(fov/2))
                const dy = (a.y + b.y - a0.y - b0.y) / 2
                const dx = (a.x + b.x - a0.x - b0.x) / 2
                const tanY = Math.abs(1 / (camera.projectionMatrix.elements[5] || 1))
                const metersPerPixel = (2 * orbit.getDistance() * tanY) / Math.max(1, window.innerHeight)
                orbit.pivot.y = THREE.MathUtils.clamp(orbit.pivot.y + dy * metersPerPixel, panMinY, panMaxY)
                // Пальцы вправо — модель вправо: точка осмотра уходит влево по экрану
                panRight.setFromMatrixColumn(camera.matrixWorld, 0).setY(0)
                if (panRight.lengthSq() > 1e-8) {
                    panRight.normalize()
                    orbit.pivot.addScaledVector(panRight, -dx * metersPerPixel)
                    const offX = orbit.pivot.x - panCenter.x, offZ = orbit.pivot.z - panCenter.z
                    const off = Math.hypot(offX, offZ)
                    if (off > panRadius) {
                        orbit.pivot.x = panCenter.x + offX * panRadius / off
                        orbit.pivot.z = panCenter.z + offZ * panRadius / off
                    }
                }
            }
        }

        event.preventDefault()
    }

    // Время тапа берём по моменту нажатия (pointerdown), а не отпускания:
    // длинный палец на экране не должен «съедать» интервал между тапами.
    // onDouble — что делать на двойном тапе: в режиме — выделение, вне — вход
    const registerTap = (
        x: number,
        y: number,
        time: number,
        onDouble: (x: number, y: number) => void,
        onSingle?: (x: number, y: number) => void
    ) => {
        if (lastTap && time - lastTap.time < DOUBLE_TAP_MS &&
            Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_TAP_DIST_PX) {
            lastTap = null
            onDouble(x, y)
            return
        }
        lastTap = { x, y, time }
        onSingle?.(x, y)
    }

    const onPointerUp = (event: PointerEvent) => {
        if (!pointers.has(event.pointerId)) return
        pointers.delete(event.pointerId)
        if (pointers.size < 2) pinchDistance = null

        if (!tapCandidate || tapCandidate.id !== event.pointerId) return
        const tap = tapCandidate
        tapCandidate = null
        // 'in'/'out' — переходы: тапы там не считаем; отменённый жест (перехват
        // курсора, звонок, системный жест) тапом не считаем тоже
        if (event.type === 'pointercancel') return
        if (mode !== 'active' && mode !== 'off') return
        const duration = performance.now() - tap.time
        if (tap.moved || tap.multi || duration >= TAP_MS) return
        registerTap(tap.x, tap.y, tap.time, mode === 'active' ? onDoubleTap : (x, y) => {
            if (pickVisibleMesh(x, y)) requestPin()
        },
            mode === 'active' ? (x, y) => { elementSelect.pick(x, y) } : undefined)
    }

    // Слушатели тапов вешаются один раз и живут всегда: вне режима двойной
    // тап — вход в осмотр, как кнопка «Привязка к плану»
    let attached = false

    const attach = () => {
        if (attached) return
        attached = true
        window.addEventListener('pointerdown', onPointerDown, { passive: false })
        window.addEventListener('pointermove', onPointerMove, { passive: false })
        window.addEventListener('pointerup', onPointerUp)
        window.addEventListener('pointercancel', onPointerUp)
    }

    const detach = () => {
        if (!attached) return
        attached = false
        window.removeEventListener('pointerdown', onPointerDown)
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerUp)
    }

    // Тапы слушаем с самого старта: двойной тап по экрану вне режима —
    // вход в осмотр. Браузерный зум страницы (двойной тап, щипок) погашен
    // глобально: touch-action в index.html + page-gestures.ts
    attach()

    // ── Анимация модели ───────────────────────────────────────────────────

    const updateModelAnimation = (delta: number) => {
        if (!modelAnim) return
        modelAnim.time += delta
        const u = easeInOutCubic(Math.min(modelAnim.time / modelAnim.duration, 1))
        modelAnim.apply(u)
        if (modelAnim.time >= modelAnim.duration) modelAnim = null
    }

    // Ставит модель по осям мира так, чтобы её центр габаритов оказался в
    // worldCenter: позиция anchorGroup компенсирует смещение центра
    const placeModel = (quaternion: THREE.Quaternion, worldCenter: THREE.Vector3) => {
        const item = target!
        const scale = item.getWorldScale(scaleTmp).x || 1
        offsetTmp.copy(modelLocalCenter()).applyQuaternion(quaternion).multiplyScalar(scale)
        item.quaternion.copy(quaternion)
        item.position.copy(worldCenter).sub(offsetTmp)
    }

    // ── Включение и выключение режима ─────────────────────────────────────

    // Мгновенно ставит модель на последнюю позу маркера (если её знаем)
    const snapToMarkerPose = (item: MarkerHandler) => {
        const pose = item?.markerPose
        if (!pose) return
        item.anchorGroup.position.copy(pose.position)
        item.anchorGroup.quaternion.copy(pose.quaternion)
        item.anchorGroup.scale.copy(pose.scale)
    }

    // Включить режим: модель плавно выравнивается по осям мира, камера
    // перелетает в парадный ракурс. Пока идёт переход, жесты не принимаются.
    // Модели нет (ещё грузится) — режим не включается, возвращает false.
    const enable = (nextHandler: MarkerHandler) => {
        if (!nextHandler || !nextHandler.currentModelRoot) return false
        // Тот же handler (повторное включение до конца возврата): модель уже
        // в полёте — не дёргаем её на маркер, а продолжаем из текущей позы
        const sameHandler = handler === nextHandler
        if (mode !== 'off') {
            // Незавершённый возврат отменяется: его колбэк больше не нужен —
            // marker-session.ts снимает свой returningHandler сам (см. togglePin)
            onReturned = null
            camAnim = null
            modelAnim = null
            // Снимаем выделение прежнего захода: иначе выбранный объект
            // остался бы скрытым, а земля — спрятанной
            restoreTopNodes()
            if (handler?.groundShadow) handler.groundShadow.setVisible(true)
            // Модель другого маркера больше не ведётся режимом — ставим её на
            // маркер сразу, иначе она застыла бы между небом и планом
            if (handler && !sameHandler) snapToMarkerPose(handler)
        }

        handler = nextHandler
        target = handler.anchorGroup
        mode = 'in'
        selectedNode = null
        pointers.clear()
        tapCandidate = null
        lastTap = null
        pinchDistance = null

        target.updateMatrixWorld(true)
        const startPosition = target.position.clone()
        const startQuaternion = target.quaternion.clone()
        const startScale = target.scale.clone()
        const scale = startScale.x || 1

        // Центр модели в мире — отсюда идёт переход. Если режим уже владел
        // этой же моделью (повторное включение до конца возврата), ведём её
        // в прежний «дом», а не в точку на полпути между небом и планом
        const localCenter = modelLocalCenter()
        const startCenter = startPosition.clone()
            .add(localCenter.clone().applyQuaternion(startQuaternion).multiplyScalar(scale))
        const worldCenter = sameHandler ? homeCenter.clone() : startCenter.clone()
        homeCenter.copy(worldCenter)

        const qAlign = alignQuaternion()

        // Модель: поворот вокруг центра габаритов и сам центр едут к «дому»
        modelAnim = {
            time: 0,
            duration: motionDuration(ALIGN_DURATION),
            apply: (u) => {
                qTmp.slerpQuaternions(startQuaternion, qAlign, u)
                target!.quaternion.copy(qTmp)
                offsetTmp.copy(localCenter).applyQuaternion(qTmp).multiplyScalar(scale)
                target!.position.lerpVectors(startCenter, worldCenter, u).sub(offsetTmp)
                target!.scale.copy(startScale)
            },
        }

        // Камера: из текущей позы — в «спереди-сбоку, чуть сверху» на
        // дистанцию полного кадра. Пределы зума — уже от габаритов модели.
        // Для входа кадр считаем по углам габаритной коробки выровненной
        // модели (сфера отодвигала камеру дальше нужного); если габаритов
        // нет — прежняя сферическая оценка
        const { radius } = modelFrame()
        orbit.pivot.copy(worldCenter)
        orbit.setLimits(0.05, 1000)
        orbit.fromCamera()
        const entryAzimuth = orbit.getAzimuth() + ENTRY_AZIMUTH_OFFSET
        const half = alignedHalfSize(qAlign)
        // Вертикальный сдвиг — от низа до верха модели
        const halfHeight = half ? half.y : radius
        panMinY = worldCenter.y - halfHeight
        panMaxY = worldCenter.y + halfHeight
        panCenter.copy(worldCenter)
        panRadius = radius * 1.5
        let fit = orbit.fitDistance(radius)
        if (half) {
            boxTmp.min.copy(half).negate()
            boxTmp.max.copy(half)
            fit = orbit.fitBox(boxTmp, { azimuth: entryAzimuth, polar: ENTRY_POLAR })
        }
        applyLimits(fit)
        // Снимок вида до перелёта: камера доезжает из него, а не перескакивает
        camBlend = {
            time: 0,
            duration: motionDuration(ALIGN_DURATION),
            from: snapshotCamera(),
        }
        startCameraAnimation({
            azimuth: entryAzimuth,
            polar: ENTRY_POLAR,
            distance: fit * FIT_MARGIN,
            pivot: worldCenter,
        }, motionDuration(ALIGN_DURATION))

        // Верхние узлы модели — «объекты» для выделения
        topNodes = collectTopNodes()
        visibleFacades = handler.currentFacades
        visibleFacades?.applyVisibility(null)
        syncFacadeArrows()

        attach()
        veil.setVisible(true)
        return true
    }

    // Выключить режим: модель за ALIGN_DURATION улетает на последнюю позу
    // маркера (она может ещё обновляться трекингом), камера сразу отдаётся
    // телефону. Колбэк onReturned — когда возврат закончен.
    const disable = (callback: (() => void) | null = null) => {
        onReturned = callback
        if (mode === 'off') {
            const done = onReturned
            onReturned = null
            if (done) done()
            return
        }
        // Возврат уже идёт: обновляем только колбэк
        if (mode === 'out') return

        // Возврат идёт на всю модель: выделение снимаем
        if (selectedNode) clearSelection({ animate: false, silent: true })

        mode = 'out'
        syncFacadeArrows()
        camAnim = null
        pointers.clear()
        tapCandidate = null
        lastTap = null
        pinchDistance = null

        // Снимок вида в момент выхода: возврат ведёт модель и камеру от него,
        // а не от позы телефона — иначе первый кадр выхода перескакивал бы
        camBlend = {
            time: 0,
            duration: motionDuration(ALIGN_DURATION),
            from: snapshotCamera(),
        }

        const fromPosition = target!.position.clone()
        const fromQuaternion = target!.quaternion.clone()
        const fromScale = target!.scale.clone()

        modelAnim = {
            time: 0,
            duration: motionDuration(ALIGN_DURATION),
            apply: (u) => {
                const pose = handler?.markerPose
                if (!pose) return
                qTmp.slerpQuaternions(fromQuaternion, pose.quaternion, u)
                target!.quaternion.copy(qTmp)
                target!.position.lerpVectors(fromPosition, pose.position, u)
                target!.scale.lerpVectors(fromScale, pose.scale, u)
            },
        }

        veil.setVisible(false)
        hideHint()
        hideDemo()
    }

    const finishReturn = () => {
        mode = 'off'
        elementSelect.clear()
        visibleFacades = null
        syncFacadeArrows()
        handler = null
        target = null
        camBlend = null
        veil.finish()
        const done = onReturned
        onReturned = null
        if (done) done()
    }

    // Пересобрать режим под новую модель (переключение фасада в меню):
    // выравнивание зависит от anchor.rotationY выбранного фасада, поэтому
    // модель ставится по осям мира заново — в ту же мировую точку, где
    // стоял центр прежней (homeCenter), чтобы картинка не уезжала.
    const refresh = () => {
        if (!handler || mode === 'off' || mode === 'out') return
        // Возвращаем видимость узлам прежней модели: она уйдёт в кэш и
        // вернётся на экран уже без выделения
        restoreTopNodes()
        selectedNode = null
        topNodes = collectTopNodes()
        visibleFacades = handler.currentFacades
        visibleFacades?.applyVisibility(null)
        syncFacadeArrows()
        // Выравнивание прежней модели, если оно ещё шло, отменяем: оно ведёт
        // старый поворот (rotationY другого фасада) и спорило бы с placeModel
        modelAnim = null
        if (handler.groundShadow) handler.groundShadow.setVisible(true)
        target!.updateWorldMatrix(true, true)
        placeModel(alignQuaternion(), homeCenter)
        const frame = modelFrame()
        if (mode === 'active') {
            frameTo(frame)
        } else {
            // Перелёт входа уже начат по габаритам прежней модели: его не
            // трогаем, но пределы зума считаем по новой
            applyLimits(orbit.fitDistance(frame.radius))
        }
    }

    // Вызывается каждый кадр из ar-scene.ts: анимации и поза камеры
    const update = (delta: number) => {
        if (mode === 'off') return
        const dt = Math.min(Number(delta) || 0, 0.05)

        // Плавное проявление/растворение затемнения фона
        veil.update(dt)

        if (modelAnim) updateModelAnimation(dt)
        if (camAnim) updateCameraAnimation(dt)

        if (mode === 'in' || mode === 'active') {
            orbit.apply()
            // Склейка: вид доезжает от позы на границе режима к позе орбиты
            applyCameraBlend(dt)
            if (mode === 'in' && !modelAnim && !camAnim) {
                mode = 'active'
                syncFacadeArrows()
                // Перелёт закончен — пределы зума сжимаются до стандартных
                applyLimits(lastFit)
                showDemo()
            }
        } else if (mode === 'out') {
            // Возврат: камера доезжает от позы орбиты к позе телефона,
            // которую движок пишет каждый кадр (иначе вид переключался рывком)
            applyCameraBlend(dt)
            if (!modelAnim) finishReturn()
        }
    }

    const castPosition = new THREE.Vector3()
    const castQuaternion = new THREE.Quaternion()
    const getCastFrame = (): CastSceneFrame => {
        const root = handler?.currentModelRoot
        const parent = root?.parent
        if ((mode !== 'active' && mode !== 'in') || !handler?.currentModelId || !root || !parent) return { v: 1, active: false }
        parent.updateWorldMatrix(true, false)
        camera.getWorldPosition(castPosition)
        camera.getWorldQuaternion(castQuaternion)
        const projection = Math.abs(camera.projectionMatrix.elements[5])
        const angle = Number.isFinite(projection) && projection > 0
            ? THREE.MathUtils.radToDeg(2 * Math.atan(1 / projection)) : camera.fov
        const fov = Number.isFinite(angle) && angle > 0 && angle < 180 ? angle : camera.fov
        let selectionPath: number[] | null = null
        if (selectedNode) {
            const path: number[] = []
            let node: THREE.Object3D | null = selectedNode
            while (node && node !== root && path.length < 32) {
                if (!node.parent) break
                // Планировки этажей грузятся лениво — в номер пути не входят
                const index = node.parent.children.filter(child => child.name !== FLOORS_NODE).indexOf(node)
                if (index < 0) break
                path.unshift(index)
                node = node.parent
            }
            if (node === root) selectionPath = path
        }
        return {
            v: 1,
            active: true,
            marker: handler.name,
            modelId: handler.currentModelId,
            camera: {
                position: [castPosition.x, castPosition.y, castPosition.z],
                quaternion: [castQuaternion.x, castQuaternion.y, castQuaternion.z, castQuaternion.w],
                fov,
                near: camera.near,
                far: camera.far,
            },
            anchorMatrix: Array.from(parent.matrixWorld.elements),
            facadeIndex: handler.currentFacades?.getIndex() ?? null,
            assemblyVariants: handler.currentAssembly?.getSelection(),
            selectionPath,
            floors: handler.currentFloors?.getState() ?? null,
            element: elementSelect.getId(),
        }
    }

    return {
        element: hintEl,
        enable,
        disable,
        update,
        refresh,
        getCastFrame,
        // Пометки карандаша для общего экрана (null — карандаш выключен флагом)
        getCastSketch: () => sketch?.getCastState(handler?.name ?? null, handler?.currentModelId ?? null) ?? null,
        isActive: () => mode === 'active' || mode === 'in',
        hint,
        destroy() {
            // Режим мог быть включён: снимаем слушатели и состояние сразу,
            // не дожидаясь возврата (update() после destroy уже не зовут)
            onReturned = null
            finishReturn()
            detach()
            clearTimeout(hintTimer ?? undefined)
            clearTimeout(demoTimer ?? undefined)
            veil.destroy()
            sketch?.destroy()
            hintEl.remove()
            demoEl.remove()
            facadeArrows.remove()
            assemblyControls.remove()
        },
    }
}
