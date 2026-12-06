import type {ModelAnchor,ModelOption} from './types.js'

export type RenderQuality = 'economy' | 'standard' | 'high'
export interface AppPreferences {quality:RenderQuality;scanHint:boolean}
export const DEFAULT_PREFERENCES:AppPreferences={quality:'standard',scanHint:true}
const KEY='mosproekt.ar.preferences.v1'
const ANCHORS='mosproekt.ar.anchors.v1'
const ASSEMBLIES='mosproekt.ar.assemblies.v1'
const sessionAssemblies=new Map<string,Record<string,string>>()
const readAssemblies=():Record<string,unknown>=>{
    try{const value:unknown=JSON.parse(localStorage.getItem(ASSEMBLIES)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}}catch{return {}}
}
export const readAssemblySelection=(id:string):unknown=>sessionAssemblies.get(id)||readAssemblies()[id]
export const saveAssemblySelection=(id:string,value:Record<string,string>)=>{
    sessionAssemblies.set(id,{...value})
    try{localStorage.setItem(ASSEMBLIES,JSON.stringify({...readAssemblies(),[id]:value}));return true}catch{return false}
}
const MODELS='mosproekt.ar.models.v1'
// Настройки режима «Примерка» — отдельный ключ, чтобы панель «Настройки»
// (она пишет весь объект предпочтений целиком) не затирала их своей копией.
const SITE='mosproekt.ar.site.v1'
const revisions=new Map<string,string>()
// A blocked storage write must not discard an adjustment while this page is
// alive. The boolean returned by saveDeviceAnchor still reports durability.
const sessionAnchors=new Map<string,ModelAnchor&{revision:string}>()
const sessionModels=new Map<string,string>()
export const readPreferences=():AppPreferences=>{
    try {
        const value=JSON.parse(localStorage.getItem(KEY)||'{}')
        return {quality:['economy','standard','high'].includes(value?.quality)?value.quality:'standard',scanHint:typeof value?.scanHint==='boolean'?value.scanHint:true}
    }catch{return {...DEFAULT_PREFERENCES}}
}
export const savePreferences=(value:AppPreferences)=>{
    try{localStorage.setItem(KEY,JSON.stringify(value));return true}catch{return false}
}
const readAnchors=():Record<string,ModelAnchor>=>{
    try{const v=JSON.parse(localStorage.getItem(ANCHORS)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{}}catch{return {}}
}
export const copyValidatedAnchor=(anchor:ModelAnchor|undefined):ModelAnchor|undefined=>{
    if(!anchor||typeof anchor.scale!=='number'||!Number.isFinite(anchor.scale)||anchor.scale<=0||!Array.isArray(anchor.offset)||anchor.offset.length!==2||typeof anchor.offset[0]!=='number'||!Number.isFinite(anchor.offset[0])||typeof anchor.offset[1]!=='number'||!Number.isFinite(anchor.offset[1])||typeof anchor.rotationY!=='number'||!Number.isFinite(anchor.rotationY))return
    return {scale:anchor.scale,offset:[anchor.offset[0],anchor.offset[1]],rotationY:anchor.rotationY}
}
export const readDeviceAnchor=(id:string,revision?:string):ModelAnchor|undefined=>{
    if(revision!==undefined)revisions.set(id,revision)
    const expected=revision??revisions.get(id)
    if(expected!==undefined&&sessionAnchors.has(id)&&sessionAnchors.get(id)!.revision!==expected)sessionAnchors.delete(id)
    const a=sessionAnchors.get(id)||readAnchors()[id]
    const storedRevision=(a as ModelAnchor&{revision?:string})?.revision||''
    // An explicit empty publication revision is a real revision too. Returning
    // from a versioned publication to an unversioned one must reject its draft.
    if(expected!==undefined&&storedRevision!==expected)return
    return copyValidatedAnchor(a)
}
// No implicit alias discovery or storage write. A renamed model may read its
// explicitly declared predecessor only for the stated target publication.
export const readModelDeviceAnchor=(model:ModelOption,markerName:string):ModelAnchor|undefined=>{
    const revision=String(model.anchorRevision||'')
    const own=readDeviceAnchor(model.id,revision)
    if(own)return own
    const migration=model.anchorMigration,prefix=markerName+'__'
    if(typeof markerName!=='string'||!markerName||markerName.trim()!==markerName||typeof model.id!=='string'||!model.id.startsWith(prefix)||model.id.length<=prefix.length||!migration||typeof migration.modelId!=='string'||migration.modelId.trim()!==migration.modelId||!migration.modelId.startsWith(prefix)||migration.modelId.length<=prefix.length||migration.modelId===model.id||typeof migration.revision!=='string'||typeof migration.targetRevision!=='string'||migration.targetRevision!==revision)return
    return readDeviceAnchor(migration.modelId,migration.revision)
}
export const saveDeviceAnchor=(id:string,anchor:ModelAnchor,revision?:string)=>{
    const value=copyValidatedAnchor(anchor)
    if(!id||!value)return false
    if(revision!==undefined)revisions.set(id,revision)
    const record={...value,revision:revisions.get(id)||''}
    sessionAnchors.set(id,record)
    try{
        localStorage.setItem(ANCHORS,JSON.stringify({...readAnchors(),[id]:record}))
        const stored=readAnchors()[id] as ModelAnchor&{revision?:string}
        return stored?.revision===record.revision&&stored.scale===record.scale&&stored.rotationY===record.rotationY&&stored.offset?.[0]===record.offset?.[0]&&stored.offset?.[1]===record.offset?.[1]
    }catch{return false}
}
export const clearDeviceAnchors=(ids:string[])=>{
    try{const anchors=readAnchors();ids.forEach(id=>delete anchors[id]);localStorage.setItem(ANCHORS,JSON.stringify(anchors));ids.forEach(id=>sessionAnchors.delete(id));return true}catch{return false}
}

const readModels=():Record<string,string>=>{
    try{const value=JSON.parse(localStorage.getItem(MODELS)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{}}catch{return {}}
}
export const readSelectedModel=(markerName:string):string|undefined=>{
    const id=sessionModels.get(markerName)||readModels()[markerName]
    return typeof id==='string'&&id?id:undefined
}
// Call for an explicit model choice/edit only. Finding a marker and loading
// its fallback model must never replace the user's remembered variant.
export const saveSelectedModel=(markerName:string,id:string)=>{
    if(!markerName||!id)return false
    sessionModels.set(markerName,id)
    try{localStorage.setItem(MODELS,JSON.stringify({...readModels(),[markerName]:id}));return readModels()[markerName]===id}catch{return false}
}

// --- Режим «Примерка» -------------------------------------------------------
// Единиц мира на метр в режиме примерки: 1 — «как метры» (значение по
// умолчанию; устройство может уточнить поправкой или калибровкой).
export const DEFAULT_SITE_WORLD_PER_METER=1
export const SITE_WORLD_PER_METER_RANGE=[0.2,20] as const
interface SiteSettings{worldPerMeter?:number;figure?:boolean}
const readSite=():SiteSettings=>{
    try{const value=JSON.parse(localStorage.getItem(SITE)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{}}catch{return {}}
}
export const readSiteWorldPerMeter=()=>{
    const value=readSite().worldPerMeter
    const [min,max]=SITE_WORLD_PER_METER_RANGE
    return typeof value==='number'&&Number.isFinite(value)&&value>0?Math.min(max,Math.max(min,value)):DEFAULT_SITE_WORLD_PER_METER
}
export const saveSiteWorldPerMeter=(value:number)=>{
    const [min,max]=SITE_WORLD_PER_METER_RANGE
    const next=Math.min(max,Math.max(min,Number(value)||DEFAULT_SITE_WORLD_PER_METER))
    try{localStorage.setItem(SITE,JSON.stringify({...readSite(),worldPerMeter:next}));return true}catch{return false}
}
export const readSiteFigureVisible=()=>readSite().figure!==false
export const saveSiteFigureVisible=(value:boolean)=>{
    try{localStorage.setItem(SITE,JSON.stringify({...readSite(),figure:!!value}));return true}catch{return false}
}
