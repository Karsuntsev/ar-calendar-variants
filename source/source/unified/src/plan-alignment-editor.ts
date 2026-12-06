import * as THREE from 'three'
import {injectStyles} from './ui-styles.js'
import {applyAnchorTransform} from './model-assets.js'
import {pauseAr,resumeAr} from './ar-lifecycle.js'
import {deriveMarkerPlanFrame,type MarkerTargetMetadata} from './marker-plan-frame.js'
import {solveTwoPointAnchor,solveTwoPointSimilarity,anchorFromSimilarity,rotatePlanPoint,type PlanPoint,type PlanAnchor} from './plan-alignment-math.js'
import type {ModelOption,ModelBbox,CalibrationPersistResult} from './types.js'

const HOLD='выравнивание'
// Пауза после последней правки перед отправкой на сервер: удержание кнопок и
// перетаскивание не должны слать запрос на каждый кадр.
const SAVE_DELAY=400
const CSS=`
.plan-align{position:fixed;inset:0;z-index:1000;background:#f6f5f6;color:#202023;font-family:var(--ui-font);display:flex;flex-direction:column;height:100dvh;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);overscroll-behavior:none}
.plan-align[hidden]{display:none!important}
.plan-align *{box-sizing:border-box}
.plan-align__header{display:flex;align-items:center;gap:10px;min-height:54px;padding:10px 14px;border-bottom:1px solid #dedcdf;flex:0 0 auto}
.plan-align__heading{min-width:0;flex:1}.plan-align__heading strong{display:block;font-size:16px;font-weight:500}.plan-align__heading small{display:block;font-size:11px;color:#777;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:65vw}
.plan-align button{font:inherit;color:inherit;background:#fff;border:1px solid #dedcdf;border-radius:5px;min-height:40px;padding:7px 10px;cursor:pointer;-webkit-tap-highlight-color:transparent}
.plan-align button:disabled{opacity:.4;cursor:default}.plan-align button:focus-visible,.plan-align input:focus-visible{outline:2px solid #bd1a22;outline-offset:2px}
.plan-align button[aria-pressed=true]{background:#202023;color:#fff;border-color:#202023}
.plan-align__viewport{position:relative;flex:1;min-height:90px;overflow:hidden;background:#dedcdf;touch-action:none}
.plan-align__viewport canvas{position:static!important;inset:auto!important;display:block;width:100%!important;height:100%!important;touch-action:none}
.plan-align__tools{position:absolute;top:10px;right:10px;display:flex;gap:5px;z-index:2}.plan-align__tools button{background:rgba(255,255,255,.94);min-width:40px}
.plan-align__dots{position:absolute;inset:0;pointer-events:none;overflow:hidden}.plan-align__dot{position:absolute;width:24px;height:24px;border-radius:50%;border:2px solid #fff;color:#fff;background:#2968ad;display:grid;place-items:center;font-size:12px;font-weight:600;transform:translate(-50%,-50%);box-shadow:0 0 0 1px #2968ad}.plan-align__dot[data-side=plan]{background:#bd1a22;box-shadow:0 0 0 1px #bd1a22}
.plan-align__panel{flex:0 0 auto;background:#fff;border-top:1px solid #dedcdf;padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:8px}
.plan-align__modes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.plan-align__modes button{font-size:12px;padding:7px 4px}
.plan-align__status{font-size:12px;line-height:1.35;min-height:32px;color:#666}.plan-align__status[data-error=true]{color:#a7212c}
.plan-align__save-status{font-size:11px;line-height:1.3;color:#287448;min-height:0}.plan-align__save-status:empty{display:none}.plan-align__save-status[data-error=true]{color:#a7212c}
.plan-align__rotation{display:grid;grid-template-columns:minmax(0,1fr) 80px;align-items:center;gap:6px}.plan-align__rotation[hidden],.plan-align__fine[hidden]{display:none!important}.plan-align__rotation-slider{width:100%;min-width:0;accent-color:#bd1a22;touch-action:pan-x}.plan-align__rotation-angle{width:100%;height:32px;border:1px solid #dedcdf;border-radius:4px;font:inherit;font-size:13px;padding:5px 6px;color:#202023;background:#fff}.plan-align__rotation-steps{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.plan-align__rotation-steps button{min-height:28px;font-size:11px;padding:4px}
.plan-align__adjust{display:flex;align-items:center;gap:6px}.plan-align__adjust button{min-width:40px;padding:6px 8px}.plan-align__value{flex:1;text-align:center;font-size:12px}.plan-align__fine{display:flex;align-items:center;gap:4px;font-size:11px;color:#777;white-space:nowrap}.plan-align__fine input{accent-color:#bd1a22}
.plan-align__opacity-row{display:flex;gap:8px;align-items:center;font-size:11px;color:#777}.plan-align__opacity{flex:1;min-width:0;accent-color:#bd1a22}
.plan-align__footer{display:flex;gap:6px;align-items:center}.plan-align__footer button{font-size:12px;padding:7px 9px}.plan-align__footer [data-plan-action=apply]{margin-left:auto;background:#bd1a22;color:#fff;border-color:#bd1a22;min-width:95px}
@media(max-height:500px) and (orientation:landscape){.plan-align__header{min-height:42px;padding:5px 12px}.plan-align__heading strong{font-size:14px}.plan-align__heading small{display:none}.plan-align__panel{padding:6px 10px calc(6px + env(safe-area-inset-bottom,0px));gap:4px}.plan-align__panel button{min-height:32px;padding-top:4px;padding-bottom:4px}.plan-align__status{min-height:17px;font-size:11px}.plan-align__opacity-row{position:absolute;left:12px;right:170px;top:53px;z-index:3;background:rgba(255,255,255,.9);padding:4px;border-radius:4px}.plan-align__fine{font-size:10px}}
@media(max-height:500px) and (orientation:landscape){.plan-align__opacity-row{right:220px}.plan-align__rotation{display:flex;gap:8px}.plan-align__rotation-slider{flex:1}.plan-align__rotation-angle{width:80px;flex:0 0 80px}.plan-align__rotation-steps{flex:0 0 190px}.plan-align__rotation-steps button{min-height:28px}.plan-align__save-status{font-size:10px}}
@media(max-height:360px) and (orientation:landscape){.plan-align__viewport{min-height:78px}}
`
type Mode='move'|'rotate'|'scale'|'points'
interface OpenRequest{markerName:string;title?:string;model:ModelOption;modelRoot:THREE.Object3D;markerMetadata?:MarkerTargetMetadata}
interface ApplyContext{modelId:string;markerName:string;bbox:ModelBbox}
// Колбэк сохранения: асинхронный — на dev-сервере (ar-scene.ts) запись идёт
// в inbox/<здание>/anchor.json + public/config/models.json через POST __calibrate,
// в портале (portal-editor.ts) — в inbox/<здание>/anchor.json через /api.
// warning — необязательное уточнение к успеху.
type PersistResult=CalibrationPersistResult
type PersistCallback=(anchor:PlanAnchor,context:ApplyContext)=>PersistResult|void|Promise<PersistResult|void>
// markerImageUrl — как собрать адрес картинки генплана: на dev-сервере это
// BASE_URL + image-targets/<файл>, в портале — /content/image-targets/<файл>.
// onCandidate — уведомление об изменении чернового anchor (числовые поля
// «Точная привязка» во внешнем хосте), сохранение идёт через onChange/onApply.
interface Options{renderer:THREE.WebGLRenderer;onOpen?:()=>void;onClose?:()=>void;onChange?:PersistCallback;getEnvironment?:()=>THREE.Texture|null;onApply:PersistCallback;markerImageUrl?:(filename:string)=>string;onCandidate?:(anchor:PlanAnchor)=>void}
const copyAnchor=(a:PlanAnchor):PlanAnchor=>({scale:a.scale,rotationY:a.rotationY,offset:[a.offset[0],a.offset[1]]})
const validAnchor=(a:PlanAnchor)=>Number.isFinite(a.scale)&&a.scale>0&&a.scale<1e6&&Number.isFinite(a.rotationY)&&a.offset.every(Number.isFinite)

// Доступ к интерфейсу извне (портал, десктоп-хост): черновой anchor, его
// применение после ответа хоста, ожидание/ошибка сохранения, размер вида.
export interface PlanAlignmentEditorHandle {
    open(input:OpenRequest):Promise<void>
    close():void
    isOpen():boolean
    getAnchor():PlanAnchor
    setAnchor(anchor:PlanAnchor):boolean
    setPending(pending:boolean,message?:string,error?:boolean):void
    resize():void
    destroy():void
}

/** Edits a detached hierarchy. Shared model buffers/textures are never changed or disposed. */
export const createPlanAlignmentEditor=(options:Options):PlanAlignmentEditorHandle=>{
 injectStyles('plan-alignment-editor',CSS)
 const renderer=options.renderer,canvas=renderer.domElement
 const root=document.createElement('section');root.className='plan-align';root.hidden=true;root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');root.setAttribute('aria-label','Выравнивание модели по генплану')
 const header=document.createElement('header');header.className='plan-align__header'
 const heading=document.createElement('div');heading.className='plan-align__heading';heading.innerHTML='<strong>Выравнивание по генплану</strong><small></small>';header.append(heading)
 const viewport=document.createElement('div');viewport.className='plan-align__viewport'
 const tools=document.createElement('div');tools.className='plan-align__tools';viewport.append(tools)
 const dots=document.createElement('div');dots.className='plan-align__dots';viewport.append(dots)
 const panel=document.createElement('div');panel.className='plan-align__panel'
 const modes=document.createElement('div');modes.className='plan-align__modes'
 const status=document.createElement('div');status.className='plan-align__status';status.setAttribute('aria-live','polite')
 const saveStatus=document.createElement('div');saveStatus.className='plan-align__save-status';saveStatus.setAttribute('role','status')
 const adjust=document.createElement('div');adjust.className='plan-align__adjust'
 const value=document.createElement('span');value.className='plan-align__value'
 const fineLabel=document.createElement('label');fineLabel.className='plan-align__fine';const fine=document.createElement('input');fine.type='checkbox';fineLabel.append(fine,document.createTextNode('Точный шаг'))
 const rotation=document.createElement('div');rotation.className='plan-align__rotation';rotation.hidden=true
 const rotationSlider=document.createElement('input');rotationSlider.className='plan-align__rotation-slider';rotationSlider.type='range';rotationSlider.min='-180';rotationSlider.max='180';rotationSlider.step='.1';rotationSlider.setAttribute('aria-label','Поворот модели, градусы')
 const rotationAngle=document.createElement('input');rotationAngle.className='plan-align__rotation-angle';rotationAngle.type='number';rotationAngle.step='.1';rotationAngle.setAttribute('aria-label','Точный угол поворота, градусы')
 const rotationSteps=document.createElement('div');rotationSteps.className='plan-align__rotation-steps';rotationSteps.setAttribute('role','group');rotationSteps.setAttribute('aria-label','Шаг поворота')
 rotation.append(rotationSlider,rotationAngle,rotationSteps)
 const opacityRow=document.createElement('label');opacityRow.className='plan-align__opacity-row';opacityRow.append(document.createTextNode('Генплан'))
 const opacity=document.createElement('input');opacity.className='plan-align__opacity';opacity.type='range';opacity.min='0';opacity.max='100';opacity.value='65';opacity.setAttribute('aria-label','Видимость модели');opacityRow.append(opacity,document.createTextNode('Модель'))
 const footer=document.createElement('div');footer.className='plan-align__footer'
 panel.append(modes,status,adjust,rotation,saveStatus,opacityRow,footer);root.append(header,viewport,panel);document.body.append(root)
 const buttons=new Map<string,HTMLButtonElement>()
 const button=(action:string,label:string,parent:HTMLElement,handler:()=>void)=>{const b=document.createElement('button');b.type='button';b.dataset.planAction=action;b.textContent=label;b.addEventListener('click',handler);buttons.set(action,b);parent.append(b);return b}
 let active=false,ready=false,generation=0,frame=0,request:OpenRequest|null=null,preview:THREE.Object3D|null=null,scene:THREE.Scene|null=null,camera:THREE.OrthographicCamera|null=null,texture:THREE.Texture|null=null,plane:THREE.Mesh|null=null
 let footprint:PlanPoint[]=[],baseline:PlanAnchor={scale:1,rotationY:0,offset:[0,0]},candidate=copyAnchor(baseline),mode:Mode='move',history:PlanAnchor[]=[],picks:{side:'model'|'plan';point:PlanPoint}[]=[],dirty=false,span=1,viewCenter=new THREE.Vector2()
 let ownedMaterials:THREE.Material[]=[],baseOpacity=new Map<THREE.Material,number>(),focusBefore:HTMLElement|null=null
 let saved:{parent:Node;next:Node|null;style:string|null;size:THREE.Vector2;pixelRatio:number;viewport:THREE.Vector4;scissor:THREE.Vector4;scissorTest:boolean;clear:THREE.Color;alpha:number;autoClear:boolean;autoClearColor:boolean;autoClearDepth:boolean;autoClearStencil:boolean;target:THREE.WebGLRenderTarget|null}|null=null
 let drag:{id:number;x:number;y:number;point:PlanPoint;anchor:PlanAnchor}|null=null
 const pointers=new Map<number,{x:number;y:number}>()
 let tap:{id:number;x:number;y:number;moved:boolean}|null=null
 let viewGesture:{span:number;center:THREE.Vector2;x:number;y:number;distance:number}|null=null
 let rotationStep=.5,sliderGesture=false,sliderRecorded=false
let saveTimer:ReturnType<typeof setTimeout>|null=null,saveToken=0,pending:{anchor:PlanAnchor;context:ApplyContext}|null=null
 const message=(text:string,error=false)=>{status.textContent=text;status.dataset.error=String(error)}
 const instructions=()=>mode==='points'&&picks.length<4?['1/4 · Отметь первый угол на модели.','2/4 · Отметь тот же угол на генплане.','3/4 · Отметь второй угол на модели, подальше от первого.','4/4 · Отметь этот угол на генплане.'][picks.length]+' Двумя пальцами — приблизить и переместить вид.':mode==='rotate'?'Поворачивай модель ползунком или пальцем. Для точной подгонки используй −/+ и угол в градусах.':mode==='scale'?'Веди пальцем вверх/вниз для масштаба. Сверяй две удалённые точки.':mode==='move'?'Передвигай модель пальцем. Двумя пальцами — вид. Корректировки сохраняются в проекте.':'Проверь совпадение третьего угла и нажми «Готово».'
 const updateOpacity=()=>{
  const choosingModel=mode==='points'&&picks.length<4&&picks.length%2===0
  for(const material of ownedMaterials)material.opacity=(baseOpacity.get(material)??1)*(choosingModel?1:Number(opacity.value)/100)
  if(plane)(plane.material as THREE.Material).opacity=choosingModel?.25:1
 }
 const updateButtons=()=>{
  for(const [id,b] of buttons){if(['move','rotate','scale','points'].includes(id))b.setAttribute('aria-pressed',String(id===mode));b.disabled=!ready&&id!=='cancel'}
  buttons.get('undo')!.disabled=!ready||(!history.length&&!picks.length)
  value.textContent=mode==='rotate'?`${candidate.rotationY.toFixed(1)}°`:mode==='scale'?`${(candidate.scale/baseline.scale*100).toFixed(1)}%`:mode==='points'?`${Math.min(picks.length,4)}/4 точки`:'Сдвиг X / Y'
  for(const id of ['left','right','up','down'])buttons.get(id)!.hidden=mode!=='move'
  for(const id of ['minus','plus'])buttons.get(id)!.hidden=mode==='move'||mode==='points'
  preview&&(preview.visible=!(mode==='points'&&picks.length<4&&picks.length%2===1))
  updateOpacity()
  rotation.hidden=mode!=='rotate';fineLabel.hidden=mode==='rotate'
  rotationSlider.disabled=!ready;rotationAngle.disabled=!ready
  const yaw=((candidate.rotationY+180)%360+360)%360-180;rotationSlider.value=String(yaw);rotationAngle.value=String(candidate.rotationY)
  for(const step of[.5,5,50])buttons.get('rotation-step-'+step)!.setAttribute('aria-pressed',String(step===rotationStep))
 }
 const remember=()=>{history.push(copyAnchor(candidate));if(history.length>60)history.shift()}
 const setAnchor=(a:PlanAnchor)=>{if(!validAnchor(a)){message('Не удалось определить привязку. Выбери другие точки.',true);return false}if(a.scale===candidate.scale&&a.rotationY===candidate.rotationY&&a.offset[0]===candidate.offset[0]&&a.offset[1]===candidate.offset[1])return true;candidate=copyAnchor(a);dirty=true;updateButtons();drawSoon();notifyChange();options.onCandidate?.(copyAnchor(candidate));return true}
 const flush=()=>{if(dirty&&preview){applyAnchorTransform(preview,candidate,request?.model.assembly?.pivot);preview.updateMatrixWorld(true);dirty=false}}
 const currentContext=():ApplyContext|null=>{if(!preview||!request)return null;flush();const box=new THREE.Box3().setFromObject(preview),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());return{markerName:request.markerName,modelId:request.model.id,bbox:{centerX:center.x,centerY:center.y,width:size.x,depth:size.y,height:size.z}}}
 const notifyChange=()=>{const context=currentContext();if(!context||!options.onChange)return;const requested={anchor:copyAnchor(candidate),context};pending=requested;if(saveTimer){clearTimeout(saveTimer);saveTimer=null}saveTimer=setTimeout(()=>{saveTimer=null;void persistChange(requested)},SAVE_DELAY)}
const persistChange=async(requested:{anchor:PlanAnchor;context:ApplyContext})=>{
 if(requested.anchor.scale!==candidate.scale||requested.anchor.rotationY!==candidate.rotationY||requested.anchor.offset[0]!==candidate.offset[0]||requested.anchor.offset[1]!==candidate.offset[1])return
 const token=++saveToken;saveStatus.dataset.error='false';saveStatus.textContent='Сохранение…'
 try{const result=await options.onChange!(requested.anchor,requested.context);if(token!==saveToken)return;if(result&&result.warning==='pending'){pending=null;return}if(result&&result.ok){pending=null;saveStatus.dataset.error='false';saveStatus.textContent=result.warning||'Сохранено в проект'}else{saveStatus.dataset.error='true';saveStatus.textContent=(result&&result.error)||'Не удалось сохранить в проект. Проверь dev-сервер.'}}
 catch{saveStatus.dataset.error='true';saveStatus.textContent='Не удалось сохранить в проект. Проверь dev-сервер.'}
}
// Дослать отложенное сохранение, не дожидаясь таймера (уход со страницы, закрытие).
const flushPersist=()=>{if(!saveTimer)return;clearTimeout(saveTimer);saveTimer=null;if(pending){const requested=pending;void persistChange(requested)}}
 const worldAt=(x:number,y:number):PlanPoint=>{if(!camera)throw Error('Вид не готов');const r=viewport.getBoundingClientRect();const point=new THREE.Vector3((x-r.left)/r.width*2-1,-(y-r.top)/r.height*2+1,0).unproject(camera);return{x:point.x,y:point.y}}
 const project=(point:THREE.Vector3)=>{const p=point.clone().project(camera!);return{x:(p.x+1)*viewport.clientWidth/2,y:(1-p.y)*viewport.clientHeight/2}}
 const drawDots=()=>{
  dots.replaceChildren();if(!preview||!camera)return
  for(let index=0;index<picks.length;index++){
   const pick=picks[index];let p:THREE.Vector3
   if(pick.side==='model'){p=new THREE.Vector3(pick.point.x,0,-pick.point.y);preview.localToWorld(p)}else p=new THREE.Vector3(pick.point.x,pick.point.y,0)
   const pos=project(p),el=document.createElement('span');el.className='plan-align__dot';el.dataset.side=pick.side;el.textContent=index<2?'А':'Б';el.style.left=pos.x+'px';el.style.top=pos.y+'px';dots.append(el)
  }
 }
 const draw=()=>{
  frame=0;if(!active||!scene||!camera)return
  flush();const w=viewport.clientWidth,h=viewport.clientHeight;if(w<1||h<1)return
  renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.75));renderer.setSize(w,h,false);renderer.setViewport(0,0,w,h);renderer.setScissorTest(false);renderer.setRenderTarget(null)
  camera.left=-span*w/h/2;camera.right=span*w/h/2;camera.top=span/2;camera.bottom=-span/2;camera.position.x=viewCenter.x;camera.position.y=viewCenter.y;camera.updateProjectionMatrix();camera.updateMatrixWorld(true)
  renderer.autoClear=true;renderer.autoClearColor=true;renderer.autoClearDepth=true;renderer.autoClearStencil=true;renderer.setClearColor(0xe9e7e9,1);renderer.render(scene,camera);drawDots()
 }
 function drawSoon(){if(active&&!frame)frame=requestAnimationFrame(draw)}
 const fitView=()=>{
  if(!preview||!plane)return;flush();const box=new THREE.Box3().setFromObject(preview);box.union(new THREE.Box3().setFromObject(plane));const s=box.getSize(new THREE.Vector3()),c=box.getCenter(new THREE.Vector3()),aspect=Math.max(.1,viewport.clientWidth/Math.max(1,viewport.clientHeight));span=Math.max(s.y,s.x/aspect,.05)*1.16;viewCenter.set(c.x,c.y);drawSoon()
 }
 const cloneMaterials=(model:THREE.Object3D)=>{
  const cache=new Map<THREE.Material,THREE.Material>();model.traverse(node=>{const mesh=node as THREE.Mesh;if(!mesh.isMesh)return;mesh.castShadow=false;mesh.receiveShadow=false
   const make=(material:THREE.Material)=>{if(cache.has(material))return cache.get(material)!;const copy=material.clone();cache.set(material,copy);ownedMaterials.push(copy);baseOpacity.set(copy,material.opacity);copy.transparent=true;copy.depthWrite=false;copy.opacity=material.opacity*Number(opacity.value)/100;return copy}
   mesh.material=Array.isArray(mesh.material)?mesh.material.map(make):make(mesh.material)
  })
 }
 const readFootprint=(model:THREE.Object3D)=>{
  const result:PlanPoint[]=[];model.updateWorldMatrix(true,true);const inverse=model.matrixWorld.clone().invert()
  model.traverse(node=>{const mesh=node as THREE.Mesh&{boundingBox?:THREE.Box3};if(!mesh.isMesh||!mesh.geometry)return;const box=mesh.boundingBox||mesh.geometry.boundingBox||new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute);const matrix=inverse.clone().multiply(mesh.matrixWorld)
   for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){const p=new THREE.Vector3(x,y,z).applyMatrix4(matrix);result.push({x:p.x,y:-p.z})}
  });return result
 }
 const reset=()=>{if(!ready)return;remember();picks=[];setAnchor(baseline);message('Возвращена привязка, с которой открыт инструмент.');fitView()}
 const undo=()=>{if(mode==='points'&&picks.length>0&&picks.length<4){picks.pop();updateButtons();message(instructions());drawSoon();return}const prior=history.pop();if(prior){picks=[];setAnchor(prior);message(instructions())}}
 const setMode=(next:Mode)=>{if(!ready)return;mode=next;if(next==='points')picks=[];updateButtons();message(instructions());drawSoon()}
 const step=(axis:string,direction:number)=>{if(!ready)return;remember();const a=copyAnchor(candidate),fineFactor=fine.checked ? 0.1 : 1
  if(mode==='move'){const amount=span*.008*fineFactor;if(axis==='x')a.offset[0]+=amount*direction;else a.offset[1]+=amount*direction}
  else if(mode==='rotate')a.rotationY+=direction*rotationStep
  else if(mode==='scale')a.scale*=Math.pow(1.01,direction*fineFactor)
  setAnchor(a);message(instructions())
 }
 const download=()=>{if(!ready||!request)return;const key=request.model.url.split('/').pop()!.replace(/\.glb$/i,'');const blob=new Blob([JSON.stringify({[key]:candidate},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=request.markerName+'-anchor.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)}
 const apply=()=>{if(!ready||!preview||!request)return;flush();const box=new THREE.Box3().setFromObject(preview),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());try{const result=options.onApply(copyAnchor(candidate),{markerName:request.markerName,modelId:request.model.id,bbox:{centerX:center.x,centerY:center.y,width:size.x,depth:size.y,height:size.z}});Promise.resolve(result).then(saved=>{if(saved&&!saved.ok){if(saved.warning==='pending')return;message(saved.error||'Не удалось сохранить привязку. Скачай JSON, чтобы сохранить результат.',true);return}clearTimeout(saveTimer||undefined);saveTimer=null;pending=null;close()}).catch(error=>{console.error('[AR] Save alignment',error);message('Не удалось сохранить привязку. Скачай JSON, чтобы сохранить результат.',true)})}catch(error){console.error('[AR] Save alignment',error);message('Не удалось сохранить привязку. Скачай JSON, чтобы сохранить результат.',true)}}
 // Внешний хост управляет состоянием сохранения: pending — десктоп/портал
 // держат запрос до ответа хоста, editor ждёт (не закрываем окно и не
 // показываем ошибку), затем setPending(false) с сообщением.
 const setPending=(value:boolean,text?:string,error=false)=>{if(value){clearTimeout(saveTimer||undefined);saveTimer=null;saveStatus.dataset.error='false';saveStatus.textContent=text||'Сохранение…';return}saveStatus.dataset.error=String(Boolean(error));saveStatus.textContent=text||''}
 button('cancel','Закрыть',header,()=>close())
 button('fit','Вместить',tools,fitView);button('zoom-out','−',tools,()=>{span=Math.min(1000,span*1.25);drawSoon()});button('zoom-in','+',tools,()=>{span=Math.max(.001,span/1.25);drawSoon()})
 for(const [id,label] of [['move','Сдвиг'],['rotate','Поворот'],['scale','Масштаб'],['points','2 точки']] as const)button(id,label,modes,()=>setMode(id))
 button('left','←',adjust,()=>step('x',-1));button('right','→',adjust,()=>step('x',1));button('up','↑',adjust,()=>step('y',1));button('down','↓',adjust,()=>step('y',-1));button('minus','−',adjust,()=>step('',-1));adjust.append(value);button('plus','+',adjust,()=>step('',1));adjust.append(fineLabel)
 for(const[value,label]of[[.5,'0,5°'],[5,'5°'],[50,'50°']] as const){const b=button('rotation-step-'+value,label,rotationSteps,()=>{rotationStep=value;updateButtons()});b.dataset.rotationStep=String(value)}
 const setRotation=(angle:number)=>{if(!ready||!Number.isFinite(angle)||angle===candidate.rotationY)return;if(!sliderGesture||!sliderRecorded){remember();sliderRecorded=true}const a=copyAnchor(candidate);a.rotationY=angle;setAnchor(a)}
 rotationSlider.addEventListener('pointerdown',()=>{sliderGesture=true;sliderRecorded=false})
 const stopSlider=()=>{sliderGesture=false;sliderRecorded=false};rotationSlider.addEventListener('pointerup',stopSlider);rotationSlider.addEventListener('pointercancel',stopSlider);rotationSlider.addEventListener('blur',stopSlider)
 rotationSlider.addEventListener('input',()=>setRotation(rotationSlider.valueAsNumber))
 rotationAngle.addEventListener('change',()=>{sliderGesture=false;setRotation(rotationAngle.valueAsNumber)})
 button('undo','Шаг назад',footer,undo);button('reset','Вернуть',footer,reset);button('download','JSON',footer,download);button('apply','Готово',footer,apply)
 buttons.get('zoom-in')!.setAttribute('aria-label','Приблизить вид');buttons.get('zoom-out')!.setAttribute('aria-label','Отдалить вид')
 opacity.addEventListener('input',()=>{updateOpacity();drawSoon()})
 const pick=(event:PointerEvent)=>{
  if(!preview||!camera||picks.length>=4)return;flush();let point:PlanPoint
  const side=picks.length%2===0?'model':'plan'
  if(side==='model'){
   const rect=viewport.getBoundingClientRect(),ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,1-(event.clientY-rect.top)/rect.height*2),camera)
   const hit=ray.intersectObject(preview,true)[0];if(!hit){message('Нажми на угол модели. Выбирай контур на уровне земли.',true);return}const local=preview.worldToLocal(hit.point.clone());point={x:local.x,y:-local.z}
  }else {point=worldAt(event.clientX,event.clientY);const local=plane!.worldToLocal(new THREE.Vector3(point.x,point.y,-.003)),geometry=plane!.geometry as THREE.PlaneGeometry;if(Math.abs(local.x)>geometry.parameters.width/2||Math.abs(local.y)>geometry.parameters.height/2){message('Выбери точку внутри изображения генплана.',true);return}}
  picks.push({side,point})
  if(picks.length===4){try{const pivot=request?.model.assembly?.pivot;const fit=pivot?solveTwoPointSimilarity([picks[0].point,picks[2].point],[picks[1].point,picks[3].point]):null;const a=fit&&pivot?anchorFromSimilarity(fit,rotatePlanPoint({x:pivot[0],y:-pivot[2]},fit.rotationDegrees)):solveTwoPointAnchor([picks[0].point,picks[2].point],[picks[1].point,picks[3].point],footprint);remember();setAnchor(a);message('Совмещено по двум точкам. Проверь третий угол и нажми «Применить».')}catch{picks.pop();message('Точки слишком близко. Выбери второй угол дальше от первого.',true)}}else message(instructions())
  updateButtons();drawSoon()
 }
 viewport.addEventListener('pointerdown',event=>{
  if(!ready||event.target instanceof Element&&event.target.closest('button'))return;event.preventDefault();event.stopPropagation();pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});viewport.setPointerCapture(event.pointerId)
  if(pointers.size===2){
   if(drag){const start=drag.anchor;drag=null;history.pop();setAnchor(start)}tap=null
   const [a,b]=[...pointers.values()];viewGesture={span,center:viewCenter.clone(),x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};return
  }
  if(pointers.size!==1||viewGesture)return
  if(mode==='points'){tap={id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};return}
  remember();drag={id:event.pointerId,x:event.clientX,y:event.clientY,point:worldAt(event.clientX,event.clientY),anchor:copyAnchor(candidate)}
 })
 viewport.addEventListener('pointermove',event=>{
  if(!pointers.has(event.pointerId))return;event.preventDefault();pointers.set(event.pointerId,{x:event.clientX,y:event.clientY})
  if(viewGesture){if(pointers.size!==2)return;const [a,b]=[...pointers.values()],g=viewGesture,r=viewport.getBoundingClientRect(),x=(a.x+b.x)/2,y=(a.y+b.y)/2;span=Math.max(.001,Math.min(1000,g.span*g.distance/Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))));viewCenter.set(g.center.x+(g.x-r.left-r.width/2)*g.span/r.height-(x-r.left-r.width/2)*span/r.height,g.center.y-(g.y-r.top-r.height/2)*g.span/r.height+(y-r.top-r.height/2)*span/r.height);drawSoon();return}
  if(tap?.id===event.pointerId&&Math.hypot(event.clientX-tap.x,event.clientY-tap.y)>6)tap.moved=true
  if(!drag||drag.id!==event.pointerId)return;const a=copyAnchor(drag.anchor)
  if(mode==='move'){const p=worldAt(event.clientX,event.clientY);a.offset=[a.offset[0]+p.x-drag.point.x,a.offset[1]+p.y-drag.point.y]}
  else if(mode==='rotate')a.rotationY+=(event.clientX-drag.x)*.35
  else if(mode==='scale')a.scale*=Math.exp(-(event.clientY-drag.y)/180)
  setAnchor(a)
 })
 const stopDrag=(event:PointerEvent)=>{
  if(!pointers.has(event.pointerId))return
  if(tap?.id===event.pointerId&&!tap.moved&&!viewGesture&&event.type==='pointerup')pick(event)
  pointers.delete(event.pointerId);if(viewport.hasPointerCapture(event.pointerId))viewport.releasePointerCapture(event.pointerId)
  if(drag?.id===event.pointerId)drag=null;if(tap?.id===event.pointerId)tap=null;if(!pointers.size)viewGesture=null
 }
 viewport.addEventListener('pointerup',stopDrag);viewport.addEventListener('pointercancel',stopDrag)
 viewport.addEventListener('wheel',event=>{if(!ready)return;event.preventDefault();span=Math.max(.001,Math.min(1000,span*Math.exp(event.deltaY*.001)));drawSoon()},{passive:false})
 root.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();close();return}if(event.key!=='Tab')return;const targets=Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden]),input:not(:disabled)'));const first=targets[0],last=targets[targets.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}})
 const resizeObserver=new ResizeObserver(drawSoon);resizeObserver.observe(viewport)
 const onResize=()=>{if(active&&ready&&!pointers.size)fitView();else drawSoon()};window.addEventListener('resize',onResize)
 // Уход со страницы — дослать отложенную правку, чтобы она не потерялась.
 window.addEventListener('pagehide',flushPersist)
 function close(){
  if(!active)return;flushPersist();generation++;active=false;ready=false;if(frame)cancelAnimationFrame(frame);frame=0;drag=null;tap=null;viewGesture=null
  for(const id of pointers.keys())if(viewport.hasPointerCapture(id))viewport.releasePointerCapture(id);pointers.clear()
  if(saved){const s=saved;if(s.next?.parentNode===s.parent)s.parent.insertBefore(canvas,s.next);else s.parent.appendChild(canvas);if(s.style===null)canvas.removeAttribute('style');else canvas.setAttribute('style',s.style);renderer.setPixelRatio(s.pixelRatio);renderer.setSize(s.size.x,s.size.y,false);renderer.setRenderTarget(s.target);renderer.setViewport(s.viewport);renderer.setScissor(s.scissor);renderer.setScissorTest(s.scissorTest);renderer.setClearColor(s.clear,s.alpha);renderer.autoClear=s.autoClear;renderer.autoClearColor=s.autoClearColor;renderer.autoClearDepth=s.autoClearDepth;renderer.autoClearStencil=s.autoClearStencil}
  for(const material of ownedMaterials)material.dispose();ownedMaterials=[];baseOpacity.clear();texture?.dispose();if(plane){plane.geometry.dispose();(plane.material as THREE.Material).dispose()};texture=null;plane=null;preview=null;scene=null;camera=null;saved=null;root.hidden=true;dots.replaceChildren();options.onClose?.();resumeAr(HOLD);focusBefore?.focus()
 }
 const open=async(input:OpenRequest)=>{
  if(active)close();const ticket=++generation;active=true;ready=false;request=input;history=[];picks=[];mode='move';sliderGesture=false;sliderRecorded=false;saveStatus.textContent='';focusBefore=document.activeElement as HTMLElement
  saved={parent:canvas.parentNode||document.body,next:canvas.nextSibling,style:canvas.getAttribute('style'),size:renderer.getSize(new THREE.Vector2()),pixelRatio:renderer.getPixelRatio(),viewport:renderer.getViewport(new THREE.Vector4()),scissor:renderer.getScissor(new THREE.Vector4()),scissorTest:renderer.getScissorTest(),clear:renderer.getClearColor(new THREE.Color()).clone(),alpha:renderer.getClearAlpha(),autoClear:renderer.autoClear,autoClearColor:renderer.autoClearColor,autoClearDepth:renderer.autoClearDepth,autoClearStencil:renderer.autoClearStencil,target:renderer.getRenderTarget()}
  pauseAr(HOLD);root.hidden=false;heading.querySelector('small')!.textContent=input.title||input.model.label;viewport.insertBefore(canvas,tools);options.onOpen?.();message('Загружаю генплан…');updateButtons();buttons.get('cancel')!.focus()
  try{
   const base=new URL(import.meta.env.BASE_URL,location.href),metadata=input.markerMetadata||(await fetch(new URL('image-targets/'+encodeURIComponent(input.markerName)+'.json',base),{cache:'no-cache'}).then(response=>{if(!response.ok)throw Error('Marker unavailable');return response.json()})) as MarkerTargetMetadata
   const marker=deriveMarkerPlanFrame(metadata),filename=metadata.resources?.originalImage
   if(typeof filename!=='string'||!filename||/[\\/]/.test(filename)||filename==='..')throw Error('Marker image unavailable')
   const loaded=await new THREE.TextureLoader().loadAsync(options.markerImageUrl?options.markerImageUrl(filename):new URL('image-targets/'+filename,base).href)
   if(!active||ticket!==generation){loaded.dispose();return}texture=loaded;texture.colorSpace=THREE.SRGBColorSpace
   const raster=texture.image as HTMLImageElement
   if(raster.width!==marker.originalWidth||raster.height!==marker.originalHeight)throw Error('Marker raster mismatch')
   scene=new THREE.Scene();scene.background=new THREE.Color(0xe9e7e9);scene.environment=options.getEnvironment?.()||null
   plane=new THREE.Mesh(new THREE.PlaneGeometry(marker.width,marker.height),new THREE.MeshBasicMaterial({map:texture,toneMapped:false,transparent:true,depthWrite:false}));plane.position.set(marker.center.x,marker.center.y,-.003);plane.rotation.z=marker.rotationRadians;scene.add(plane)
   preview=input.modelRoot.clone(true);preview.visible=true;scene.add(preview);footprint=readFootprint(preview);if(!footprint.length)throw Error('Model has no footprint');cloneMaterials(preview)
   baseline={scale:input.model.anchor?.scale||input.modelRoot.scale.x,rotationY:input.model.anchor?.rotationY||0,offset:[input.model.anchor?.offset?.[0]||0,input.model.anchor?.offset?.[1]||0]};candidate=copyAnchor(baseline);dirty=true;flush()
   const box=new THREE.Box3().setFromObject(preview);camera=new THREE.OrthographicCamera(-1,1,1,-1,.001,Math.max(100,box.max.z+20));camera.position.set(0,0,Math.max(5,box.max.z+5));camera.up.set(0,1,0);camera.lookAt(0,0,0)
   const light=new THREE.HemisphereLight(0xffffff,0x8c8c95,2.4);light.position.set(0,0,3);scene.add(light);const sun=new THREE.DirectionalLight(0xffffff,2.2);sun.position.set(-.5,.6,3);scene.add(sun)
   ready=true;updateButtons();message(instructions());fitView()
  }catch(error){if(active&&ticket===generation){console.error('[AR] Plan alignment',error);message('Не удалось открыть генплан. Закрой инструмент и попробуй ещё раз.',true);buttons.get('cancel')!.disabled=false}}
 }
 return {open,close,isOpen:()=>active,getAnchor:()=>copyAnchor(candidate),setAnchor,setPending,resize:drawSoon,destroy:()=>{close();resizeObserver.disconnect();window.removeEventListener('resize',onResize);window.removeEventListener('pagehide',flushPersist);root.remove()}}
}
