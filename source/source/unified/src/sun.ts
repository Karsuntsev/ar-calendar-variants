// Свет и «солнце» сцены: направленный свет (тени), ambient и яркость карты
// окружения. Время суток — прототип: реальное положение солнца по дате и
// координатам не считается, свет просто ходит по дуге над моделью, а к ночи
// гаснет. Свет привязан к anchorGroup текущего маркера и пересчитывается
// каждый кадр: раньше он стоял в мировых координатах, и при дрейфе маркера
// модель уезжала относительно него — казалось, что солнце меняет направление.
//
// Оси anchorGroup — Z-up (плоскость чертежа XY, нормаль Z), поэтому дуга
// солнца задаётся в этих осях: верх +Z, восход 06:00, зенит 12:00, закат 18:00.
//
// DOM здесь нет — только three.js, поэтому модуль не зависит от UI.

import * as THREE from 'three'

// Максимум по времени суток: минуты [0, 1440], 720 = 12:00
export const DAY_MINUTES = 1440

// Стандартное время — 14:00: начальное положение слайдера и кнопка «Сброс».
// Не полдень: при солнце в зените тень почти не читается, а 14:00 даёт
// объёмную картинку сразу после запуска.
export const DEFAULT_SUN_MINUTES = 840

// Восход/закат по часам прототипа
const SUNRISE_MINUTES = 360 // 06:00
const SUNSET_MINUTES = 1080 // 18:00

// Удаление солнца от модели, метры. Свет в мировых единицах: anchorGroup
// масштабирован движком, поэтому родителем света делать нельзя — поехали бы
// единицы теневой камеры.
const SUN_DISTANCE = 10

// Минимальная и максимальная дистанция солнца: в режиме «Примерка» под моделью
// стоит здание в десятки-сотни метров, и свет в 10 м оказался бы внутри неё —
// теневая камера захватила бы только кусок. Дистанция растёт вместе с
// габаритами площадки (см. setShadowExtent).
const SUN_DISTANCE_MIN = SUN_DISTANCE
const SUN_DISTANCE_MAX = 1200

// Позиция света, пока маркер не найден (как было до привязки к модели)
const DEFAULT_SUN_POSITION = new THREE.Vector3(5, 12, 8)

// Дневная и ночная «погода» — между ними интерполируем по высоте солнца.
// Яркостью окружения (environmentIntensity) управляет environment.ts: у него
// свои значения для дневной/ночной карты и фолбэка, см. src/environment.ts.
const DAY = {
    directionalIntensity: 1.5,
    directionalColor: new THREE.Color(0xfff6ea),
    ambientIntensity: 0.6,
    ambientColor: new THREE.Color(0xffffff),
}
const NIGHT = {
    directionalIntensity: 0,
    ambientIntensity: 0.12,
    ambientColor: new THREE.Color(0x8fa6cc),
}

// Цвет солнца у горизонта (восход/закат)
const HORIZON_COLOR = new THREE.Color(0xff8a3d)

// Угловой диаметр солнца, рад (~0.53°): ширина полутени тени ≈ этот угол ×
// расстояние от объекта до места тени вдоль луча. Поэтому в реальности длинные
// тени размываются, а тень тонкого столба у горизонта вообще перестаёт быть
// резкой линией. Используется для радиуса PCF (см. applySoftness).
const SUN_ANGULAR_DIAMETER_RAD = 0.0093

// Предел радиуса PCF, текселей карты теней: three делает фиксированные
// 5 сэмплов на пиксель, при большом радиусе между ними видны промежутки.
const MAX_SHADOW_RADIUS = 6

// Сглаживание 0..1 между порогами (плавные рассвет/закат без щелчков)
const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)
}

// Направление солнца в локальных осях anchorGroup (Z-up) для времени суток.
// Возвращает единичный вектор; ночью z < 0 (солнце под горизонтом).
export const sunDirection = (minutes: number) => {
    const phi = (Math.PI * (minutes - SUNRISE_MINUTES)) / (SUNSET_MINUTES - SUNRISE_MINUTES)
    const z = Math.sin(phi)
    const r = Math.sqrt(Math.max(0, 1 - z * z))
    const azimuth = -Math.PI / 2 + Math.PI * ((minutes - SUNRISE_MINUTES) /
        (SUNSET_MINUTES - SUNRISE_MINUTES))
    return new THREE.Vector3(r * Math.sin(azimuth), r * Math.cos(azimuth), z)
}

// Высота солнца [-1, 1]: -1 — глубокая ночь, 0 — горизонт, 1 — зенит
const sunAltitude = (minutes: number) => sunDirection(minutes).z

// Создаёт световой риг сцены. scene — сцена 8th Wall (three.js).
export const createSunRig = ({ scene }: { scene: THREE.Scene }) => {
    const directionalLight = new THREE.DirectionalLight(0xffffff, DAY.directionalIntensity)
    directionalLight.position.copy(DEFAULT_SUN_POSITION)
    directionalLight.castShadow = true

    // Разрешение shadow-map, чтобы тени не были «ступенчатыми»
    directionalLight.shadow.mapSize.width = 2048
    directionalLight.shadow.mapSize.height = 2048

    // Ортографический фрустум теневой камеры под размер модели (~2 м у основания).
    // Чем плотнее он облегает сцену, тем выше плотность текселей и меньше полос.
    directionalLight.shadow.camera.near = 0.5
    directionalLight.shadow.camera.far = 50
    directionalLight.shadow.camera.left = -5
    directionalLight.shadow.camera.right = 5
    directionalLight.shadow.camera.top = 5
    directionalLight.shadow.camera.bottom = -5

    // bias/normalBias устраняют shadow acne — полосы самозатенения на поверхностях
    directionalLight.shadow.bias = -0.0005
    directionalLight.shadow.normalBias = 0.02

    scene.add(directionalLight)
    scene.add(directionalLight.target)

    // Заполняющий ambient-свет
    const ambientLight = new THREE.AmbientLight(DAY.ambientColor, DAY.ambientIntensity)
    scene.add(ambientLight)

    // Время суток в минутах и направление солнца в осях маркера
    let minutes = DEFAULT_SUN_MINUTES
    let directionLocal = sunDirection(minutes)

    // Маркер, к осям которого привязано солнце (anchorGroup текущей модели)
    let anchor: THREE.Object3D | null = null

    // Радиус теневой камеры и высота модели — для полутени: радиус PCF в
    // текселях зависит от размера текселя (фрустум/mapSize) и длины тени
    let shadowExtent = 5
    let modelHeight = 0
    // Дистанция солнца: 10 м для моделей на чертеже, в «Примерке» растёт
    // вместе с площадкой, чтобы свет не оказался внутри здания
    let sunDistance = SUN_DISTANCE

    // Относительная прозрачность наземной тени (1 — полная): к сумеркам
    // направленный свет слабеет, самозатенение модели сливается с темнотой, и
    // площадка должна бледнеть вместе с ним, а не оставаться максимально
    // тёмной. Множитель = дневная доля направленного света (day).
    let groundShadowScale = 1

    // Текущая доля «день» (0..1) — её читает environment.ts для яркости и
    // переключения дневной/ночной карты окружения
    let dayFactor = 1

    // Доля «ночь» (1 - день, 0..1) — ею гаснут/включаются лампы моделей
    // (см. getNightFactor и applyLightScale в model-assets.ts)
    let nightFactor = 0

    const anchorPosition = new THREE.Vector3()
    const anchorQuaternion = new THREE.Quaternion()
    const directionWorld = new THREE.Vector3()

    // Радиус PCF-фильтра по физической полутени: ширина полутени ≈ угловой
    // диаметр солнца × длина тени, а three ждёт радиус в текселях карты теней.
    // В полдень тень короткая — радиус 1; к горизонту растёт до предела,
    // поэтому длинные тени и тени тонких объектов размываются, как в жизни.
    const applySoftness = () => {
        const sinAlt = Math.min(Math.max(sunAltitude(minutes), 0), 0.999)
        const tanAlt = sinAlt / Math.sqrt(1 - sinAlt * sinAlt)
        const shadowLength = tanAlt > 0.001
            ? Math.min(modelHeight / tanAlt, shadowExtent)
            : shadowExtent
        const texelWorld = (2 * shadowExtent) / directionalLight.shadow.mapSize.x
        const radius = texelWorld > 0
            ? (SUN_ANGULAR_DIAMETER_RAD * shadowLength) / texelWorld
            : 1
        directionalLight.shadow.radius = THREE.MathUtils.clamp(
            radius, 1, MAX_SHADOW_RADIUS)
    }

    // День/ночь: интенсивности и цвета света и окружения по высоте солнца
    const applyAppearance = () => {
        const altitude = sunAltitude(minutes)
        // Насколько сейчас «день»: плавно от сумерек к высокому солнцу
        const day = smoothstep(-0.12, 0.25, altitude)
        dayFactor = day
        // Лампы моделей — ночные: им нужна обратная доля (getNightFactor)
        nightFactor = 1 - day
        // Наземная тень бледнеет вместе с направленным светом: модель к
        // сумеркам уже сливается с темнотой, площадка должна тоже
        groundShadowScale = day

        // Ночью тени не должно быть вовсе: ShadowMaterial рисует тёмное
        // пятно независимо от яркости света, поэтому за горизонтом тень
        // гасится вместе с солнцем. Днём intensity не трогаем: его затухание
        // осветляло самозатенение модели и убирало тень до заката.
        directionalLight.shadow.intensity = smoothstep(-0.08, 0, altitude)

        // Тёплый свет у горизонта, белый — когда солнце высоко
        const warmth = smoothstep(0, 0.45, altitude)

        directionalLight.intensity = DAY.directionalIntensity * day
        directionalLight.color.copy(HORIZON_COLOR).lerp(DAY.directionalColor, warmth)

        ambientLight.intensity = THREE.MathUtils.lerp(NIGHT.ambientIntensity,
            DAY.ambientIntensity, day)
        ambientLight.color.copy(NIGHT.ambientColor).lerp(DAY.ambientColor, day)

        // Яркостью окружения (scene.environmentIntensity) управляет
        // environment.ts — здесь только отдаём ему day через getDayFactor().

        // Размытие тени зависит от высоты солнца — обновляем вместе со светом
        applySoftness()
    }

    // Позиция света и его target относительно текущего маркера. Пока маркер
    // не найден — фиксированная мировая позиция (центр сцены как target).
    const applyDirection = () => {
        if (!anchor) {
            directionalLight.position.copy(DEFAULT_SUN_POSITION)
            directionalLight.target.position.set(0, 0, 0)
        } else {
            anchor.getWorldPosition(anchorPosition)
            anchor.getWorldQuaternion(anchorQuaternion)
            directionWorld.copy(directionLocal).applyQuaternion(anchorQuaternion)
            directionalLight.position.copy(anchorPosition)
                .addScaledVector(directionWorld, sunDistance)
            directionalLight.target.position.copy(anchorPosition)
        }
        directionalLight.target.updateMatrixWorld()
    }

    const setTime = (value: number) => {
        minutes = THREE.MathUtils.clamp(Number(value) || 0, 0, DAY_MINUTES)
        directionLocal = sunDirection(minutes)
        applyAppearance()
        applyDirection()
    }

    // anchorGroup текущего видимого маркера; null — вернуть свет в мировые координаты
    const setAnchor = (group: THREE.Object3D | null) => {
        anchor = group || null
        applyDirection()
    }

    // Вызывается каждый кадр: маркер живёт и дрейфует, свет едет следом
    const update = () => {
        if (anchor) applyDirection()
    }

    // Площадка тени: marker-handler.ts передаёт радиус по габаритам модели (размер
    // площадки плюс возможный сдвиг от калибровки) и её высоту. Ортокамера
    // тени должна накрыть площадку целиком, иначе длинная тень обрезается по
    // краю фрустума; far отодвигаем, потому что свет стоит на sunDistance, а
    // площадка уходит вбок далеко за модель. Высота нужна полутени: по ней
    // считается длина тени для радиуса PCF.
    // В режиме «Примерка» площадка — сотни метров (здание в реальном
    // масштабе): от неё же растёт дистанция солнца, иначе свет оказался бы
    // внутри объёма модели, а часть её вылетела за near/far теневой камеры.
    const setShadowExtent = (value: number, height: number = modelHeight) => {
        shadowExtent = Math.max(1, Number(value) || 0)
        modelHeight = Math.max(0, Number(height) || 0)
        sunDistance = THREE.MathUtils.clamp(
            Math.max(SUN_DISTANCE_MIN, shadowExtent * 1.5),
            SUN_DISTANCE_MIN, SUN_DISTANCE_MAX)
        const camera = directionalLight.shadow.camera
        camera.left = -shadowExtent
        camera.right = shadowExtent
        camera.top = shadowExtent
        camera.bottom = -shadowExtent
        camera.far = sunDistance + shadowExtent * 2 + 10
        camera.updateProjectionMatrix()
        // Ползучесть тени (acne) на больших площадках: смещение по нормали
        // должно быть порядка текселя карты теней. Штатные 2 см на площадке в
        // 300 м (тексель ~0.3 м) дают «штриховку» на фасадах — растёт вместе
        // с площадкой и ограничено, чтобы тень не отрывалась от предметов
        const texelWorld = (2 * shadowExtent) / directionalLight.shadow.mapSize.x
        directionalLight.shadow.normalBias = THREE.MathUtils.clamp(
            texelWorld * 1.5, 0.02, 0.6)
        applyDirection()
        applySoftness()
    }

    setTime(minutes)

    return {
        setTime,
        setAnchor,
        update,
        setShadowExtent,
        getTime: () => minutes,
        getGroundShadowScale: () => groundShadowScale,
        // Доля «день» (0 — глубокая ночь, 1 — день): environment.ts берёт её
        // для яркости окружения и переключения дневной/ночной карты
        getDayFactor: () => dayFactor,
        // Доля «ночь» (1 - день, 0..1): яркость ламп моделей — днём они
        // погашены, к закату разгораются (см. marker-handler.update)
        getNightFactor: () => nightFactor,
        lights: { directionalLight, ambientLight },
    }
}
