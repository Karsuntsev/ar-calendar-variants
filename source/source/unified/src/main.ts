import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { initScenePipelineModule } from './ar-scene.js'
import { hideCameraRecovery, showCameraRecovery } from './boot-loader.js'
import { installArLifecycle } from './ar-lifecycle.js'
import { installPageGestureGuards } from './page-gestures.js'
import { installCalendarUi, showCalendarArHud } from './calendar-ui.js'
import { defaultCalendarSettings, readCalendarSettings } from './calendar-settings.js'
import { deriveMarkerCropFrame, type MarkerTargetMetadata } from './marker-plan-frame.js'
import type { Buildings, EnvironmentConfig, ModelRegistry } from './types.js'
import { fetchCalendarContent } from '../../../shared/calendar-month.js'
import { requirePaperMarkerAspect } from '../../../shared/calendar-paper-image.js'

installPageGestureGuards()
window.THREE = { ...THREE, GLTFLoader } as typeof THREE & { GLTFLoader: unknown }

const BASE = new URL(import.meta.env.BASE_URL, document.baseURI)
const ENGINE_LOAD_TIMEOUT = 30000
const CAMERA_START_TIMEOUT = 45000
const CAMERA_ERRORS: Record<string, string> = {
    DENY_CAMERA: 'Разрешите камеру для этого сайта в настройках браузера.',
    NO_CAMERA: 'Камера не найдена. Откройте календарь на устройстве с камерой.',
}

const canvas = document.querySelector<HTMLCanvasElement>('#camerafeed')
let pipelineStarted = false
let cameraAttemptPending = false
let cameraTimeout: ReturnType<typeof setTimeout> | null = null

const stopCameraWatchdog = () => {
    if (cameraTimeout) clearTimeout(cameraTimeout)
    cameraTimeout = null
}

const armCameraWatchdog = () => {
    stopCameraWatchdog()
    cameraTimeout = setTimeout(() => {
        if (!pipelineStarted) showCameraRecovery('Камера не запустилась. Попробуйте ещё раз.')
    }, CAMERA_START_TIMEOUT)
}

const onPipelineReady = () => {
    pipelineStarted = true
    cameraAttemptPending = false
    stopCameraWatchdog()
    hideCameraRecovery()
    showCalendarArHud()
    installArLifecycle()
}

const startAr = () => {
    if (!canvas || cameraAttemptPending || pipelineStarted) return
    cameraAttemptPending = true
    hideCameraRecovery()
    armCameraWatchdog()
    try {
        XR8.run({ canvas, allowedDevices: XR8.XrConfig.device().ANY })
    } catch (error) {
        console.error('[AR] Не удалось запустить AR-движок:', error)
        const needsGesture = error instanceof DOMException && error.name === 'NotAllowedError'
        handleCameraFailure(needsGesture
            ? 'Коснитесь кнопки и разрешите доступ к камере.'
            : 'Не удалось запустить камеру. Попробуйте ещё раз.', needsGesture)
    }
}

const retryCamera = () => {
    if (cameraAttemptPending || pipelineStarted) return
    try {
        // Use the documented stop/run pair so a failed session cannot leave a
        // second live stream. Keep run inside this click if activation is required.
        const engine = XR8 as typeof XR8 & { stop(): void }
        engine.stop()
    } catch (error) {
        console.warn('[AR] Не удалось остановить неудачный запуск камеры:', error)
        window.location.reload()
        return
    }
    startAr()
}

function handleCameraFailure(message: string, retryInPlace: boolean) {
    if (!cameraAttemptPending || pipelineStarted) return
    cameraAttemptPending = false
    stopCameraWatchdog()
    showCameraRecovery(message, retryInPlace ? retryCamera : undefined)
}

const fetchJson = async <T>(path: string): Promise<T> => {
    const response = await fetch(new URL(path, BASE), { cache: 'no-cache' })
    if (!response.ok) throw new Error(`HTTP ${response.status} для ${path}`)
    return response.json() as Promise<T>
}

const content = fetchCalendarContent(BASE, window.location.search)
// Keep the selected month's dates usable even if the device has no WebAR support.
const settings = content.then(async entry => {
    const calendar = readCalendarSettings(await fetchJson(entry.calendar))
    if (entry.month !== undefined && calendar.month !== entry.month) {
        throw new Error('Номер месяца в настройках календаря не совпадает со ссылкой.')
    }
    if (!calendar.subjectLabel && entry.building) {
        calendar.subjectLabel = entry.demo ? `${entry.building} · эскизная модель` : entry.building
    }
    calendar.demoModel = entry.demo
    return calendar
})
void settings.then(installCalendarUi, () => installCalendarUi(defaultCalendarSettings))

const loadRuntimeConfig = async () => {
    const entry = await content
    const [calendar, models, buildings, environments] = await Promise.all([
        settings,
        fetchJson<ModelRegistry>(entry.models),
        fetchJson<Buildings>(entry.buildings).catch(error => {
            if (entry.month !== undefined) throw error
            return {} as Buildings
        }),
        fetchJson<EnvironmentConfig>('config/environments.json').catch(() => ({} as EnvironmentConfig)),
    ])
    const names = Object.keys(models)
    const marker = calendar.activeMarker ?? (names.length === 1 ? names[0] : undefined)
    if (!marker || !Object.hasOwn(models, marker) || !Array.isArray(models[marker]) || !models[marker].length) {
        throw new Error('В настройках месяца выберите activeMarker с моделью из его каталога.')
    }
    const calendarTarget = await fetchJson<Record<string, unknown> & MarkerTargetMetadata>(
        `image-targets/${encodeURIComponent(marker)}.json`,
    )
    if (calendarTarget.name !== marker || typeof calendarTarget.imagePath !== 'string' ||
        typeof calendarTarget.resources?.croppedImage !== 'string' || /[\\/]/.test(calendarTarget.resources.croppedImage)) {
        throw new Error('Файл маркера должен содержать своё имя и resources.croppedImage.')
    }
    const crop = deriveMarkerCropFrame(calendarTarget)
    if (calendar.paperArtwork) {
        const [width, height] = crop.rotationRadians ? [crop.height, crop.width] : [crop.width, crop.height]
        requirePaperMarkerAspect(calendar.paperArtwork, width, height)
    }
    const activeModels = models[marker].map(model => {
        const placement = calendar.placement
        if (!placement || placement.modelId !== model.id) return model
        const anchor = model.anchor
        return {
            ...model,
            anchor: {
                ...anchor,
                tiltX: placement.tiltX ?? anchor?.tiltX,
                rollZ: placement.rollZ ?? anchor?.rollZ,
                rotationY: placement.rotationY ?? anchor?.rotationY,
                lift: placement.lift ?? anchor?.lift,
                offset: placement.offset ?? anchor?.offset,
                scaleFactor: placement.scaleFactor ?? anchor?.scaleFactor,
            },
        }
    })
    return { registry: { [marker]: activeModels }, calendar, calendarTarget, buildings, environments }
}

const runtime = loadRuntimeConfig()
void runtime.catch(() => {})

const onXrLoaded = async () => {
    clearTimeout(engineTimeout)
    if (!canvas || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        showCameraRecovery('Откройте календарь в Safari или Chrome по HTTPS и разрешите камеру.')
        return
    }
    const configTimeout = setTimeout(() => {
        showCameraRecovery('Календарь не загрузился. Попробуйте ещё раз.')
    }, ENGINE_LOAD_TIMEOUT)
    let sceneConfig: Awaited<ReturnType<typeof loadRuntimeConfig>>
    try {
        sceneConfig = await runtime
    } catch (error) {
        console.error('[AR] Ошибка настройки календаря:', error)
        showCameraRecovery(error instanceof Error ? error.message : 'Не удалось загрузить календарь.')
        return
    } finally {
        clearTimeout(configTimeout)
    }

    try {
        // The printed target is the tracking reference. Disabling world SLAM
        // avoids asking for device-motion permission and a startup tap on iOS.
        XR8.XrController.configure({ disableWorldTracking: true, imageTargetData: [sceneConfig.calendarTarget] })
        XR8.addCameraPipelineModules([
            XR8.GlTextureRenderer.pipelineModule(),
            XR8.Threejs.pipelineModule(),
            XR8.XrController.pipelineModule(),
            {
                name: 'calendar-start-status',
                onCameraStatusChange: ({ status, reason }) => {
                    if (!cameraAttemptPending || pipelineStarted) return
                    if (status === 'failed') {
                        handleCameraFailure(CAMERA_ERRORS[reason ?? ''] ||
                            'Не удалось открыть камеру. Разрешите доступ и повторите.', true)
                    } else {
                        // A timed-out startup offers a reload, so a native
                        // permission request can never overlap a second run.
                        armCameraWatchdog()
                    }
                },
                onException: (error) => {
                    const needsPermission = error?.type === 'permission'
                    handleCameraFailure(needsPermission
                        ? 'Коснитесь кнопки и разрешите доступ к камере.'
                        : 'AR не запустилась. Попробуйте ещё раз.', needsPermission)
                },
            },
            initScenePipelineModule({ ...sceneConfig, onReady: onPipelineReady }),
        ])
    } catch (error) {
        console.error('[AR] Не удалось подготовить движок:', error)
        showCameraRecovery('Не удалось подготовить AR. Попробуйте ещё раз.')
        return
    }
    startAr()
}

const engineTimeout = setTimeout(() => {
    showCameraRecovery('AR-движок не загрузился. Попробуйте ещё раз.')
}, ENGINE_LOAD_TIMEOUT)
if (window.XR8) void onXrLoaded()
else window.addEventListener('xrloaded', onXrLoaded, { once: true })
