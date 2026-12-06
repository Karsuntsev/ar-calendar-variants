import * as THREE from 'three'

interface Point { x: number; y: number }
interface Sheet extends Point { width: number; height: number }
interface Paper {
    width: number
    height: number
    marker: Sheet
}

export const CONTOURS_END_SECONDS = 4.7

// Draw a measured part of the path, like a moving SVG stroke dash. The
// geometry and its per-vertex distance are built only once for the paper.
function makeStroke(points: THREE.Vector2[], width: number, color: string, leadingColor: string) {
    const positions: number[] = []
    const distances: number[] = []
    const sides: number[] = []
    const indices: number[] = []
    const tangent = new THREE.Vector2()
    const totalLength = points.slice(1).reduce((length, point, index) => length + point.distanceTo(points[index]), 0)
    let length = 0
    for (let index = 0; index < points.length; index++) {
        const point = points[index]
        if (index > 0) length += point.distanceTo(points[index - 1])
        tangent.subVectors(points[Math.min(index + 1, points.length - 1)], points[Math.max(index - 1, 0)]).normalize()
        const normalX = -tangent.y * width / 2
        const normalY = tangent.x * width / 2
        positions.push(point.x + normalX, point.y + normalY, 0, point.x - normalX, point.y - normalY, 0)
        const distance = length / totalLength
        distances.push(distance, distance)
        sides.push(1, -1)
        if (index > 0) {
            const first = 2 * (index - 1)
            indices.push(first, first + 1, first + 2, first + 1, first + 3, first + 2)
        }
    }

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('distanceOnLine', new THREE.Float32BufferAttribute(distances, 1))
    geometry.setAttribute('sideOnLine', new THREE.Float32BufferAttribute(sides, 1))
    geometry.setIndex(indices)
    const progress = { value: 0 }
    const opacity = { value: 0 }
    const material = new THREE.ShaderMaterial({
        depthWrite: false,
        toneMapped: false,
        uniforms: { progress, opacity, inkColor: { value: new THREE.Color(color) },
            leadingColor: { value: new THREE.Color(leadingColor) } },
        vertexShader: `
            attribute float distanceOnLine;
            attribute float sideOnLine;
            varying float lineDistance;
            varying float lineSide;
            void main() {
                lineDistance = distanceOnLine;
                lineSide = sideOnLine;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            uniform vec3 inkColor;
            uniform float progress;
            uniform float opacity;
            uniform vec3 leadingColor;
            varying float lineDistance;
            varying float lineSide;
            void main() {
                float edge = 1.0 - smoothstep(0.48, 1.0, abs(lineSide));
                float head = 1.0 - smoothstep(progress - 0.018, progress, lineDistance);
                float leading = 1.0 - smoothstep(0.025, 0.095, progress - lineDistance);
                vec3 paint = mix(inkColor, leadingColor, leading);
                gl_FragColor = vec4(mix(vec3(1.0), paint, edge * head * opacity), 1.0);
                #include <colorspace_fragment>
            }
        `,
    })
    const mesh = new THREE.Mesh(geometry, material)
    // Both strokes are opaque paper ink, drawn after the paper and before
    // the model. The curves cannot paint over any part of the GLB.
    mesh.renderOrder = -1
    mesh.position.z = 0.0007
    mesh.visible = false
    return {
        mesh,
        show(amount: number, strength: number) {
            progress.value = amount
            opacity.value = strength
            mesh.visible = amount > 0 && strength > 0
        },
        dispose() {
            geometry.dispose()
            material.dispose()
        },
    }
}

export function createCalendarContours(paper: Paper, sheet: Sheet) {
    const { marker } = paper
    const scale = sheet.width / paper.width
    const toSheet = (x: number, y: number) => new THREE.Vector2(
        sheet.x + (x - paper.width / 2) * scale,
        sheet.y + (paper.height / 2 - y) * scale,
    )
    const referenceScale = paper.width / 1000
    const left = 26 * referenceScale
    const right = paper.width - left
    const top = 27 * referenceScale
    const radius = 20 * referenceScale
    const end = marker.y + marker.height * 0.94
    const edge = new THREE.CurvePath<THREE.Vector2>()
    edge.add(new THREE.LineCurve(toSheet(left, end), toSheet(left, top + radius)))
    edge.add(new THREE.QuadraticBezierCurve(toSheet(left, top + radius), toSheet(left, top), toSheet(left + radius, top)))
    edge.add(new THREE.LineCurve(toSheet(left + radius, top), toSheet(right - radius, top)))
    edge.add(new THREE.QuadraticBezierCurve(toSheet(right - radius, top), toSheet(right, top), toSheet(right, top + radius)))
    edge.add(new THREE.LineCurve(toSheet(right, top + radius), toSheet(right, end)))

    // Only the quiet lower part of the model's image area hosts the arc.
    // The title, caption, and weekdays are outside both stroke geometries.
    const lowerArc = new THREE.QuadraticBezierCurve(
        toSheet(marker.x + marker.width * .045, marker.y + marker.height * .73),
        toSheet(marker.x + marker.width * .52, marker.y + marker.height * 1.21),
        toSheet(marker.x + marker.width * .965, marker.y + marker.height * .73),
    )
    const frameStroke = makeStroke(edge.getSpacedPoints(128), 10.4 * referenceScale * scale, '#b57445', '#965027')
    const modelArc = makeStroke(lowerArc.getSpacedPoints(64), 12 * referenceScale * scale, '#4d8c7c', '#205f52')
    const group = new THREE.Group()
    group.add(frameStroke.mesh, modelArc.mesh)

    return {
        group,
        update(elapsed: number) {
            frameStroke.show(
                1.10 * THREE.MathUtils.smoothstep(elapsed, .02, 2.0),
                .94 * THREE.MathUtils.smoothstep(elapsed, .02, .24) *
                    (1 - THREE.MathUtils.smoothstep(elapsed, 3.42, 4.48)),
            )
            modelArc.show(
                1.10 * THREE.MathUtils.smoothstep(elapsed, .70, 2.70),
                .97 * THREE.MathUtils.smoothstep(elapsed, .70, .92) *
                    (1 - THREE.MathUtils.smoothstep(elapsed, 3.68, CONTOURS_END_SECONDS)),
            )
        },
        dispose() {
            frameStroke.dispose()
            modelArc.dispose()
        },
    }
}
