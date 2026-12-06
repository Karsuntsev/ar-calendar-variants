// Редактор всегда грузит default-варианты, без сохранённого выбора AR-пользователя.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { applyAnchorTransform } from './model-assets.js'
import type { ModelEntry, ModelOption } from './types.js'

export async function loadEditorAssembly(option: ModelOption): Promise<ModelEntry> {
    const assembly = option.assembly!
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    const root = new THREE.Group()
    for (const layer of assembly.layers) for (const part of layer.parts) {
        const variant = part.variants.find(item => item.id === part.default)
        if (!variant) throw Error(`Нет варианта по умолчанию: ${part.label}`)
        const gltf = await loader.loadAsync(variant.url)
        root.add(gltf.scene)
    }
    applyAnchorTransform(root, option.anchor, assembly.pivot)
    const box = new THREE.Box3().setFromObject(root)
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3())
    return { option, modelRoot: root, mixer: null, animations: [], lights: [], bbox: {
        centerX: center.x, centerY: center.y, width: size.x, depth: size.y, height: size.z,
    } }
}
