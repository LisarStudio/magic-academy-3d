import * as THREE from 'three';

export type ShaderWarmupRenderer = Pick<THREE.WebGLRenderer, 'compileAsync'>;

export interface ShaderWarmupResult {
  includedMeshes: number;
  skippedMeshes: number;
}

/**
 * Compile the opening camera's shader set without touching the live scene.
 * Whole-level compileAsync can spend many seconds walking distant scenery and
 * may still be running after a player skips the story. This lightweight scene
 * shares geometry/materials but contains only currently visible and nearby
 * meshes, so shader preparation cannot hide or reparent gameplay objects.
 */
export async function warmVisibleSceneShaders(
  renderer: ShaderWarmupRenderer,
  source: THREE.Scene,
  camera: THREE.Camera,
  focus: THREE.Vector3,
  nearbyRadius = 8,
  openingViewRadius = 200,
  alwaysIncludeRoots: THREE.Object3D[] = [],
): Promise<ShaderWarmupResult> {
  source.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);

  const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(viewProjection);
  const warmScene = new THREE.Scene();
  warmScene.background = source.background;
  warmScene.environment = source.environment;
  warmScene.fog = source.fog;
  warmScene.overrideMaterial = source.overrideMaterial;

  let includedMeshes = 0;
  let skippedMeshes = 0;
  const worldPosition = new THREE.Vector3();
  const nearbyRadiusSq = nearbyRadius * nearbyRadius;
  const openingViewRadiusSq = openingViewRadius * openingViewRadius;
  const alwaysIncludedMeshes = new Set<THREE.Mesh>();
  for (const root of alwaysIncludeRoots) {
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) alwaysIncludedMeshes.add(mesh);
    });
  }
  const hasVisibleAncestors = (object: THREE.Object3D): boolean => {
    for (let parent: THREE.Object3D | null = object; parent && parent !== source; parent = parent.parent) {
      if (!parent.visible) return false;
    }
    return true;
  };
  const placeAtWorldTransform = (copy: THREE.Object3D, original: THREE.Object3D): void => {
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(original.matrixWorld);
    copy.matrixWorld.copy(original.matrixWorld);
    copy.matrixWorldNeedsUpdate = false;
  };
  const makeShaderProxy = (sourceMesh: THREE.Mesh): THREE.Mesh => {
    // Object3D.clone() deep-serializes userData. Imported GLBs in this scene
    // carry large extras on many nodes, so cloning hundreds of visible meshes
    // used several seconds of CPU before any shader was warmed. A fresh mesh
    // can share the immutable geometry/materials and needs only the flags that
    // change the shader program key.
    const typedSource = sourceMesh as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean };
    const proxy = typedSource.isSkinnedMesh
      ? new THREE.SkinnedMesh(sourceMesh.geometry, sourceMesh.material)
      : typedSource.isInstancedMesh
        ? new THREE.InstancedMesh(sourceMesh.geometry, sourceMesh.material, 1)
        : new THREE.Mesh(sourceMesh.geometry, sourceMesh.material);
    proxy.name = sourceMesh.name;
    proxy.layers.mask = sourceMesh.layers.mask;
    proxy.castShadow = sourceMesh.castShadow;
    proxy.receiveShadow = sourceMesh.receiveShadow;
    proxy.frustumCulled = false;
    proxy.renderOrder = sourceMesh.renderOrder;
    proxy.morphTargetDictionary = sourceMesh.morphTargetDictionary;
    proxy.morphTargetInfluences = sourceMesh.morphTargetInfluences;

    if (typedSource.isSkinnedMesh) {
      const source = sourceMesh as THREE.SkinnedMesh;
      const skinned = proxy as THREE.SkinnedMesh;
      skinned.bindMode = source.bindMode;
      skinned.bindMatrix.copy(source.bindMatrix);
      skinned.bindMatrixInverse.copy(source.bindMatrixInverse);
      skinned.skeleton = source.skeleton;
    }
    if (typedSource.isInstancedMesh) {
      const source = sourceMesh as THREE.InstancedMesh;
      const instanced = proxy as THREE.InstancedMesh;
      instanced.count = source.count;
      instanced.instanceMatrix = source.instanceMatrix;
      instanced.instanceColor = source.instanceColor;
    }
    return proxy;
  };

  source.traverse((object) => {
    if ((object as THREE.Light).isLight && hasVisibleAncestors(object)) {
      const light = object as THREE.Light;
      const lightCopy = light.clone();
      placeAtWorldTransform(lightCopy, light);
      warmScene.add(lightCopy);
      if ((light as THREE.DirectionalLight | THREE.SpotLight).target) {
        const target = (light as THREE.DirectionalLight | THREE.SpotLight).target;
        if (target && target !== light) {
          const targetCopy = target.clone(false);
          placeAtWorldTransform(targetCopy, target);
          warmScene.add(targetCopy);
          (lightCopy as THREE.DirectionalLight | THREE.SpotLight).target = targetCopy;
        }
      }
      return;
    }

    if (!(object as THREE.Mesh).isMesh || !hasVisibleAncestors(object)) return;
    const mesh = object as THREE.Mesh;
    if (!mesh.geometry || !mesh.material || (Array.isArray(mesh.material) && mesh.material.length === 0)) {
      skippedMeshes++;
      return;
    }
    mesh.getWorldPosition(worldPosition);
    const focusDistanceSq = worldPosition.distanceToSquared(focus);
    // The first render must not compile material programs synchronously. The
    // earlier 12-unit cutoff left 41 programs cold on the opening view, so
    // the first live draw blocked the main thread for several seconds. Warm
    // every visible opening-view material (the far plane is 200 units) plus
    // nearby off-camera objects; content outside the opening frustum stays
    // deferred until it can actually be seen.
    const inOpeningView = focusDistanceSq <= openingViewRadiusSq && frustum.intersectsObject(mesh);
    const nearPlayer = focusDistanceSq <= nearbyRadiusSq;
    if (!inOpeningView && !nearPlayer && !alwaysIncludedMeshes.has(mesh)) {
      skippedMeshes++;
      return;
    }

    const meshCopy = makeShaderProxy(mesh);
    placeAtWorldTransform(meshCopy, mesh);
    warmScene.add(meshCopy);
    includedMeshes++;
  });

  try {
    await renderer.compileAsync(warmScene, camera);
  } finally {
    // Clones share authored GPU resources with the live scene; only detach the
    // temporary object graph, never dispose those shared geometries/materials.
    warmScene.clear();
  }
  return { includedMeshes, skippedMeshes };
}
