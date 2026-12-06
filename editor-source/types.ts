export interface ModelAnchor {
    scale?: number
    offset?: [number, number]
    rotationY?: number
    tiltX?: number
    rollZ?: number
    lift?: number
    scaleFactor?: number
}

export interface ModelOption {
    id: string
    url: string
    anchor?: ModelAnchor
    assembly?: { pivot: [number, number, number] }
}
