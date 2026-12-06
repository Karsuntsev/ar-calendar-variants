import {describe, expect, it} from 'vitest'
import {assemblyFileName, assemblyDefault, autoAssembly} from '../../scripts/lib/assembly-naming.mjs'

describe('assembly naming', () => {
    it.each(['Main','MainV2','MainV3','V2','Var3','Alt','Alt2'])('группирует вариант %s', variant => {
        expect(assemblyFileName(`SM_ShosseRublevskoe_Str_12_001_${variant}.glb`)).toEqual({layer:'buildings',id:'Str_12_001',label:'Корпус 001',variant})
    })
    it.each(['002','003'])('сохраняет корпус %s', id => {
        expect(assemblyFileName(`SM_ShosseRublevskoe_Str_12_${id}_Main.glb`).id).toBe(`Str_12_${id}`)
    })
    it.each(['Ground','GroundEl','Flora'])('земля %s', id => {
        expect(assemblyFileName(`SM_ShosseRublevskaja_D_12_${id}.glb`)).toEqual({layer:'ground',id,label:id,variant:'default'})
    })
    it('папка главнее имени, подписи без выдумок', () => {
        expect(assemblyFileName('ground/SM_Test_Str_12_001_Main.glb').layer).toBe('ground')
        expect(assemblyFileName('buildings/SM_Test_D_12_Flora.glb').layer).toBe('buildings')
        expect(assemblyFileName('SM_Test_Str_12_1_Main.glb').label).toBe('Str_12_1')
    })
    it('явный default, Main, затем сортировка', () => {
        const variants=[{id:'MainV2'},{id:'Main'}]
        expect(assemblyDefault(variants)).toBe('Main')
        expect(assemblyDefault(variants,'MainV2')).toBe('MainV2')
        expect(assemblyDefault([{id:'V10'},{id:'V2'}])).toBe('V2')
        expect(() => assemblyDefault(variants,'bad')).toThrow()
        expect(autoAssembly(['SM_Test_Str_12_001_MainV2.glb','SM_Test_Str_12_001_Main.glb']).layers[0].parts).toHaveLength(1)
    })
})
