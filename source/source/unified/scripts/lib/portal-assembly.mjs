// Правки сборки без файловой системы: тот же манифест читает импорт.
import { assemblyDefault, assemblyFileName } from './assembly-naming.mjs'

const text = (value, label) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\u0000-\u001f]/.test(value)) throw new Error(`assembly: некорректное поле ${label}`)
    return value.trim()
}
export function validateAssembly(value, files) {
    if (!value || !Array.isArray(value.layers)) throw new Error('assembly: нужны слои')
    const usedLayers = new Set(), usedFiles = new Set()
    const layers = value.layers.map(layer => {
        if (!['buildings', 'ground'].includes(layer.id) || usedLayers.has(layer.id)) throw new Error('assembly: некорректный/повторный слой')
        usedLayers.add(layer.id)
        if (!Array.isArray(layer.parts) || !layer.parts.length) throw new Error('assembly: пустой слой')
        const parts = new Set()
        return { id: layer.id, label: layer.id === 'buildings' ? 'Здания' : 'Земля', parts: layer.parts.map(part => {
            const id = text(part.id, 'часть')
            if (parts.has(id)) throw new Error('assembly: повторная часть')
            parts.add(id)
            if (!Array.isArray(part.variants) || !part.variants.length) throw new Error('assembly: нужны варианты')
            const ids = new Set()
            const variants = part.variants.map(variant => {
                const id = text(variant.id, 'вариант'), file = variant.file
                if (ids.has(id)) throw new Error('assembly: повторный вариант')
                ids.add(id)
                if (typeof file !== 'string' || file.includes('\\') || file.split('/').some(p => !p || p === '.' || p === '..' || /[:\u0000-\u001f]/.test(p)) || !/\.glb$/i.test(file) || usedFiles.has(file.toLowerCase()) || (files && !files.includes(file))) throw new Error(`assembly: небезопасный/отсутствующий/повторный файл ${file}`)
                usedFiles.add(file.toLowerCase())
                return { id, label: text(variant.label || id, 'подпись варианта'), file }
            })
            return { id, label: text(part.label || id, 'подпись части'), default: assemblyDefault(variants, part.default), variants }
        }) }
    })
    return { layers }
}
export function previewAssemblyBatch(entries, layer) {
    if (!Array.isArray(entries) || entries.length > 500) throw new Error('Слишком много файлов в пакете')
    if (layer && !['buildings', 'ground'].includes(layer)) throw new Error('Неизвестный слой')
    return entries.map(entry => {
        const name = text(entry.name, 'имя файла')
        const parsed = assemblyFileName(name, entry.hasMeshes)
        return { name, ...parsed, ...(layer && !parsed.skip ? { layer } : {}) }
    })
}
export function editAssembly(source, change) {
    const value = validateAssembly(source)
    const layer = value.layers.find(item => item.id === change.layer)
    const part = layer?.parts.find(item => item.id === change.part)
    if (!part) throw new Error('Часть не найдена — обновите страницу')
    const removed = []
    switch (change.action) {
        case 'rename': part.label = text(change.label, 'подпись части'); break
        case 'default': part.default = assemblyDefault(part.variants, change.variant); break
        case 'move': {
            if (!['buildings', 'ground'].includes(change.targetLayer)) throw new Error('Неизвестный слой')
            if (change.targetLayer === layer.id) break
            let target = value.layers.find(item => item.id === change.targetLayer)
            if (!target) { target = { id: change.targetLayer, parts: [] }; value.layers.push(target) }
            if (target.parts.some(item => item.id === part.id)) throw new Error('В целевом слое уже есть такая часть')
            layer.parts = layer.parts.filter(item => item !== part)
            target.parts.push(part)
            break
        }
        case 'delete-part': removed.push(...part.variants.map(item => item.file)); layer.parts = layer.parts.filter(item => item !== part); break
        case 'delete-variant': {
            const variant = part.variants.find(item => item.id === change.variant)
            if (!variant) throw new Error('Вариант не найден')
            removed.push(variant.file)
            part.variants = part.variants.filter(item => item !== variant)
            if (!part.variants.length) layer.parts = layer.parts.filter(item => item !== part)
            else if (part.default === variant.id) part.default = assemblyDefault(part.variants)
            break
        }
        default: throw new Error('Неизвестная правка сборки')
    }
    value.layers = value.layers.filter(item => item.parts.length)
    return { assembly: validateAssembly(value), removed }
}
export function putAssemblyVariant(source, placement, file, replace = false) {
    const value = validateAssembly(source)
    const layerId = placement.layer
    if (!['buildings', 'ground'].includes(layerId)) throw new Error('Неизвестный слой')
    const partId = text(placement.part, 'часть'), variantId = text(placement.variant, 'вариант')
    let layer = value.layers.find(item => item.id === layerId)
    if (!layer) { layer = { id: layerId, parts: [] }; value.layers.push(layer) }
    let part = layer.parts.find(item => item.id === partId)
    if (!part) { part = { id: partId, label: placement.label || partId, variants: [] }; layer.parts.push(part) }
    const old = part.variants.find(item => item.id === variantId)
    if (Boolean(old) !== replace) throw new Error(old ? 'Вариант уже существует — используйте «Заменить»' : 'Заменяемый вариант не найден')
    if (old) old.file = file
    else part.variants.push({ id: variantId, label: variantId, file })
    part.default ||= assemblyDefault(part.variants)
    return { assembly: validateAssembly(value), removed: old ? [source.layers.find(item => item.id === layerId).parts.find(item => item.id === partId).variants.find(item => item.id === variantId).file] : [] }
}
export function assemblyAnchorKey(model) {
    return model.assembly ? 'assembly' : model.modelKey
}
