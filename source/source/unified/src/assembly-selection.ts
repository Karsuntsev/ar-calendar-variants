import type {AssemblyConfig, AssemblyPart} from './types.js'

export const assemblyPartKey = (layer: string, part: string) => JSON.stringify([layer, part])
export const selectedAssemblyVariant = (part: AssemblyPart, stored?: string) =>
    part.variants.find(variant => variant.id === stored)?.id ||
    part.variants.find(variant => variant.id === part.default)?.id || part.variants[0].id
export function assemblySelection(config: AssemblyConfig, stored: unknown): Record<string, string> {
    const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {}
    const result: Record<string, string> = {}
    for (const layer of config.layers) for (const part of layer.parts) {
        const key = assemblyPartKey(layer.id, part.id)
        result[key] = selectedAssemblyVariant(part, typeof value[key] === 'string' ? value[key] : undefined)
    }
    return result
}
export function stepAssemblyVariant(part: AssemblyPart, current: string, direction: number) {
    const index = Math.max(0, part.variants.findIndex(variant => variant.id === current))
    return part.variants[(index + direction % part.variants.length + part.variants.length) % part.variants.length].id
}
