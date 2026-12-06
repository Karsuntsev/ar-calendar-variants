import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { getBounds } from '@gltf-transform/functions'
import { MeshoptDecoder } from 'meshoptimizer'
import { autoAssembly, assemblyDefault, assemblyFileName } from './assembly-naming.mjs'
import { readGlbJson } from './import-shared.mjs'

export function assemblyFiles(dir) {
    const files = []
    const walk = (folder, prefix = '') => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) throw new Error('assembly/: ссылки запрещены')
            const file = prefix + entry.name
            if (entry.isDirectory()) walk(join(folder, entry.name), file + '/')
            else if (/\.glb$/i.test(file)) files.push(file)
        }
    }
    walk(dir)
    return files.sort((a,b) => a.localeCompare(b, 'ru', { numeric: true }))
}
export function readAssembly(dir) {
    const files = assemblyFiles(dir)
    const path = join(dir, 'assembly.json')
    const usableFiles = files.filter(file => {
        const json = readGlbJson(join(dir, file))
        const name = assemblyFileName(file, json ? Boolean(json.meshes?.some(mesh => mesh.primitives?.length)) : undefined)
        if (name.skip) console.warn(`assembly: пропущен ${file}: ${name.warning}`)
        return !name.skip
    })
    const value = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : autoAssembly(usableFiles)
    if (!value || !Array.isArray(value.layers) || !value.layers.length) throw new Error('assembly: нужны слои с частями')
    const layerIds = new Set()
    const text = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim() : fallback
    const layers = value.layers.map(layer => {
        if (!['buildings','ground'].includes(layer.id) || layerIds.has(layer.id)) throw new Error('assembly: некорректный/повторный слой')
        layerIds.add(layer.id)
        if (!Array.isArray(layer.parts) || !layer.parts.length) throw new Error('assembly: пустой слой')
        const ids = new Set()
        return { id: layer.id, label: text(layer.label, layer.id === 'buildings' ? 'Здания' : 'Земля'), parts: layer.parts.map(part => {
            const id = text(part.id)
            if (!id || ids.has(id)) throw new Error('assembly: некорректная/повторная часть')
            ids.add(id)
            if (!Array.isArray(part.variants) || !part.variants.length) throw new Error('assembly: нужны варианты')
            const variantsIds = new Set()
            const variants = part.variants.map(variant => {
                const id = text(variant.id), file = variant.file
                if (!id || variantsIds.has(id)) throw new Error('assembly: некорректный/повторный вариант')
                variantsIds.add(id)
                if (typeof file !== 'string' || file.includes('\\') || file.split('/').some(p => !p || p === '..' || p === '.') || isAbsolute(file) || !/\.glb$/i.test(file) || !files.includes(file)) throw new Error(`assembly: небезопасный/отсутствующий файл ${file}`)
                const rel = relative(realpathSync(dir), realpathSync(join(dir,file)))
                if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('assembly: файл вне папки')
                return { id, label: text(variant.label, id), file }
            })
            return { id, label: text(part.label,id), default: assemblyDefault(variants, part.default), variants }
        }) }
    })
    return { layers }
}
export async function buildAssemblyConfig(assembly, outputFile, urlForFile) {
    await MeshoptDecoder.ready
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
    const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity]
    for (const layer of assembly.layers) for (const part of layer.parts) {
        const variant = part.variants.find(variant => variant.id === part.default)
        const document = await io.read(outputFile(variant.file))
        const scene = document.getRoot().getDefaultScene() || document.getRoot().listScenes()[0]
        if (!scene) throw new Error(`assembly: нет сцены в ${variant.file}`)
        const bounds = getBounds(scene)
        for (let i=0;i<3;i++) { min[i]=Math.min(min[i],bounds.min[i]); max[i]=Math.max(max[i],bounds.max[i]) }
    }
    if (![...min,...max].every(Number.isFinite)) throw new Error('assembly: пустые/некорректные габариты')
    return { pivot: [(min[0]+max[0])/2,min[1],(min[2]+max[2])/2], layers: assembly.layers.map(layer => ({...layer,parts:layer.parts.map(part => ({...part,variants:part.variants.map(({file,...variant}) => ({...variant,url:urlForFile(file)}))}))})) }
}
