import type {MeshFacadeConfig, MeshFacadeController} from './facade-meshes.js'
// Доменные типы приложения: контракты между модулями и форматами данных из
// public/ (см. docs/internals.md). Единственное место, где описаны эти формы —
// при изменении структуры config/models.json или config/buildings.json
// правится здесь, редактор и tsc подсветят все места использования.

import type * as THREE from 'three'
import type { createGroundShadow } from './ground-shadow.js'

// Калибровка привязки модели к чертежу-маркеру. Формат — inbox/<здание>/
// anchor.json и поле "anchor" записи модели в config/models.json.
export interface ModelAnchor {
    scale?: number
    offset?: [number, number]
    rotationY?: number
    tiltX?: number
    rollZ?: number
    lift?: number
    scaleFactor?: number
}

// Одна модель (фасад) маркера — запись в config/models.json.
// Для моделей из inbox/ ключи фиксированы, add-marker может добавлять свои поля.
export interface AssemblyVariant { id: string; label: string; url: string }
export interface AssemblyPart { id: string; label: string; default: string; variants: AssemblyVariant[] }
export interface AssemblyLayer { id: 'buildings' | 'ground'; label: string; parts: AssemblyPart[] }
export interface AssemblyConfig { pivot: [number, number, number]; layers: AssemblyLayer[] }
export interface AssemblyController {
    getSelection(): Record<string, string>
    select(key: string, variant: string): Promise<void>
    update(delta: number): void
    dispose(): void
}

// Режим «Этажи» (src/floors.ts): планировки этажей и слои разделов к оболочке
// здания — пакет inbox/<здание>/floors/ (tools/ifc-to-glb/ar_sections.py).
// y — отметка пола этажа в осях GLB (Y вверх), cut — высота среза планировки.
export interface FloorsFloor { id: string; label: string; url: string; y: number }
export interface FloorsLayer { id: string; label: string; url: string; legend?: Record<string, [number, number, number]> }
// mode 'stack' — готовые GLB по уровням (без оболочки и срезов): первый уровень —
// основная модель, выбор уровня показывает его и всё ниже. elements — таблица свойств
// элементов для выделения (src/element-select.ts)
export interface FloorsConfig { cut: number; mode?: 'stack'; elements?: string; floors: FloorsFloor[]; layers: FloorsLayer[] }
export interface FloorsState { floor: string | null; layers: string[]; exploded: boolean }
export interface FloorsController {
    config: FloorsConfig
    getState(): FloorsState
    setFloor(id: string | null): Promise<void>
    toggleLayer(id: string): Promise<void>
    setExploded(on: boolean): Promise<void>
    update(): void
    dispose(): void
}

export interface ModelOption {
    assembly?: AssemblyConfig
    floors?: FloorsConfig
    facades?: MeshFacadeConfig
    id: string
    label: string
    url: string
    thumbnail: string | null
    isDefault?: boolean
    anchor?: ModelAnchor
    // Explicit one-to-one model ID change; scoped to this marker/publication.
    anchorMigration?: {modelId:string;revision:string;targetRevision:string}
    [key: string]: unknown
}

// Реестр моделей: имя маркера -> варианты моделей. Рантайм-конфиг
// public/config/models.json, ключи совпадают с полем "name" метаданных маркера.
export type ModelRegistry = Record<string, ModelOption[]>

// Данные здания и его фасадов для шапки и панели «Информация о проекте»:
// inbox/<здание>/info.json -> config/buildings.json. Отображаемые строки —
// свободный текст из info.json, панель показывает только заполненные.
// variants — перекрытия по фасадам: ключ — id модели
// ("<маркер>__<имя файла модели без .glb>", см. scripts/import-inbox.mjs),
// заданные поля заменяют поля здания, остальные берутся у здания.
export interface FacadeInfo {
    version?: string
    address?: string
    architect?: string
    stage?: string
    modelDate?: string
    description?: string
    // Путь от public/: "info/<здание>/<файл>" (копируется импортом)
    image?: string
}

export interface BuildingInfo extends FacadeInfo {
    name: string
    variants?: Record<string, FacadeInfo>
    document?: string
    markerImage?: string
    facts?: { label: string; value: string }[]
}

export type Buildings = Record<string, BuildingInfo>

// Набор карт окружения (HDRI) здания: дневная и/или ночная. Формат —
// public/config/environments.json, ключи записей — из имён файлов в inbox/
// (см. scripts/import-inbox.mjs).
export interface EnvironmentSet {
    day?: string
    night?: string
}

// Карты окружения: default — для всех зданий, buildings — кастомные по
// маркерам. Цепочка подстановки в рантайме (см. src/environment.ts):
// ночь здания -> ночь по умолчанию -> дневная карта -> процедурное небо.
export interface EnvironmentConfig {
    default?: EnvironmentSet
    buildings?: Record<string, EnvironmentSet>
}

// Поза маркера от движка (reality.imagefound / imageupdated).
export interface MarkerPose {
    position: THREE.Vector3
    quaternion: THREE.Quaternion
    scale: THREE.Vector3
}

// Снимок позы маркера из события движка: scale в событии — число
// (масштаб по всем осям), в MarkerPose хранится вектором.
export interface MarkerPosePayload {
    position: THREE.Vector3
    rotation: THREE.Quaternion
    scale: number
}

// Результат сохранения привязки (редактор выравнивания → ar-scene.ts).
// Поле warning — необязательное уточнение к успеху (куда легли данные),
// 'pending' — сохранение ещё идёт (внешний хост, напр. портал): редактор
// остаётся открытым и ждёт setPending(false).
export interface CalibrationPersistResult {
    ok: boolean
    error?: string
    warning?: string
}

// Кнопки интерфейса: id из app-ui (док и шапка) -> действие в ar-scene.
export type UiActionId =
    | 'sun'
    | 'reset'
    | 'info'
    | 'settings'
    | 'site'

// Габариты модели в локальных осях маркера (Z-up: XY — подошва, height —
// высота). Считаются в model-assets.ts при загрузке (см. applyAnchorTransform).
export interface ModelBbox {
    centerX: number
    centerY: number
    centerZ?: number
    width: number
    depth: number
    height: number
}

// Источник света из GLB (KHR_lights_punctual, загружается GLTFLoader'ом):
// лампа модели вместе с «сырой» интенсивностью из файла. baseIntensity —
// значение в канделах под масштаб модели 1:1, к которому приложение
// домножает масштаб мира (см. applyLightScale в model-assets.ts):
// E = I/dᵈᵉᶜᵃʸ, поэтому при сжатии модели в k раз интенсивность умножается
// на k^decay — картинка остаётся как в Blender при любом масштабе.
// Directional-свету масштаб не нужен: decay у него нет (k^0 = 1).
export interface ModelLight {
    light: THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight
    baseIntensity: number
    // Дистанция отсечения (0 — без предела): как интенсивность, линейна масштабу
    baseDistance: number
    decay: number
}

// Загруженная модель в кэше handler'а: корень, анимации и габариты.
export interface ModelEntry {
    assembly?: AssemblyController
    floors?: FloorsController
    facades?: MeshFacadeController | null
    option: ModelOption
    modelRoot: THREE.Object3D
    mixer: THREE.AnimationMixer | null
    animations: THREE.AnimationClip[]
    bbox: ModelBbox
    // Источники света модели (пусто — света в модели нет)
    lights: ModelLight[]
}

// Земля и тень под моделью (см. ground-shadow.ts)
export type GroundShadowApi = ReturnType<typeof createGroundShadow>

// Состояние маркера (marker-handler.ts, сессия — marker-session.ts).
// pin-mode.ts использует его через
// enable()/refresh() — здесь описан общий контракт, чтобы модули не
// ссылались на внутренности друг друга. Методы activate/update заполняет
// marker-handler.ts (см. src/marker-handler.ts).
export interface MarkerHandler {
    name: string
    models: ModelOption[]
    defaultModel: ModelOption | null
    anchorGroup: THREE.Group
    groundShadow: GroundShadowApi
    markerPose: MarkerPose | null
    modelsCache: Map<string, ModelEntry>
    pendingLoads: Map<string, Promise<ModelEntry>>
    menu: { setActive(modelId: string | null): void; show(): void; hide(): void } | null
    currentModel: ModelOption | null
    currentModelRoot: THREE.Object3D | null
    currentFacades: MeshFacadeController | null
    currentAssembly: AssemblyController | null
    currentFloors: FloorsController | null
    selectAssemblyVariant(key: string, variant: string): Promise<void>
    currentModelId: string | null
    currentBbox: ModelBbox | null
    activeMixer: THREE.AnimationMixer | null
    // Свет источников активной модели — из ModelEntry при активации; в
    // update() handler пересчитывает интенсивность по мировому масштабу
    // (якорь, калибровка, анимация появления), см. applyLightScale
    currentLights: ModelLight[]
    currentAppearGroup: THREE.Group | null
    appearTime: number
    appearInProgress: boolean
    appearWarmupFrames: number
    // Активировать модель маркера (кэш/сеть, земля, анимация появления)
    activate(model: ModelOption | null): Promise<void>
    // Кадр маркера: анимации модели + анимация появления. nightFactor — доля
    // «ночь» из sunRig (0 днём, 1 ночью): ночью лампы модели горят, днём
    // погашены (см. applyLightScale)
    update(delta: number, nightFactor?: number): void
}
