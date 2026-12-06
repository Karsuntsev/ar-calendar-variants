import * as THREE from 'three'
import {applyAnchorTransform} from './model-assets.js'
import {copyValidatedAnchor} from './app-preferences.js'
import type {MarkerHandler,ModelAnchor,ModelBbox} from './types.js'

// Measure the model bounds in the handler's anchor-local axes (Z-up: XY is the
// footprint). The root is detached from its parents for the measurement so the
// marker/placement transform and the appear animation never leak into Box3.
const measureBbox=(root:THREE.Object3D):ModelBbox=>{
    const parent=root.parent
    parent?.remove(root)
    try{
        root.updateMatrixWorld(true)
        const box=new THREE.Box3().setFromObject(root)
        return {
            centerX:(box.min.x+box.max.x)/2,
            centerY:(box.min.y+box.max.y)/2,
            width:box.max.x-box.min.x,
            depth:box.max.y-box.min.y,
            height:box.max.z-box.min.z,
        }
    }finally{
        parent?.add(root)
        root.updateMatrixWorld(true)
    }
}

const commitBbox=(handler:MarkerHandler,bbox:ModelBbox)=>{
    handler.currentBbox=bbox
    handler.groundShadow.fit(bbox)
}

// Apply only the authored model transform. Tracker/inspection transforms live
// on anchorGroup and are deliberately excluded from both anchor and bounds.
// save:false — не записывать привязку в модель и кэш: режим «Примерка» ставит
// модель «сырой» (1 единица модели = 1 м) и не должен портить опубликованный
// anchor, пока пользователь только смотрит здание на площадке.
export const updateModelAnchor=(handler:MarkerHandler,anchor:ModelAnchor,{save=true}:{save?:boolean}={}):ModelBbox|null=>{
    const value=copyValidatedAnchor(anchor),root=handler.currentModelRoot,model=handler.currentModel
    if(!value||!root||!model||handler.currentModelId!==model.id)return null
    applyAnchorTransform(root,value,model.assembly?.pivot)
    const bbox=measureBbox(root)
    if(save){
        model.anchor=value
        const entry=handler.modelsCache.get(model.id)
        if(entry){entry.option.anchor=value;entry.bbox=bbox}
    }
    commitBbox(handler,bbox)
    return bbox
}

// Режим «Примерка»: модель переводится в «сырой» масштаб — 1 единица GLB
// (метр у моделей из inbox/) = 1 единица anchorGroup, подошва центрирована в
// начале координат (offset не применяется: он часть привязки к чертежу).
// Опубликованный anchor модели не трогается — его вернёт restoreModelAnchor.
export const applyRawModelTransform=(handler:MarkerHandler,rotationY:number):ModelBbox|null=>{
    const root=handler.currentModelRoot
    if(!root||!handler.currentModel)return null
    applyAnchorTransform(root,{scale:1,offset:[0,0],rotationY},handler.currentModel.assembly?.pivot)
    const bbox=measureBbox(root)
    commitBbox(handler,bbox)
    return bbox
}

// Возврат к опубликованной привязке после выхода из режима «Примерка»
// (или к авто-вписыванию, если anchor у модели не задан).
export const restoreModelAnchor=(handler:MarkerHandler):ModelBbox|null=>{
    const root=handler.currentModelRoot
    if(!root||!handler.currentModel)return null
    applyAnchorTransform(root,handler.currentModel.anchor||{},handler.currentModel.assembly?.pivot)
    const bbox=measureBbox(root)
    commitBbox(handler,bbox)
    return bbox
}
