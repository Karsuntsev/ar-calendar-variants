import * as THREE from 'three'
import './fonts.css'
import './cast-screen.css'
import {CAST_API} from './cast-protocol.js'
import type {CastBootstrap, CastCamera, CastRoom, CastSceneFrame, CastSketch} from './cast-protocol.js'
import type {Line2} from 'three/addons/lines/Line2.js'
import type {LineMaterial} from 'three/addons/lines/LineMaterial.js'
import {createStrokeLine, disposeStrokeLine, setStrokePoints, SKETCH_GROUP_NAME} from './sketch-lines.js'
import {loadModelEntry, applyLightScale} from './model-assets.js'
import {FLOORS_NODE} from './floors.js'
import {buildElementHighlight} from './element-select.js'
import {createSunRig} from './sun.js'
import {createEnvironmentManager} from './environment.js'
import {VEIL_COLOR} from './pin-veil.js'
import {createGroundShadow} from './ground-shadow.js'
import type {Buildings, EnvironmentConfig, ModelEntry, ModelOption, ModelRegistry} from './types.js'

const ROOM_KEY = 'mosproekt.ar.cast.screen.v1'
const CAMERA_BLEND_MS = 100
const MAX_MODELS = 2
const baseUrl = new URL(import.meta.env.BASE_URL, location.href)
const canvas = document.querySelector<HTMLCanvasElement>('#cast-canvas')!
const codeElement = document.querySelector<HTMLOutputElement>('#cast-code')!
const statusElement = document.querySelector<HTMLParagraphElement>('#cast-status')!
const progressElement = document.querySelector<HTMLProgressElement>('#cast-progress')!
const retryButton = document.querySelector<HTMLButtonElement>('#cast-retry')!
const fullscreenButton = document.querySelector<HTMLButtonElement>('#cast-fullscreen')!
const phoneAddress = document.querySelector<HTMLParagraphElement>('#cast-phone-address')!

interface ScreenConfig {registry: ModelRegistry; buildings: Buildings; environments: EnvironmentConfig}
interface CameraBlend {from: CastCamera; to: CastCamera; started: number}
interface CastScreenDebug {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer
    readonly room: CastRoom | null
    getFrame(): CastSceneFrame | null
    getEntry(): ModelEntry | null
    getCacheSize(): number
    getPendingCount(): number
}
declare global {interface Window {castScreen?: CastScreenDebug}}

const isRoom = (value: unknown): value is CastRoom => {
    const room = value as Partial<CastRoom> | null
    return !!room && typeof room.id === 'string' && !!room.id &&
        typeof room.viewerToken === 'string' && !!room.viewerToken &&
        typeof room.code === 'string' && /^\d{6}$/.test(room.code)
}
const storedRoom = (): CastRoom | null => {
    try {const value: unknown = JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null');return isRoom(value) ? value : null}
    catch {return null}
}
const saveRoom = (room: CastRoom | null) => {
    try {if (room) sessionStorage.setItem(ROOM_KEY, JSON.stringify(room));else sessionStorage.removeItem(ROOM_KEY)} catch { /* The live session still works without storage. */ }
}
const assetUrl = (value: string) => {
    const url = new URL(value, baseUrl)
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(baseUrl.pathname)) throw new Error('Путь к модели или окружению выходит за пределы приложения')
    return url.href
}
const loadJson = async <T>(url: string): Promise<T> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
        const response = await fetch(url, {cache: 'no-store', signal: controller.signal})
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json() as T
    } finally {clearTimeout(timer)}
}
const finiteArray = (value: unknown, size: number): value is number[] => Array.isArray(value) && value.length === size && value.every(v => typeof v === 'number' && Number.isFinite(v))
const validCamera = (camera: CastCamera | undefined): camera is CastCamera => !!camera &&
    finiteArray(camera.position, 3) && finiteArray(camera.quaternion, 4) &&
    Math.hypot(...camera.quaternion) > 1e-8 && Number.isFinite(camera.fov) && camera.fov > 0 && camera.fov < 180 &&
    Number.isFinite(camera.near) && camera.near > 0 && Number.isFinite(camera.far) && camera.far > camera.near

// Same selectable roots as pin-mode: an export wrapper with several children is unwrapped once.
const topNodes = (root: THREE.Object3D) => {
    const withMesh = (nodes: THREE.Object3D[]) => nodes.filter(child => {
        if (child.name === SKETCH_GROUP_NAME || child.name === FLOORS_NODE) return false
        let found = false
        child.traverse(node => {if ((node as THREE.Mesh).isMesh) found = true})
        return found
    })
    let nodes = withMesh(root.children)
    if (nodes.length === 1 && nodes[0].children.length > 1) {
        const children = withMesh(nodes[0].children)
        if (children.length > 1) nodes = children
    }
    return nodes
}
const disposeEntry = (entry: ModelEntry) => {
    entry.floors?.dispose()
    if (entry.assembly) {entry.assembly.dispose();return}
    entry.modelRoot.removeFromParent()
    entry.mixer?.stopAllAction()
    entry.mixer?.uncacheRoot(entry.modelRoot)
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>()
    entry.modelRoot.traverse(node => {
        const mesh = node as THREE.Mesh
        if (!mesh.isMesh) return
        geometries.add(mesh.geometry)
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            materials.add(material)
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value)
        }
    })
    textures.forEach(texture => texture.dispose())
    materials.forEach(material => material.dispose())
    geometries.forEach(geometry => geometry.dispose())
}

async function start() {
    let retry = () => {location.reload()}
    retryButton.addEventListener('click', () => retry())
    const fail = (message: string, action: () => void) => {
        statusElement.textContent = message
        retry = action
        retryButton.hidden = false
        progressElement.hidden = true
    }
    fullscreenButton.hidden = !document.fullscreenEnabled || typeof document.documentElement.requestFullscreen !== 'function'
    fullscreenButton.addEventListener('click', () => {
        void document.documentElement.requestFullscreen().catch(() => {
            statusElement.textContent = 'Браузер не разрешил полный экран. Модель можно смотреть в обычном окне.'
        })
    })
    if (typeof EventSource === 'undefined') {
        fail('Этот браузер не поддерживает общий экран. Откройте страницу в современном браузере на ТВ или компьютере.', () => location.reload())
        return
    }
    const context = canvas.getContext('webgl2', {alpha: false, antialias: true})
    if (!context) {
        fail('Браузер не поддерживает WebGL 2. Откройте общий экран на компьютере, подключённом к ТВ или проектору.', () => location.reload())
        return
    }

    const renderer = new THREE.WebGLRenderer({canvas, context, antialias: true})
    // Режим «Этажи» режет здание плоскостями (floors.ts) — как на телефоне
    renderer.localClippingEnabled = true
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.AgXToneMapping
    renderer.toneMappingExposure = 1
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.setClearColor(VEIL_COLOR, 1)
    const scene = new THREE.Scene()
    // Светло-серый фон, как в осмотре на телефоне (pin-veil.ts)
    scene.background = new THREE.Color(VEIL_COLOR)
    const camera = new THREE.PerspectiveCamera(45, 1, .01, 1000)
    const anchorGroup = new THREE.Group()
    scene.add(anchorGroup)
    const groundShadow = createGroundShadow()
    anchorGroup.add(groundShadow.object3D)
    const sun = createSunRig({scene})
    sun.lights.directionalLight.shadow.mapSize.set(1024, 1024)
    sun.setAnchor(anchorGroup)
    const environment = createEnvironmentManager({renderer, scene})
    // Пометки карандаша с телефона: группа внутри корня текущей модели
    const sketchGroup = new THREE.Group()
    sketchGroup.name = SKETCH_GROUP_NAME
    const sketchResolution = new THREE.Vector2(innerWidth, innerHeight)
    let sketchLines: Line2[] = []
    let latestSketch: CastSketch | null = null
    let appliedSketchKey = ''
    const resize = () => {
        const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight)
        renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5, 1920 / Math.max(width, height)))
        renderer.setSize(width, height, false)
        camera.aspect = width / height
        camera.updateProjectionMatrix()
        sketchResolution.set(width, height)
        sketchLines.forEach(line => (line.material as LineMaterial).resolution.copy(sketchResolution))
    }
    resize()
    window.addEventListener('resize', resize)

    let room: CastRoom | null = null, stream: EventSource | null = null
    let connected = false, streamOnline = false, pairing = false, forcePairing = false
    let lastFrame: CastSceneFrame | null = null, currentEntry: ModelEntry | null = null, currentKey: string | null = null
    let configPromise: Promise<ScreenConfig> | null = null, config: ScreenConfig | null = null
    let cameraBlend: CameraBlend | null = null, cameraReady = false
    let loadingKey: string | null = null, failure: string | null = null, failedKey: string | null = null
    let lastRoomCheck = 0
    const cache = new Map<string, ModelEntry>(), pending = new Map<string, Promise<ModelEntry>>()
    const selectableNodes = new WeakMap<ModelEntry, THREE.Object3D[]>()
    let appliedEntry: ModelEntry | null = null
    let appliedAnchorMatrix: number[] | null = null
    let appliedFacadeIndex: number | null = null
    let appliedSelection = ''
    // Этажи и выделенный элемент — как на телефоне
    let floorsBusy: ModelEntry | null = null
    let appliedElement: {entry: ModelEntry; id: number | null} | null = null
    let elementHighlights: THREE.Group[] = []
    const clearElement = () => {
        for (const group of elementHighlights) {
            group.removeFromParent()
            group.traverse(child => {
                const item = child as THREE.Mesh
                item.geometry?.dispose()
                ;(item.material as THREE.Material | undefined)?.dispose()
            })
        }
        elementHighlights = []
    }
    const applyElement = (entry: ModelEntry, id: number | null) => {
        if (appliedElement && appliedElement.entry === entry && appliedElement.id === id) return
        clearElement()
        appliedElement = {entry, id}
        if (id === null) return
        const meshes: THREE.Mesh[] = []
        entry.modelRoot.traverse(node => {
            const mesh = node as THREE.Mesh
            if (mesh.isMesh && mesh.geometry.getAttribute('_element')) meshes.push(mesh)
        })
        for (const mesh of meshes) {
            const group = buildElementHighlight(mesh, id)
            if (group) elementHighlights.push(group)
        }
    }
    const sameState = (a: {floor: string | null; layers: string[]; exploded: boolean}, b: typeof a) =>
        a.floor === b.floor && a.exploded === b.exploded && a.layers.length === b.layers.length && a.layers.every(id => b.layers.includes(id))
    const applyFloors = (entry: ModelEntry, frame: CastSceneFrame) => {
        const floors = entry.floors
        if (!floors || floorsBusy === entry) return
        const target = frame.floors ?? {floor: null, layers: [], exploded: false}
        const known = new Set(floors.config.layers.map(layer => layer.id))
        const wanted = {
            floor: floors.config.floors.some(floor => floor.id === target.floor) ? target.floor : null,
            layers: target.layers.filter(id => known.has(id)),
            exploded: target.exploded,
        }
        if (sameState(floors.getState(), wanted)) return
        floorsBusy = entry
        void (async () => {
            const state = floors.getState()
            if (state.exploded !== wanted.exploded) await floors.setExploded(wanted.exploded)
            if (floors.getState().floor !== wanted.floor) await floors.setFloor(wanted.floor)
            for (const layer of floors.config.layers) {
                if (floors.getState().layers.includes(layer.id) !== wanted.layers.includes(layer.id)) await floors.toggleLayer(layer.id)
            }
        })().catch(() => {statusElement.textContent = 'Не удалось загрузить этаж'}).finally(() => {
            floorsBusy = null
            if (currentEntry !== entry) return
            // Новые планировки могли догрузиться — подсветку элемента строим заново
            appliedElement = null
            if (lastFrame) applyFrame(entry, lastFrame)
        })
    }
    let environmentMarker: string | null = null
    const worldScale = new THREE.Vector3(), matrix = new THREE.Matrix4()
    const fromPosition = new THREE.Vector3(), toPosition = new THREE.Vector3(), fromQuaternion = new THREE.Quaternion(), toQuaternion = new THREE.Quaternion()

    const desiredKey = () => lastFrame?.active && lastFrame.marker && lastFrame.modelId ? `${lastFrame.marker}\0${lastFrame.modelId}` : null
    const status = () => {
        document.body.classList.toggle('cast-presenting', !!currentEntry && !forcePairing)
        codeElement.textContent = room?.code || '······'
        if (failure) {statusElement.textContent = failure;return}
        retryButton.hidden = true
        if (loadingKey) return
        progressElement.hidden = true
        if (!streamOnline) statusElement.textContent = currentEntry ? 'Переподключение к локальному серверу…' : 'Ожидание подключения к локальному серверу…'
        else if (!connected) statusElement.textContent = currentEntry ? `Код экрана ${room?.code || ''} · Подключите телефон в настройках AR-приложения.` : 'Введите этот код в настройках AR-приложения на телефоне.'
        else if (!lastFrame?.active) statusElement.textContent = 'Откройте осмотр модели на телефоне.'
        else {
            const title = config?.buildings[lastFrame.marker || '']?.name || currentEntry?.option.label || 'Модель'
            const facade = currentEntry?.facades?.getLabel()
            statusElement.textContent = facade ? `${title} · Фасад ${facade}` : `${title} · Управление с телефона`
        }
    }
    const configs = () => {
        configPromise ??= Promise.all([
            loadJson<ModelRegistry>(assetUrl('config/models.json')),
            loadJson<Buildings>(assetUrl('config/buildings.json')),
            loadJson<EnvironmentConfig>(assetUrl('config/environments.json')),
        ]).then(([rawRegistry, buildings, rawEnvironments]) => {
            const registry: ModelRegistry = {}
            for (const [marker, models] of Object.entries(rawRegistry)) registry[marker] = models.map(model => ({...model, url: assetUrl(model.url),
                assembly: model.assembly ? {...model.assembly,layers:model.assembly.layers.map(layer => ({...layer,parts:layer.parts.map(part => ({...part,variants:part.variants.map(variant => ({...variant,url:assetUrl(variant.url)}))}))}))} : undefined,
                // Пути планировок этажей — от адреса сайта, а не страницы экрана
                floors: model.floors ? {...model.floors, elements: model.floors.elements ? assetUrl(model.floors.elements) : undefined,
                    floors: model.floors.floors.map(floor => ({...floor,url:assetUrl(floor.url)})),
                    layers: model.floors.layers.map(layer => ({...layer,url:assetUrl(layer.url)}))} : undefined}))
            const set = (value: {day?: string; night?: string} | undefined) => value ? {day: value.day ? assetUrl(value.day) : undefined, night: value.night ? assetUrl(value.night) : undefined} : undefined
            const environments: EnvironmentConfig = {default: set(rawEnvironments.default), buildings: Object.fromEntries(Object.entries(rawEnvironments.buildings || {}).map(([marker, value]) => [marker, set(value)!]))}
            config = {registry, buildings, environments}
            environment.setConfig(environments)
            environment.preloadDefault()
            return config
        })
        return configPromise
    }
    const prune = () => {
        for (const [key, entry] of cache) {
            if (cache.size <= MAX_MODELS) break
            if (key === currentKey || key === desiredKey()) continue
            cache.delete(key)
            disposeEntry(entry)
        }
    }
    const cameraPose = (): CastCamera => ({position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov, near: camera.near, far: camera.far})
    const updateCamera = (pose: CastCamera) => {
        if (!cameraReady) {
            camera.position.fromArray(pose.position)
            camera.quaternion.fromArray(pose.quaternion).normalize()
            camera.fov = pose.fov;camera.near = pose.near;camera.far = pose.far
            camera.updateProjectionMatrix()
            cameraReady = true
            return
        }
        cameraBlend = {from: cameraPose(), to: pose, started: performance.now()}
    }
    const assemblyRequests = new WeakMap<ModelEntry, Map<string,string>>()
    const applyFrame = (entry: ModelEntry, frame: CastSceneFrame) => {
        const entryChanged = entry !== appliedEntry
        const anchorValues = finiteArray(frame.anchorMatrix, 16) ? frame.anchorMatrix : null
        const anchorChanged = !!anchorValues &&
            (!appliedAnchorMatrix || anchorValues.some((value, index) => value !== appliedAnchorMatrix![index]))
        if (anchorChanged && anchorValues) {
            matrix.fromArray(anchorValues)
            appliedAnchorMatrix = anchorValues.slice()
            const values = anchorValues
            // An appearance animation can transmit a zero scale. Decomposing it would create a NaN quaternion.
            const collapsed = Math.hypot(values[0], values[1], values[2]) <= 1e-8 ||
                Math.hypot(values[4], values[5], values[6]) <= 1e-8 ||
                Math.hypot(values[8], values[9], values[10]) <= 1e-8
            anchorGroup.visible = !collapsed
            if (!collapsed) matrix.decompose(anchorGroup.position, anchorGroup.quaternion, anchorGroup.scale)
        }
        if (validCamera(frame.camera)) updateCamera(frame.camera)
        if (typeof frame.sunMinutes === 'number' && Number.isFinite(frame.sunMinutes) && frame.sunMinutes !== sun.getTime()) sun.setTime(frame.sunMinutes)
        if (entry.assembly && frame.assemblyVariants) {
            const selected = entry.assembly.getSelection()
            let requests = assemblyRequests.get(entry)
            if (!requests) {requests = new Map();assemblyRequests.set(entry,requests)}
            for (const [key,id] of Object.entries(frame.assemblyVariants)) {
                const valid = entry.option.assembly?.layers.some(layer => layer.parts.some(part => JSON.stringify([layer.id,part.id]) === key && part.variants.some(variant => variant.id === id)))
                if (!valid || typeof id !== 'string' || (selected[key] === id && !requests.has(key)) || requests.get(key) === id) continue
                requests.set(key,id)
                const pendingRequests = requests
                void entry.assembly.select(key,id).then(() => {
                    if (pendingRequests.get(key) !== id) return
                    pendingRequests.delete(key)
                    if (currentEntry !== entry) return
                    selectableNodes.delete(entry)
                    appliedEntry = null
                    groundShadow.fit(entry.bbox)
                    if (lastFrame) applyFrame(entry,lastFrame)
                }).catch(() => {pendingRequests.delete(key);statusElement.textContent = 'Не удалось загрузить вариант сборки'})
            }
        }
        const facades = entry.facades
        const facadeIndex = facades && Number.isInteger(frame.facadeIndex) && frame.facadeIndex! >= 0 && frame.facadeIndex! < facades.count
            ? frame.facadeIndex! : facades?.getIndex() ?? null
        const selection = Array.isArray(frame.selectionPath) ? JSON.stringify(frame.selectionPath) : ''
        const visibilityChanged = entryChanged || facadeIndex !== appliedFacadeIndex || selection !== appliedSelection ||
            !!(facades && facadeIndex !== facades.getIndex())
        if (visibilityChanged) {
            if (facades && facadeIndex !== null) while (facades.getIndex() !== facadeIndex) facades.step(1)
            let nodes = selectableNodes.get(entry)
            if (!nodes) {nodes = topNodes(entry.modelRoot);selectableNodes.set(entry, nodes)}
            let selected: THREE.Object3D | null = null
            if (Array.isArray(frame.selectionPath)) {
                selected = entry.modelRoot
                for (const index of frame.selectionPath) {
                    const children: THREE.Object3D[] = selected.children.filter(child => child.name !== FLOORS_NODE)
                    if (!Number.isInteger(index) || index < 0 || !children[index]) {selected = null;break}
                    selected = children[index]
                }
                while (selected && selected !== entry.modelRoot && !nodes.includes(selected)) selected = selected.parent
                if (selected === entry.modelRoot) selected = null
            }
            nodes.forEach(node => {node.visible = !selected || node === selected})
            facades?.applyVisibility(selected)
            groundShadow.setVisible(!selected)
            appliedFacadeIndex = facadeIndex
            appliedSelection = selection
        }
        applyFloors(entry, frame)
        applyElement(entry, typeof frame.element === 'number' && Number.isInteger(frame.element) ? frame.element : null)
        const marker = frame.marker || null
        if (marker !== environmentMarker) {
            environmentMarker = marker
            environment.setBuilding(marker)
        }
        if (entryChanged || anchorChanged) {
            anchorGroup.updateMatrixWorld(true)
            const scale = Math.abs(anchorGroup.getWorldScale(worldScale).x)
            sun.setShadowExtent(groundShadow.radius * scale, entry.bbox.height * scale)
        }
        appliedEntry = entry
        failure = null
        forcePairing = false
        loadingKey = null
        status()
        applySketch()
    }
    const showEntry = (key: string, entry: ModelEntry, frame: CastSceneFrame) => {
        if (currentEntry !== entry) {
            currentEntry?.modelRoot.removeFromParent()
            currentEntry = entry;currentKey = key
            anchorGroup.add(entry.modelRoot)
            groundShadow.fit(entry.bbox)
        }
        cache.delete(key);cache.set(key, entry)
        applyFrame(entry, frame)
        prune()
    }
    // Пометки показываем, только если они сделаны на той же модели, что на экране
    const applySketch = () => {
        const entry = currentEntry
        const frame = lastFrame
        const sketch = latestSketch
        const matches = !!entry && !!frame?.active && !!sketch &&
            sketch.marker === (frame.marker ?? null) && sketch.modelId === (frame.modelId ?? null)
        const key = matches ? `${entry!.modelRoot.uuid}:${sketch!.version}` : ''
        if (key === appliedSketchKey) return
        appliedSketchKey = key
        sketchLines.forEach(disposeStrokeLine)
        sketchLines = []
        if (!matches) {sketchGroup.removeFromParent();return}
        if (sketchGroup.parent !== entry!.modelRoot) entry!.modelRoot.add(sketchGroup)
        // На большом экране линии чуть толще, чтобы читались из зала
        const scale = THREE.MathUtils.clamp(innerHeight / 800, 1, 2.5)
        for (const stroke of sketch!.strokes) {
            const line = createStrokeLine(stroke.c, stroke.w * scale, sketchResolution)
            setStrokePoints(line, stroke.p)
            sketchGroup.add(line)
            sketchLines.push(line)
        }
    }
    const receive = (frame: CastSceneFrame) => {
        if (!frame || frame.v !== 1 || typeof frame.active !== 'boolean') return
        lastFrame = frame
        if (!frame.active) {loadingKey = null;failure = null;failedKey = null;status();return}
        if (failedKey && failedKey !== desiredKey()) failedKey = null
        void processLatest()
    }
    const processLatest = async () => {
        const key = desiredKey()
        if (!key || key === failedKey) return
        const frame = lastFrame!
        try {
            const loadedConfig = await configs()
            if (key !== desiredKey()) return
            const option: ModelOption | undefined = loadedConfig.registry[frame.marker || '']?.find(option => option.id === frame.modelId)
            if (!option) throw new Error('Модель не найдена в текущей сборке приложения')
            const cached = cache.get(key)
            if (cached) {showEntry(key, cached, lastFrame!);return}
            loadingKey = key;failure = null;retryButton.hidden = true
            progressElement.hidden = false;progressElement.removeAttribute('value')
            statusElement.textContent = 'Загрузка модели…'
            if (pending.has(key) || pending.size >= MAX_MODELS) return
            const request = loadModelEntry(option, {
                maxAnisotropy: Math.min(4, renderer.capabilities.getMaxAnisotropy()),
                onProgress: fraction => {
                    if (key !== desiredKey()) return
                    if (fraction !== null) {progressElement.value = fraction;statusElement.textContent = `Загрузка модели — ${Math.round(fraction * 100)}%`}
                },
            })
            pending.set(key, request)
            void request.then(entry => {
                pending.delete(key)
                cache.set(key, entry)
                if (key === desiredKey()) showEntry(key, entry, lastFrame!)
                prune()
                if (desiredKey() && desiredKey() !== key) void processLatest()
            }).catch(() => {
                pending.delete(key)
                if (key === desiredKey()) {
                    loadingKey = null
                    failedKey = key
                    failure = 'Не удалось загрузить модель. Проверьте соединение с локальным сервером и повторите.'
                    fail(failure, () => {failure = null;failedKey = null;void processLatest()})
                } else if (desiredKey()) void processLatest()
            })
        } catch {
            if (key !== desiredKey()) return
            loadingKey = null
            failedKey = key
            failure = 'Не удалось получить модель или конфигурацию. Проверьте локальный сервер и повторите.'
            fail(failure, () => {failure = null;failedKey = null;if (!config) configPromise = null;void processLatest()})
        }
    }

    const roomStatusUrl = (value: CastRoom) => `${CAST_API}rooms/${encodeURIComponent(value.id)}/status?viewerToken=${encodeURIComponent(value.viewerToken)}`
    const checkRoomAfterDisconnect = async (source: EventSource) => {
        if (!room || Date.now() - lastRoomCheck < 5000) return
        lastRoomCheck = Date.now()
        try {
            const response = await fetch(roomStatusUrl(room), {cache: 'no-store'})
            if (stream !== source || (response.status !== 404 && response.status !== 403)) return
            source.close();stream = null;room = null;saveRoom(null)
            forcePairing = true;loadingKey = null
            failure = 'Сеанс общего экрана завершён. Создайте новый код подключения.'
            status();fail(failure, () => {failure = null;void pair()})
        } catch { /* EventSource reconnects automatically while the server is unavailable. */ }
    }
    const openStream = (value: CastRoom) => {
        stream?.close()
        const source = new EventSource(`${CAST_API}rooms/${encodeURIComponent(value.id)}/events?viewerToken=${encodeURIComponent(value.viewerToken)}`)
        stream = source;streamOnline = false
        source.addEventListener('open', () => {if (stream === source) {streamOnline = true;failure = null;status()}})
        source.addEventListener('status', event => {
            if (stream !== source) return
            try {const value = JSON.parse((event as MessageEvent<string>).data) as {connected?: boolean};if (typeof value.connected === 'boolean') connected = value.connected;status()} catch { /* Ignore a malformed event. */ }
        })
        source.addEventListener('state', event => {
            if (stream !== source) return
            try {receive(JSON.parse((event as MessageEvent<string>).data) as CastSceneFrame)} catch { /* Keep the last valid scene. */ }
        })
        source.addEventListener('sketch', event => {
            if (stream !== source) return
            try {latestSketch = JSON.parse((event as MessageEvent<string>).data) as CastSketch;applySketch()} catch { /* Keep the last valid sketch. */ }
        })
        source.addEventListener('error', () => {
            if (stream !== source) return
            streamOnline = false;status();void checkRoomAfterDisconnect(source)
        })
    }
    const pair = async () => {
        if (pairing) return
        pairing = true;failure = null;retryButton.hidden = true
        statusElement.textContent = 'Подключение к локальному серверу…'
        try {
            const bootstrap = await loadJson<CastBootstrap>(`${CAST_API}bootstrap`)
            if (!bootstrap.enabled) throw new Error('LAN_DISABLED')
            if (bootstrap.controllerUrl) {
                const address = new URL(bootstrap.controllerUrl, location.href)
                if (address.hostname === location.hostname && ['http:', 'https:'].includes(address.protocol)) {
                    phoneAddress.textContent = `Адрес для телефона: ${address.href}`
                    phoneAddress.hidden = false
                }
            }
            let value = storedRoom(), savedFrame: CastSceneFrame | null = null
            connected = false
            if (value) {
                const response = await fetch(roomStatusUrl(value), {cache: 'no-store'})
                if (response.status === 404 || response.status === 403) {value = null;saveRoom(null)}
                else {
                    if (!response.ok) throw new Error('ROOM_STATUS')
                    const restored = await response.json() as {connected: boolean; frame?: CastSceneFrame | null}
                    connected = restored.connected === true;savedFrame = restored.frame || null
                }
            }
            if (!value) {
                const response = await fetch(`${CAST_API}rooms`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})
                if (!response.ok) throw new Error('CREATE_ROOM')
                const created: unknown = await response.json()
                if (!isRoom(created)) throw new Error('ROOM_FORMAT')
                value = created
            }
            room = value;saveRoom(value);openStream(value)
            if (savedFrame) receive(savedFrame)
            status()
        } catch (error) {
            failure = error instanceof Error && error.message === 'LAN_DISABLED'
                ? 'Общий экран доступен в локальной сети Моспроекта. Откройте адрес локального сервера на ТВ или компьютере.'
                : 'Не удалось подключиться к локальному серверу. Проверьте сеть и повторите.'
            fail(failure, () => {failure = null;void pair()})
        } finally {pairing = false}
    }

    let previousTime = performance.now()
    let contextLost = false
    canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();contextLost = true
        fail('Видеосистема браузера остановилась. Перезагрузите общий экран.', () => location.reload())
    })
    const draw = (now: number) => {
        requestAnimationFrame(draw)
        if (contextLost) return
        const delta = Math.min((now - previousTime) / 1000, .1)
        previousTime = now
        if (cameraBlend) {
            const {from, to, started} = cameraBlend, u = Math.min(1, (now - started) / CAMERA_BLEND_MS)
            camera.position.lerpVectors(fromPosition.fromArray(from.position), toPosition.fromArray(to.position), u)
            camera.quaternion.slerpQuaternions(fromQuaternion.fromArray(from.quaternion).normalize(), toQuaternion.fromArray(to.quaternion).normalize(), u)
            camera.fov = THREE.MathUtils.lerp(from.fov, to.fov, u)
            camera.near = THREE.MathUtils.lerp(from.near, to.near, u)
            camera.far = THREE.MathUtils.lerp(from.far, to.far, u)
            camera.updateProjectionMatrix()
            if (u === 1) cameraBlend = null
        }
        sun.update()
        environment.update(sun.getDayFactor())
        groundShadow.setOpacityScale(sun.getGroundShadowScale())
        if (currentEntry) {
            currentEntry.mixer?.update(delta)
            currentEntry.assembly?.update(delta)
            currentEntry.floors?.update()
            applyLightScale(currentEntry.lights, Math.abs(currentEntry.modelRoot.getWorldScale(worldScale).x), sun.getNightFactor())
        }
        renderer.render(scene, camera)
    }
    requestAnimationFrame(draw)
    if (new URLSearchParams(location.search).get('qa') === '1') window.castScreen = {
        scene, camera, renderer,
        get room() {return room},
        getFrame: () => lastFrame,
        getEntry: () => currentEntry,
        getCacheSize: () => cache.size,
        getPendingCount: () => pending.size,
    }
    window.addEventListener('pagehide', () => stream?.close())
    await pair()
}

void start().catch(() => {
    statusElement.textContent = 'Не удалось запустить общий экран. Откройте страницу в современном браузере на компьютере.'
    retryButton.hidden = false
    retryButton.addEventListener('click', () => location.reload())
})
