// Имена экспортированных из Blender частей; без файловой системы.
const compare = (a, b) => a.localeCompare(b, 'ru', { numeric: true })
export function assemblyFileName(file, hasMeshes) {
    const segments = file.replaceAll('\\', '/').split('/')
    const stem = segments.at(-1).replace(/\.glb$/i, '')
    if (hasMeshes === false || /(?:^|_)(?:Light|Camera|Empty)(?:[._-]?\d+)?$/i.test(stem)) {
        return { skip: true, warning: hasMeshes === false ? 'В файле нет мешей' : 'Служебный объект (Light/Camera/Empty)' }
    }
    const folder = segments.find(segment => segment === 'buildings' || segment === 'ground')
    const layer = folder || (stem.includes('_Str_') ? 'buildings' : 'ground')
    const tokens = stem.split('_')
    const last = tokens.at(-1)
    const variant = /^(Main(?:V\d+)?|V\d+|Var\d+|Alt\d*)$/i.test(last) ? tokens.pop() : 'default'
    let id
    const str = tokens.indexOf('Str')
    if (str >= 0) id = tokens.slice(str).join('_')
    else {
        const d = tokens.indexOf('D')
        id = d >= 0 && /^\d+$/.test(tokens[d + 1] || '') ? tokens.slice(d + 2).join('_') : tokens.slice(tokens[0] === 'SM' ? 2 : 0).join('_')
    }
    id ||= stem
    const match = /^Str_\d+_(\d{3})$/.exec(id)
    return { layer, id, label: match ? `Корпус ${match[1]}` : id, variant }
}
export function assemblyDefault(variants, explicit) {
    if (explicit !== undefined) {
        if (!variants.some(variant => variant.id === explicit)) throw new Error(`Неизвестный вариант по умолчанию: ${explicit}`)
        return explicit
    }
    return variants.find(variant => variant.id === 'Main')?.id || [...variants].sort((a,b) => compare(a.id,b.id))[0]?.id
}
export function autoAssembly(files) {
    const layers = ['buildings', 'ground'].map(id => ({ id, label: id === 'buildings' ? 'Здания' : 'Земля', parts: [] }))
    for (const file of [...files].sort(compare)) {
        const name = assemblyFileName(file)
        if (name.skip) continue
        const layer = layers.find(layer => layer.id === name.layer)
        let part = layer.parts.find(part => part.id === name.id)
        if (!part) { part = { id: name.id, label: name.label, variants: [] }; layer.parts.push(part) }
        if (part.variants.some(variant => variant.id === name.variant)) throw new Error(`Повтор варианта ${name.id}/${name.variant}`)
        part.variants.push({ id: name.variant, label: name.variant, file })
    }
    for (const layer of layers) for (const part of layer.parts) part.default = assemblyDefault(part.variants)
    return { layers: layers.filter(layer => layer.parts.length) }
}
