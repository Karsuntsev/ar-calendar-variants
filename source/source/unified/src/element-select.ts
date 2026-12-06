// Выделение элемента модели, как в Blender: тап — элемент под пальцем обводится
// оранжевым контуром с лёгкой заливкой, снизу — панель свойств (из IFC) и правки.
// Элементы известны только моделям из пакета этажей: в вершинах GLB лежит номер
// элемента (атрибут _element, tools/ifc-to-glb/ar_sections.py), свойства — в
// таблице elements.json. Правки хранит сервер AR (__cast/remarks, cast-server.mjs).
import * as THREE from 'three'
import { CAST_API } from './cast-protocol.js'
import { injectStyles } from './ui-styles.js'

interface ElementInfo {
    g: string; c: string; n?: string; t?: string; s?: string; m?: string; num?: string
    p?: Record<string, number | string | boolean>
}
interface Remark { id: string; at: string; author: string; text: string; status: string; statusBy?: string; element: { g: string } }
// Статусы задач Контура (Tasks37.cs): правка, принятая в работу, движется по ним
const REMARK_STATUS: Record<string, string> = {
    new: 'Новая', todo: 'Задача поставлена', wip: 'В работе', review: 'На проверке', retake: 'Доработка', done: 'Исправлено',
}
export interface ElementSelectContext {
    object: string
    elementsUrl: string
}

const OUTLINE = 0xff8a00
const AUTHOR_KEY = 'ar-remark-author'
const CLASS_LABELS: Record<string, string> = {
    IfcWall: 'Стена', IfcWallStandardCase: 'Стена', IfcSlab: 'Перекрытие', IfcColumn: 'Колонна', IfcBeam: 'Балка',
    IfcWindow: 'Окно', IfcDoor: 'Дверь', IfcCurtainWall: 'Витраж', IfcPlate: 'Панель витража',
    IfcMember: 'Профиль', IfcRailing: 'Ограждение', IfcStair: 'Лестница', IfcStairFlight: 'Лестничный марш',
    IfcRoof: 'Кровля', IfcCovering: 'Отделка', IfcSpace: 'Помещение', IfcSanitaryTerminal: 'Сантехприбор',
    IfcWasteTerminal: 'Трап', IfcFlowTerminal: 'Оборудование', IfcFurniture: 'Мебель',
    IfcBuildingElementProxy: 'Элемент', IfcFooting: 'Фундамент',
}
const PROP_LABELS: Record<string, string> = {
    NetArea: 'Площадь, м²', GrossArea: 'Площадь брутто, м²', NetFloorArea: 'Площадь пола, м²',
    GrossFloorArea: 'Площадь пола брутто, м²', NetVolume: 'Объём, м³', GrossVolume: 'Объём брутто, м³',
    Length: 'Длина', Width: 'Ширина', Height: 'Высота', Depth: 'Глубина', Thickness: 'Толщина',
    FireRating: 'Огнестойкость', IsExternal: 'Наружный', LoadBearing: 'Несущий', Reference: 'Марка',
}

const STYLES = `
.el-panel{position:fixed;left:50%;bottom:calc(12px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);
 width:min(420px,calc(100vw - 24px));max-height:52vh;overflow:auto;z-index:110;padding:14px 16px 12px;border-radius:16px;
 background:var(--ui-paper);color:var(--ui-ink);box-shadow:var(--ui-shadow);font-size:13px;line-height:1.35}
.el-panel[hidden]{display:none}
.el-panel__head{display:flex;align-items:flex-start;gap:8px}
.el-panel__title{flex:1;font-weight:600;font-size:15px}
.el-panel__class{font-size:11px;color:var(--ui-ink-soft);margin-top:2px}
.el-panel__close{border:0;background:transparent;font-size:20px;line-height:1;padding:2px 6px;color:inherit}
.el-panel dl{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:10px 0 0}
.el-panel dt{color:var(--ui-ink-soft)}.el-panel dd{margin:0;overflow-wrap:anywhere}
.el-panel h4{margin:14px 0 6px;font-size:12px;font-weight:600}
.el-panel__remark{padding:6px 8px;margin:4px 0;border-left:3px solid #ff8a00;background:rgba(255,138,0,.08);border-radius:4px}
.el-panel__meta{font-size:11px;color:var(--ui-ink-soft)}
.el-panel textarea,.el-panel input{width:100%;box-sizing:border-box;border:1px solid #dedcdf;border-radius:8px;padding:8px;
 font:inherit;margin:4px 0;background:#fff;color:#141414}
.el-panel textarea{min-height:64px;resize:vertical}
.el-panel__send{border:0;border-radius:9px;padding:9px 14px;background:#BD1A22;color:#fff;font:inherit;font-weight:600}
.el-panel__send:disabled{opacity:.5}
.el-panel__status{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:9px;background:rgba(20,20,20,.07);font-weight:600}
.el-panel__status--wip,.el-panel__status--review{background:rgba(255,138,0,.16);color:#b55f00}
.el-panel__status--retake{background:rgba(189,26,34,.12);color:#BD1A22}
.el-panel__status--done{background:rgba(40,140,60,.14);color:#2a7a3a}
.el-panel__state{font-size:11px;color:var(--ui-ink-soft);margin-left:8px}
`

// Подсветка: треугольники элемента (≥2 вершины с его номером) — заливка и рёбра
export function buildElementHighlight(mesh: THREE.Mesh, id: number): THREE.Group | null {
    const geometry = mesh.geometry
    const ids = geometry.getAttribute('_element')
    const position = geometry.getAttribute('position')
    const index = geometry.getIndex()
    const count = index ? index.count : position.count
    const positions: number[] = []
    const vertex = (k: number) => index ? index.getX(k) : k
    for (let k = 0; k < count; k += 3) {
        const a = vertex(k), b = vertex(k + 1), c = vertex(k + 2)
        const hits = Number(Math.round(ids.getX(a)) === id) + Number(Math.round(ids.getX(b)) === id) + Number(Math.round(ids.getX(c)) === id)
        if (hits < 2) continue
        for (const v of [a, b, c]) positions.push(position.getX(v), position.getY(v), position.getZ(v))
    }
    if (!positions.length) return null
    const sub = new THREE.BufferGeometry()
    sub.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    const planes = material?.clippingPlanes || null
    const fill = new THREE.Mesh(sub, new THREE.MeshBasicMaterial({
        color: OUTLINE, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, clippingPlanes: planes,
    }))
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(sub, 25), new THREE.LineBasicMaterial({
        color: OUTLINE, clippingPlanes: planes,
    }))
    fill.renderOrder = edges.renderOrder = 10
    const group = new THREE.Group()
    group.name = 'element-highlight'
    group.add(fill, edges)
    mesh.add(group)
    return group
}

export function createElementSelect({ camera, getRoot, getContext }: {
    camera: THREE.Camera
    getRoot: () => THREE.Object3D | null
    getContext: () => ElementSelectContext | null
}) {
    injectStyles('element-select', STYLES)
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    const tables = new Map<string, Promise<ElementInfo[]>>()
    let highlight: THREE.Group | null = null
    let selected: { id: number; info: ElementInfo | null; context: ElementSelectContext } | null = null

    const panel = document.createElement('div')
    panel.className = 'el-panel'
    panel.hidden = true
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', 'Свойства элемента')
    document.body.appendChild(panel)

    const loadTable = (url: string) => {
        let promise = tables.get(url)
        if (!promise) {
            promise = fetch(url).then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
                .then((data: { elements?: ElementInfo[] }) => data.elements || [])
                .catch((error: unknown) => { tables.delete(url); throw error })
            tables.set(url, promise)
        }
        return promise
    }

    // Отсечённое плоскостями этажа не должно ловить тап
    const visibleAfterClipping = (hit: THREE.Intersection) => {
        const material = (hit.object as THREE.Mesh).material
        const planes = (Array.isArray(material) ? material[0] : material)?.clippingPlanes
        return !planes || planes.every(plane => plane.distanceToPoint(hit.point) >= -1e-4)
    }

    const clearHighlight = () => {
        if (!highlight) return
        highlight.removeFromParent()
        highlight.traverse(child => {
            const item = child as THREE.Mesh
            item.geometry?.dispose()
            ;(item.material as THREE.Material | undefined)?.dispose()
        })
        highlight = null
    }

    const buildHighlight = (mesh: THREE.Mesh, id: number) => {
        highlight = buildElementHighlight(mesh, id)
    }

    const text = (value: string) => value.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
    const formatValue = (key: string, value: number | string | boolean) =>
        typeof value === 'boolean' ? (value ? 'да' : 'нет') :
        typeof value === 'number' && /^(Length|Width|Height|Depth|Thickness)$/.test(key) ? `${value} м` : String(value)

    const renderPanel = async () => {
        if (!selected) { panel.hidden = true; return }
        const { info, context } = selected
        const rows: [string, string][] = []
        if (info?.num) rows.push(['Номер', info.num])
        if (info?.t) rows.push(['Тип', info.t])
        if (info?.s) rows.push(['Этаж', info.s])
        if (info?.m) rows.push(['Материал', info.m])
        for (const [key, value] of Object.entries(info?.p || {})) rows.push([PROP_LABELS[key] || key, formatValue(key, value)])
        const title = info?.n || CLASS_LABELS[info?.c || ''] || 'Элемент'
        panel.innerHTML = `
<div class="el-panel__head"><div style="flex:1"><div class="el-panel__title">${text(title)}</div>
<div class="el-panel__class">${text(CLASS_LABELS[info?.c || ''] || info?.c || '')}</div></div>
<button type="button" class="el-panel__close" aria-label="Закрыть">×</button></div>
${rows.length ? `<dl>${rows.map(([k, v]) => `<dt>${text(k)}</dt><dd>${text(v)}</dd>`).join('')}</dl>` : ''}
<h4>Правки</h4><div class="el-panel__remarks"><div class="el-panel__meta">Загрузка…</div></div>
<input class="el-panel__author" placeholder="Ваше имя" maxlength="60">
<textarea class="el-panel__text" placeholder="Что исправить в этом элементе?" maxlength="2000"></textarea>
<button type="button" class="el-panel__send">Отправить правку</button><span class="el-panel__state"></span>`
        panel.hidden = false
        const author = panel.querySelector<HTMLInputElement>('.el-panel__author')!
        try { author.value = localStorage.getItem(AUTHOR_KEY) || '' } catch { /* хранилище недоступно */ }
        if (author.value) author.hidden = true
        panel.querySelector('.el-panel__close')!.addEventListener('click', () => clear())
        panel.querySelector('.el-panel__send')!.addEventListener('click', () => void send())
        await showRemarks(context, info)
    }

    const showRemarks = async (context: ElementSelectContext, info: ElementInfo | null) => {
        const box = panel.querySelector('.el-panel__remarks')
        if (!box) return
        try {
            const response = await fetch(`${CAST_API}remarks?object=${encodeURIComponent(context.object)}`, { cache: 'no-store' })
            const data = await response.json() as { remarks?: Remark[] }
            const mine = (data.remarks || []).filter(r => info && r.element?.g === info.g)
            box.innerHTML = mine.length ? mine.map(r => `<div class="el-panel__remark"><div>${text(r.text)}</div>
<div class="el-panel__meta">${text(r.author)} · ${new Date(r.at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}
<span class="el-panel__status el-panel__status--${text(r.status in REMARK_STATUS ? r.status : 'new')}">${text(REMARK_STATUS[r.status] || REMARK_STATUS.new)}${r.statusBy ? ` · ${text(r.statusBy)}` : ''}</span></div></div>`).join('')
                : '<div class="el-panel__meta">Правок по элементу пока нет</div>'
        } catch { box.innerHTML = '<div class="el-panel__meta">Правки не загрузились — нужна сеть Моспроекта</div>' }
    }

    const send = async () => {
        if (!selected) return
        const { info, context, id } = selected
        const textArea = panel.querySelector<HTMLTextAreaElement>('.el-panel__text')!
        const author = panel.querySelector<HTMLInputElement>('.el-panel__author')!
        const button = panel.querySelector<HTMLButtonElement>('.el-panel__send')!
        const state = panel.querySelector<HTMLElement>('.el-panel__state')!
        const value = textArea.value.trim()
        if (!value) { state.textContent = 'Напишите правку'; return }
        if (!author.value.trim()) { author.hidden = false; author.focus(); state.textContent = 'Укажите имя'; return }
        try { localStorage.setItem(AUTHOR_KEY, author.value.trim()) } catch { /* хранилище недоступно */ }
        button.disabled = true
        state.textContent = 'Отправка…'
        try {
            const response = await fetch(`${CAST_API}remarks`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ object: context.object, author: author.value.trim(), text: value,
                    element: { g: info?.g || '', i: id, c: info?.c || '', n: info?.n || '', s: info?.s || '' } }),
            })
            if (!response.ok) throw new Error(String(response.status))
            textArea.value = ''
            state.textContent = 'Правка сохранена'
            await showRemarks(context, info)
        } catch { state.textContent = 'Не отправилось — проверьте сеть и повторите' }
        finally { button.disabled = false }
    }

    const clear = () => {
        clearHighlight()
        selected = null
        panel.hidden = true
    }

    // Тап: true — под пальцем элемент модели с номером (выделен), false — нет
    const pick = (x: number, y: number) => {
        const root = getRoot()
        const context = getContext()
        if (!root || !context) return false
        // Луч по всем видимым мешам: первое попадание решает — модель без номеров
        // элементов (НПМ, участок) перекрывает то, что за ней, и снимает выделение
        const meshes: THREE.Mesh[] = []
        root.traverseVisible(node => {
            const mesh = node as THREE.Mesh
            if (mesh.isMesh && node.parent?.name !== 'element-highlight' && node.parent?.name !== 'pin-sketch') meshes.push(mesh)
        })
        ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1)
        camera.updateMatrixWorld()
        raycaster.setFromCamera(ndc, camera)
        const hit = raycaster.intersectObjects(meshes, false).find(visibleAfterClipping)
        const mesh = hit?.object as THREE.Mesh | undefined
        if (!hit?.face || !mesh?.geometry.getAttribute('_element')) { clear(); return false }
        const id = Math.round(mesh.geometry.getAttribute('_element').getX(hit.face.a))
        if (selected?.id === id && selected.context.object === context.object) return true
        clearHighlight()
        buildHighlight(mesh, id)
        selected = { id, info: null, context }
        void loadTable(context.elementsUrl).then(table => {
            if (selected?.id !== id) return
            selected.info = table[id] || null
            return renderPanel()
        }).catch(() => { if (selected?.id === id) void renderPanel() })
        return true
    }

    return { pick, clear, isOpen: () => !panel.hidden, getId: () => selected?.id ?? null }
}
