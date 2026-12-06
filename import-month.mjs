import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, toNamespacedPath } from 'node:path'
import { createRequire } from 'node:module'
import { EditorError, jsonText, markerPattern, openMonth, publishChanges, readJson, withWriteLock } from './calendar-month.mjs'

// Reuse the image-target tool's Sharp binary. The bundled root-level Sharp
// links a different libvips version with the same DLL name on Windows.
const requireTracker = createRequire(new URL('./source/node_modules/@8thwall/image-target-cli/src/apply.js', import.meta.url))
const jpeg = { quality: 97, chromaSubsampling: '4:4:4' }

function artworkMarker(rect, crop) {
    const { left, top, width, height, originalWidth, originalHeight, isRotated } = crop
    const upright = isRotated
        ? { x: top, y: originalWidth - left - width, width: height, height: width,
            originalWidth: originalHeight, originalHeight: originalWidth }
        : { x: left, y: top, width, height, originalWidth, originalHeight }
    return {
        x: rect.x + rect.width * upright.x / upright.originalWidth,
        y: rect.y + rect.height * upright.y / upright.originalHeight,
        width: rect.width * upright.width / upright.originalWidth,
        height: rect.height * upright.height / upright.originalHeight,
    }
}

function validLayout(layout) {
    const { width, height, marker } = layout ?? {}
    return [width, height, marker?.x, marker?.y, marker?.width, marker?.height].every(Number.isInteger) &&
        width > 0 && height > 0 && width * height <= 48_000_000 && marker.width >= 32 && marker.height >= 32 &&
        marker.x >= 0 && marker.y >= 0 && marker.x + marker.width <= width && marker.y + marker.height <= height
}

async function prepareImage(path, image, marker, staging) {
    const layout = await readJson(join(path.directory, 'layout.json'))
    if (!validLayout(layout)) throw new EditorError(422, 'На печатном листе не задана область рисунка.')
    const [{ applyCrop }, { getDefaultCrop }] = await Promise.all([
        import('./source/node_modules/@8thwall/image-target-cli/src/apply.js'),
        import('./source/node_modules/@8thwall/image-target-cli/src/crop.js'),
    ])
    const sharp = requireTracker('sharp')
    const rect = layout.marker
    const paperFile = join(path.directory, 'paper-print.jpg')
    const artworkFile = join(path.directory, 'paper-ar.jpg')
    const raw = await sharp(image, { limitInputPixels: 48_000_000 }).autoOrient()
        .flatten({ background: '#ffffff' }).resize(rect.width, rect.height, { fit: 'cover' }).png().toBuffer()
    const rawImage = sharp(raw)
    const crop = getDefaultCrop({ width: rect.width, height: rect.height }, rect.width > rect.height)
    const printed = sharp(await readFile(paperFile), { limitInputPixels: 48_000_000 })
    const artwork = sharp(await readFile(artworkFile), { limitInputPixels: 48_000_000 })
    const paper = await printed.metadata()
    const overlay = await artwork.metadata()
    if ([paper, overlay].some(image => image.width !== layout.width || image.height !== layout.height)) {
        throw new EditorError(422, 'Размер печатного листа не соответствует его макету.')
    }
    const [target, paperJpg, artworkJpg, markerJpg] = await Promise.all([
        applyCrop(rawImage, { type: 'PLANAR', geometry: crop }, toNamespacedPath(join(staging, 'image-targets')), marker, false),
        printed.composite([{ input: raw, left: rect.x, top: rect.y }]).jpeg(jpeg).toBuffer(),
        artwork.composite([{ input: raw, left: rect.x, top: rect.y }]).jpeg(jpeg).toBuffer(),
        rawImage.clone().jpeg(jpeg).toBuffer(),
    ])
    const metadata = await readJson(target.dataPath)
    return {
        assets: [`image-targets/${marker}.json`, ...Object.values(metadata.resources).map(file => `image-targets/${file}`)],
        changes: [[paperFile, paperJpg], [artworkFile, artworkJpg], [join(path.directory, 'marker.jpg'), markerJpg]],
        artwork: { src: `content/${path.key}/paper-ar.jpg`, width: layout.width, height: layout.height,
            marker: artworkMarker(rect, crop) },
    }
}

export async function publishMonthUpload(root, site, key, files, staging) {
    return withWriteLock(root, async () => {
        const path = await openMonth(site, key)
        const [settings, registry, buildings] = await Promise.all([
            readJson(path.calendarPath), readJson(path.modelsPath), readJson(path.buildingsPath),
        ])
        const oldMarker = settings.activeMarker
        if (!markerPattern.test(oldMarker ?? '')) throw new EditorError(422, 'У месяца отсутствует исходный маркер.')
        const oldModels = registry[oldMarker]
        const oldModel = oldModels?.find(model => model.isDefault) ?? oldModels?.[0]
        if (!oldModel) throw new EditorError(422, 'У месяца отсутствует исходная 3D-модель.')

        const version = randomUUID()
        const marker = files.image ? `Calendar-${key}-${version}` : oldMarker
        const generated = join(staging, 'generated')
        let imagePackage
        if (files.image) {
            try { imagePackage = await prepareImage(path, files.image, marker, generated) }
            catch (error) {
                if (error instanceof EditorError) throw error
                console.error(error)
                throw new EditorError(422, 'Не удалось подготовить изображение. Действующий месяц сохранён.')
            }
        }
        const assets = (imagePackage?.assets ?? []).map(relative => [join(generated, relative), relative])
        if (files.model) {
            const filename = `calendar-${key}-${version}.glb`
            const url = `models/${marker}/${filename}`
            registry[marker] = [{ id: `${marker}__${version}`, label: 'Модель календаря', url, thumbnail: null, isDefault: true }]
            assets.push([files.model, url])
            path.month.demo = false
            settings.subjectLabel = buildings[oldMarker]?.name ?? path.month.building
        } else {
            registry[marker] = oldModels
        }
        buildings[marker] = { ...buildings[oldMarker], name: buildings[oldMarker]?.name ?? path.month.building }
        settings.activeMarker = marker
        delete settings.placement
        if (imagePackage) settings.paperArtwork = imagePackage.artwork
        const installed = []
        try {
            for (const [source, relative] of assets) {
                const destination = join(site, relative)
                await mkdir(dirname(destination), { recursive: true })
                await rename(source, destination)
                installed.push(destination)
            }
            await publishChanges([
                [path.modelsPath, jsonText(registry)], [path.buildingsPath, jsonText(buildings)],
                ...imagePackage?.changes ?? [], [path.calendarPath, jsonText(settings)], [path.indexPath, jsonText(path.index)],
            ])
        } catch (error) {
            await Promise.allSettled(installed.map(asset => rm(asset, { force: true })))
            throw error
        }
        return { month: key }
    })
}
