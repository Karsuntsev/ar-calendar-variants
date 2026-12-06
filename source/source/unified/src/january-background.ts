import * as THREE from 'three'

interface CalendarPaperFrameLike {
    x: number
    y: number
    width: number
    height: number
}

const page = { width: 743, height: 1050 }
const art = { x: 43, y: 249, width: 640, height: 434 }
const period = 9.6
const tau = Math.PI * 2
const scale = 1.16

function grainTexture() {
    const tile = document.createElement('canvas')
    tile.width = tile.height = 96
    const ctx = tile.getContext('2d')!
    const pixels = ctx.createImageData(tile.width, tile.height)
    let seed = 41
    for (let n = 0; n < pixels.data.length; n += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const tone = seed % 2 ? 252 : 125
        pixels.data[n] = tone
        pixels.data[n + 1] = Math.round(tone * .68)
        pixels.data[n + 2] = Math.round(tone * .39)
        pixels.data[n + 3] = 9 + ((seed >>> 16) % 46)
    }
    ctx.putImageData(pixels, 0, 0)
    return tile
}

type Point = readonly [number, number]
type Cubic = readonly [Point, Point, Point, Point]
const upperOrbit: Cubic = [[148, 436], [193, 244], [477, 163], [599, 435]]
const lowerOrbit: Cubic = [[266, 638], [335, 691], [407, 687], [503, 632]]
const leftOrbit: Cubic = [[62, 576], [82, 534], [144, 513], [207, 509]]

function at([a, b, c, d]: Cubic, t: number): Point {
    const p = 1 - t
    const position = (i: 0 | 1) => p ** 3 * a[i] + 3 * p * p * t * b[i] + 3 * p * t * t * c[i] + t ** 3 * d[i]
    return [position(0), position(1)]
}

function orbit(ctx: CanvasRenderingContext2D, points: Cubic, color: string, alpha: number) {
    ctx.save()
    ctx.strokeStyle = color
    ctx.globalAlpha = alpha
    ctx.lineWidth = .75
    ctx.setLineDash([2.4, 4.2])
    ctx.beginPath()
    ctx.moveTo(...points[0])
    ctx.bezierCurveTo(...points[1], ...points[2], ...points[3])
    ctx.stroke()
    ctx.restore()
}

function sweep(ctx: CanvasRenderingContext2D, points: Cubic, phase: number, color: string, opacity: number) {
    const position = (1 - Math.cos(phase)) / 2
    const head = .13 + .75 * position
    const span = .17
    ctx.save()
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineCap = 'round'
    const brightness = opacity * (.64 + .36 * Math.sin(phase / 2) ** 2)
    for (let segment = 0; segment < 10; segment++) {
        const from = Math.max(0, head - span + span * segment / 10)
        const to = Math.max(0, head - span + span * (segment + 1) / 10)
        ctx.globalAlpha = brightness * (.08 + .92 * segment / 9)
        ctx.lineWidth = .68 + .86 * segment / 9
        ctx.beginPath()
        ctx.moveTo(...at(points, from))
        ctx.lineTo(...at(points, to))
        ctx.stroke()
    }
    ctx.globalAlpha = brightness
    ctx.beginPath()
    ctx.arc(...at(points, head), 2.15, 0, tau)
    ctx.fill()
    ctx.restore()
}

function disk(ctx: CanvasRenderingContext2D, phase: number, modelVisible: boolean, texture: CanvasPattern | null) {
    ctx.save()
    const breathing = .5 + .5 * Math.sin(phase - .45)
    const x = 450 + 3.5 * Math.sin(phase)
    const y = 397 + 2.6 * Math.cos(phase)
    const radius = 115 + 3 * breathing
    if (!modelVisible) {
        // Warm the already-printed disk without painting over the facade.
        ctx.beginPath()
        ctx.moveTo(379, 312)
        ctx.bezierCurveTo(450, 242, 556, 291, 571, 386)
        ctx.lineTo(570, 431)
        ctx.lineTo(534, 419)
        ctx.lineTo(532, 370)
        ctx.lineTo(379, 315)
        ctx.closePath()
        ctx.clip()
    }
    const glow = ctx.createRadialGradient(x - 31, y - 53, 9, x, y, radius)
    glow.addColorStop(0, '#fff0bd')
    glow.addColorStop(.43, '#f7ac45')
    glow.addColorStop(.86, '#ef7e27')
    glow.addColorStop(1, '#e97125')
    ctx.globalAlpha = modelVisible ? .79 + breathing * .12 : .12 + breathing * .19
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, tau)
    ctx.fill()
    if (modelVisible && texture) {
        ctx.clip()
        ctx.globalAlpha = .58
        ctx.fillStyle = texture
        ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius)
    }
    ctx.restore()
}

function accents(ctx: CanvasRenderingContext2D, phase: number, modelVisible: boolean) {
    ctx.save()
    const light = .5 + .5 * Math.sin(phase + .6)
    if (modelVisible) {
        const facades = ctx.createLinearGradient(64, 572, 199, 626)
        facades.addColorStop(0, 'rgba(77, 155, 177, .04)')
        facades.addColorStop(1, 'rgba(41, 126, 158, .45)')
        ctx.fillStyle = facades
        ctx.fillRect(61, 574, 112 + light * 18, 30)
        ctx.fillRect(72, 606, 75 + light * 15, 12)
        ctx.fillStyle = 'rgba(79, 156, 177, .2)'
        ctx.fillRect(596, 556, 42, 34 + light * 7)
        ctx.fillStyle = 'rgba(236, 100, 145, .34)'
        ctx.fillRect(120, 378, 85 + light * 10, 4)
        ctx.fillRect(538, 608, 98 + light * 14, 4)
    }
    const x = 67 + 119 * light
    const beam = ctx.createLinearGradient(x - 34, 628, x + 24, 628)
    beam.addColorStop(0, 'rgba(33, 150, 178, 0)')
    beam.addColorStop(.67, 'rgba(60, 162, 181, .95)')
    beam.addColorStop(1, 'rgba(60, 162, 181, 0)')
    ctx.globalAlpha = modelVisible ? .84 : .60
    ctx.fillStyle = beam
    ctx.fillRect(x - 34, 627, 58, 2)
    ctx.restore()
}

export function createJanuaryBackground(frame: CalendarPaperFrameLike, anisotropy: number) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(art.width * scale)
    canvas.height = Math.round(art.height * scale)
    const ctx = canvas.getContext('2d')!
    const paperGrain = ctx.createPattern(grainTexture(), 'repeat')
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = Math.min(anisotropy, 4)
    texture.minFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    const geometry = new THREE.PlaneGeometry(frame.width * art.width / page.width, frame.height * art.height / page.height)
    const material = new THREE.MeshBasicMaterial({
        map: texture, transparent: true, depthWrite: false, toneMapped: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'january-background-loop'
    mesh.position.set(
        frame.x + ((art.x + art.width / 2) / page.width - .5) * frame.width,
        frame.y + (.5 - (art.y + art.height / 2) / page.height) * frame.height,
        .001,
    )
    mesh.renderOrder = -2
    const group = new THREE.Group()
    group.name = 'january-background'
    group.add(mesh)
    let lastFrame = -1
    let lastModelVisible: boolean | undefined

    return {
        group,
        update(elapsed: number, modelVisible = true) {
            const time = Math.max(0, elapsed) % period
            const index = Math.floor(time * 24)
            if (index === lastFrame && lastModelVisible === modelVisible) return
            lastFrame = index
            lastModelVisible = modelVisible
            const phase = index / 24 / period * tau
            ctx.resetTransform()
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            ctx.setTransform(scale, 0, 0, scale, -art.x * scale, -art.y * scale)
            disk(ctx, phase, modelVisible, paperGrain)
            accents(ctx, phase, modelVisible)
            if (modelVisible) {
                orbit(ctx, upperOrbit, '#a27855', .40)
                orbit(ctx, lowerOrbit, '#467982', .38)
                orbit(ctx, leftOrbit, '#548da2', .27)
            }
            sweep(ctx, upperOrbit, phase, '#c66a2f', modelVisible ? .88 : .84)
            sweep(ctx, lowerOrbit, phase + 1.44, '#2b7c8f', modelVisible ? .81 : .66)
            texture.needsUpdate = true
        },
        dispose() {
            group.removeFromParent()
            geometry.dispose()
            material.dispose()
            texture.dispose()
        },
    }
}
