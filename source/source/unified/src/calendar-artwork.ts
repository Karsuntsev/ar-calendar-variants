import * as THREE from 'three'
import { CONTOURS_END_SECONDS, createCalendarContours } from './calendar-contours.js'
import { defaultCalendarSettings, type CalendarSettings } from './calendar-settings.js'
import { createJanuaryBackground } from './january-background.js'
import { deriveMarkerCropFrame, type MarkerTargetMetadata } from './marker-plan-frame.js'
import type { MarkerPose } from './types.js'
import { deriveCalendarPaperFrame, drawAuthoredPaper, type PaperLayout } from '../../../shared/calendar-paper-image.js'

export { deriveCalendarPaperFrame }

const TEXTURE_WIDTH = 1400
const JANUARY_LOOP_SECONDS = 9.6

interface PaperModule {
    loadCalendarPaperFont(): Promise<void>
    drawCalendarPaper(canvas: HTMLCanvasElement, options: {
        settings: CalendarSettings
        image: { width: number; height: number }
        rotated: boolean
        ar: boolean
    }): PaperLayout
}

export const createCalendarArtwork = (
    metadata: MarkerTargetMetadata,
    anisotropy: number,
    calendar: CalendarSettings = defaultCalendarSettings,
) => {
    const crop = deriveMarkerCropFrame(metadata)
    const rotated = crop.rotationRadians !== 0
    const markerLocalWidth = rotated ? crop.height : crop.width
    const base = new URL(import.meta.env.BASE_URL, document.baseURI)
    const animate = calendar.animation?.intro !== false
    const januaryPaper = animate && calendar.month === 1 ? calendar.paperArtwork : undefined
    const anchor = new THREE.Group()
    anchor.visible = false
    const januaryBackground = januaryPaper
        ? createJanuaryBackground(deriveCalendarPaperFrame(januaryPaper, markerLocalWidth), anisotropy)
        : undefined
    if (januaryBackground) anchor.add(januaryBackground.group)
    const reducedMotion = januaryBackground ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined
    const canvas = document.createElement('canvas')
    canvas.width = TEXTURE_WIDTH
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = Math.min(anisotropy, 8)
    const material = new THREE.MeshBasicMaterial({ map: texture, depthWrite: false, toneMapped: false })

    let textureReady = false
    let textureFailed = false
    let disposed = false
    let elapsed = 0
    let januaryElapsed = 0
    let januaryPaused = false
    let hasJanuaryPose = false
    let paperMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | undefined
    let contours: ReturnType<typeof createCalendarContours> | undefined
    const moduleUrl = new URL(import.meta.env.VITE_CALENDAR_PAPER_MODULE || 'calendar-paper.js', base).href
    const loadPaper = async () => {
        if (calendar.paperArtwork) return drawAuthoredPaper(canvas, base, calendar.paperArtwork)
        const paperModule = await import(/* @vite-ignore */ moduleUrl) as PaperModule
        await paperModule.loadCalendarPaperFont()
        return paperModule.drawCalendarPaper(canvas, { settings: calendar, image: crop, rotated, ar: true })
    }

    void loadPaper().then(paper => {
        if (disposed) return
        const frame = deriveCalendarPaperFrame(paper, markerLocalWidth)
        paperMesh = new THREE.Mesh(new THREE.PlaneGeometry(frame.width, frame.height), material)
        paperMesh.position.set(frame.x, frame.y, 0.0007)
        paperMesh.renderOrder = -2
        paperMesh.visible = !januaryBackground
        anchor.add(paperMesh)
        if (animate && !januaryBackground) {
            contours = createCalendarContours(paper, frame)
            anchor.add(contours.group)
        }
        texture.needsUpdate = true
        textureReady = true
    }).catch(error => {
        if (disposed) return
        textureFailed = true
        console.warn('[WebAR] Не удалось нарисовать печатную страницу.', error)
    })

    const rewind = () => {
        elapsed = 0
        contours?.update(0)
    }

    return {
        anchor,
        get revealModel() { return textureReady || textureFailed },
        canReplay: animate && !januaryBackground,
        advance(delta: number) {
            if (!januaryBackground || januaryPaused || reducedMotion?.matches) return
            januaryElapsed = (januaryElapsed + Math.min(delta, .1)) % JANUARY_LOOP_SECONDS
        },
        update(pose: MarkerPose, delta: number, modelVisible: boolean, modelDrawn: boolean) {
            anchor.position.copy(pose.position)
            anchor.quaternion.copy(pose.quaternion)
            anchor.scale.copy(pose.scale)
            if (januaryBackground) {
                hasJanuaryPose = true
                januaryPaused = false
                anchor.visible = true
                if (paperMesh) paperMesh.visible = modelDrawn
                januaryBackground.update(reducedMotion?.matches ? 0 : januaryElapsed, modelDrawn)
                return
            }
            anchor.visible = textureReady
            if (!contours) return
            contours.group.visible = modelVisible
            // A recognised image can precede the actual GLB by seconds.
            // Run the effect only while a visibly scaled model is on paper.
            if (modelVisible && elapsed < CONTOURS_END_SECONDS) {
                elapsed = Math.min(elapsed + Math.min(delta, .05), CONTOURS_END_SECONDS)
                contours.update(elapsed)
            }
        },
        replay: rewind,
        reset() {
            anchor.visible = false
            januaryElapsed = 0
            januaryPaused = true
            rewind()
        },
        pause() {
            anchor.visible = false
            if (hasJanuaryPose) januaryPaused = true
        },
        dispose() {
            disposed = true
            anchor.removeFromParent()
            januaryBackground?.dispose()
            contours?.dispose()
            paperMesh?.geometry.dispose()
            material.dispose()
            texture.dispose()
        },
    }
}
