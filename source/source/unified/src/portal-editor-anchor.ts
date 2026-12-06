// Проверка и нормализация привязки в портале: те же правила, что у
// sanitizeAnchor на сервере (scripts/lib/import-shared.mjs), но без округления —
// округление делает сервер, страница лишь отсекает заведомо неверный ввод из
// полей «Точная привязка» (пустое поле = NaN, отрицательный масштаб).
import type {PlanAnchor} from './plan-alignment-math.js'

export const sanitizeAnchorValue=(value:{scale:number;rotationY:number;offset:[number,number]}):PlanAnchor|null=>{
    const scale=Number(value.scale)
    const rotationY=Number(value.rotationY)
    const offset=[Number(value.offset[0]),Number(value.offset[1])]
    if(!Number.isFinite(scale)||scale<=0||scale>=1e6)return null
    if(!Number.isFinite(rotationY))return null
    if(!offset.every(Number.isFinite))return null
    return {scale,offset:[offset[0],offset[1]],rotationY}
}
