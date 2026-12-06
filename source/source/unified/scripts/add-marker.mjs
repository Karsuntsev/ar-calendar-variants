#!/usr/bin/env node
// Создание маркера для модели одним вызовом:
// рендер (headless Blender) -> контраст (sharp) -> метаданные (CLI 8th Wall)
// -> копирование .glb -> обновление public/config/models.json
//
// Пример:
//   npm run add-marker -- --name "фасад3" --model /путь/к/фасад3.glb
//   npm run add-marker -- --name "фасад3" --image готовый.png --model x.glb
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    rmSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { optimizeGltf } from './lib/optimize-gltf.mjs'
import { padGltfTextures } from './lib/pad-textures.mjs'
import {
    MARKERS_DIR,
    createPaths,
    isMeshoptPacked,
    parseArgs,
    readConfig,
    run,
    runImageTargetCli,
    validateMarkerName,
    writeConfig,
} from './lib/import-shared.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RENDER_SCRIPT = join(ROOT, 'scripts/render-marker.py')

const BLENDER_CANDIDATES = [
    process.env.BLENDER_BIN,
    '/home/ren/Apps/blender-5.1.2-linux-x64/blender',
    '/opt/blender/blender',
    '/usr/bin/blender',
].filter(Boolean)

const HELP = `Создание маркера для модели одним вызовом

  npm run add-marker -- --name "фасад3" --model /путь/к/фасад3.glb

Флаги:
  --name <имя>       Имя маркера (буквы, цифры, "_", "-"), станет ключом в models.json
  --model <файл.glb> Модель; скопируется в public/models/<имя>.glb
  --image <файл>     Готовая картинка-маркер (пропускает рендер в Blender)
  --size <px>        Размер рендера, по умолчанию 2048
  --engine <движок>  eevee (быстро, по умолчанию) или cycles (качественнее)
  --samples <N>      Сэмплов для Cycles, по умолчанию 64
  --margin <доля>    Запас по краям кадра, по умолчанию 0.15
  --contrast <N>     Контраст постобработки, по умолчанию 1.15; --no-contrast — выключить
  --label <текст>    Название в меню фасадов, по умолчанию "Основной фасад"
  --thumbnail <файл> Превью для меню (по умолчанию — thumbnail из CLI)
  --overwrite        Обновить существующий маркер (перезапись файлов и конфига)
`

function findBlender() {
    for (const candidate of BLENDER_CANDIDATES) {
        if (existsSync(candidate)) return candidate
    }
    return null
}

async function renderMarker({ model, out, size, engine, samples, margin }) {
    const blender = findBlender() || 'blender'
    const args = [
        '-b', '-P', RENDER_SCRIPT, '--',
        '--model', model,
        '--out', out,
        '--size', String(size),
        '--engine', engine,
        '--samples', String(samples),
        '--margin', String(margin),
    ]
    console.log(`[render] ${blender} ${args.join(' ')}`)
    try {
        await run(blender, args)
    } catch (err) {
        if (err && err.code === 'ENOENT') {
            throw new Error(
                `Blender не найден (искал: ${BLENDER_CANDIDATES.join(', ')}). ` +
                'Укажи путь в переменной окружения BLENDER_BIN или передай готовую картинку через --image.'
            )
        }
        if (engine === 'eevee') {
            console.warn('[render] EEVEE не сработал — пробую Cycles...')
            await run(blender, args.map((a) => (a === 'eevee' ? 'cycles' : a)))
        } else {
            throw err
        }
    }
}

async function postprocess(src, dest, contrast) {
    mkdirSync(dirname(dest), { recursive: true })
    let pipeline = sharp(src).flatten({ background: '#ffffff' })
    if (contrast && contrast !== 1) {
        pipeline = pipeline.linear(contrast, Math.round(127 * (1 - contrast)))
    }
    await pipeline.png().toFile(dest)
}

function updateConfig(paths, name, modelRel, thumbnailRel, overwrite, label) {
    const config = readConfig(paths.configPath)
    const id = `${name}_v1`
    const entry = {
        id,
        label: label || 'Основной фасад',
        url: modelRel,
        thumbnail: thumbnailRel,
        isDefault: true,
    }
    if (!config[name]) {
        config[name] = [entry]
    } else {
        if (!overwrite) {
            throw new Error(
                `Маркер "${name}" уже есть в models.json. Для обновления добавь --overwrite.`
            )
        }
        const existing = config[name].find((m) => m.id === id)
        if (existing) Object.assign(existing, entry)
        else config[name].push(entry)
    }
    writeConfig(paths.configPath, config)
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    if (args.help || args.h) {
        console.log(HELP)
        return
    }

    const name = args.name
    if (!name) throw new Error('Укажи --name <имя маркера>')
    if (!validateMarkerName(name)) {
        throw new Error('Имя маркера: только буквы, цифры, "_" и "-", без пробелов и слэшей')
    }

    const paths = createPaths()

    const modelPath = args.model
    const imagePath = args.image
    if (!modelPath && !imagePath) {
        throw new Error('Укажи --model <файл.glb> или --image <картинка> (или оба)')
    }

    const size = Number(args.size) || 2048
    const engine = args.engine === 'cycles' ? 'cycles' : 'eevee'
    const samples = Number(args.samples) || 64
    const margin = args.margin !== undefined ? Number(args.margin) : 0.15
    const contrast = args['no-contrast'] ? null : (Number(args.contrast) || 1.15)

    let renderTmp = null
    let sourceImage = imagePath
    if (!sourceImage) {
        renderTmp = join(MARKERS_DIR, `.${name}.render.png`)
        mkdirSync(MARKERS_DIR, { recursive: true })
        await renderMarker({ model: modelPath, out: renderTmp, size, engine, samples, margin })
        sourceImage = renderTmp
    }

    const markerImage = join(MARKERS_DIR, `${name}.png`)
    await postprocess(sourceImage, markerImage, contrast)
    console.log(`[img] картинка маркера: ${markerImage}`)

    await runImageTargetCli(markerImage, name, paths.targetsDir)

    let thumbnailRel = null
    const markerThumb = join(paths.targetsDir, `${name}_thumbnail.png`)
    const thumbSource = args.thumbnail && existsSync(args.thumbnail) ? args.thumbnail
        : existsSync(markerThumb) ? markerThumb
        : null
    if (thumbSource) {
        mkdirSync(paths.thumbsDir, { recursive: true })
        copyFileSync(thumbSource, join(paths.thumbsDir, `${name}.png`))
        thumbnailRel = `models/thumbnails/${name}.png`
    }

    let modelRel = null
    if (modelPath) {
        mkdirSync(paths.modelsDir, { recursive: true })
        modelRel = `models/${name}.glb`
        const target = join(paths.modelsDir, `${name}.glb`)
        // Уже собранная meshopt-модель (Контур: lossless-meshopt-only) идёт в
        // public/ байт-в-байт: паддинг/dedup читают буферы напрямую и на
        // сжатых данных работать не умеют.
        if (isMeshoptPacked(modelPath)) {
            copyFileSync(modelPath, target)
            console.log(`[copy] модель: ${modelRel} (уже сжат meshopt — копирую как есть)`)
        } else {
            // Паддинг/сжатие текстур и сжатие геометрии — как в npm run import
            // (см. lib/pad-textures.mjs и lib/optimize-gltf.mjs).
            const paddedPath = join(paths.modelsDir, `.${name}.pad.tmp`)
            const stats = await padGltfTextures(modelPath, paddedPath)
            try {
                const opt = await optimizeGltf(paddedPath, target)
                console.log(
                    `[copy] модель: ${modelRel} (текстур: ${stats.images}, ` +
                    `текстур ${(stats.bytesBefore / 1048576).toFixed(2)} -> ` +
                    `${(stats.bytesAfter / 1048576).toFixed(2)} МБ, ` +
                    `геометрия ${(opt.before / 1048576).toFixed(2)} -> ` +
                    `${(opt.after / 1048576).toFixed(2)} МБ)`
                )
            } finally {
                rmSync(paddedPath, { force: true })
            }
        }
    }

    if (modelRel) {
        updateConfig(paths, name, modelRel, thumbnailRel, Boolean(args.overwrite), args.label)
        console.log(`[cfg] маркер "${name}" добавлен в ${paths.configPath}`)
    } else {
        console.warn('[cfg] пропущено: не указан --model — добавь ключ маркера в models.json вручную')
    }

    if (renderTmp && existsSync(renderTmp)) {
        rmSync(renderTmp)
    }

    console.log('\nГотово! Перезагрузи страницу на телефоне и наведи камеру на новый маркер.')
}

main().catch((err) => {
    console.error(`\nОшибка: ${err.message}`)
    process.exit(1)
})
