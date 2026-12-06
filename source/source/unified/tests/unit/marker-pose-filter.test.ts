import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
    createMarkerPoseFilter, LIMITED_GRACE_MS, LIMITED_RESET_MS,
    LOCK_MIN_MS, LOCK_MIN_SAMPLES, MARKER_HOLD_MS, MAX_POSITION_SPEED,
    MAX_SAMPLE_GAP_MS, WORLD_HOLD_MS,
} from '../../src/marker-pose-filter.js'

const payload = (x = 0) => ({
    position: new THREE.Vector3(x, 0, 0),
    rotation: new THREE.Quaternion(),
    scale: 1,
})
const acquire = (filter: ReturnType<typeof createMarkerPoseFilter>) => {
    filter.push(payload(), 0)
    filter.push(payload(), 50)
    expect(filter.push(payload(), 100)).toBe(true)
}
const lock = (filter: ReturnType<typeof createMarkerPoseFilter>) => {
    acquire(filter)
    for (let index = 1; index < LOCK_MIN_SAMPLES; index += 1) {
        expect(filter.push(payload(), 100 + index * 100)).toBe(true)
    }
    return 100 + (LOCK_MIN_SAMPLES - 1) * 100
}

describe('marker pose world hold', () => {
    it('uses only the short hold without a reliable lock', () => {
        const filter = createMarkerPoseFilter()
        acquire(filter)
        filter.lost()
        expect(filter.holding(101)).toBe(true)
        expect(filter.visible(100 + MARKER_HOLD_MS)).toBe(true)
        expect(filter.visible(100 + MARKER_HOLD_MS + 1)).toBe(false)
    })

    it('holds a locked pose for WORLD_HOLD_MS from the last accepted sample', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.lost()
        expect(filter.visible(last + MARKER_HOLD_MS + 1)).toBe(true)
        expect(filter.holding(last + WORLD_HOLD_MS - 1)).toBe(true)
        expect(filter.visible(last + WORLD_HOLD_MS)).toBe(true)
        expect(filter.visible(last + WORLD_HOLD_MS + 1)).toBe(false)
        expect(filter.holding(last + WORLD_HOLD_MS + 1)).toBe(false)
    })

    it('requires elapsed time, not just a burst of eight measurements', () => {
        const filter = createMarkerPoseFilter()
        acquire(filter)
        for (let index = 1; index < LOCK_MIN_SAMPLES; index += 1) filter.push(payload(), 100 + index)
        filter.lost()
        expect(filter.visible(10000)).toBe(false)
    })

    it('requires enough accepted samples, not just elapsed time', () => {
        const filter = createMarkerPoseFilter()
        acquire(filter)
        filter.push(payload(), 300)
        filter.push(payload(), 500)
        filter.push(payload(), 100 + LOCK_MIN_MS)
        filter.lost()
        expect(filter.visible(10000)).toBe(false)
    })

    it('restarts the lock series after a long sample gap', () => {
        const filter = createMarkerPoseFilter()
        acquire(filter)
        for (let time = 200; time <= 700; time += 100) filter.push(payload(), time)
        const last = 700 + MAX_SAMPLE_GAP_MS + 1
        expect(filter.push(payload(), last)).toBe(true)
        filter.lost()
        expect(filter.visible(last + 10000)).toBe(false)
    })

    it('does not join separate found/lost series into a reliable lock', () => {
        const filter = createMarkerPoseFilter()
        acquire(filter)
        for (let time = 200; time <= 700; time += 100) filter.push(payload(), time)
        filter.lost()
        for (let time = 750; time <= 1050; time += 100) filter.push(payload(), time)
        filter.lost()
        expect(filter.visible(10000)).toBe(false)
    })

    it('hides after continuous LIMITED grace, then recovers on NORMAL', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.lost()
        filter.trackingLimited(true, last)
        expect(filter.visible(last + LIMITED_GRACE_MS - 1)).toBe(true)
        filter.trackingLimited(true, last + 1000)
        expect(filter.visible(last + LIMITED_GRACE_MS)).toBe(false)
        filter.trackingLimited(false, last + 3000)
        expect(filter.visible(last + 3000)).toBe(true)
        expect(filter.holding(last + 3000)).toBe(true)
        expect(filter.visible(last + WORLD_HOLD_MS + 1)).toBe(false)
    })

    it('restarts the LIMITED grace only after NORMAL interrupts it', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.lost()
        filter.trackingLimited(true, last)
        filter.trackingLimited(false, last + 1400)
        filter.trackingLimited(true, last + 2000)
        expect(filter.visible(last + 3400)).toBe(true)
        expect(filter.visible(last + 3500)).toBe(false)
        filter.trackingLimited(false, last + 4000)
        expect(filter.visible(last + 4000)).toBe(true)
    })

    it('resets the lock after prolonged LIMITED, even without intervening frames', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.lost()
        filter.trackingLimited(true, last)
        filter.trackingLimited(false, last + LIMITED_RESET_MS + 1)
        expect(filter.visible(last + LIMITED_RESET_MS + 1)).toBe(false)
        expect(filter.holding(last + 10000)).toBe(false)
        for (const offset of [0, 80, 160, 240]) filter.push(payload(1), last + 10000 + offset)
        expect(filter.visible(last + 10240)).toBe(true)
        filter.lost()
        expect(filter.visible(last + 20000)).toBe(false)
    })

    it('does not rebuild a lock while prolonged LIMITED continues', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.trackingLimited(true, last)
        filter.update(1 / 60, last + LIMITED_RESET_MS + 1)
        for (let offset = 6000; offset <= 8000; offset += 100) {
            expect(filter.push(payload(), last + offset)).toBe(false)
        }
        filter.trackingLimited(false, last + 9000)
        expect(filter.visible(last + 9000)).toBe(false)
    })

    it('smoothly corrects a shifted reacquired marker without teleporting', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        filter.lost()
        const start = last + 10000
        for (const offset of [0, 80, 160]) expect(filter.push(payload(2), start + offset)).toBe(false)
        expect(filter.push(payload(2), start + 240)).toBe(true)
        expect(filter.pose()!.position.x).toBe(0)
        expect(filter.holding(start + 240)).toBe(false)
        let previous = 0
        for (let frame = 0; frame < 20; frame += 1) {
            const pose = filter.update(1 / 60, start + 240 + frame * 1000 / 60)!
            expect(pose.position.x).toBeGreaterThan(previous)
            expect(pose.position.x - previous).toBeLessThanOrEqual(MAX_POSITION_SPEED / 60 + 1e-10)
            previous = pose.position.x
        }
        expect(previous).toBeLessThan(2)
    })

    it('rejects an isolated outlier without moving the displayed pose', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        expect(filter.push(payload(100), last + 50)).toBe(false)
        expect(filter.update(1 / 60, last + 50)!.position.x).toBe(0)
        expect(filter.push(payload(), last + 100)).toBe(true)
        expect(filter.update(1 / 60, last + 100)!.position.x).toBe(0)
    })

    it('treats stale updates as holding even if imagelost is missing', () => {
        const filter = createMarkerPoseFilter()
        const last = lock(filter)
        expect(filter.holding(last)).toBe(false)
        expect(filter.holding(last + 2000)).toBe(true)
    })
})
