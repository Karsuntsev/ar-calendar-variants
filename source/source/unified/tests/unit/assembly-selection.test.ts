import {describe,expect,it,vi,afterEach} from 'vitest'
import {assemblyPartKey,assemblySelection,stepAssemblyVariant} from '../../src/assembly-selection.js'
import {readAssemblySelection,saveAssemblySelection} from '../../src/app-preferences.js'
import type {AssemblyConfig} from '../../src/types.js'
const config:AssemblyConfig={pivot:[0,0,0],layers:[{id:'buildings',label:'Здания',parts:[{id:'body',label:'Корпус',default:'Main',variants:[{id:'Main',label:'Main',url:'a.glb'},{id:'MainV2',label:'MainV2',url:'b.glb'}]}]}]}
afterEach(()=>vi.unstubAllGlobals())
describe('assembly selection',()=>{
    it('валидирует сохранённый выбор и циклически переключает',()=>{
        const key=assemblyPartKey('buildings','body')
        expect(assemblySelection(config,{[key]:'removed',unknown:'x'})).toEqual({[key]:'Main'})
        expect(assemblySelection(config,{[key]:'MainV2'})).toEqual({[key]:'MainV2'})
        const part=config.layers[0].parts[0]
        expect(stepAssemblyVariant(part,'Main',-1)).toBe('MainV2')
        expect(stepAssemblyVariant(part,'MainV2',1)).toBe('Main')
        expect(assemblyPartKey('ground','body')).not.toBe(key)
    })
    it('сохраняет выбор отдельно от модели и держит сессию при блокировке storage',()=>{
        const storage=new Map<string,string>()
        vi.stubGlobal('localStorage',{getItem:(key:string)=>storage.get(key)||null,setItem:(key:string,value:string)=>storage.set(key,value)})
        const value=assemblySelection(config,undefined)
        expect(saveAssemblySelection('test-assembly',value)).toBe(true)
        expect(readAssemblySelection('test-assembly')).toEqual(value)
        vi.stubGlobal('localStorage',{getItem:()=>{throw new Error('blocked')},setItem:()=>{throw new Error('blocked')}})
        expect(saveAssemblySelection('blocked-assembly',value)).toBe(false)
        expect(readAssemblySelection('blocked-assembly')).toEqual(value)
    })
})
