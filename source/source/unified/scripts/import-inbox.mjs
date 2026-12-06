#!/usr/bin/env node
// Синхронизация зданий из папки inbox/ с готовым к заливке контентом.
//
// Структура (файлы уже финальные, постобработка чертежей не выполняется):
//   inbox/<ИмяЗдания>/            - имя папки = имя маркера
//       1_чертёж.png              - картинка-маркер, ровно одна в корне папки
//       info.json                 - опционально: данные здания и фасадов
//       assets/                   - опционально: вложения панели (рендер, PDF, генплан);
//           render.png            - поля info.json image/document/markerImage
//           presentation.pdf      - пути задаются относительно папки здания
//       info/                     - устарело (совместимость): картинки панели,
//           cover.jpg             - имя файла указывается полем "image"; новым — assets/
//       models/
//          01_Основной.glb        - модели фасадов (1+), порядок по имени файла
//          01_Основной.png        - опционально: превью для меню (имя = имя .glb)
//
// Для каждой папки:
//   1. CLI 8th Wall -> public/image-targets/<имя>.json + 4 PNG
//   2. копирование чертежа-исходника -> dev_resources/textures/markers/
//   3. копирование моделей -> public/models/<имя>/ (лишние файлы удаляются):
//      паддинг и сжатие текстур (scripts/lib/pad-textures.mjs) + сжатие
//      геометрии meshopt (scripts/lib/optimize-gltf.mjs); модели, не менявшиеся
//      с прошлого прогона, не пересжимаются (кэш в .sync-state.json, --force)
//   4. копирование превью -> public/models/thumbnails/ (лишние удаляются)
//   5. копирование картинок info/ -> public/info/<имя>/ (устаревший путь; лишние удаляются)
//   6. пересоздание записи маркера в public/config/models.json
//   7. пересоздание данных здания в public/config/buildings.json (info.json)
//
// Удаление — простым вычёркиванием из inbox/:
//   - удали .glb (или превью) из папки здания  -> модель исчезнет из конфига и файлов;
//   - удали картинку info/ или поле "image"    -> картинка исчезнет из public/info/ (устарело);
//   - удали папку здания целиком              -> маркер и всё с ним связанное удалится.
// Список маркеров, которыми владеет inbox, хранится в <папка>/.sync-state.json —
// маркеры, добавленные вручную (add-marker и т.п.), синк не трогает. Там же —
// кэш моделей: отпечаток источника (mtime + размер) и настройки обработки;
// повторный импорт пропускает сжатие неизменённых моделей (флаг --force
// отключает кэш).
//
// В конце содержимое public/ копируется в dist/ (без пересборки бандла),
// удалённые файлы зеркально убираются из dist/.
//
// Примеры:
//   npm run import                       # все здания из inbox/
//   npm run import -- --dir /путь/к/папке
//   npm run import -- --build            # вместо копирования - npm run build
//   npm run import -- --no-sync          # только public/, без dist/
//   npm run import -- --force            # пересжать все модели, игнорируя кэш
//   npm run import -- --only ИмяЗдания   # одно здание (портал загрузки моделей)
//   npm run import -- --remove ИмяЗдания # вычистить здание после переноса
//                                        # его папки в inbox/.trash/ (портал)
import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { readAssembly, buildAssemblyConfig } from './lib/assembly-import.mjs'
import { optimizeGltf } from './lib/optimize-gltf.mjs'
import { padGltfTextures } from './lib/pad-textures.mjs'
import { copyBuildingAssets } from './lib/building-assets.mjs'
import {
    IMAGE_EXTS,
    MARKERS_DIR,
    ROOT,
    createPaths,
    isMeshoptPacked,
    naturalCompare,
    parseArgs,
    readAnchorFile,
    readBuildingInfo,
    readConfig,
    readFacadesFile,
    run,
    runImageTargetCli,
    sanitizeFacades,
    validateMarkerName,
    warnFacadesNodes,
    writeConfig,
    ENV_EXTS,
} from './lib/import-shared.mjs'

const HELP = `Синхронизация зданий из папки inbox/ с контентом и билдом

  npm run import

Структура inbox/<Имя здания>/:
  1_чертёж.png       готовая картинка-маркер (png/jpg), ровно одна в корне
  info.json          опционально: данные здания и фасадов
                     { "name": "ЖК Ереванская", "version": "AGR v.12",
                       "address": "…", "architect": "…", "stage": "…",
                       "modelDate": "…", "description": "…",
                       "image": "assets/render.png",
                       "variants": { "02_Крыло B": { "description": "…" } } }
                     — "image"/"document"/"markerImage" указывают пути в assets/
  assets/            опционально: вложения панели «Информация» —
                     рендер, PDF-презентация, картинка генплана
  info/              устарело: старый путь картинок ("image" — имя файла без
                     пути); оставлено для совместимости, новым объектам — assets/
                     (картинки фасадов variants[].image — только из info/)
  models/
    01_*.glb         модели фасадов; порядок в меню = порядок имён файлов
    01_*.png         опционально: превью модели (то же имя, что у .glb)
  город.hdr          опционально: дневная карта окружения (HDRI) — любое имя
  night.hdr          опционально: ночная карта окружения — строго имя night
  anchor.json        опционально: калибровка привязки (модель -> scale/offset/rotationY)
  facades.json       опционально: варианты фасадов внутри одного GLB
                     (авторские меши, переключаются стрелками в осмотре)

Карты окружения в корне inbox/: default.hdr (дневная для всех зданий) и
night.hdr (ночная) — имена строго default/night. В папке здания дневную
карту можно называть как угодно (важно только расширение .hdr/.exr), а
night.hdr — служебное имя ночной. Файлы копируются как есть (без паддинга
и сжатия), в git не попадают. Цепочка подстановки: ночь здания -> ночь по
умолчанию -> дневная карта -> процедурное небо.

Добавить/обновить здание  — положить/поправить папку в inbox и запустить import.
Удалить модель           — убрать .glb из models/ здания и запустить import.
Удалить картинку assets/ — убрать файл из assets/ или поле ("image"/"document"/
                           "markerImage") из info.json и запустить import.
Удалить карту окружения  — убрать .hdr/.exr из папки (или корня) и запустить import.
Удалить маркер целиком   — удалить папку здания из inbox и запустить import:
                           записи в models.json, buildings.json, environments.json,
                           модели, превью, карты окружения и маркеры исчезнут из
                           public/ и из dist/.

Модели при импорте проходят два шага (исходные .glb в inbox/ не меняются):
  1. текстуры: фон атласов «заливается» цветом ближайших UV-островов, чтобы
     не проступала тёмная сетка от mip-bleeding, затем изображения
     перекодируются без изменения разрешения (цвет — PNG/WebP, карты
     данных — только lossless WebP);
  2. геометрия: dedup/weld/prune + квантование и meshopt-сжатие
     (EXT_meshopt_compression).
Модель, уже собранная Контуром (meshopt объявлен обязательным), копируется
как есть — её байты Контур сверяет после импорта.

Повторный импорт не пересжимает модели, которые лежат в public/ и не менялись
с прошлого прогона (отпечаток — mtime + размер — хранится в .sync-state.json).
Обновил .glb заменой файла — он будет пересжат (mtime/размер изменятся).

Флаги:
  --dir <путь>   Папка с исходниками, по умолчанию inbox/ в корне проекта
  --only <имя>   Обновить только одно здание из inbox/ (имя папки): остальные
                 здания не импортируются, удаления не выполняются. Карты
                 окружения этого здания и корневые default/night обновляются
                 (их меняет портал загрузки моделей), чужие здания не трогаются.
  --env-only     Обновить только карты окружения (корневые default/night и файлы
                 всех зданий) и config/environments.json: модели и маркеры не
                 разбираются (быстро после загрузки HDRI в корень inbox/).
  --remove <имя> Вычистить здание из public/, dist/ и конфигов, не создавая
                 ничего заново. Нужен, когда папку здания уже убрали из inbox/
                 (например, портал перенёс её в inbox/.trash/): удаляет запись
                 в models.json/buildings.json/environments.json, модели,
                 превью, метаданные и исходник маркера. Несочетаем с --only.
  --out <путь>   Куда писать результат, по умолчанию public/. Полезно для
                 тестового прогона на фикстурах: dist/ при этом не обновляется
  --no-sync      Не обновлять dist/ после импорта
  --build        Вместо копирования запустить полную сборку npm run build
  --force        Пересжать все модели, игнорируя кэш .sync-state.json
  --no-pad       Копировать модели без паддинга и сжатия текстур (диагностика)
  --no-optimize  Копировать модели без сжатия геометрии (диагностика)
  --lossless     Без потерь: текстуры только lossless, геометрия без
                 квантования/meshopt (A/B-сравнение на телефоне)
  --texture-quality <1..100>  Качество WebP для цветовых карт, по умолчанию 95
`

const DIST_DIR = join(ROOT, 'dist')
const STATE_FILE = '.sync-state.json'
const isImage = (file) => IMAGE_EXTS.includes(extname(file).toLowerCase())
const isGlb = (file) => extname(file).toLowerCase() === '.glb'

// Имя файла в public/ должно быть безопасным для URL: пробелы и прочее -> "_".
const sanitizeFileName = (file) => file.replace(/[^\p{L}\p{N}._-]+/gu, '_')

// Ключ для сравнения имён без учёта регистра. Нужен, чтобы Windows и Linux
// вели себя одинаково: там, где Linux заведёт два файла (`Wing` и `wing`),
// Windows/macOS держат один — и один молча затрёт другой. Сравниваем в JS,
// а не через файловую систему, поэтому поведение одинаково на обеих ОС.
const caseKey = (value) => value.toLowerCase()

// Части метаданных маркера, которые генерирует CLI 8th Wall.
const MARKER_META_PARTS = ['original', 'cropped', 'luminance', 'thumbnail']

// Точные имена метаданных маркера: <имя>.json и
// <имя>_{original,cropped,luminance,thumbnail}.<ext>, где расширение — как у
// ИСХОДНОЙ картинки (CLI сохраняет её формат: png остаётся png, jpg — jpg).
// Суффиксы точные, а не по префиксу: имя `Kontur` не должно задеть файлы
// маркера `Kontur_9213ea02039f`.
function markerMetadataNames(name) {
    const names = [`${name}.json`]
    for (const ext of IMAGE_EXTS) {
        for (const part of MARKER_META_PARTS) names.push(`${name}_${part}${ext}`)
    }
    return names
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} МБ`

// Название модели в меню: имя файла без расширения и без ведущего номера
// ("02_Крыло B.glb" -> "Крыло B", "01_Основной.glb" -> "Основной").
function labelFromStem(stem) {
    return stem.replace(/^\s*\d+[\s._-]*/, '').trim()
}

// Превью для модели: картинка в models/ с тем же базовым именем (png в приоритете).
function findPreview(modelsDir, stem) {
    // Без учёта регистра: на Windows `Wing.glb` и `wing.png` — та же пара, что
    // на Linux (а совпадающие по регистру модели теперь отклоняются, так что
    // неоднозначности нет).
    const key = caseKey(stem)
    const candidates = readdirSync(modelsDir).filter((file) => {
        if (!isImage(file)) return false
        const base = file.slice(0, -extname(file).length)
        return caseKey(base) === key
    })
    if (candidates.length === 0) return null
    const rank = (file) => {
        const ext = extname(file).toLowerCase()
        return ext === '.png' ? 0 : ext === '.jpg' ? 1 : 2
    }
    return candidates.sort((a, b) => rank(a) - rank(b) || naturalCompare(a, b))[0]
}

// --- Карты окружения (HDRI) -------------------------------------------------
// Импортируются как есть, без паддинга и сжатия: это готовые карты неба для
// отражений (см. src/environment.ts). В корне inbox/ — default.* (дневная для
// всех зданий) и night.* (ночная); в папке здания — любая *.hdr/*.exr, при
// этом night.* — ночная карта здания, остальные — дневная (первая по имени).
// Поиск только по имени файла, ручных полей в конфигах нет.

const isEnvFile = (file) => ENV_EXTS.includes(extname(file).toLowerCase())
const envStem = (file) => file.slice(0, -extname(file).length)
const isNightEnv = (file) => envStem(file).toLowerCase() === 'night'

// При равных именах предпочитаем .hdr: он легче и разбирается на телефоне
// в разы быстрее, чем .exr.
const envExtRank = (file) => (extname(file).toLowerCase() === '.hdr' ? 0 : 1)

// Порядок выбора: сначала имя (числовая сортировка, как у моделей), при
// одинаковом имени — формат (.hdr раньше .exr).
const compareEnvFiles = (a, b) =>
    naturalCompare(envStem(a), envStem(b)) || envExtRank(a) - envExtRank(b)

// Крупные HDRI долго качаются и разбираются на телефоне — предупреждаем, но
// импорт не роняем: карта может быть намеренно большой.
const ENV_SIZE_WARN = 5 * 1024 * 1024

// Файлы окружения в папке (models/ подпапки не трогаем — только файлы сверху).
function listEnvFiles(dir) {
    return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && isEnvFile(e.name))
        .map((e) => e.name)
}

// Выбирает один файл из кандидатов. Несколько файлов одного назначения — не
// ошибка: предупреждаем и берём лучший (см. compareEnvFiles).
function pickEnvFile(candidates, label) {
    if (candidates.length === 0) return null
    const sorted = [...candidates].sort(compareEnvFiles)
    if (sorted.length > 1) {
        console.warn(
            `[env] ${label}: несколько файлов (${sorted.join(', ')}) — беру ` +
            `"${sorted[0]}", остальные игнорируются`
        )
    }
    return sorted[0]
}

// Копирует HDRI из sourceDir в public/environments/<куда> и возвращает
// относительный путь для конфига (для URL — всегда через "/").
function copyEnvFile(sourceDir, file, destDir, paths) {
    mkdirSync(destDir, { recursive: true })
    const source = join(sourceDir, file)
    const size = statSync(source).size
    if (size > ENV_SIZE_WARN) {
        console.warn(
            `[env] ${file}: ${mb(size)} — крупный HDRI, на телефоне будет ` +
            'долго грузиться и разбираться (советуем equirect 1–2k и .hdr)'
        )
    }
    const destFile = sanitizeFileName(file)
    copyFileSync(source, join(destDir, destFile))
    const relPath = join(destDir, destFile)
        .slice(paths.publicDir.length + 1)
        .split('\\')
        .join('/')
    console.log(`[env] ${file} -> ${relPath}`)
    return relPath
}

// Карты окружения одного здания: копирование и чистка его подпапки в
// public/environments/<имя>/. Используется полным импортом и режимом --only
// (загрузка HDRI через портал меняет карты здания).
function importBuildingEnvironments(inboxDir, name, del, paths, environments) {
    const buildingDir = join(inboxDir, name)
    const files = listEnvFiles(buildingDir)
    const destDir = join(paths.environmentsDir, name)
    const set = {}
    const buildingDay = pickEnvFile(files.filter((f) => !isNightEnv(f)), `${name}: дневная карта`)
    if (buildingDay) set.day = copyEnvFile(buildingDir, buildingDay, destDir, paths)
    const buildingNight = pickEnvFile(files.filter(isNightEnv), `${name}: ночная карта`)
    if (buildingNight) set.night = copyEnvFile(buildingDir, buildingNight, destDir, paths)

    if (existsSync(destDir)) {
        const kept = new Set(Object.values(set).map((rel) => basename(rel)))
        for (const file of readdirSync(destDir)) {
            if (!kept.has(file)) del(`environments/${name}/${file}`)
        }
        if (readdirSync(destDir).length === 0) del(`environments/${name}`)
    }
    if (set.day || set.night) environments.buildings[name] = set
    else delete environments.buildings[name]
}

// Карты окружения всего inbox. environments — рантайм-конфиг
// public/config/environments.json:
// { "default": { "day": …, "night": … }, "buildings": { "<имя>": { … } } }.
// Цепочка подстановки в рантайме: ночь здания -> ночь по умолчанию ->
// дневная карта (гасится интенсивностью) -> процедурное небо.
function importEnvironments(inboxDir, buildingNames, del, paths, environments) {
    // 1. Корень inbox/: default.* (день) и night.* (ночь) для всех зданий.
    const rootFiles = listEnvFiles(inboxDir)
    const strays = rootFiles.filter((f) => {
        const stem = envStem(f).toLowerCase()
        return stem !== 'default' && stem !== 'night'
    })
    if (strays.length > 0) {
        console.warn(
            `[env] в корне inbox/ пропущены: ${strays.join(', ')} — здесь ` +
            'поддерживаются только default.* (день) и night.* (ночь)'
        )
    }

    const defaultSet = {}
    const dayFile = pickEnvFile(
        rootFiles.filter((f) => envStem(f).toLowerCase() === 'default'),
        'inbox/: дневная карта'
    )
    if (dayFile) defaultSet.day = copyEnvFile(inboxDir, dayFile, paths.environmentsDir, paths)
    const nightFile = pickEnvFile(rootFiles.filter(isNightEnv), 'inbox/: ночная карта')
    if (nightFile) defaultSet.night = copyEnvFile(inboxDir, nightFile, paths.environmentsDir, paths)
    if (defaultSet.day || defaultSet.night) environments.default = defaultSet
    else delete environments.default

    // 2. Файлы зданий: дневная — первая по имени кроме night.*, ночная — night.*.
    const keptRoot = new Set()
    Object.values(defaultSet).forEach((rel) => keptRoot.add(basename(rel)))
    if (existsSync(paths.environmentsDir)) {
        for (const file of readdirSync(paths.environmentsDir)) {
            const abs = join(paths.environmentsDir, file)
            // Подпапки зданий чистятся ниже; здесь — только файлы корня.
            if (!statSync(abs).isFile() || keptRoot.has(file)) continue
            del(`environments/${file}`)
        }
    }

    for (const name of buildingNames) {
        importBuildingEnvironments(inboxDir, name, del, paths, environments)
    }
}

// Запись config/environments.json с отсортированными ключами — файл не
// «дрожит» от порядка папок (общий вид для полного импорта и --env-only).
function writeSortedEnvironments(paths, environments) {
    const sorted = {}
    if (environments.default) sorted.default = environments.default
    sorted.buildings = {}
    Object.keys(environments.buildings).sort(naturalCompare).forEach((key) => {
        sorted.buildings[key] = environments.buildings[key]
    })
    writeConfig(paths.environmentsPath, sorted)
}

// Запись config/buildings.json с отсортированными ключами.
function writeSortedBuildings(paths, buildings) {
    const sorted = {}
    Object.keys(buildings).sort(naturalCompare).forEach((key) => {
        sorted[key] = buildings[key]
    })
    writeConfig(paths.buildingsPath, sorted)
    return sorted
}

// --- Картинки панели «Информация» (info.json -> public/info/) ---------------
// Файлы лежат в inbox/<здание>/info/ и копируются как есть; ссылки в info.json —
// только имена файлов (без путей), в конфиг попадают пути от public/
// ("info/<здание>/…"). Файлы без ссылок не копируются (предупреждение),
// «осиротевшие» файлы public/info/<здание>/ удаляются — смена картинки не
// оставляет мусор. Ключи "variants" приводятся к id моделей
// ("<маркер>__<имя файла без .glb>") — по ним рантайм находит блок активного
// фасада (см. src/info-menu.ts).

// Разрешает ссылку "image" в имя файла папки info/: сначала точное имя, затем
// совпадение после очистки (при копировании пробелы и т.п. заменяются на "_").
function resolveInfoFile(files, image, label) {
    if (files.includes(image)) return image
    const sanitized = sanitizeFileName(image)
    const match = files.find((file) => sanitizeFileName(file) === sanitized)
    if (match) return match
    throw new Error(
        `${label}: файл "${image}" не найден в info/ ` +
        `(есть: ${files.join(', ') || '—'})`
    )
}

function importInfoImages(buildingDir, name, del, paths, info, entries, modelStems) {
    const srcDir = join(buildingDir, 'info')
    const files = existsSync(srcDir)
        ? readdirSync(srcDir, { withFileTypes: true })
            .filter((e) => e.isFile() && isImage(e.name))
            .map((e) => e.name)
        : []
    const destDir = join(paths.infoDir, name)

    // info.json нет — источник правды пуст: старые картинки удаляются,
    // файлы в info/ не используются (предупреждаем, чтобы не искать причину)
    if (!info) {
        if (files.length > 0) {
            console.warn(
                `[info] "${name}": папка info/ есть, но info.json отсутствует — картинки не используются`
            )
        }
        if (existsSync(destDir)) del(`info/${name}`)
        return null
    }

    const stemToId = new Map()
    entries.forEach((entry, index) => {
        const stem = modelStems[index]
        // Модель «Этажи» (пакет floors/) — не файл из models/: своего имени для info.json у неё нет
        if (stem === undefined) return
        // Точное имя и очищенное (пробелы -> "_"), плюс регистронезависимые
        // варианты: info.json могли написать на другой ОС, где регистр в
        // именах файлов не сохраняется, — ищем и без учёта регистра.
        for (const variant of [stem, sanitizeFileName(stem)]) {
            stemToId.set(variant, entry.id)
            stemToId.set(caseKey(variant), entry.id)
        }
    })

    const kept = new Set()
    const usedFiles = new Set()
    // dest-файл -> источник: два разных исходника не должны слиться в одно
    // имя после очистки (иначе один молча перезапишет другой)
    const destSources = new Map()

    const takeImage = (image, label) => {
        const file = resolveInfoFile(files, image, label)
        usedFiles.add(file)
        mkdirSync(destDir, { recursive: true })
        const destFile = assemblySource ? `assembly/${file.split('/').map(sanitizeFileName).join('/')}` : sanitizeFileName(file)
        const previous = destSources.get(destFile)
        if (previous && previous !== file) {
            throw new Error(
                `${label}: файлы "${previous}" и "${file}" сливаются в одно имя ` +
                `"${destFile}" после очистки — переименуй один из них`
            )
        }
        destSources.set(destFile, file)
        copyFileSync(join(srcDir, file), join(destDir, destFile))
        console.log(`[info] ${file} -> info/${name}/${destFile}`)
        kept.add(destFile)
        return `info/${name}/${destFile}`
    }

    const resolved = { ...info }
    if (info.image && !info.image.includes('/')) {
        resolved.image = takeImage(info.image, `info.json для "${name}"`)
    }

    if (info.variants) {
        const variants = {}
        Object.entries(info.variants).forEach(([key, variant]) => {
            const modelId = stemToId.get(key) || stemToId.get(caseKey(key))
            if (!modelId) {
                console.warn(
                    `[info] "${name}": variants["${key}"] пропущен — нет модели с таким ` +
                    `именем (есть: ${modelStems.join(', ')})`
                )
                return
            }
            const next = { ...variant }
            if (variant.image) {
                next.image = takeImage(
                    variant.image,
                    `info.json для "${name}" → variants["${key}"]`
                )
            }
            variants[modelId] = next
        })
        if (Object.keys(variants).length > 0) resolved.variants = variants
        else delete resolved.variants
    }

    const unused = files.filter((file) => !usedFiles.has(file))
    if (unused.length > 0) {
        console.warn(
            `[info] "${name}": файлы info/ без ссылок в info.json пропущены: ${unused.join(', ')}`
        )
    }

    if (existsSync(destDir)) {
        for (const file of readdirSync(destDir)) {
            if (!kept.has(file)) del(`info/${name}/${file}`)
        }
        if (readdirSync(destDir).length === 0) del(`info/${name}`)
    }

    return resolved
}

// Создаёт функцию удаления файла public/ с записью относительного пути
// в общий список removed — по нему потом зеркально чистится dist/.
function makeDeleter(removed, paths) {
    return (relPath) => {
        const abs = join(paths.publicDir, relPath)
        if (existsSync(abs)) {
            rmSync(abs, { force: true, recursive: true })
            removed.push(relPath)
            console.log(`[del] ${relPath}`)
        }
    }
}

// Точечный синк в dist/ после импорта одного здания (--only): копируем только
// файлы этого здания, а не весь public/ — загрузка модели через портал не
// должна каждый раз перекопировать всю библиотеку. Если сборки нет вовсе
// (чистый клон без npm run build), dist/ не создаём: полусобранный каталог
// только запутал бы check-build.
function syncDistSelective(paths, name, removed) {
    if (!existsSync(join(DIST_DIR, 'index.html'))) {
        console.warn('[sync] dist/ ещё не собран (нет index.html) — синк пропущен, собери npm run build')
        return
    }
    for (const relPath of [...new Set(removed)]) {
        rmSync(join(DIST_DIR, relPath), { force: true, recursive: true })
    }

    const replace = (rel) => {
        const src = join(paths.publicDir, rel)
        const dest = join(DIST_DIR, rel)
        rmSync(dest, { force: true, recursive: true })
        if (!existsSync(src)) return
        mkdirSync(dirname(dest), { recursive: true })
        cpSync(src, dest, { recursive: true })
    }
    replace('config/models.json')
    replace('config/buildings.json')
    replace('config/environments.json')
    replace(join('models', name))
    replace(join('info', name))
    replace(join('project-assets', name))
    replace(join('environments', name))

    // Корневые карты окружения (default/night в public/environments/) —
    // их может менять портал при загрузке карты «для всех зданий».
    const envSrc = join(paths.publicDir, 'environments')
    if (existsSync(envSrc)) {
        mkdirSync(join(DIST_DIR, 'environments'), { recursive: true })
        for (const file of readdirSync(envSrc)) {
            const abs = join(envSrc, file)
            if (!statSync(abs).isFile()) continue
            copyFileSync(abs, join(DIST_DIR, 'environments', file))
        }
    }

    // image-targets/<имя>.* — набор детерминированный: убираем в dist/ прежние
    // файлы этого маркера, которых нет в public/ (например, набор прошлого
    // расширения — маркер заменили .png -> .jpg), затем копируем текущий.
    // Имена точные и без учёта регистра: имя `Kontur` не должно задеть файлы
    // маркера `Kontur_9213ea02039f`.
    const targetsSrc = join(paths.publicDir, 'image-targets')
    const targetsDist = join(DIST_DIR, 'image-targets')
    if (existsSync(targetsSrc)) {
        mkdirSync(targetsDist, { recursive: true })
        const metaKeys = new Set(markerMetadataNames(name).map(caseKey))
        const srcFiles = readdirSync(targetsSrc).filter((file) => metaKeys.has(caseKey(file)))
        const currentKeys = new Set(srcFiles.map(caseKey))
        for (const file of readdirSync(targetsDist)) {
            if (metaKeys.has(caseKey(file)) && !currentKeys.has(caseKey(file))) {
                rmSync(join(targetsDist, file), { force: true })
            }
        }
        for (const file of srcFiles) {
            copyFileSync(join(targetsSrc, file), join(targetsDist, file))
        }
    }

    // Превью моделей: старые файлы здания убираем, текущие копируем.
    const thumbsSrc = join(paths.publicDir, 'models', 'thumbnails')
    const thumbsDist = join(DIST_DIR, 'models', 'thumbnails')
    if (existsSync(thumbsDist)) {
        for (const file of readdirSync(thumbsDist)) {
            if (file.startsWith(`${name}__`)) rmSync(join(thumbsDist, file), { force: true })
        }
    }
    if (existsSync(thumbsSrc)) {
        mkdirSync(thumbsDist, { recursive: true })
        for (const file of readdirSync(thumbsSrc)) {
            if (file.startsWith(`${name}__`)) copyFileSync(join(thumbsSrc, file), join(thumbsDist, file))
        }
    }
    console.log(`[sync] dist/: обновлено только здание "${name}"`)
}

// Точечный синк карт окружения в dist/ (режим --env-only): конфиг
// environments.json и вся папка environments/ (корневые default/night и
// подпапки зданий — их файлов немного, копировать целиком дешевле, чем
// разбирать, что изменилось).
function syncDistEnvironments(paths, removed) {
    if (!existsSync(join(DIST_DIR, 'index.html'))) {
        console.warn('[sync] dist/ ещё не собран (нет index.html) — синк пропущен, собери npm run build')
        return
    }
    for (const relPath of [...new Set(removed)]) {
        rmSync(join(DIST_DIR, relPath), { force: true, recursive: true })
    }
    const replace = (rel) => {
        const src = join(paths.publicDir, rel)
        const dest = join(DIST_DIR, rel)
        rmSync(dest, { force: true, recursive: true })
        if (!existsSync(src)) return
        mkdirSync(dirname(dest), { recursive: true })
        cpSync(src, dest, { recursive: true })
    }
    replace('config/environments.json')
    replace('environments')
    console.log('[sync] dist/: обновлены только карты окружения')
}

// --- Служебный файл состояния (.sync-state.json) ----------------------------
// Хранит реестр маркеров inbox и кэш обработки моделей:
//   { "markers": [...],
//     "models": { "<маркер>/<файл.glb>": { mtimeMs, size, settings, outSize } } }
// Кэш позволяет повторному импорту не пересжимать модели, которые уже лежат
// в public/ и не менялись. Файл в git не попадает, но переживает клон/бэкап
// вместе с папкой inbox/ — см. docs/inbox.md.

function loadState(inboxDir) {
    try {
        const parsed = JSON.parse(readFileSync(join(inboxDir, STATE_FILE), 'utf8'))
        const markers = Array.isArray(parsed.markers) ? parsed.markers : []
        const models = parsed.models && typeof parsed.models === 'object' && !Array.isArray(parsed.models)
            ? parsed.models
            : {}
        return { markers, models }
    } catch {
        return { markers: [], models: {} }
    }
}

function saveState(inboxDir, state) {
    const models = {}
    Object.keys(state.models).sort(naturalCompare).forEach((key) => {
        models[key] = state.models[key]
    })
    writeFileSync(
        join(inboxDir, STATE_FILE),
        JSON.stringify({ markers: [...state.markers].sort(naturalCompare), models }, null, 2) + '\n'
    )
}

// Версия кэша: при изменении пайплайна паддинга/сжатия (scripts/lib/*) её нужно
// поднять, тогда старые записи перестанут подходить и модели пересожмутся.
const CACHE_VERSION = 1

// Настройки обработки входят в отпечаток: смена флагов (--lossless,
// --texture-quality и т.п.) должна пересжать модель, а не подхватить файл,
// сделанный другим режимом.
const cacheSettings = ({ pad, optimize, lossless, textureQuality }) =>
    `v${CACHE_VERSION};pad=${pad ? 1 : 0};optimize=${optimize ? 1 : 0};lossless=${lossless ? 1 : 0};q=${textureQuality}`

// Отпечаток источника — mtime + размер: содержимое .glb меняется заменой или
// повторным экспортом, оба случая обновляют mtime. Если этого окажется мало
// (например, файл вернули из архива с сохранением времени), есть `--force`.
const fingerprintOf = (file) => {
    const stat = statSync(file)
    return { mtimeMs: stat.mtimeMs, size: stat.size }
}

// Кэш попадает, если источник не менялся, настройки те же и результат на месте
// и не повреждён (размер совпадает). Ручная чистка public/ даёт промах.
function cacheHit(entry, fingerprint, settings, target) {
    if (!entry) return false
    if (entry.mtimeMs !== fingerprint.mtimeMs || entry.size !== fingerprint.size) return false
    if (entry.settings !== settings) return false
    if (!existsSync(target)) return false
    return statSync(target).size === entry.outSize
}

// Читает inbox/<имя>/anchor.json — ручную калибровку привязки модели к
// чертежу. Файл необязательный; ключи — имена моделей без ".glb" либо
// "default" (общий для всех моделей здания).
function readAnchorOverrides(buildingDir, name) {
    return readAnchorFile(join(buildingDir, 'anchor.json'), `anchor.json для "${name}"`)
}

// Читает inbox/<имя>/facades.json — варианты фасадов внутри одной модели
// (авторские меши Main/MainV2 в одном GLB). Файл необязательный; ключи — имена
// моделей без ".glb" либо "default" (общий блок для всех моделей здания).
// Импорт переносит блок в models.json у соответствующей записи — раньше его
// правили руками, и повторный импорт затирал (см. src/facade-meshes.ts).
function readFacadesOverrides(buildingDir, name) {
    return readFacadesFile(join(buildingDir, 'facades.json'), `facades.json для "${name}"`)
}

// Полное удаление маркера: запись в models.json, модели, превью,
// метаданные маркера и исходник в dev_resources. Маркеров, созданных
// вручную, это не касается — удаляем только по явному имени.
function removeMarker(name, del, paths, environments) {
    if (!validateMarkerName(name)) {
        console.warn(`[del] пропущено "${name}": некорректное имя маркера`)
        return false
    }
    let inConfig = false
    if (existsSync(paths.configPath)) {
        const config = readConfig(paths.configPath)
        const marker = config[name]
        if (marker) {
            for (const model of marker) {
                if (model.url) del(model.url)
                if (model.thumbnail) del(model.thumbnail)
            }
            delete config[name]
            writeConfig(paths.configPath, config)
            inConfig = true
        }
    }

    // Карта окружения здания (HDRI) — из конфига и файлов.
    if (environments && environments.buildings && environments.buildings[name]) {
        delete environments.buildings[name]
    }

    // Подпапка моделей маркера целиком (включая неучтённые в конфиге файлы).
    del(`models/${name}`)
    del(`project-assets/${name}`)

    // Превью импорта: <имя>__*.png/jpg + превью add-marker: <имя>.png.
    if (existsSync(paths.thumbsDir)) {
        for (const file of readdirSync(paths.thumbsDir)) {
            const isImportThumb = file.startsWith(`${name}__`)
            const isFlatThumb = file === `${name}.png` || file === `${name}.jpg` || file === `${name}.jpeg`
            if (isImportThumb || isFlatThumb) del(`models/thumbnails/${file}`)
        }
    }

    // Метаданные маркера, сгенерированные CLI 8th Wall. Имена — точные
    // (<имя>.json + 4 части), расширение — как у исходной картинки, поэтому
    // перебираем IMAGE_EXTS: маркер-исходник в jpg иначе оставлял бы
    // «сиротские» файлы в public/image-targets/ и dist/.
    for (const file of markerMetadataNames(name)) {
        del(`image-targets/${file}`)
    }

    // Карты окружения здания (HDRI), скопированные импортом.
    del(`environments/${name}`)

    // Картинки панели «Информация» (info.json → public/info/<имя>/).
    del(`info/${name}`)

    // Исходник чертежа (локальный, в dist/ не попадает).
    for (const ext of IMAGE_EXTS) {
        rmSync(join(MARKERS_DIR, `${name}${ext}`), { force: true })
    }
    return inConfig
}

async function importBuilding(buildingDir, name, del, paths, buildings, state, {
    pad = true,
    optimize = true,
    lossless = false,
    textureQuality = 95,
    force = false,
} = {}) {
    if (!validateMarkerName(name)) {
        throw new Error(
            'имя папки может содержать только буквы, цифры, "_" и "-" (без пробелов и слэшей)'
        )
    }

    // 1. Картинка-маркер: ровно одна в корне папки здания.
    const topImages = readdirSync(buildingDir, { withFileTypes: true })
        .filter((e) => e.isFile() && isImage(e.name))
        .map((e) => e.name)
    if (topImages.length === 0) {
        throw new Error('в корне папки нет картинки-маркера (png/jpg) — положи чертёж рядом с models/')
    }
    if (topImages.length > 1) {
        throw new Error(
            `в корне папки несколько картинок (${topImages.join(', ')}) — маркер должен быть один, ` +
            'превью клади в models/ рядом с моделью'
        )
    }

    // 2. Модели из подпапки models/ в порядке имён файлов.
    const assemblyDir = join(buildingDir, 'assembly')
    const assemblySource = existsSync(assemblyDir) ? readAssembly(assemblyDir) : null
    const modelsDir = assemblySource ? assemblyDir : join(buildingDir, 'models')
    // Режим «Этажи»: пакет floors/ из tools/ifc-to-glb/ar_sections.py (floors.json + GLB)
    const floorsDir = join(buildingDir, 'floors')
    // Без floors.json — готовые GLB по уровням: порядок — по номеру в начале имени,
    // подпись — остаток имени («1_Подвал.glb», «2_1 этаж.glb»)
    const stackFiles = existsSync(floorsDir) && !existsSync(join(floorsDir, 'floors.json'))
        ? readdirSync(floorsDir).filter((file) => isGlb(file)).sort(naturalCompare)
        : []
    const floorsManifest = existsSync(join(floorsDir, 'floors.json'))
        ? JSON.parse(readFileSync(join(floorsDir, 'floors.json'), 'utf8'))
        : stackFiles.length ? {
            mode: 'stack', cut: 0, building: stackFiles[0], layers: [],
            floors: stackFiles.map((file, index) => {
                const stem = file.replace(/\.glb$/i, '')
                const number = stem.match(/^\s*(\d+)/)?.[1]
                const rest = stem.replace(/^\s*\d+[\s_.-]*/, '').replace(/_/g, ' ').trim()
                return { id: `f${index}`, label: rest || `Уровень ${number || index + 1}`, file, y: index }
            }),
        } : null
    if (!existsSync(modelsDir) && !floorsManifest) {
        throw new Error('нет подпапки models/ — положи .glb модели в неё')
    }
    const modelFiles = assemblySource
        ? [...new Set(assemblySource.layers.flatMap(layer => layer.parts.flatMap(part => part.variants.map(variant => variant.file))))]
        : existsSync(modelsDir) ? readdirSync(modelsDir).filter((file) => isGlb(file)).sort(naturalCompare) : []
    if (modelFiles.length === 0 && !floorsManifest) {
        throw new Error('в models/ нет ни одной .glb модели')
    }

    // 3. Исходник маркера (копия как есть, без обработки).
    const imageFile = topImages[0]
    const imageExt = extname(imageFile).toLowerCase()
    mkdirSync(MARKERS_DIR, { recursive: true })
    // Прежний исходник маркера этого здания мог быть другого формата
    // (заменили .png на .jpg и наоборот) — убираем, чтобы в dev_resources
    // не копились оба.
    for (const ext of IMAGE_EXTS) {
        if (ext !== imageExt) rmSync(join(MARKERS_DIR, `${name}${ext}`), { force: true })
    }
    const markerSource = join(MARKERS_DIR, `${name}${imageExt}`)
    copyFileSync(join(buildingDir, imageFile), markerSource)
    console.log(`[img] исходник маркера: ${markerSource}`)

    // 3а. Убираем набор метаданных ДРУГОГО расширения (маркер заменили,
    // например, .png -> .jpg): CLI перезаписывает только файлы своего формата,
    // а набор прошлого остался бы «сиротами» в public/image-targets/ и уехал бы
    // в dist/ и публикацию. Файлы текущего расширения не трогаем — их
    // перезапишет CLI (лишнего удаления и шума в dist/ не создаём).
    if (existsSync(paths.targetsDir)) {
        const stale = new Set()
        for (const ext of IMAGE_EXTS) {
            if (ext === imageExt) continue
            for (const part of MARKER_META_PARTS) stale.add(caseKey(`${name}_${part}${ext}`))
        }
        for (const file of readdirSync(paths.targetsDir)) {
            if (stale.has(caseKey(file))) del(`image-targets/${file}`)
        }
    }

    // 4. Метаданные маркера через CLI 8th Wall.
    mkdirSync(paths.targetsDir, { recursive: true })
    await runImageTargetCli(markerSource, name, paths.targetsDir)

    // 5. Модели и превью -> public/. Новые копируются, «осиротевшие» удаляются
    // после успешного копирования, чтобы сбой не оставил маркер без файлов.
    const destDir = join(paths.modelsDir, name)
    mkdirSync(destDir, { recursive: true })
    mkdirSync(paths.thumbsDir, { recursive: true })

    // Существующий конфиг читаем заранее: блок anchor (калибровку привязки)
    // правит человек прямо в models.json, и импорт должен его сохранить.
    const config = readConfig(paths.configPath)
    const previousModels = config[name] || []

    // Калибровка привязки из inbox/<имя>/anchor.json — источник правды,
    // переживающий клон/бэкап. Формат: ключ = имя файла модели без ".glb"
    // (или "default"), значение = { scale, offset, rotationY }.
    // Приоритет выше, чем у anchor в models.json.
    const anchorOverrides = readAnchorOverrides(buildingDir, name)

    // Варианты фасадов из inbox/<имя>/facades.json — блок ModelOption.facades
    // для моделей с авторскими мешами внутри одного GLB (Рублёвское: Main и
    // MainV2, скрытый служебный Light). Источник правды — файл в inbox,
    // иначе повторный импорт затирал бы ручную правку models.json.
    const facadesOverrides = readFacadesOverrides(buildingDir, name)

    // Данные здания и фасадов для шапки и панели «Информация» (info.json).
    // Необязательный файл: нет файла — запись в buildings.json удаляется
    // (источник правды — inbox).
    const info = readBuildingInfo(join(buildingDir, 'info.json'), `info.json для "${name}"`)

    const keptDestFiles = new Set()
    const keptThumbs = new Set()

    // Отпечаток настроек обработки: не совпал с прошлым прогоном — сжимаем заново.
    const settings = cacheSettings({ pad, optimize, lossless, textureQuality })
    const prefix = `${name}/`
    let cached = 0

    // Копирование моделей: паддинг + сжатие текстур, затем сжатие геометрии.
    // Исходный GLB в inbox/ остаётся как есть — всё применяется к копии,
    // поэтому повторный импорт идемпотентен (см. scripts/lib/pad-textures.mjs
    // и scripts/lib/optimize-gltf.mjs). Неизменённые модели не пересжимаются:
    // отпечаток источника и размер результата сверяются с .sync-state.json.
    for (const file of modelFiles) {
        const destFile = assemblySource ? `assembly/${file.split('/').map(sanitizeFileName).join('/')}` : sanitizeFileName(file)
        // Регистронезависимо: `Wing.glb` и `wing.glb` на Windows/macOS — один
        // файл, и один молча затёр бы другой. Проверяем в JS, поэтому и на
        // Linux (где это два разных файла) ведём себя так же — единообразно.
        const fileKey = caseKey(destFile)
        if (keptDestFiles.has(fileKey)) {
            throw new Error(`имена моделей сливаются после очистки/без учёта регистра: "${file}" и соседняя — переименуй файлы`)
        }
        keptDestFiles.add(fileKey)

        const source = join(modelsDir, file)
        const target = join(destDir, destFile)
        mkdirSync(dirname(target), { recursive: true })
        const relTarget = join('models', name, destFile)
        const cacheKey = `${name}/${destFile}`
        const fingerprint = fingerprintOf(source)

        // Уже сжатая meshopt-модель (Контур: lossless-meshopt-only) идёт в
        // public/ байт-в-байт: пайплайн её не трогает — Контур сверяет SHA256
        // после импорта, а паддинг/dedup читают буферы напрямую и на сжатых
        // данных работать не умеют. Своя строка настроек, чтобы смена флагов
        // не вызывала ложную пересборку.
        const packed = isMeshoptPacked(source)
        const effectiveSettings = packed ? `v${CACHE_VERSION};packed=1` : settings

        if (!force && cacheHit(state.models[cacheKey], fingerprint, effectiveSettings, target)) {
            const entry = state.models[cacheKey]
            state.models[cacheKey] = { ...entry, ...fingerprint, settings: effectiveSettings }
            cached++
            console.log(`[glb] ${file} -> ${relTarget} (без изменений, пропускаю сжатие)`)
            continue
        }

        const parts = []

        let texStats = null
        if (packed) {
            copyFileSync(source, target)
        } else if (pad && optimize) {
            // Сначала текстуры (в temp), затем геометрия — итоговый файл пишет
            // gltf-transform, поверх корректного GLB из pad-textures.
            const paddedPath = `${target}.pad.tmp`
            texStats = await padGltfTextures(source, paddedPath, {
                quality: textureQuality,
                lossless,
            })
            try {
                const opt = await optimizeGltf(paddedPath, target, { compress: !lossless })
                parts.push(`геометрия ${mb(opt.before)} -> ${mb(opt.after)}`)
            } finally {
                rmSync(paddedPath, { force: true })
            }
        } else if (pad) {
            texStats = await padGltfTextures(source, target, {
                quality: textureQuality,
                lossless,
            })
        } else if (optimize) {
            const opt = await optimizeGltf(source, target, { compress: !lossless })
            parts.push(`геометрия ${mb(opt.before)} -> ${mb(opt.after)}`)
        } else {
            copyFileSync(source, target)
        }

        state.models[cacheKey] = {
            ...fingerprint,
            settings: effectiveSettings,
            outSize: statSync(target).size,
        }

        if (texStats) {
            parts.unshift(`текстур: ${texStats.images}` +
                (texStats.encoded > 0
                    ? `, текстур ${mb(texStats.bytesBefore)} -> ${mb(texStats.bytesAfter)}` +
                    (texStats.converted > 0 ? `, webp: ${texStats.converted}` : '')
                    : ''))
            if (texStats.skipped.length > 0) {
                parts.push(`пропущено: ${texStats.skipped.join('; ')}`)
            }
        }
        console.log(packed
            ? `[glb] ${file} -> ${relTarget} (уже сжат meshopt — копирую как есть)`
            : parts.length > 0
                ? `[glb] ${file} -> ${relTarget} (${parts.join('; ')})`
                : `[copy] ${file} -> ${relTarget}`)
    }

    // Чистим кэш моделей маркера, которых больше нет в папке здания.
    for (const key of Object.keys(state.models)) {
        if (key.startsWith(prefix)) {
            const destFile = key.slice(prefix.length)
            if (!keptDestFiles.has(caseKey(destFile))) delete state.models[key]
        }
    }
    if (cached > 0) {
        console.log(`[glb] пересжато моделей: ${modelFiles.length - cached}, пропущено: ${cached}`)
    }

    const assembly = assemblySource ? await buildAssemblyConfig(assemblySource,
        file => join(destDir, 'assembly', ...file.split('/').map(sanitizeFileName)),
        file => `models/${name}/assembly/${file.split('/').map(sanitizeFileName).join('/')}`) : null
    const assemblyEntry = assembly ? {
        id: `${name}__assembly`, label: 'Сборка', thumbnail: null, isDefault: true,
        url: assembly.layers[0].parts[0].variants.find(v => v.id === assembly.layers[0].parts[0].default).url,
        assembly,
    } : null
    if (assemblyEntry) {
        const anchor = anchorOverrides.assembly || anchorOverrides.default || previousModels.find(m => m.id === assemblyEntry.id)?.anchor
        if (anchor) assemblyEntry.anchor = anchor
    }
    const entries = assemblyEntry ? [assemblyEntry] : modelFiles.map((file, index) => {
        const stem = file.slice(0, -4)
        const destFile = assemblySource ? `assembly/${file.split('/').map(sanitizeFileName).join('/')}` : sanitizeFileName(file)

        let thumbnailRel = null
        const preview = findPreview(modelsDir, stem)
        if (preview) {
            const thumbName = `${name}__${destFile.slice(0, -4)}${extname(preview).toLowerCase()}`
            copyFileSync(join(modelsDir, preview), join(paths.thumbsDir, thumbName))
            thumbnailRel = `models/thumbnails/${thumbName}`
            keptThumbs.add(basename(thumbnailRel))
            console.log(`[thumb] ${preview} -> ${thumbnailRel}`)
        }

        const label = labelFromStem(stem) || (index === 0 ? 'Основной фасад' : `Вариант ${index + 1}`)
        const id = `${name}__${destFile.slice(0, -4)}`
        const entry = {
            id,
            label,
            url: `models/${name}/${destFile}`,
            thumbnail: thumbnailRel,
            isDefault: index === 0,
        }
        // Калибровка привязки: сначала anchor.json из inbox, затем сохранённая
        // ранее в models.json (по id модели).
        const override =
            anchorOverrides[stem] ||
            anchorOverrides[destFile.slice(0, -4)] ||
            anchorOverrides.default
        const previousAnchor = previousModels.find((m) => m.id === id)?.anchor
        const anchor = override || previousAnchor
        if (anchor) {
            entry.anchor = anchor
            console.log(`[anchor] ${destFile}: ${JSON.stringify(anchor)}`)
        }

        // Варианты фасадов (авторские меши внутри одного GLB): блок из
        // facades.json по имени файла модели. Сверяем имена узлов с GLB —
        // опечатка видна сразу в логе импорта, а не на телефоне.
        const facadesOverride =
            facadesOverrides[stem] || facadesOverrides[destFile.slice(0, -4)] || facadesOverrides.default
        if (facadesOverride !== undefined) {
            entry.facades = sanitizeFacades(
                facadesOverride,
                `facades.json для "${name}" → "${destFile.slice(0, -4)}"`
            )
            warnFacadesNodes(
                join(destDir, destFile),
                entry.facades,
                `${name}/${destFile}`
            )
            console.log(
                `[facades] ${destFile}: ${entry.facades.variants.map((v) => v.label).join(', ')}` +
                (entry.facades.hiddenNodes ? ` (скрыто: ${entry.facades.hiddenNodes.join(', ')})` : '')
            )
        }
        return entry
    })

    // 5а. Режим «Этажи»: оболочка здания — модель, планировки этажей и слои —
    // её дополнения (src/floors.ts). GLB уже облегчены экспортом — копируем как есть.
    if (floorsManifest) {
        mkdirSync(join(destDir, 'floors'), { recursive: true })
        const copy = (file) => {
            if (!file || !existsSync(join(floorsDir, file))) throw new Error(`floors/: нет файла ${file}`)
            const dest = `floors/${sanitizeFileName(file)}`
            copyFileSync(join(floorsDir, file), join(destDir, dest))
            keptDestFiles.add(caseKey(dest))
            return `models/${name}/${dest}`
        }
        const stack = floorsManifest.mode === 'stack'
        const floors = {
            ...(stack ? { mode: 'stack' } : {}),
            ...(floorsManifest.elements && existsSync(join(floorsDir, floorsManifest.elements))
                ? { elements: copy(floorsManifest.elements) } : {}),
            cut: Number(floorsManifest.cut) || (stack ? 0 : 1.2),
            floors: floorsManifest.floors.map((f) => ({ id: f.id, label: f.label, url: copy(f.file), y: Number(f.y) })),
            layers: floorsManifest.layers.map((l) => ({
                id: l.id, label: l.label, url: copy(l.file), ...(l.legend ? { legend: l.legend } : {}),
            })),
        }
        // Есть модели в models/ — этажи становятся вариацией основной модели (вкладка в
        // осмотре), а не отдельной моделью меню. Какой — поле attach (имя файла без .glb),
        // иначе модель по умолчанию. Модель должна быть в координатах пакета этажей.
        const attach = floorsManifest.attach ? sanitizeFileName(String(floorsManifest.attach)) : ''
        const target = !stack && entries.length
            ? entries.find((e) => attach && e.id === `${name}__${attach}`) || entries.find((e) => e.isDefault) || entries[0]
            : null
        if (target) {
            target.floors = floors
            console.log(`[floors] к модели «${target.label}»: этажей ${floors.floors.length}, слоёв ${floors.layers.length}`)
        } else {
            const floorsEntry = {
                id: `${name}__floors`,
                label: 'Этажи',
                url: copy(floorsManifest.building),
                thumbnail: null,
                isDefault: entries.length === 0,
                floors,
            }
            const anchor = anchorOverrides.floors || anchorOverrides.default ||
                previousModels.find((m) => m.id === floorsEntry.id)?.anchor
            if (anchor) floorsEntry.anchor = anchor
            entries.push(floorsEntry)
            console.log(`[floors] этажей: ${floors.floors.length}, слоёв: ${floors.layers.length}`)
        }
    }

    // 5б. Удаление моделей и превью маркера, которых больше нет в папке здания.
    const cleanModels = (folder, prefix = '') => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const file = prefix + entry.name
            if (entry.isDirectory()) {
                cleanModels(join(folder, entry.name), file + '/')
                if (!readdirSync(join(folder, entry.name)).length) del(`models/${name}/${file}`)
            } else if (!keptDestFiles.has(caseKey(file))) del(`models/${name}/${file}`)
        }
    }
    cleanModels(destDir)
    for (const file of readdirSync(paths.thumbsDir)) {
        if (file.startsWith(`${name}__`) && !keptThumbs.has(file)) del(`models/thumbnails/${file}`)
    }

    // 5в. Картинки панели «Информация»: копируются в public/info/<имя>/,
    // ссылки — в data (источник правды — inbox/info.json). Ключи variants
    // приводятся к id моделей ("<маркер>__<имя файла без .glb>").
    const data = importInfoImages(
        buildingDir, name, del, paths, info, entries, modelFiles.map((f) => f.slice(0, -4))
    )

    // 6. Пересоздание записи маркера в конфиге и названия здания.
    config[name] = entries
    writeConfig(paths.configPath, config)
    console.log(
        `[cfg] маркер "${name}" обновлён: ${entries.map((e) => e.label).join(', ')}`
    )

    if (data) {
        buildings[name] = copyBuildingAssets(data, buildingDir, name, paths, del)
        console.log(`[info] "${name}" -> "${data.name}"${data.version ? ` (${data.version})` : ''}`)
    } else {
        delete buildings[name]
        copyBuildingAssets(null, buildingDir, name, paths, del)
    }

    return { models: modelFiles.length, cached }
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    if (args.help || args.h) {
        console.log(HELP)
        return
    }

    const inboxDir = args.dir ? resolve(args.dir) : join(ROOT, 'inbox')
    if (!existsSync(inboxDir)) {
        throw new Error(`Папка с исходниками не найдена: ${inboxDir}`)
    }

    if (args.out !== undefined && typeof args.out !== 'string') {
        throw new Error('Флаг --out требует путь к папке: --out <путь>')
    }
    let textureQuality = 95
    if (args['texture-quality'] !== undefined) {
        textureQuality = Number(args['texture-quality'])
        if (!Number.isFinite(textureQuality) || textureQuality < 1 || textureQuality > 100) {
            throw new Error('--texture-quality должен быть числом от 1 до 100')
        }
    }
    const paths = createPaths(args.out ? resolve(args.out) : undefined)

    const present = readdirSync(inboxDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort(naturalCompare)

    // Имена зданий = имена маркеров = папки inbox/ и ключи конфигов. На
    // Windows/macOS папки `Tower` и `tower` — одна, а на Linux — две; чтобы
    // поведение совпадало и не получалось двух ключей на один объект, требуем
    // уникальности без учёта регистра на всех ОС сразу.
    const presentKeys = new Map()
    for (const name of present) {
        const key = caseKey(name)
        if (presentKeys.has(key)) {
            throw new Error(
                `имена зданий различаются только регистром: "${presentKeys.get(key)}" и "${name}" — ` +
                'на Windows это одна папка; переименуй одну из них'
            )
        }
        presentKeys.set(key, name)
    }

    // --only <имя>: точечный импорт одного здания. Удаления не выполняем, карты
    // окружения здания и корневые default/night обновляем, dist/ — выборочно:
    // это режим портала загрузки.
    const only = args.only !== undefined ? String(args.only) : null
    if (only !== null) {
        if (!validateMarkerName(only)) {
            throw new Error('--only: некорректное имя здания (буквы, цифры, "_" и "-")')
        }
        if (!present.includes(only)) {
            throw new Error(`--only: папки inbox/${only} нет — создай её сначала`)
        }
    }

    // --env-only: только карты окружения (корневые и файлы всех зданий) и
    // config/environments.json; модели, маркеры и info не разбираются.
    // Быстро после загрузки HDRI через портал. С --only несовместим.
    const envOnly = Boolean(args['env-only'])
    if (envOnly && only !== null) {
        throw new Error('--env-only и --only не сочетаются: выбери что-то одно')
    }

    // --remove <имя>: вычистить здание, папки которого уже нет в inbox/
    // (портал перенёс её в inbox/.trash/). Ничего не импортирует заново:
    // удаляет запись из конфигов, файлы public/ и точечно синкает dist/.
    const remove = args.remove !== undefined ? String(args.remove) : null
    if (remove !== null) {
        if (!validateMarkerName(remove)) {
            throw new Error('--remove: некорректное имя здания (буквы, цифры, "_" и "-")')
        }
        if (only !== null || envOnly) {
            throw new Error('--remove не сочетается с --only и --env-only')
        }
        if (present.includes(remove)) {
            throw new Error(
                `--remove: папка inbox/${remove} ещё существует — сначала убери её ` +
                '(например, портал переносит папку в inbox/.trash/), потом повтори'
            )
        }
    }

    const state = loadState(inboxDir)
    const removed = []
    const del = makeDeleter(removed, paths)
    const failed = []

    // Названия зданий для шапки приложения. Существующий файл читаем, чтобы
    // не потерять маркеры, добавленные вручную; записи inbox пересоздаются.
    const buildings = readConfig(paths.buildingsPath)

    // Карты окружения (HDRI): читаем заранее — при удалении маркеров нужно
    // вычистить и их записи.
    const environments = readConfig(paths.environmentsPath)
    if (!environments.buildings || typeof environments.buildings !== 'object') {
        environments.buildings = {}
    }

    // --remove: удаление одного здания без импорта.
    if (remove !== null) {
        process.stdout.write(`=== удаление "${remove}" (папки в inbox/ уже нет)\n`)
        const inConfig = removeMarker(remove, del, paths, environments)
        delete buildings[remove]
        for (const key of Object.keys(state.models)) {
            if (key.startsWith(`${remove}/`)) delete state.models[key]
        }
        writeSortedBuildings(paths, buildings)
        writeSortedEnvironments(paths, environments)
        saveState(inboxDir, {
            markers: state.markers.filter((name) => name !== remove),
            models: state.models,
        })
        console.log(
            inConfig
                ? `[cfg] маркер "${remove}" удалён из models.json`
                : '[cfg] записи в models.json не было — удалены только файлы'
        )
        if (args.out) {
            console.log(`[sync] пропущено: результат записан в ${paths.publicDir} (--out), dist/ не трогаем`)
        } else if (args.build) {
            await run('npm', ['run', 'build'])
        } else if (!args['no-sync']) {
            syncDistSelective(paths, remove, removed)
        }
        console.log(`\nГотово! Здание "${remove}" удалено из проекта. Папка в inbox/.trash/ не тронута — её можно вернуть.`)
        return
    }

    // 1. Маркеры, которыми владел inbox, но папки больше нет, — удалить целиком.
    // В режиме --only удалений нет: остальные здания просто вне области видимости.
    // --env-only маркеры и модели не разбирает вовсе.
    const removedMarkers = only === null && !envOnly
        ? state.markers.filter((name) => !present.includes(name))
        : []

    // --env-only: только карты окружения (корневые и файлы всех зданий) и
    // config/environments.json; модели, маркеры и info не разбираются.
    if (envOnly) {
        importEnvironments(inboxDir, present, del, paths, environments)
        console.log(
            `[env] карт: по умолчанию ${environments.default ? 'есть' : 'нет'}, ` +
            `зданий с картами: ${Object.keys(environments.buildings).length}`
        )
        writeSortedEnvironments(paths, environments)
        if (args.out) {
            console.log(`[sync] пропущено: результат записан в ${paths.publicDir} (--out), dist/ не трогаем`)
        } else if (args.build) {
            await run('npm', ['run', 'build'])
        } else if (!args['no-sync']) {
            syncDistEnvironments(paths, removed)
        }
        console.log('\nГотово! Карты окружения обновлены.')
        return
    }

    // Удаление маркеров, папки которых больше нет в inbox/ (не в --only).
    for (const name of removedMarkers) {
        process.stdout.write(`=== удаление "${name}" (папка удалена из inbox)\n`)
        try {
            const inConfig = removeMarker(name, del, paths, environments)
            delete buildings[name]
            // Кэш обработки моделей удалённого маркера больше не нужен.
            for (const key of Object.keys(state.models)) {
                if (key.startsWith(`${name}/`)) delete state.models[key]
            }
            console.log(
                inConfig
                    ? `[cfg] маркер "${name}" удалён из models.json`
                    : '[cfg] записи в models.json не было — удалены только файлы'
            )
        } catch (err) {
            console.error(`[fail] удаление "${name}": ${err.message}`)
            failed.push(name)
        }
    }

    // 2. Остальные папки — импорт/обновление (в том числе удаление отдельных моделей
    // и превью внутри маркера). В режиме --only — ровно одна папка.
    const targets = only === null ? present : [only]
    let modelsTotal = 0
    let modelsCached = 0
    for (const name of targets) {
        process.stdout.write(`=== ${name}\n`)
        try {
            const stats = await importBuilding(join(inboxDir, name), name, del, paths, buildings, state, {
                pad: !args['no-pad'],
                optimize: !args['no-optimize'],
                lossless: Boolean(args.lossless),
                textureQuality,
                force: Boolean(args.force),
            })
            modelsTotal += stats.models
            modelsCached += stats.cached
        } catch (err) {
            console.error(`[fail] ${name}: ${err.message}`)
            failed.push(name)
        }
    }

    if (failed.length > 0) {
        console.error(
            `\nОшибки (${failed.length}): ${failed.join(', ')}. ` +
            'Исправь папки и запусти npm run import снова — импорт идемпотентен. ' +
            'dist/ и реестр синка не обновлены, чтобы не залить сломанную конфигурацию.'
        )
        process.exitCode = 1
        return
    }

    if (removedMarkers.length === 0 && present.length === 0 && listEnvFiles(inboxDir).length === 0) {
        console.log(`В ${inboxDir} нет ни одной папки здания и удалять нечего.`)
        return
    }

    // 2б. Карты окружения (HDRI): корневые default.*/night.* и файлы зданий.
    // Записи удалённых маркеров уже вычищены выше (removeMarker).
    // --only: обновляем карты только выбранного здания и корневые (портал
    // меняет и то и другое); чужие здания вне области видимости.
    if (only === null) {
        importEnvironments(inboxDir, present, del, paths, environments)
        console.log(
            `[env] карт: по умолчанию ${environments.default ? 'есть' : 'нет'}, ` +
            `зданий с картами: ${Object.keys(environments.buildings).length}`
        )
    } else {
        // --only <здание>: карты выбранного здания + корневые default/night.
        const onlyDay = pickEnvFile(
            listEnvFiles(inboxDir).filter((f) => envStem(f).toLowerCase() === 'default'),
            'inbox/: дневная карта'
        )
        const onlyNight = pickEnvFile(listEnvFiles(inboxDir).filter(isNightEnv), 'inbox/: ночная карта')
        const onlyDefaultSet = {}
        if (onlyDay) onlyDefaultSet.day = copyEnvFile(inboxDir, onlyDay, paths.environmentsDir, paths)
        if (onlyNight) onlyDefaultSet.night = copyEnvFile(inboxDir, onlyNight, paths.environmentsDir, paths)
        if (onlyDefaultSet.day || onlyDefaultSet.night) environments.default = onlyDefaultSet
        else delete environments.default
        // Корневые файлы в public/environments/ убираем, если они больше не
        // соответствуют картам из корня inbox/ (как в полном импорте).
        const keptRoot = new Set(Object.values(onlyDefaultSet).map((rel) => basename(rel)))
        if (existsSync(paths.environmentsDir)) {
            for (const file of readdirSync(paths.environmentsDir)) {
                const abs = join(paths.environmentsDir, file)
                if (!statSync(abs).isFile() || keptRoot.has(file)) continue
                del(`environments/${file}`)
            }
        }
        importBuildingEnvironments(inboxDir, only, del, paths, environments)
        console.log(
            `[env] "${only}": карты обновлены (по умолчанию ${environments.default ? 'есть' : 'нет'})`
        )
    }

    // 3. Названия зданий (config/buildings.json) для шапки приложения.
    // Ключи сортируем, чтобы файл не «дрожал» от порядка папок.
    const sortedBuildings = writeSortedBuildings(paths, buildings)
    console.log(`[cfg] названий зданий: ${Object.keys(sortedBuildings).length}`)

    // Карты окружения пишем тем же правилом: ключи отсортированы, формат — JSON.
    writeSortedEnvironments(paths, environments)

    saveState(inboxDir, { markers: present, models: state.models })

    console.log('\nСинхронизирую dist/...')
    if (args.out) {
        console.log(`[sync] пропущено: результат записан в ${paths.publicDir} (--out), dist/ не трогаем`)
    } else if (args.build) {
        await run('npm', ['run', 'build'])
    } else if (!args['no-sync']) {
        if (only !== null) {
            syncDistSelective(paths, only, removed)
        } else {
            // Зеркально убрать удалённые файлы, остальное скопировать поверх.
            for (const relPath of [...new Set(removed)]) {
                rmSync(join(DIST_DIR, relPath), { force: true, recursive: true })
            }
            cpSync(paths.publicDir, DIST_DIR, { recursive: true })
            console.log(`[sync] public/ скопировано в ${DIST_DIR} (удалено файлов: ${new Set(removed).size})`)
        }
    } else {
        console.warn('[sync] пропущено (--no-sync): dist/ устарел, собери его позже')
    }

    const summary = []
    if (removedMarkers.length) summary.push(`удалено маркеров: ${removedMarkers.length} (${removedMarkers.join(', ')})`)
    if (only !== null) summary.push(`обновлено зданий: 1 (${only})`)
    else if (present.length) summary.push(`обработано зданий: ${present.length}`)
    if (modelsTotal > 0) {
        summary.push(
            modelsCached === modelsTotal
                ? `модели без изменений: ${modelsTotal} (сжатие пропущено)`
                : `пересжато моделей: ${modelsTotal - modelsCached}, пропущено: ${modelsCached}`
        )
    }
    const envCount = (environments.default ? 1 : 0) + Object.keys(environments.buildings).length
    if (envCount) summary.push(`карт окружения: ${envCount}`)
    console.log(`\nГотово! ${summary.join('; ')}. Перезагрузи страницу на телефоне и наведи камеру.`)
}

main().catch((err) => {
    console.error(`\nОшибка: ${err.message}`)
    process.exit(1)
})
