/** Small scene state shared by the phone controller and the local display. */
export interface CastCamera {
    position: [number, number, number]
    quaternion: [number, number, number, number]
    fov: number
    near: number
    far: number
}

export interface CastSceneFrame {
    v: 1
    active: boolean
    marker?: string
    modelId?: string
    camera?: CastCamera
    /** World transform of the imported model's parent; model.anchor stays authored. */
    anchorMatrix?: number[]
    facadeIndex?: number | null
    assemblyVariants?: Record<string, string>
    selectionPath?: number[] | null
    sunMinutes?: number
    /** Режим «Этажи» (floors.ts): выбранный этаж, включённые разделы, разнос. */
    floors?: { floor: string | null; layers: string[]; exploded: boolean } | null
    /** Выделенный элемент (element-select.ts): номер из атрибута _element. */
    element?: number | null
}

/** Пометки карандаша: точки в координатах корня модели (x,y,z подряд). */
export interface CastStroke {
    c: string
    w: number
    p: number[]
}

/** Шлётся отдельно от кадра и только при изменениях (version растёт). */
export interface CastSketch {
    v: 1
    version: number
    marker: string | null
    modelId: string | null
    strokes: CastStroke[]
}

export interface CastBootstrap {
    enabled: boolean
    screenUrl: string
    controllerUrl?: string | null
}

export interface CastRoom {
    id: string
    code: string
    viewerToken: string
}

export interface CastControllerSession {
    id: string
    code: string
    producerToken: string
}

export interface CastStatus {
    available: boolean
    connected: boolean
    code: string | null
    screenUrl: string | null
    message: string
}

export const CAST_API = `${import.meta.env.BASE_URL}__cast/`
