import * as THREE from 'three'
import type { ModelAnchor } from './types.js'

// Применяет к модели привязку к чертежу-маркеру: измеряет габариты, задаёт
// масштаб, наклон Y-up -> Z-up маркера и положение (центр подошвы + offset).
//
// Оси и единицы настройки модели относительно маркера:
//   scale     — 1 единица модели = scale локальных единиц маркера;
//   offset    — сдвиг центра подошвы в плоскости маркера (лок. единицы);
//   rotationY — доворот вокруг вертикали модели, градусы;
//   tiltX, rollZ — наклон и поворот в осях маркера, градусы;
//   lift — сдвиг по нормали маркера, scaleFactor — множитель масштаба.
// Без scale — длинная сторона подошвы занимает 0.6 высоты кропа маркера.
//
// Модель может быть уже вложена в anchorGroup/appearGroup, поэтому габариты
// меряются в локальных координатах: на время измерения отцепляем от родителя,
// иначе в Box3 попали бы transform маркера и анимации появления.
export const applyAnchorTransform = (modelRoot: THREE.Object3D, anchor: ModelAnchor = {}, pivot?: [number, number, number]) => {
    const parent = modelRoot.parent
    if (parent) parent.remove(modelRoot)

    const yawRad = THREE.MathUtils.degToRad(typeof anchor.rotationY === 'number' && Number.isFinite(anchor.rotationY) ? anchor.rotationY : 0)
    const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad)

    // Назад к «сырой» модели (без прежнего масштаба/сдвига), но с доворотом.
    modelRoot.scale.setScalar(1)
    modelRoot.position.set(0, 0, 0)
    modelRoot.quaternion.copy(qYaw)
    modelRoot.updateMatrixWorld(true)

    const box = new THREE.Box3().setFromObject(modelRoot)
    const size = box.getSize(new THREE.Vector3())
    const center = pivot ? new THREE.Vector3(...pivot).applyQuaternion(qYaw) : box.getCenter(new THREE.Vector3())

    // Масштаб: явный anchor.scale либо авто-вписывание в долю высоты кропа
    // стороне подошвы (чертёж-маркер кадрирует подошву, а не высоту).
    const scale = anchor.scale
    const baseScale = scale && Number.isFinite(scale) && scale > 0 ? scale : 0.6 / (Math.max(size.x, size.z) || 1)
    const factor = anchor.scaleFactor
    const k = baseScale * (typeof factor === 'number' && Number.isFinite(factor) && factor > 0 ? factor : 1)
    modelRoot.scale.setScalar(k)

    // Локальная система маркера — Z-up (плоскость чертежа XY, нормаль Z), а
    // GLB-модель — Y-up. Наклон Rx(+90°) переводит вертикаль модели +Y в
    // нормаль маркера +Z; сначала применяем доворот: R = Rx(90°) · Ry(yaw).
    // (x, y, z) -> (x, -z, y): anchor X = model x, anchor Y = -model z,
    // anchor Z = model y.
    const tilt = THREE.MathUtils.degToRad(typeof anchor.tiltX === 'number' && Number.isFinite(anchor.tiltX) ? anchor.tiltX : 90)
    const roll = THREE.MathUtils.degToRad(typeof anchor.rollZ === 'number' && Number.isFinite(anchor.rollZ) ? anchor.rollZ : 0)
    const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt)
    const qFacing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll).multiply(qTilt)
    modelRoot.quaternion.copy(qFacing).multiply(qYaw)

    // Центрируем подошву и ставим её на плоскость маркера, затем добавляем
    // anchor.offset (в осях маркера).
    const offset = anchor.offset
    const offX = offset && Number.isFinite(offset[0]) ? offset[0] : 0
    const offY = offset && Number.isFinite(offset[1]) ? offset[1] : 0
    const lift = typeof anchor.lift === 'number' && Number.isFinite(anchor.lift) ? anchor.lift : 0
    if (!pivot) center.y -= size.y / 2
    modelRoot.position.copy(center.applyQuaternion(qFacing).multiplyScalar(-k))
        .add(new THREE.Vector3(offX, offY, lift))

    if (parent) parent.add(modelRoot)
}
