// Карты окружения (HDRI) сцены: дневная/ночная карта на здание или общая по
// умолчанию, PMREM для отражений и затухание к ночи. Вынесено из scene-setup.ts.
//
// Как работает:
//   - источники — файлы из inbox/ (копируются импортом в public/environments/,
//     см. scripts/import-inbox.mjs), пути приходят в config/environments.json;
//   - цепочка подстановки: ночь здания -> ночь по умолчанию -> дневная карта
//     (гасится интенсивностью) -> процедурное небо (fallback, без файлов);
//   - день/ночь переключаются по доле «день» из sun.ts с гистерезисом, чтобы
//     карта не дёргалась на границе сумерек;
//   - дефолтные карты прогреваются в фоне после старта (preloadDefault),
//     с разбором в простое (requestIdleCallback): сеть идёт сразу, а разбор
//     тяжёлого EXR не морозит кадр AR;
//   - загруженные карты кэшируются, при вытеснении освобождается GPU-память
//     (PMREM-таргеты); дефолтные и активная карты не вытесняются.
//
// Фоном остаётся картинка AR-камеры: HDRI виден только в отражениях.
// DOM здесь нет — только three.js.

import * as THREE from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import type { EnvironmentConfig } from './types.js'
import { DAY_NIGHT_ENABLED } from './feature-flags.js'

// Яркость окружения: днём — полная, ночью — либо слабая (фолбэк на дневную
// карту, её надо гасить), либо умеренная (у ночной карты своя тёмная
// экспозиция, её не нужно давить в ноль). Значения подбираются по картинке.
const DAY_ENV_INTENSITY = 0.8
const NIGHT_ENV_INTENSITY_FALLBACK = 0.08
const NIGHT_ENV_INTENSITY_HDR = 0.55

// Порог переключения карт по доле «день» (sun.ts, 0..1): сели <= 0.05,
// вернулись к >= 0.12. Гистерезис ≈ 7 минут слайдера — подмена не дёргается.
const NIGHT_ENTER_DAY = 0.05
const NIGHT_EXIT_DAY = 0.12

// Сколько карт хранить. Дефолт (день+ночь) закреплён, у активного здания
// должны помещаться обе карты: 2 + 2. Остальные вытесняются по давности.
const MAX_CACHED = 4

// Разбор файла — синхронное и недёшево (на телефоне EXR — сотни мс), поэтому
// откладываем его до простоя; таймаут страхует от вечной занятости кадров AR.
const IDLE_TIMEOUT_MS = 2000

const isExr = (url: string) => /\.exr$/i.test(url)

// Планирует работу на простой потока: requestIdleCallback там, где он есть
// (Safari/WebView постарше — нет), иначе ближайшая макротаска.
const runIdle = <T>(work: () => T): Promise<T> =>
    new Promise((resolve) => {
        const run = () => resolve(work())
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS })
        } else {
            setTimeout(run, 0)
        }
    })

// Процедурная карта окружения «небо + дома» (без текстурных файлов): градиент
// неба рисуется на canvas, у линии горизонта — силуэты зданий. Нужна как
// fallback, когда HDRI не задан: без environment поверхности с metalness > 0
// отражают «ничто» и выглядят чёрными.
const createProceduralEnvironment = (renderer: THREE.WebGLRenderer) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 512
    const ctx = canvas.getContext('2d')!

    // Градиент: голубое небо занимает ~75% карты (до линии горизонта),
    // земля — нижняя четверть
    const skyGradient = ctx.createLinearGradient(0, 0, 0, canvas.height)
    skyGradient.addColorStop(0, '#2a6fd6')
    skyGradient.addColorStop(0.6, '#8fc2f2')
    skyGradient.addColorStop(0.73, '#c8d8e6')
    skyGradient.addColorStop(0.76, '#b9c4d6')
    skyGradient.addColorStop(0.79, '#8a8f96')
    skyGradient.addColorStop(1, '#565b63')
    ctx.fillStyle = skyGradient
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    // Силуэты домов вдоль горизонта — в отражениях угадывается улица.
    // Дома невысокие (небо остаётся доминирующим), с синеватым оттенком,
    // близким к цвету неба, а не нейтрально-серые
    const horizon = canvas.height * 0.75
    const buildings = [
        { x: 40, w: 110, h: 80 },
        { x: 160, w: 70, h: 50 },
        { x: 250, w: 95, h: 100 },
        { x: 360, w: 60, h: 62 },
        { x: 440, w: 120, h: 88 },
        { x: 590, w: 75, h: 55 },
        { x: 690, w: 90, h: 95 },
        { x: 800, w: 65, h: 66 },
        { x: 880, w: 100, h: 78 },
    ]
    buildings.forEach((b) => {
        ctx.fillStyle = '#94aad3'
        ctx.fillRect(b.x, horizon - b.h, b.w, b.h)
    })

    const texture = new THREE.CanvasTexture(canvas)
    texture.mapping = THREE.EquirectangularReflectionMapping
    // Цвета канваса — sRGB; без этого PMREM посчитает их линейными
    // и отражения будут темнее/контрастнее нарисованного
    texture.colorSpace = THREE.SRGBColorSpace

    // PMREM сглаживает карту в диффузные/зеркальные лучи (убирает «полосы»)
    const pmrem = new THREE.PMREMGenerator(renderer)
    const target = pmrem.fromEquirectangular(texture)
    pmrem.dispose()
    texture.dispose()
    return target
}

// Загруженная карта: PMREM-таргет; source-текстура освобождается сразу после
// генерации, в кэше она не живёт.
interface EnvEntry {
    url: string
    target: THREE.WebGLRenderTarget
}

export const createEnvironmentManager = ({
    renderer,
    scene,
}: {
    renderer: THREE.WebGLRenderer
    scene: THREE.Scene
}) => {
    // Fallback без файлов — процедурное небо; стоит в сцене, пока не выбрана
    // и не загружена ни одна карта. Сначала ставим его сразу: пустой scene.
    // environment оставил бы металл/стекло чёрными.
    const fallback = createProceduralEnvironment(renderer)
    scene.environment = fallback.texture

    // Готовые карты (опознаются по URL) и загрузки в процессе
    const entries = new Map<string, EnvEntry>()
    const pending = new Map<string, Promise<EnvEntry | null>>()
    // Дефолтные карты не вытесняются: они нужны всем зданиям без кастома
    const pinned = new Set<string>()

    let config: EnvironmentConfig = {}
    // Текущее здание (setBuilding при imagefound) и применённый URL
    let currentBuilding: string | null = null
    let appliedUrl: string | null = null
    // Ночь/день по гистерезису и последняя применённая интенсивность
    let isNight = false
    // Ночная яркость текущего состояния (кэш — пересчитывается только при
    // смене здания/конфига/режима, а не каждый кадр)
    let nightIntensityValue = NIGHT_ENV_INTENSITY_FALLBACK

    // Набор карт для здания: ночь здания -> ночь по умолчанию -> дневная
    // карта (на ней же остаётся ночь, если ночного файла нет)
    const resolveSet = (name: string | null) => {
        const building = name ? config.buildings?.[name] : undefined
        const day = building?.day || config.default?.day || null
        // Без дня/ночи (feature-flags.ts) ночью остаётся дневная карта
        const night = DAY_NIGHT_ENABLED ? (building?.night || config.default?.night || day) : day
        return { day, night }
    }

    // Карты текущего здания прямо сейчас (с учётом времени суток)
    const desiredUrl = () => {
        const set = resolveSet(currentBuilding)
        return isNight ? set.night : set.day
    }

    // Пересчёт ночной яркости: с отдельной ночной картой у неё своя тёмная
    // экспозиция, гасить её в ноль не нужно; при фолбэке на дневную карту —
    // старый фолбэк 0.08
    const recomputeNightIntensity = () => {
        const set = resolveSet(currentBuilding)
        const separateNight = Boolean(set.night && set.night !== set.day)
        nightIntensityValue = separateNight ? NIGHT_ENV_INTENSITY_HDR : NIGHT_ENV_INTENSITY_FALLBACK
    }

    // Читает файл и разбирает его в простое потока. fetch сразу (сеть
    // параллельна кадру), parse — в idle: разбор .hdr ~30 мс, .exr — сотни.
    // EXR-загрузчик тянет fflate (~170 КБ исходников), поэтому подгружается
    // динамически только когда в конфиге реально есть .exr: .hdr — легче и
    // остаётся в основном бандле.
    const loadTexture = async (url: string) => {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`HTTP ${response.status} для ${url}`)
        const buffer = await response.arrayBuffer()
        if (isExr(url)) {
            const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js')
            return runIdle(() => {
                const texture = new EXRLoader().createDataTexture(buffer)
                texture.mapping = THREE.EquirectangularReflectionMapping
                return texture
            })
        }
        return runIdle(() => {
            const texture = new HDRLoader().createDataTexture(buffer)
            texture.mapping = THREE.EquirectangularReflectionMapping
            return texture
        })
    }

    // Карта по URL: из кэша, из идущей загрузки или новая (файл -> PMREM).
    // Ошибка не роняет AR: предупреждаем и живём на текущем окружении.
    const ensure = (url: string): Promise<EnvEntry | null> => {
        const cached = entries.get(url)
        if (cached) return Promise.resolve(cached)
        const inFlight = pending.get(url)
        if (inFlight) return inFlight

        const promise = loadTexture(url)
            .then((texture) => {
                const pmrem = new THREE.PMREMGenerator(renderer)
                const target = pmrem.fromEquirectangular(texture)
                pmrem.dispose()
                // Source в кэше не нужен: GPU-память освобождаем сразу
                texture.dispose()
                const entry: EnvEntry = { url, target }
                entries.set(url, entry)
                pending.delete(url)
                evict()
                return entry
            })
            .catch((error: unknown) => {
                pending.delete(url)
                console.warn(`[AR] Не удалось загрузить карту окружения ${url}:`, error)
                return null
            })
        pending.set(url, promise)
        return promise
    }

    // Вытеснение: удаляем самую давнюю карту, кроме закреплённых и активной.
    // Map хранит порядок вставки; при обращении к карте переставляем её в
    // конец (touch ниже), поэтому первая подходящая — самая давняя.
    const evict = () => {
        if (entries.size <= MAX_CACHED) return
        for (const [url, entry] of entries) {
            if (pinned.has(url) || url === appliedUrl) continue
            entry.target.dispose()
            entries.delete(url)
            if (entries.size <= MAX_CACHED) return
        }
    }

    // Переставляет карту в конец очереди давности при использовании
    const touch = (url: string) => {
        const entry = entries.get(url)
        if (!entry) return
        entries.delete(url)
        entries.set(url, entry)
    }

    // Приводит scene.environment к текущему состоянию (здание + время суток).
    // Пока нужная карта грузится, остаётся предыдущая; когда загрузка
    // завершится, подменяем — если состояние за это время не изменилось.
    const apply = () => {
        const url = desiredUrl()
        if (url === appliedUrl) return
        if (!url) {
            appliedUrl = null
            scene.environment = fallback.texture
            return
        }
        void ensure(url).then((entry) => {
            if (!entry || desiredUrl() !== url) return
            appliedUrl = url
            touch(url)
            scene.environment = entry.target.texture
        })
    }

    return {
        // Рантайм-конфиг из config/environments.json (main.ts). Пустой объект —
        // только процедурное небо.
        setConfig(value: EnvironmentConfig | null) {
            config = value && typeof value === 'object' ? value : {}
            recomputeNightIntensity()
            apply()
        },

        // Активное здание: карты маркера перекрывают дефолт для всей сцены.
        // Вызывается при imagefound (marker-session.ts).
        setBuilding(name: string | null) {
            currentBuilding = name || null
            recomputeNightIntensity()
            apply()
        },

        // Фоновая предзагрузка дефолтных карт после старта приложения: сеть и
        // разбор идут в фоне, пока пользователь сканирует маркер, и первый же
        // imagefound получает готовую карту без ожидания. Пока модель не
        // показана, готовую карту можно поставить сразу.
        preloadDefault() {
            const set = resolveSet(null)
            ;[set.day, set.night].forEach((url) => {
                if (!url) return
                pinned.add(url)
                void ensure(url).then(() => {
                    if (!currentBuilding) apply()
                })
            })
        },

        // Кадр: переключение день/ночь по гистерезису и яркость окружения.
        // day — доля «день» из sun.ts (0..1).
        update(day: number) {
            const value = THREE.MathUtils.clamp(Number(day) || 0, 0, 1)
            if (!isNight && value <= NIGHT_ENTER_DAY) {
                isNight = true
                apply()
            } else if (isNight && value >= NIGHT_EXIT_DAY) {
                isNight = false
                apply()
            }
            scene.environmentIntensity = THREE.MathUtils.lerp(
                nightIntensityValue, DAY_ENV_INTENSITY, value)
        },

        // Фон режима осмотра (pin-veil.ts) и общего экрана: текущая HDRI-карта
        // (PMREM), а пока её нет — процедурное небо, чтобы фон не был чёрным
        getBackground(): THREE.Texture {
            const entry = appliedUrl ? entries.get(appliedUrl) : undefined
            return entry ? entry.target.texture : fallback.texture
        },

        // Освобождение всех карт (при уничтожении сцены/рестарте AR)
        dispose() {
            entries.forEach((entry) => entry.target.dispose())
            entries.clear()
            pending.clear()
            fallback.dispose()
        },
    }
}

export type EnvironmentManager = ReturnType<typeof createEnvironmentManager>
