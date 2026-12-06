// Привязка к генплану в портале загрузки моделей (отдельная страница /editor/).
//
// Хост для plan-alignment-editor.ts: страница открывается из портала
// (кнопка «Привязка» у модели объекта), тянет данные объекта с сервера портала
// (GET /api/buildings/:id/align), грузит модель из public/ и маркер из
// image-targets/, а сохранение идёт на POST /api/buildings/:id/anchor —
// портал пишет inbox/<объект>/anchor.json и запускает точечный импорт.
//
// Контракт с сервером (scripts/serve-portal.mjs):
//   GET  /api/buildings/:id/align
//     { ok, building, title, revision, marker: { metadata, originalImage },
//       models: [{ id, label, url, anchor, modelKey, isDefault }] }
//   POST /api/buildings/:id/anchor
//     { modelKey, expectedRevision, anchor: { scale, offset, rotationY } }
//     -> { ok, warning? } | { error }
//
// Страница не подключает 8th Wall и AR-рантайм: только three.js, редактор и
// предпросмотр генплана. «Готово» сохраняет привязку; страница остаётся
// открытой с сообщением об успехе — импорт идёт в портале, вкладку можно
// закрыть. Есть ли несохранённые правки (автосейв с задержкой), страница
// предупредит перед закрытием.
import * as THREE from 'three'
import './fonts.css'
import './portal-editor.css'
import {createPlanAlignmentEditor,type PlanAlignmentEditorHandle} from './plan-alignment-editor.js'
import {loadModelEntry} from './model-assets.js'
import {sanitizeAnchorValue} from './portal-editor-anchor.js'
import {loadEditorAssembly} from './portal-editor-assembly.js'
import type {AssemblyConfig,ModelAnchor,ModelEntry,ModelOption} from './types.js'
import type {MarkerTargetMetadata} from './marker-plan-frame.js'

interface AlignModel { id:string; label:string; url?:string; assembly?:AssemblyConfig; anchor?:ModelAnchor; modelKey:string; isDefault?:boolean }
interface AlignData { ok:boolean; building:string; title:string; revision:string; marker:{metadata:MarkerTargetMetadata;originalImage:string}; models:AlignModel[] }

const wait=document.getElementById('wait') as HTMLDivElement
const rendererHome=document.getElementById('renderer-home') as HTMLDivElement
const params=new URLSearchParams(location.search)
const building=params.get('building')||''

const fail=(text:string)=>{wait.hidden=false;wait.dataset.error='true';wait.textContent=text}
const apiJson=async(url:string,options?:RequestInit)=>{
    const response=await fetch(url,options)
    const data=await response.json().catch(()=>({})) as {error?:string}
    if(!response.ok)throw Error(data.error||`Сервер портала ответил ${response.status}`)
    return data
}

// Черновик привязки: панель «Точная привязка» и подписи в заголовке страницы.
let data:AlignData|null=null
let current:AlignModel|null=null
let editor:PlanAlignmentEditorHandle|null=null
let savedAnchor:ModelAnchor|undefined
let saving=false
const modelCache=new Map<string,ModelEntry>()
const numericInputs=new Map<string,HTMLInputElement>()

const editorRoot=()=>{
    const root=document.querySelector<HTMLElement>('.plan-align')
    if(!root)throw Error('Интерфейс редактора не создан.')
    return root
}

// «Точная привязка»: те же четыре числа, что у отдельного приложения, —
// удобно повторить значение из Контура или ввести его руками.
const numericNotice=document.createElement('p')
const syncNumeric=(anchor:ModelAnchor)=>{
    numericInputs.get('scale')!.value=String(anchor.scale??'')
    numericInputs.get('rotationY')!.value=String(anchor.rotationY??0)
    numericInputs.get('offsetX')!.value=String(anchor.offset?.[0]??0)
    numericInputs.get('offsetY')!.value=String(anchor.offset?.[1]??0)
}
const buildNumericPanel=(root:HTMLElement)=>{
    const panel=document.createElement('section')
    panel.className='desktop-numeric'
    panel.setAttribute('aria-label','Точная привязка')
    panel.innerHTML='<h2>Точная привязка</h2><p>Размер и положение относительно генплана</p>'
    for(const [key,label,step] of [['scale','Масштаб','0.000001'],['rotationY','Поворот, °','0.1'],['offsetX','Сдвиг X','0.0001'],['offsetY','Сдвиг Y','0.0001']] as const){
        const wrap=document.createElement('label')
        wrap.textContent=label
        const input=document.createElement('input')
        input.type='number'
        input.step=step
        input.dataset.anchorField=key
        input.setAttribute('aria-label',label)
        if(key==='scale')input.min='0.000000001'
        input.addEventListener('change',()=>{
            const value=sanitizeAnchorValue({
                scale:numericInputs.get('scale')!.valueAsNumber,
                rotationY:numericInputs.get('rotationY')!.valueAsNumber,
                offset:[numericInputs.get('offsetX')!.valueAsNumber,numericInputs.get('offsetY')!.valueAsNumber],
            })
            numericNotice.textContent=value&&editor?.setAnchor({scale:value.scale!,rotationY:value.rotationY!,offset:[value.offset![0],value.offset![1]]})?'':'Введите конечные числа; масштаб должен быть больше нуля.'
        })
        numericInputs.set(key,input)
        wrap.append(input)
        panel.append(wrap)
    }
    numericNotice.className='desktop-notice'
    numericNotice.setAttribute('role','status')
    panel.append(numericNotice)
    const controls=document.createElement('p')
    controls.className='desktop-controls'
    controls.textContent='Колесо — масштаб вида. Перетаскивание — модель, двумя пальцами — вид.'
    panel.append(controls)
    root.querySelector('.plan-align__panel')!.insertBefore(panel,root.querySelector('.plan-align__adjust'))
}

const hasUnsaved=()=>{
    if(!editor?.isOpen()||!savedAnchor)return false
    const a=editor.getAnchor(),b=savedAnchor
    return a.scale!==b.scale||a.rotationY!==(b.rotationY||0)||a.offset[0]!==b.offset?.[0]||a.offset[1]!==b.offset?.[1]
}

// Сохранение: портал пишет anchor.json и запускает импорт, редактор ждёт
// ответ и остаётся открытым (setPending в plan-alignment-editor). Если правка
// приходит, пока запрос в полёте, она запоминается и сохраняется следом —
// иначе последний жест мог бы потеряться. closeAfter — нажатие «Готово»:
// после успешной записи (и без отложенной правки) вкладка закрывается.
let queued:({scale:number;rotationY:number;offset:[number,number]})|null=null
const persist=async(anchor:{scale:number;rotationY:number;offset:[number,number]},closeAfter=false)=>{
    if(saving){queued=anchor;editor?.setPending(true,'Сохраняю привязку…');return {ok:false,warning:'pending'}}
    if(!current)return {ok:false,error:'Модель не выбрана.'}
    saving=true
    editor?.setPending(true,'Сохраняю привязку…')
    let success=false
    try{
        const model=data!.models.find((item)=>item.id===current!.id)!
        const result=await apiJson(`../api/buildings/${encodeURIComponent(building)}/anchor`,{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            keepalive:true,
            body:JSON.stringify({modelKey:model.modelKey,expectedRevision:data!.revision,anchor}),
        }) as {ok?:boolean;warning?:string;revision?:string;jobId?:string|null}
        if(typeof result.revision === 'string'&&result.revision)data!.revision=result.revision
        savedAnchor=anchor
        syncNumeric(anchor)
        success=true
        editor?.setPending(false,result.warning||'Сохранено. Проект обновляется — изменения появятся на телефоне после публикации.')
        return {ok:false,warning:'pending'}
    }catch(error){
        const message=error instanceof Error?error.message:'Не удалось сохранить привязку.'
        editor?.setPending(false,message,true)
        return {ok:false,error:message}
    }finally{
        saving=false
        if(queued){const next=queued;queued=null;void persist(next)}
        else if(closeAfter&&success)setTimeout(()=>window.close(),1200)
    }
}

const start=async()=>{
    if(!building){fail('Не указан объект. Откройте редактор из портала.');return}
    try{
        data=await apiJson(`../api/buildings/${encodeURIComponent(building)}/align`) as unknown as AlignData
    }catch(error){fail(error instanceof Error?error.message:'Не удалось получить данные объекта.');return}
    if(!data.models.length){fail('У объекта нет моделей — сначала загрузите .glb в портале.');return}
    wait.textContent='Загружаю модель и генплан…'

    const renderer=new THREE.WebGLRenderer({antialias:true})
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.75))
    rendererHome.append(renderer.domElement)

    editor=createPlanAlignmentEditor({
        renderer,
        markerImageUrl:(filename)=>`../content/image-targets/${encodeURIComponent(filename)}`,
        onCandidate:syncNumeric,
        onChange:(anchor)=>persist(anchor),
        onApply:(anchor)=>persist(anchor,true),
    })
    const root=editorRoot()
    root.classList.add('plan-align--desktop')
    buildNumericPanel(root)

    const select=document.createElement('select')
    select.className='desktop-model-select'
    select.setAttribute('aria-label','Модель объекта')
    root.querySelector('.plan-align__header')!.insertBefore(select,root.querySelector('[data-plan-action=cancel]'))
    for(const model of data.models)select.add(new Option(model.label||model.id,model.id))
    select.hidden=data.models.length<2
    select.disabled=true

    const openModel=async(model:AlignModel)=>{
        if(saving)return
        select.disabled=true
        try{
            let entry=modelCache.get(model.id)
            if(!entry){
                const assembly=model.assembly?{...model.assembly,layers:model.assembly.layers.map(layer=>({...layer,parts:layer.parts.map(part=>({...part,variants:part.variants.map(variant=>({...variant,url:new URL(`../${variant.url}`,document.baseURI).href}))}))}))}:undefined
                const option:ModelOption={id:model.id,label:model.label,url:model.url?new URL(`../${model.url}`,document.baseURI).href:'',thumbnail:null,anchor:model.anchor,assembly}
                entry=assembly?await loadEditorAssembly(option):await loadModelEntry(option,{maxAnisotropy:renderer.capabilities.getMaxAnisotropy()})
                modelCache.set(model.id,entry)
            }
            current=model
            await editor!.open({
                markerName:data!.building,
                title:`${data!.title} · ${model.label||model.id}`,
                model:entry.option,
                modelRoot:entry.modelRoot,
                markerMetadata:data!.marker.metadata,
            })
            // Базовая точка для «есть ли правки»: фактическое состояние сразу
            // после открытия (в том числе авто-масштаб, если привязки не было).
            savedAnchor=editor!.getAnchor()
            wait.hidden=true
            syncNumeric(editor!.getAnchor())
            numericNotice.textContent=''
            select.value=model.id
        }catch(error){fail(error instanceof Error?error.message:'Не удалось открыть модель.')}
        finally{select.disabled=false}
    }

    select.addEventListener('change',()=>{
        const next=data!.models.find((model)=>model.id===select.value)
        if(!next||next.id===current?.id)return
        if(hasUnsaved()&&!window.confirm('Отменить несохранённые изменения и открыть другую модель?')){select.value=current!.id;return}
        void openModel(next)
    })

    const want=params.get('model')
    const initial=data.models.find((model)=>model.id===want||model.modelKey===want)||data.models.find((model)=>model.isDefault)||data.models[0]
    await openModel(initial)

    window.addEventListener('beforeunload',(event)=>{if(hasUnsaved())event.preventDefault()})
    window.addEventListener('pagehide',()=>{if(hasUnsaved())void persist(editor!.getAnchor())})
}

void start()
