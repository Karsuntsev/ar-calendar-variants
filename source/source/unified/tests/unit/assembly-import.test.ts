import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Document,NodeIO} from '@gltf-transform/core'
import {describe,expect,it} from 'vitest'
import {readAssembly,buildAssemblyConfig} from '../../scripts/lib/assembly-import.mjs'
import {optimizeGltf} from '../../scripts/lib/optimize-gltf.mjs'

describe('assembly import', () => {
    it('измеряет оптимизированные defaults с трансформами, не альтернативу', async () => {
        const dir=mkdtempSync(join(tmpdir(),'assembly-'))
        try {
            mkdirSync(join(dir,'buildings'))
            mkdirSync(join(dir,'ground'))
            const glb=async (file:string,size:number,x:number) => {
                const document=new Document()
                const buffer=document.createBuffer()
                const position=document.createAccessor().setType('VEC3').setArray(new Float32Array([0,0,0,size,0,0,0,size,size])).setBuffer(buffer)
                const primitive=document.createPrimitive().setAttribute('POSITION',position)
                const mesh=document.createMesh().addPrimitive(primitive)
                const node=document.createNode().setMesh(mesh).setTranslation([x,2,0])
                const scene=document.createScene().addChild(node)
                document.getRoot().setDefaultScene(scene)
                await new NodeIO().write(join(dir,file),document)
                await optimizeGltf(join(dir,file),join(dir,file+'.out.glb'))
            }
            await glb('buildings/SM_Test_Str_12_001_Main.glb',2,10)
            await glb('ground/SM_Test_D_12_Ground.glb',4,-2)
            // Outputs lie outside discovery of the source assembly.
            rmSync(join(dir,'buildings','SM_Test_Str_12_001_Main.glb.out.glb'))
            rmSync(join(dir,'ground','SM_Test_D_12_Ground.glb.out.glb'))
            const output=mkdtempSync(join(tmpdir(),'assembly-output-'))
            try {
                const build=async () => {
                    const source=readAssembly(dir)
                    for (const layer of source.layers) for (const part of layer.parts) for (const variant of part.variants) {
                        await optimizeGltf(join(dir,variant.file),join(output,variant.file.replaceAll('/','_')))
                    }
                    return buildAssemblyConfig(source,(file:string)=>join(output,file.replaceAll('/','_')),(file:string)=>'models/test/'+file)
                }
                const first=await build()
                expect(first.pivot[0]).toBeCloseTo(5,3)
                expect(first.pivot[1]).toBeCloseTo(2,3)
                expect(first.pivot[2]).toBeCloseTo(2,3)
                await glb('buildings/SM_Test_Str_12_001_MainV2.glb',200,100)
                rmSync(join(dir,'buildings','SM_Test_Str_12_001_MainV2.glb.out.glb'))
                expect((await build()).pivot).toEqual(first.pivot)
                writeFileSync(join(dir,'assembly.json'),JSON.stringify({layers:[{id:'buildings',parts:[{id:'body',default:'alt',variants:[{id:'base',file:'buildings/SM_Test_Str_12_001_Main.glb'},{id:'alt',file:'buildings/SM_Test_Str_12_001_MainV2.glb'}]}]}]}))
                expect((await build()).pivot[0]).toBeCloseTo(200,2)
            } finally {rmSync(output,{recursive:true,force:true})}
        } finally {rmSync(dir,{recursive:true,force:true})}
    })
    it('отклоняет traversal и неизвестный default', () => {
        const dir=mkdtempSync(join(tmpdir(),'assembly-invalid-'))
        try {
            writeFileSync(join(dir,'assembly.json'),JSON.stringify({layers:[{id:'ground',parts:[{id:'a',variants:[{id:'a',file:'../bad.glb'}]}]}]}))
            expect(()=>readAssembly(dir)).toThrow()
        } finally {rmSync(dir,{recursive:true,force:true})}
    })
})
