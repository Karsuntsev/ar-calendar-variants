// Сжатие геометрии GLB при импорте: dedup -> weld -> prune -> квантование и
// meshopt (EXT_meshopt_compression).
//
// Что происходит:
//   dedup      — схлопывает одинаковые меши/материалы/текстуры;
//   weld       — склеивает побитово одинаковые вершины (без потерь);
//   prune      — выкидывает неиспользуемые ресурсы, в т.ч. UV-наборы, на
//                которые не ссылается ни один материал (у части моделей
//                лежит по 3-4 набора TEXCOORD, а используется один);
//   meshopt    — квантует атрибуты (позиции 16 бит, нормали 12, UV 14) и жмёт
//                буферы entropy-кодеком meshoptimizer. Формально квантование с
//                потерями, но 16 бит позиций на фасад ~2 м — это ~0.03 мм,
//                нормали/UV при таких битах тоже визуально неотличимы.
//
// Декодер meshopt встроен в three (three/addons/libs/meshopt_decoder.module.js),
// поэтому рантайму не нужны внешние wasm/бинарники. См. setMeshoptDecoder в
// src/ar-scene.ts.
//
// Исходные GLB в inbox/ не меняются: сжатие применяется к копии в public/,
// повторный `npm run import` идемпотентен.

import { statSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { dedup, meshopt, prune, weld } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'

// Точность квантования: максимальная, чтобы качество не отличалось на глаз.
// Позиции хранятся в 16-битных нормализованных компонентах (~0.03 мм на
// 2-метровом здании), нормали — 12 бит (oct), UV — 14 бит.
const QUANTIZE = {
    quantizePosition: 16,
    quantizeNormal: 12,
    quantizeTexcoord: 14,
}

let ioPromise = null

// NodeIO создаётся один раз на процесс; ждём готовности wasm-энкодера
// meshoptimizer перед первой записью. Энкодер регистрируется и как зависимость
// IO ('meshopt.encoder'): по ней расширение EXT_meshopt_compression сжимает
// буферы при записи.
const getIo = () => {
    if (!ioPromise) {
        ioPromise = MeshoptEncoder.ready.then(() => new NodeIO()
            .registerExtensions(ALL_EXTENSIONS)
            .registerDependencies({ 'meshopt.encoder': MeshoptEncoder }))
    }
    return ioPromise
}

// Сжимает srcPath в destPath.
//   compress = false — только dedup/weld/prune (без квантования и meshopt):
//   «lossless»-режим для A/B и диагностики.
// Возвращает { before, after } — размеры файлов в байтах.
export const optimizeGltf = async (srcPath, destPath, { compress = true } = {}) => {
    const io = await getIo()
    const document = await io.read(srcPath)

    // Нет center/flatten: исходные мировые координаты частей сборки сохраняются.
    // meshopt может добавить компенсирующий transform для квантования, но
    // не переносит геометрию в начало сцены; pivot измеряем уже по результату.
    const transforms = [
        dedup(),
        // overwrite: true — в моделях Blender уже есть индексы, но остаются
        // дубли вершин; склейка побитово одинаковых — без потерь
        weld({ overwrite: true }),
        prune({ keepAttributes: false }),
    ]
    if (compress) {
        // Уровень 'medium' (метод QUANTIZE) сохраняет заданную точность
        // квантования; у 'high' (FILTER) нормали урезаются до 8 бит — для
        // фасадов с бликами стекла это лишняя потеря.
        transforms.push(meshopt({ encoder: MeshoptEncoder, level: 'medium', ...QUANTIZE }))
    }

    await document.transform(...transforms)
    await io.write(destPath, document)

    return { before: statSync(srcPath).size, after: statSync(destPath).size }
}
