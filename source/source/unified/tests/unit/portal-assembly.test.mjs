import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAnchorFile, writeAnchorFile } from '../../scripts/lib/import-shared.mjs'
import { readAssembly } from '../../scripts/lib/assembly-import.mjs'
import { describe, it, expect } from 'vitest'
import { assemblyFileName, autoAssembly } from '../../scripts/lib/assembly-naming.mjs'
import { previewAssemblyBatch, validateAssembly, editAssembly, putAssemblyVariant, assemblyAnchorKey } from '../../scripts/lib/portal-assembly.mjs'

const source = () => autoAssembly(['buildings/SM_Test_Str_12_001_Main.glb', 'buildings/SM_Test_Str_12_001_MainV2.glb', 'ground/SM_Test_D_01_Land.glb'])
const change = (action, fields = {}) => ({ layer: 'buildings', part: 'Str_12_001', action, ...fields })
describe('portal assembly', () => {
    it('uses the import naming for preview and honours the selected layer', () => {
        const [row] = previewAssemblyBatch([{ name: 'SM_Test_Str_12_001_MainV2.glb', hasMeshes: true }])
        expect(row).toMatchObject({ layer: 'buildings', id: 'Str_12_001', variant: 'MainV2' })
        expect(previewAssemblyBatch([{ name: row.name }], 'ground')[0].layer).toBe('ground')
    })
    it('skips service objects and meshless exports', () => {
        for (const name of ['Light.glb', 'Camera.001.glb', 'SM_Test_Empty.glb']) expect(assemblyFileName(name).skip).toBe(true)
        expect(previewAssemblyBatch([{ name: 'Mesh.glb', hasMeshes: false }])[0]).toMatchObject({ skip: true, warning: 'В файле нет мешей' })
        expect(autoAssembly(['Light.glb']).layers).toEqual([])
    })
    it('round trips edits without mutating the source', () => {
        const original = source()
        const renamed = editAssembly(original, change('rename', { label: 'Новый корпус' })).assembly
        expect(validateAssembly(JSON.parse(JSON.stringify(renamed)))).toEqual(renamed)
        expect(original.layers[0].parts[0].label).not.toBe('Новый корпус')
        const selected = editAssembly(renamed, change('default', { variant: 'MainV2' })).assembly
        const moved = editAssembly(selected, change('move', { targetLayer: 'ground' })).assembly
        expect(moved.layers.find(layer => layer.id === 'ground').parts.find(part => part.id === 'Str_12_001').default).toBe('MainV2')
    })
    it('deletes variants and parts, repairing default and empty layers', () => {
        const deleted = editAssembly(source(), change('delete-variant', { variant: 'Main' }))
        expect(deleted.removed).toEqual(['buildings/SM_Test_Str_12_001_Main.glb'])
        expect(deleted.assembly.layers[0].parts[0].default).toBe('MainV2')
        expect(editAssembly(deleted.assembly, change('delete-part')).assembly.layers.map(layer => layer.id)).toEqual(['ground'])
    })
    it('adds and replaces variants with explicit confirmation of replacement', () => {
        const placement = { layer: 'buildings', part: 'Str_12_001', variant: 'Main' }
        expect(() => putAssemblyVariant(source(), placement, 'buildings/new.glb')).toThrow()
        const result = putAssemblyVariant(source(), placement, 'buildings/new.glb', true)
        expect(result.removed).toEqual(['buildings/SM_Test_Str_12_001_Main.glb'])
        expect(result.assembly.layers[0].parts[0].variants[0].file).toBe('buildings/new.glb')
    })
    it('rejects traversal and unknown defaults', () => {
        const bad = source(); bad.layers[0].parts[0].variants[0].file = '../outside.glb'
        expect(() => validateAssembly(bad)).toThrow()
        expect(() => editAssembly(source(), change('default', { variant: 'missing' }))).toThrow()
    })
    it('writes edited manifests that the importer can read', () => {
        const dir = mkdtempSync(join(tmpdir(), 'portal-assembly-'))
        try {
            const original = source()
            for (const layer of original.layers) for (const part of layer.parts) for (const variant of part.variants) {
                mkdirSync(join(dir, layer.id), { recursive: true })
                writeFileSync(join(dir, variant.file), '')
            }
            let value = original
            for (const edit of [change('rename', { label: 'Корпус A' }), change('default', { variant: 'MainV2' }), change('move', { targetLayer: 'ground' }), { layer: 'ground', part: 'Str_12_001', action: 'delete-variant', variant: 'Main' }]) {
                value = editAssembly(value, edit).assembly
                writeFileSync(join(dir, 'assembly.json'), JSON.stringify(value))
                expect(readAssembly(dir)).toEqual(JSON.parse(readFileSync(join(dir, 'assembly.json'), 'utf8')))
            }
        } finally { rmSync(dir, { recursive: true, force: true }) }
    })
    it('saves the shared anchor under assembly, retaining the legacy model key', () => {
        expect(assemblyAnchorKey({ assembly: { layers: [] }, modelKey: 'first' })).toBe('assembly')
        expect(assemblyAnchorKey({ modelKey: '01_Main' })).toBe('01_Main')
        const dir = mkdtempSync(join(tmpdir(), 'portal-anchor-'))
        try {
            const path = join(dir, 'anchor.json'), anchor = { scale: 0.01, offset: [1, 2], rotationY: 30 }
            writeAnchorFile(path, { [assemblyAnchorKey({ assembly: {} })]: anchor })
            expect(readAnchorFile(path).assembly).toEqual(anchor)
            expect(readAnchorFile(path).first).toBeUndefined()
        } finally { rmSync(dir, { recursive: true, force: true }) }
    })
})
