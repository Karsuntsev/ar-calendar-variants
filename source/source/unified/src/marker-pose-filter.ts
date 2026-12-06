// Reject isolated tracking errors before they reach the model. All distances
// are relative to marker scale; timers use milliseconds, smoothing uses seconds.
import * as THREE from 'three'
import type { MarkerPose, MarkerPosePayload } from './types.js'

// A short coherent cluster rejects a false first detection without delaying scanning.
export const ACQUIRE_MS = 100
// Recovery needs a longer cluster because SLAM may have corrected its world pose.
export const REACQUIRE_MS = 240
// Gaps longer than this are separate observations, not continuous tracking.
export const MAX_SAMPLE_GAP_MS = 300
// Stop chasing an old measurement when image updates have gone quiet.
export const STALE_MS = 500
// Briefly bridge loss before the marker has earned a reliable world anchor.
export const MARKER_HOLD_MS = 750
// Eight accepted measurements prevent a short detection burst from locking.
export const LOCK_MIN_SAMPLES = 8
// Require sustained tracking as well as a sufficient sample count.
export const LOCK_MIN_MS = 600
// Короткий «мост» через руку над листом или отвод камеры. Дольше нельзя: в режиме
// масштаба responsive глубина метки оценивается неточно, и при перемещении зрителя
// удержанная модель заметно уезжает от листа (проверено в переговорной 13.10).
export const WORLD_HOLD_MS = 4000
// Tolerate brief SLAM interruptions without flickering the model.
export const LIMITED_GRACE_MS = 1500
// A prolonged interruption invalidates the anchor until the sheet is seen again.
export const LIMITED_RESET_MS = 5000
// Limit corrections to two marker widths per second to avoid visible jumps.
export const MAX_POSITION_SPEED = 2
const DEG = Math.PI / 180

const createPose = (): MarkerPose => ({
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1),
})
const copyPose = (to: MarkerPose, from: MarkerPose) => {
    to.position.copy(from.position)
    to.quaternion.copy(from.quaternion)
    to.scale.copy(from.scale)
}

export const createMarkerPoseFilter = () => {
    const sample = createPose()
    const target = createPose()
    const displayed = createPose()
    const candidate = createPose()
    let initialized = false
    let confirmed = false
    let acceptedAt = -Infinity
    let candidateAt = -Infinity
    let candidateSince = 0
    let candidateCount = 0
    let locked = false
    let seriesSince = 0
    let seriesCount = 0
    let limitedSince: number | null = null
    let limitedReset = false

    const expireLimited = (now: number) => {
        if (limitedSince === null || limitedReset || now - limitedSince <= LIMITED_RESET_MS) return
        locked = false
        confirmed = false
        acceptedAt = -Infinity
        seriesCount = 0
        candidateCount = 0
        limitedReset = true
    }
    const visible = (now: number) => {
        expireLimited(now)
        return initialized && Number.isFinite(now) && now >= acceptedAt &&
            now - acceptedAt <= (locked ? WORLD_HOLD_MS : MARKER_HOLD_MS) &&
            (limitedSince === null || now - limitedSince < LIMITED_GRACE_MS)
    }

    const readSample = (payload: MarkerPosePayload): boolean => {
        const { position, rotation, scale } = payload
        if (!position || !rotation || !Number.isFinite(scale) || scale < 1e-6 || scale > 1e6) return false
        if (![position.x, position.y, position.z, rotation.x, rotation.y,
            rotation.z, rotation.w].every(Number.isFinite)) return false
        if (Math.max(Math.abs(position.x), Math.abs(position.y), Math.abs(position.z)) > 1e6) return false
        const normSq = rotation.x ** 2 + rotation.y ** 2 + rotation.z ** 2 + rotation.w ** 2
        if (normSq < 0.25 || normSq > 4) return false
        sample.position.copy(position)
        sample.quaternion.copy(rotation).normalize()
        sample.scale.setScalar(scale)
        return true
    }
    const nearby = (a: MarkerPose, b: MarkerPose, distance: number, angle: number, scaleRatio: number) =>
        a.position.distanceTo(b.position) / Math.min(a.scale.x, b.scale.x) <= distance &&
        a.quaternion.angleTo(b.quaternion) <= angle &&
        Math.abs(Math.log(a.scale.x / b.scale.x)) <= Math.log(scaleRatio)

    const accept = (now: number) => {
        if (seriesCount === 0 || now < acceptedAt || now - acceptedAt > MAX_SAMPLE_GAP_MS) {
            seriesSince = now
            seriesCount = 0
        }
        seriesCount += 1
        if (seriesCount >= LOCK_MIN_SAMPLES && now - seriesSince >= LOCK_MIN_MS) locked = true
        copyPose(target, sample)
        if (!initialized) copyPose(displayed, target)
        initialized = true
        confirmed = true
        acceptedAt = now
        candidateCount = 0
        return true
    }
    return {
        push(payload: MarkerPosePayload, now: number): boolean {
            if (!Number.isFinite(now)) return false
            expireLimited(now)
            // Do not build a new world anchor while SLAM remains unreliable.
            if (limitedReset) return false
            if (!readSample(payload)) {
                candidateCount = 0
                return false
            }
            const age = now - acceptedAt
            if (confirmed && age >= 0 && age <= STALE_MS) {
                const dt = Math.min(age / 1000, 0.15)
                // Compare to the last accepted measurement, not the displayed
                // model: smoothing lag must not turn movement into errors.
                if (nearby(sample, target, 0.18 + dt * 1.5,
                    (18 + dt * 120) * DEG, 1.18 + dt * 0.5)) return accept(now)
            }
            // First acquisition, recovery and large corrections need a coherent
            // cluster. Compare to its first sample so gradual runaway cannot pass.
            if (candidateCount === 0 || now < candidateAt || now - candidateAt > MAX_SAMPLE_GAP_MS ||
                !nearby(sample, candidate, 0.15, 15 * DEG, 1.12)) {
                copyPose(candidate, sample)
                candidateSince = now
                candidateCount = 1
            } else {
                candidateCount += 1
            }
            candidateAt = now
            const requiredMs = initialized ? REACQUIRE_MS : ACQUIRE_MS
            const requiredCount = initialized ? 4 : 3
            if (candidateCount >= requiredCount && now - candidateSince >= requiredMs) return accept(now)
            return false
        },
        lost() {
            confirmed = false
            seriesCount = 0
            candidateCount = 0
        },
        visible,
        holding(now: number) {
            return visible(now) && (!confirmed || now - acceptedAt > STALE_MS)
        },
        trackingLimited(limited: boolean, now: number) {
            if (!Number.isFinite(now)) return
            expireLimited(now)
            if (limited) {
                if (limitedSince === null) limitedSince = now
            } else {
                limitedSince = null
                limitedReset = false
            }
        },
        pose(): MarkerPose | null {
            return initialized ? displayed : null
        },
        update(delta: number, now: number): MarkerPose | null {
            expireLimited(now)
            if (!initialized) return null
            // On loss hold the displayed pose, including an unfinished correction.
            if (!confirmed || now - acceptedAt > STALE_MS || !Number.isFinite(delta)) return displayed
            const dt = THREE.MathUtils.clamp(delta, 0, 0.1)
            const alpha = 1 - Math.exp(-dt / 0.08)
            const distance = displayed.position.distanceTo(target.position)
            const maxStep = Math.min(displayed.scale.x, target.scale.x) * MAX_POSITION_SPEED * dt
            displayed.position.lerp(target.position, distance > 0 ? Math.min(alpha, maxStep / distance) : alpha)
            const angle = displayed.quaternion.angleTo(target.quaternion)
            displayed.quaternion.slerp(target.quaternion, angle > 0 ? Math.min(alpha, 180 * DEG * dt / angle) : alpha)
            const scaleError = Math.log(target.scale.x / displayed.scale.x)
            displayed.scale.setScalar(displayed.scale.x * Math.exp(
                THREE.MathUtils.clamp(scaleError * alpha, -dt, dt)))
            return displayed
        },
    }
}