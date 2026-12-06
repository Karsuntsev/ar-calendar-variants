// Типы глобального API движка 8th Wall (Distributed Engine Binary): всё, что
// реально использует приложение. Движок подключается обычным <script> в
// index.html и живёт на window.XR8 — npm-пакета с типами у него нет.
//
// Формы выведены из docs/internals.md и фактического использования (grep XR8.).
// При подключении новых модулей движка список расширяется здесь же.

import type * as THREE from 'three'

// Пайплайн-модуль движка. onStart/onUpdate вызываются движком; listeners —
// подписки на события сцены (reality.imagefound и т.п.).
export interface XrPipelineModule {
    name: string
    onStart?: () => void
    onUpdate?: () => void
    onDetach?: () => void
    onCameraStatusChange?: (event: CameraStatusEvent) => void
    onException?: (error: { type?: string; message?: string }) => void
    listeners?: Array<{
        event: 'reality.imagefound' | 'reality.imageupdated' | 'reality.imagelost'
        // Different engine builds wrap event data in detail or send it directly.
        process: (event: XrImageTargetEvent) => void
    } | {
        event: 'reality.trackingstatus'
        process: (event: XrTrackingStatusEvent) => void
    }>
}

export interface XrImageTargetEventDetail {
    name: string
    position: import('three').Vector3
    rotation: import('three').Quaternion
    scale: number
}

export interface XrImageTargetEvent {
    detail?: XrImageTargetEventDetail | null
    name: string
    position: import('three').Vector3
    rotation: import('three').Quaternion
    scale: number
}

export interface XrTrackingStatusEventDetail {
    status: 'NORMAL' | 'LIMITED'
}

export interface XrTrackingStatusEvent {
    detail?: XrTrackingStatusEventDetail | null
    status: XrTrackingStatusEventDetail['status']
}

interface CameraStatusEvent {
    status: 'requesting' | 'hasStream' | 'hasVideo' | 'failed'
    reason?: string
}

// Данные маркера, которые отдаёт CLI image-target-cli (image-targets/<имя>.json).
interface ImageTargetData {
    name?: string
    [key: string]: unknown
}

// Результат XR8.XrController.hitTest(): оценка 3D-точки на кадре камеры
// (режим «Примерка» берёт по ней уровень земли под местом установки здания).
export interface XrHitTestResult {
    type: 'FEATURE_POINT' | 'ESTIMATED_SURFACE' | 'DETECTED_SURFACE' | 'UNSPECIFIED'
    position: { x: number; y: number; z: number }
    rotation: { x: number; y: number; z: number; w: number }
    distance: number
}

// Параметры XrController.configure(). Все поля необязательные: приложение
// задаёт imageTargetData и enableWorldPoints (по облаку точек работает
// hitTest), остальные — из документации движка.
interface XrControllerConfig {
    imageTargetData?: ImageTargetData[]
    enableWorldPoints?: boolean
    disableWorldTracking?: boolean
    enableLighting?: boolean
    scale?: 'responsive' | 'absolute'
}

// Сцена, которую создаёт XR8.Threejs.pipelineModule()
interface XrScene {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer
}

interface XR8Namespace {
    run: (config: { canvas: HTMLCanvasElement; allowedDevices: string }) => void
    pause: () => void
    resume: () => void
    isPaused: () => boolean
    isInitialized: () => boolean
    addCameraPipelineModule: (module: XrPipelineModule) => void
    addCameraPipelineModules: (modules: XrPipelineModule[]) => void

    XrConfig: {
        // Возвращает набор флагов устройств; ANY — разрешить все
        device: () => { ANY: string; MOBILE: string; DESKTOP: string }
    }
    XrController: {
        configure: (config: XrControllerConfig) => void
        // Оценка 3D-точки под пикселем кадра: X, Y — доли кадра [0,1]
        // (0,0 — верхний левый угол), includedTypes обычно ['FEATURE_POINT']
        hitTest: (x: number, y: number, includedTypes?: string[]) => XrHitTestResult[]
        pipelineModule: () => XrPipelineModule
        // origin/facing — начальная поза камеры; cam — плоскости отсечения
        // (режим «Примерка» поднимает near на больших дистанциях)
        updateCameraProjectionMatrix: (config: {
            origin?: THREE.Vector3
            facing?: THREE.Quaternion
            cam?: { nearClipPlane?: number; farClipPlane?: number }
        }) => void
    }
    Threejs: {
        pipelineModule: () => XrPipelineModule
        xrScene: () => XrScene
    }
    GlTextureRenderer: {
        pipelineModule: () => XrPipelineModule
    }
    CanvasScreenshot: {
        configure: (config: { maxDimension?: number; jpgCompression?: number }) => void
        pipelineModule: () => XrPipelineModule
        takeScreenshot: () => Promise<string>
    }
}

declare global {
    // eslint-disable-next-line no-var
    var XR8: XR8Namespace

    interface Window {
        XR8: XR8Namespace
        // Three.js для движка: main.ts собирает window.THREE = { ...THREE, GLTFLoader }
        THREE: typeof THREE & { GLTFLoader: unknown }
    }

    // WebKit-префиксы на Document (старые WebView, см. ar-lifecycle.ts)
    interface Document {
        webkitHidden?: boolean
        mozHidden?: boolean
        msHidden?: boolean
    }
}

export {}
