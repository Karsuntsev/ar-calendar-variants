import type { Object3D } from 'three';

export interface MeshFacadeConfig {
  defaultId?: string;
  variants: Array<{ id: string; label: string; nodes: string[] }>;
  hiddenNodes?: string[];
}

export interface MeshFacadeController {
  readonly count: number;
  getIndex(): number;
  getLabel(): string;
  getActiveNode(): Object3D;
  isFacadeNode(node: Object3D): boolean;
  step(direction: number): number;
  applyVisibility(isolatedNode?: Object3D | null): void;
}

function containsNode(parent: Object3D, child: Object3D): boolean {
  for (let node: Object3D | null = child; node; node = node.parent) {
    if (node === parent) return true;
  }
  return false;
}

/** Switch authored facade nodes without changing the imported model or its pose. */
export function createMeshFacades(
  root: Object3D,
  config?: MeshFacadeConfig,
): MeshFacadeController | null {
  if (!config?.variants.length) return null;

  const namedNodes = new Map<string, Object3D[]>();
  root.traverse((node) => {
    const matches = namedNodes.get(node.name);
    if (matches) matches.push(node);
    else namedNodes.set(node.name, [node]);
  });

  const variants: Array<{ id: string; label: string; nodes: Object3D[] }> = [];
  const ids = new Set<string>();
  const facadeNodes = new Set<Object3D>();

  // Resolve the complete configuration before changing any visibility.
  for (const variant of config.variants) {
    if (!variant.id || ids.has(variant.id) || !variant.nodes.length) return null;
    ids.add(variant.id);
    const nodes: Object3D[] = [];
    for (const name of new Set(variant.nodes)) {
      const matches = namedNodes.get(name);
      if (!matches || matches.length !== 1) return null;
      const node = matches[0];
      if (facadeNodes.has(node)) return null;
      facadeNodes.add(node);
      nodes.push(node);
    }
    variants.push({ id: variant.id, label: variant.label, nodes });
  }

  const hiddenNodes = new Set<Object3D>();
  for (const name of config.hiddenNodes ?? []) {
    for (const node of namedNodes.get(name) ?? []) {
      if (facadeNodes.has(node)) return null;
      hiddenNodes.add(node);
    }
  }

  const requestedIndex = variants.findIndex((variant) => variant.id === config.defaultId);
  let index = requestedIndex >= 0 ? requestedIndex : 0;
  let isolatedNode: Object3D | null = null;

  const updateVisibility = () => {
    variants.forEach((variant, variantIndex) => {
      for (const node of variant.nodes) {
        node.visible = variantIndex === index
          && (!isolatedNode || containsNode(isolatedNode, node));
      }
    });
    for (const node of hiddenNodes) node.visible = false;
  };

  const controller: MeshFacadeController = {
    count: variants.length,
    getIndex: () => index,
    getLabel: () => variants[index].label,
    getActiveNode: () => variants[index].nodes[0],
    isFacadeNode: (node) => [...facadeNodes].some((facade) => containsNode(facade, node)),
    step: (direction) => {
      if (Number.isFinite(direction) && direction !== 0) {
        index = (index + Math.sign(direction) + variants.length) % variants.length;
        updateVisibility();
      }
      return index;
    },
    applyVisibility: (node = null) => {
      isolatedNode = node;
      updateVisibility();
    },
  };

  updateVisibility();
  return controller;
}
