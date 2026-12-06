// Светло-серый фон в режиме осмотра модели (см. pin-mode.ts).
//
// Кадр камеры 8th Wall рисует GlTextureRenderer отдельным проходом до сцены,
// а модель — three.js поверх него, в одном канвасе. Поэтому затемнить только
// фон DOM-подложкой нельзя: она гасила бы и модель. Вместо этого в сцену
// кладётся полноэкранный квад: он идёт в непрозрачном проходе первым
// (renderOrder) и при полном проявлении обнуляет цвет кадра камеры
// (Multiply-блендинг, dst·0). Модель рисуется после и перекрывает его
// своими пикселями. Фон становится чёрным, а модель остаётся видимой.
//
// На входе и выходе фон плавно проявляется и растворяется вместе
// с переходом режима; в осмотре изображение камеры полностью скрыто.
//
// DOM здесь нет — только three.js; scene передаёт scene-setup.ts.

import * as THREE from 'three'

// Длительность проявления/растворения, с
const FADE_TIME = 0.4

// Цвет фона осмотра — светло-серый, как вьюпорт Blender (sRGB 0..1).
// Тот же цвет у общего экрана (cast-screen.ts).
export const VEIL_COLOR = 0xbdbdbd

// Кадр камеры плавно закрывается сплошным цветом: альфа — степень проявления.
const FRAGMENT = `
    uniform float uOpacity;
    uniform vec3 uColor;
    void main() {
        gl_FragColor = vec4(uColor, uOpacity);
    }
`

const VERTEX = `
    void main() {
        gl_Position = vec4(position.xy, 1.0, 1.0);
    }
`

// Фон из HDRI: после затемнения (квад полностью чёрный) в scene.background
// ставится текущая карта окружения объекта и проявляется яркостью фона.
// Фон three.js рисуется до сцены и закрывает кадр камеры целиком, поэтому
// квад на это время прячется (иначе он обнулил бы и HDRI). На выходе —
// обратный порядок: фон гаснет в чёрный, затем растворяется квад.
export const createPinVeil = ({
    scene,
    getBackground,
}: {
    scene: THREE.Scene
    getBackground?: () => THREE.Texture | null
}) => {
    const geometry = new THREE.PlaneGeometry(2, 2)
    const material = new THREE.ShaderMaterial({
        uniforms: {
            uOpacity: { value: 0 },
            uColor: { value: new THREE.Color(VEIL_COLOR) },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        // Смешение с кадром камеры по альфе: 0 — камера, 1 — сплошной фон.
        // Альфа канваса не трогаем (dstAlpha остаётся прежней).
        blending: THREE.CustomBlending,
        blendSrc: THREE.SrcAlphaFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        depthTest: false,
        depthWrite: false,
    })

    const mesh = new THREE.Mesh(geometry, material)
    // Квад в clip-space: ни камера, ни матрицы ему не нужны
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    // Первым в непрозрачном проходе — под моделью
    mesh.renderOrder = -1000
    mesh.visible = false
    scene.add(mesh)

    let opacity = 0
    let target = 0
    // HDRI-фон: показанная текстура, её яркость (0..1) и прежний фон сцены
    let backdrop: THREE.Texture | null = null
    let backdropLevel = 0
    let previousBackground: THREE.Scene['background'] = null

    // prefers-reduced-motion: без проявления, сразу
    const instant = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches

    const showBackdrop = (texture: THREE.Texture) => {
        backdrop = texture
        backdropLevel = 0
        previousBackground = scene.background
        scene.background = texture
        scene.backgroundBlurriness = 0
        scene.backgroundIntensity = 0
        mesh.visible = false
    }

    const removeBackdrop = () => {
        if (!backdrop) return
        scene.background = previousBackground
        scene.backgroundIntensity = 1
        backdrop = null
        backdropLevel = 0
    }

    return {
        object3D: mesh,

        // Показать (true) или убрать (false) чёрный фон
        setVisible(visible: boolean) {
            target = visible ? 1 : 0
            if (visible) {
                mesh.visible = true
                if (instant) {
                    opacity = 1
                    material.uniforms.uOpacity.value = 1
                }
            }
        },

        // Мгновенно убрать (страховка на конец режима: вызывающий прекращает
        // звать update, и незавершённое затухание осталось бы на экране)
        finish() {
            removeBackdrop()
            target = 0
            opacity = 0
            material.uniforms.uOpacity.value = 0
            mesh.visible = false
        },

        // Вызывается каждый кадр из pin-mode.ts, пока режим включён
        update(delta: number) {
            const step = (instant ? 1 : Math.max(0, Number(delta) || 0) / FADE_TIME)
            if (backdrop) {
                // Карта сменилась (догрузилась HDRI вместо процедурного неба)
                const latest = target === 1 ? getBackground?.() : null
                if (latest && latest !== backdrop) {
                    backdrop = latest
                    scene.background = latest
                }
                // Фон из HDRI: проявление при входе, угасание в чёрный при выходе
                backdropLevel = target === 1
                    ? Math.min(1, backdropLevel + step)
                    : Math.max(0, backdropLevel - step)
                scene.backgroundIntensity = backdropLevel
                if (target === 0 && backdropLevel === 0) {
                    removeBackdrop()
                    mesh.visible = true
                }
                return
            }
            if (target === 1 && opacity === 1) {
                // Затемнение завершено — HDRI может появиться и позже (догрузилась)
                const texture = getBackground?.()
                if (texture) showBackdrop(texture)
                return
            }
            if (!mesh.visible) return
            if (opacity === target) {
                if (target === 0) mesh.visible = false
                return
            }
            opacity = target > opacity
                ? Math.min(target, opacity + step)
                : Math.max(target, opacity - step)
            material.uniforms.uOpacity.value = opacity
            if (opacity === target && target === 0) mesh.visible = false
        },

        destroy() {
            removeBackdrop()
            scene.remove(mesh)
            geometry.dispose()
            material.dispose()
        },
    }
}
