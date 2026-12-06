// Пометки на модели в режиме осмотра (см. pin-mode.ts).
//
// Кнопка-карандаш открывает панель инструментов и включает рисование: поверх
// экрана встаёт прозрачный слой (для pin-mode это интерфейс, см. UI_SELECTOR),
// поэтому вращение на это время выключено. Рисуем на невидимом «холсте»:
// при открытии карандаша перед моделью встаёт плоскость, параллельная экрану
// (по ближней к камере границе габарита). Каждая точка штриха — пересечение
// луча из камеры с этим холстом, а не с фасадом: линии не рвутся мимо модели
// и не тонут в стенах. Точки хранятся в координатах модели — после закрытия
// панели модель можно вращать, холст с пометками поворачивается вместе с ней.
//
// Инструменты: цвет, толщина, ластик (стирает штрих под пальцем), отмена
// последнего штриха, «стереть всё». Пометки живут, пока открыт осмотр этой
// модели: при выходе из осмотра или смене модели они удаляются.
// На общий экран уходят отдельным каналом при каждом изменении
// (getCastState → cast-controller.ts); на скриншот попадают (это сцена).

import * as THREE from 'three'
import type { Line2 } from 'three/addons/lines/Line2.js'
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { injectStyles } from './ui-styles.js'
import { createStrokeLine, disposeStrokeLine, setStrokePoints, SKETCH_GROUP_NAME } from './sketch-lines.js'
import type { CastSketch } from './cast-protocol.js'

const COLORS = ['#e2333a', '#ffd23f', '#2f80ed', '#111111']
const WIDTHS = [3, 6, 10]
// Минимальный шаг штриха по экрану, px: чаще — лишние точки без пользы
const MIN_STEP_PX = 3
// Радиус ластика по экрану, px
const ERASE_RADIUS_PX = 22
// Предел точек в одном штрихе — дальше начинается новый
const MAX_POINTS = 4000

const STYLES = `
.pin-sketch {position:fixed;inset:0;z-index:104;touch-action:none;cursor:crosshair}
.pin-sketch[hidden] {display:none}
.pin-sketch-toggle {position:fixed;z-index:106;top:calc(50% + 44px);right:calc(12px + env(safe-area-inset-right,0px));width:44px;height:44px;padding:10px;border:0;border-radius:10px;background:var(--ui-paper);color:var(--ui-ink);box-shadow:var(--ui-shadow-soft);touch-action:manipulation;cursor:pointer}
.pin-sketch-toggle[hidden] {display:none}
.pin-sketch-toggle[aria-pressed="true"] {background:#e2333a;color:#fff}
.pin-sketch-toggle svg, .pin-sketch-tools svg {width:100%;height:100%;display:block}
.pin-sketch-tools {position:fixed;z-index:106;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top,0px) + 72px);display:flex;gap:6px;padding:6px;border-radius:12px;background:var(--ui-paper);box-shadow:var(--ui-shadow-soft)}
.pin-sketch-tools[hidden] {display:none}
.pin-sketch-tools button {width:36px;height:36px;padding:7px;border:0;border-radius:8px;background:transparent;color:var(--ui-ink);touch-action:manipulation;cursor:pointer;display:grid;place-items:center}
.pin-sketch-tools button[aria-pressed="true"] {background:rgba(0,0,0,.1)}
.pin-sketch-tools .swatch {width:20px;height:20px;border-radius:50%;box-shadow:0 0 0 1px rgba(0,0,0,.25)}
.pin-sketch-tools .dot {border-radius:50%;background:currentColor}
.pin-sketch-tools .sep {width:1px;margin:4px 2px;background:rgba(0,0,0,.15)}
`

const svg = (path: string) =>
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    `stroke-linecap="round" stroke-linejoin="round">${path}</svg>`

const ICONS = {
    pencil: svg('<path d="M4 20l4-1 11-11-3-3L5 16l-1 4z"/><path d="M14 6l3 3"/>'),
    eraser: svg('<path d="M7 20h11"/><path d="M5 14l8-8 6 6-6 6H9z"/><path d="M9 10l6 6"/>'),
    undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>'),
    trash: svg('<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>'),
}

interface Stroke {
    line: Line2
    points: THREE.Vector3[]
    color: string
    width: number
}

export const createPinSketch = ({
    camera,
    getRoot,
}: {
    camera: THREE.Camera
    getRoot: () => THREE.Object3D | null
}) => {
    injectStyles('pin-sketch', STYLES)

    // ── DOM ───────────────────────────────────────────────────────────────
    const layer = document.createElement('div')
    layer.className = 'pin-sketch'
    layer.hidden = true

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'pin-sketch-toggle'
    toggle.hidden = true
    toggle.setAttribute('aria-pressed', 'false')
    toggle.setAttribute('aria-label', 'Пометки на модели')
    toggle.title = 'Пометки: рисовать на модели'
    toggle.innerHTML = ICONS.pencil

    const tools = document.createElement('div')
    tools.className = 'pin-sketch-tools'
    tools.hidden = true
    tools.setAttribute('role', 'toolbar')
    tools.setAttribute('aria-label', 'Инструменты пометок')

    const makeButton = (label: string, html: string, onClick: () => void) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.title = label
        button.setAttribute('aria-label', label)
        button.innerHTML = html
        button.addEventListener('click', onClick)
        tools.appendChild(button)
        return button
    }

    let colorIndex = 0
    let widthIndex = 1
    let erasing = false

    const colorButtons = COLORS.map((color, index) =>
        makeButton(`Цвет ${index + 1}`, `<span class="swatch" style="background:${color}"></span>`, () => {
            colorIndex = index
            erasing = false
            syncTools()
        }))
    const sep = document.createElement('span')
    sep.className = 'sep'
    tools.appendChild(sep)
    const widthButton = makeButton('Толщина линии', '', () => {
        widthIndex = (widthIndex + 1) % WIDTHS.length
        erasing = false
        syncTools()
    })
    const eraserButton = makeButton('Ластик', ICONS.eraser, () => {
        erasing = !erasing
        syncTools()
    })
    makeButton('Отменить последнюю пометку', ICONS.undo, () => {
        const stroke = strokes.pop()
        if (stroke) {
            disposeStroke(stroke)
            version++
        }
    })
    makeButton('Стереть все пометки', ICONS.trash, () => clearAll())

    const syncTools = () => {
        colorButtons.forEach((button, index) =>
            button.setAttribute('aria-pressed', String(!erasing && index === colorIndex)))
        const size = WIDTHS[widthIndex] + 4
        widthButton.innerHTML =
            `<span class="dot" style="width:${size}px;height:${size}px;color:${COLORS[colorIndex]}"></span>`
        eraserButton.setAttribute('aria-pressed', String(erasing))
    }
    syncTools()

    document.body.append(layer, tools, toggle)

    // ── Штрихи ────────────────────────────────────────────────────────────
    const group = new THREE.Group()
    group.name = SKETCH_GROUP_NAME
    let groupRoot: THREE.Object3D | null = null
    const strokes: Stroke[] = []
    // Растёт при любом изменении пометок — по нему их отправляют на общий экран
    let version = 0

    const resolution = new THREE.Vector2(window.innerWidth, window.innerHeight)
    const onResize = () => {
        resolution.set(window.innerWidth, window.innerHeight)
        strokes.forEach((stroke) => (stroke.line.material as LineMaterial).resolution.copy(resolution))
    }
    window.addEventListener('resize', onResize)

    const disposeStroke = (stroke: Stroke) => disposeStrokeLine(stroke.line)

    const clearAll = () => {
        if (!strokes.length) return
        while (strokes.length) disposeStroke(strokes.pop()!)
        version++
    }

    // Группа пометок живёт внутри корня модели: вращается и масштабируется с ней
    const ensureGroup = (root: THREE.Object3D) => {
        if (groupRoot === root) return
        clearAll()
        groupRoot?.remove(group)
        root.add(group)
        groupRoot = root
    }

    const flatten = (stroke: Stroke) => stroke.points.flatMap((p) => [p.x, p.y, p.z])

    const setPositions = (stroke: Stroke) => {
        setStrokePoints(stroke.line, flatten(stroke))
        version++
    }

    const newStroke = (): Stroke => {
        const color = COLORS[colorIndex]
        const width = WIDTHS[widthIndex]
        const line = createStrokeLine(color, width, resolution)
        group.add(line)
        const stroke: Stroke = { line, points: [], color, width }
        strokes.push(stroke)
        return stroke
    }

    // Состояние для общего экрана: координаты округлены до 0,1 мм модели
    const round = (n: number) => Math.round(n * 10000) / 10000
    const getCastState = (marker: string | null, modelId: string | null): CastSketch => ({
        v: 1,
        version,
        marker,
        modelId,
        strokes: strokes
            .filter((stroke) => stroke.points.length > 0)
            .map((stroke) => ({ c: stroke.color, w: stroke.width, p: flatten(stroke).map(round) })),
    })

    // ── Попадание пальца в модель ─────────────────────────────────────────
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    const normal = new THREE.Vector3()

    // Холст: плоскость, параллельная экрану, перед ближней к камере точкой модели
    // в кадре — линии всегда лежат перед моделью и не проходят сквозь неё.
    // Ближнюю точку ищем сеткой лучей по экрану; участок (слой сборки «ground»)
    // не считается — иначе холст прилипал бы к земле у нижнего края кадра.
    // Холст — всегда между камерой и моделью: при сильном приближении он
    // ставится вплотную к фасаду (а не на фиксированном отступе от камеры,
    // из-за которого линии уходили за модель).
    let canvasPlane: THREE.Plane | null = null
    const GRID = 5
    const isGround = (node: THREE.Object3D) => {
        for (let item: THREE.Object3D | null = node; item; item = item.parent) if (item.userData.assemblyLayer === 'ground') return true
        return false
    }
    const placeCanvas = (root: THREE.Object3D, x: number, y: number) => {
        const meshes: THREE.Object3D[] = []
        root.traverseVisible((node) => {
            if ((node as THREE.Mesh).isMesh && node.parent !== group && !isGround(node)) meshes.push(node)
        })
        camera.getWorldDirection(normal)
        const eye = camera.getWorldPosition(new THREE.Vector3())
        const near = (camera as THREE.PerspectiveCamera).near || 0.01
        let depth = Infinity
        const probe = (px: number, py: number) => {
            raycaster.setFromCamera(ndc.set(px, py), camera)
            const hit = raycaster.intersectObjects(meshes, false)[0]
            if (hit) depth = Math.min(depth, hit.point.clone().sub(eye).dot(normal))
        }
        for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) probe(-1 + 2 * (i + 0.5) / GRID, -1 + 2 * (j + 0.5) / GRID)
        probe((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1)
        if (!Number.isFinite(depth) || depth <= 0) {
            const box = new THREE.Box3()
            for (const mesh of meshes) box.expandByObject(mesh)
            depth = box.isEmpty() ? 1 : box.getCenter(new THREE.Vector3()).sub(eye).dot(normal)
        }
        depth = Math.max(Math.min(depth * 0.97, depth - near * 0.02), near * 1.02)
        canvasPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.clone().negate(), eye.addScaledVector(normal, depth))
    }

    const pick = (x: number, y: number): THREE.Vector3 | null => {
        const root = getRoot()
        if (!root) return null
        ensureGroup(root)
        camera.updateMatrixWorld()
        root.updateMatrixWorld()
        if (!canvasPlane) placeCanvas(root, x, y)
        ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1)
        raycaster.setFromCamera(ndc, camera)
        const world = raycaster.ray.intersectPlane(canvasPlane!, new THREE.Vector3())
        return world ? root.worldToLocal(world) : null
    }

    // ── Ластик: штрих, точка которого рядом с пальцем на экране ───────────
    const screenTmp = new THREE.Vector3()
    const eraseAt = (x: number, y: number) => {
        if (!groupRoot) return
        groupRoot.updateMatrixWorld()
        for (let i = strokes.length - 1; i >= 0; i--) {
            const near = strokes[i].points.some((p) => {
                screenTmp.copy(p).applyMatrix4(groupRoot!.matrixWorld).project(camera)
                const sx = (screenTmp.x + 1) / 2 * window.innerWidth
                const sy = (1 - screenTmp.y) / 2 * window.innerHeight
                return screenTmp.z < 1 && Math.hypot(sx - x, sy - y) < ERASE_RADIUS_PX
            })
            if (near) {
                disposeStroke(strokes[i])
                strokes.splice(i, 1)
                version++
            }
        }
    }

    // ── Рисование ─────────────────────────────────────────────────────────
    const drawing = new Map<number, { stroke: Stroke | null; x: number; y: number }>()

    const extend = (pointerId: number, x: number, y: number) => {
        const state = drawing.get(pointerId)
        if (!state) return
        if (erasing) {
            eraseAt(x, y)
            return
        }
        if (state.stroke && Math.hypot(x - state.x, y - state.y) < MIN_STEP_PX) return
        const point = pick(x, y)
        state.x = x
        state.y = y
        if (!point) {
            state.stroke = null // мимо модели — разрыв штриха
            return
        }
        if (!state.stroke || state.stroke.points.length >= MAX_POINTS) state.stroke = newStroke()
        state.stroke.points.push(point)
        setPositions(state.stroke)
    }

    layer.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        layer.setPointerCapture?.(event.pointerId)
        // Первый палец — холст заново под текущий вид
        if (!drawing.size) canvasPlane = null
        drawing.set(event.pointerId, { stroke: null, x: event.clientX, y: event.clientY })
        extend(event.pointerId, event.clientX, event.clientY)
    }, { passive: false })
    layer.addEventListener('pointermove', (event) => {
        if (!drawing.has(event.pointerId)) return
        event.preventDefault()
        extend(event.pointerId, event.clientX, event.clientY)
    }, { passive: false })
    const end = (event: PointerEvent) => { drawing.delete(event.pointerId) }
    layer.addEventListener('pointerup', end)
    layer.addEventListener('pointercancel', end)

    // ── Режимы ────────────────────────────────────────────────────────────
    let open = false
    let available = false

    // Открыто — рисуем (вращение выключено); закрыто — пометки остаются,
    // модель снова вращается
    const setOpen = (value: boolean) => {
        open = value && available
        toggle.setAttribute('aria-pressed', String(open))
        tools.hidden = !open
        layer.hidden = !open
        drawing.clear()
        // Новый холст — под текущий вид: ставится при первом касании
        canvasPlane = null
    }

    toggle.addEventListener('click', () => setOpen(!open))

    return {
        // Кнопка — только в осмотре; при выходе пометки удаляются
        setAvailable(value: boolean) {
            if (available === value) return
            available = value
            toggle.hidden = !value
            if (!value) {
                setOpen(false)
                clearAll()
                groupRoot?.remove(group)
                groupRoot = null
            }
        },
        isDrawing: () => open,
        getCastState,
        destroy() {
            window.removeEventListener('resize', onResize)
            clearAll()
            groupRoot?.remove(group)
            layer.remove()
            tools.remove()
            toggle.remove()
        },
    }
}
