import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isLowPowerDevice } from './DevicePerformance';

export interface LoadedPlayerData {
  model: THREE.Object3D;
  clips: THREE.AnimationClip[];
  /** Normalized, preloaded 3D weapon asset used by both player sockets. */
  staffModel: THREE.Group | null;
}

export class AssetManager {
  private loadingManager = new THREE.LoadingManager();
  private fbxLoader = new FBXLoader(this.loadingManager);
  private gltfLoader = new GLTFLoader(this.loadingManager);
  public onProgress?: (loaded: number, total: number, url: string) => void;
  private playerTranslationScale = 0.01;

  private async withAssetTimeout<T>(load: Promise<T>, url: string): Promise<T> {
    let timeoutId = 0;
    const timeoutMs = isLowPowerDevice() ? 25_000 : 45_000;
    try {
      return await Promise.race([
        load,
        new Promise<T>((_, reject) => {
          timeoutId = window.setTimeout(
            () => reject(new Error(`Timed out loading ${url} after ${timeoutMs} ms`)),
            timeoutMs
          );
        })
      ]);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  constructor() {
    this.loadingManager.onProgress = (url, loaded, total) => this.onProgress?.(loaded, total, url);
  }

  /**
   * Load an FBX file, extract the first animation clip, retarget it to
   * the given model, rename it, and return it.
   */
  private async loadAndRetargetClip(
    url: string,
    clipName: string,
    targetRoot: THREE.Object3D,
    translationScale: number
  ): Promise<THREE.AnimationClip | null> {
    try {
      const fbx = await this.withAssetTimeout(this.fbxLoader.loadAsync(url), url);
      if (fbx.animations && fbx.animations.length > 0) {
        let rawClip = fbx.animations[0];
        if (fbx.animations.length > 1) {
          const skeletalClip = fbx.animations.find(
            c => c.name.toLowerCase().includes('mixamo') ||
                 c.name.toLowerCase().includes('layer0') ||
                 !c.name.toLowerCase().includes('camera')
          );
          if (skeletalClip) rawClip = skeletalClip;
        }

        // 1. Prepare Target Clone (to prevent mutating the real playerModel)
        const targetClone = SkeletonUtils.clone(targetRoot);
        const targetBones: THREE.Bone[] = [];
        targetClone.traverse((c: THREE.Object3D) => { if ((c as THREE.Bone).isBone) targetBones.push(c as THREE.Bone); });
        (targetClone as any).skeleton = new THREE.Skeleton(targetBones);
        targetClone.updateMatrixWorld(true);

        // 2. Prepare Source (FBX)
        const sourceBones: THREE.Bone[] = [];
        fbx.traverse((c: THREE.Object3D) => { if ((c as THREE.Bone).isBone) sourceBones.push(c as THREE.Bone); });
        (fbx as any).skeleton = new THREE.Skeleton(sourceBones);
        fbx.updateMatrixWorld(true);

        // 3. Build Bone Mapping
        const sourceBoneNames = new Map<string, string>();
        sourceBones.forEach((b: THREE.Bone) => {
          sourceBoneNames.set(b.name.toLowerCase().replace(/[:_\-\s]/g, ''), b.name);
        });

        const targetToSourceBoneName = (targetBone: THREE.Bone) => {
          const norm = targetBone.name.toLowerCase().replace(/[:_\-\s]/g, '');
          return sourceBoneNames.get(norm) || targetBone.name;
        };

        const sourceHipName = sourceBoneNames.get('mixamorighips') || 'mixamorig:Hips';

        // ─── CRITICAL: Strip ALL position tracks from the raw FBX clip BEFORE retargeting ───
        // Root cause of floating: Mixamo FBX Hips bone has a Y position track (~90cm in T-pose).
        // SkeletonUtils.retargetClip copies this into the retargeted clip, overriding PlayerController.
        // Fix: remove ALL .position tracks from the raw FBX before retargeting.
        // PlayerController owns position. AnimationMixer owns rotations only.
        const hipsBoneKey = 'mixamorig:Hips';
        rawClip.tracks = rawClip.tracks.filter(t => {
          if (t.name.endsWith('.position')) {
            console.log(`[AssetManager] Pre-strip position track from raw FBX: "${t.name}"`);
            return false;
          }
          if (t.name.endsWith('.scale')) return false;
          return true;
        });
        void hipsBoneKey; // suppress unused warning

        // 4. Retarget
        const clipDuration = Math.max(0.05, rawClip.duration);
        const sourceSamplingFps = rawClip.tracks.reduce(
          (max, track) => Math.max(max, track.times.length / clipDuration),
          0
        );
        let retargeted = SkeletonUtils.retargetClip(targetClone, fbx, rawClip, {
          // @ts-ignore
          preserveBonePositions: true, 
          hip: sourceHipName,
          getBoneName: targetToSourceBoneName,
          scale: translationScale,
          // 24 sampled keys per second is smooth after Three.js interpolation
          // and substantially reduces main-thread work for multi-second FBXs.
          fps: Math.max(2 / clipDuration, Math.min(24, sourceSamplingFps))
        });

        retargeted.name = clipName;

        // 5. Post-retarget safety strip (scale tracks and any position that slipped through)
        retargeted.tracks = retargeted.tracks.filter(t => {
          if (t.name.endsWith('.scale')) return false;
          if (t.name.endsWith('.position')) {
            console.log(`[AssetManager] Post-strip position track: "${t.name}"`);
            return false;
          }
          return true;
        });
        if (retargeted.tracks.length === 0) {
          console.warn(`[AssetManager] Retargeted '${clipName}' from ${url} has no compatible bone tracks.`);
          return null;
        }

        for (const track of retargeted.tracks) {
          // SkeletonUtils generates tracks named ".bones[mixamorig:Hips].quaternion"
          // We must strip the ".bones[]" wrapper so AnimationMixer can bind them to the Group's children
          const match = track.name.match(/\.bones\[(.*?)\]\.(.*)/);
          if (match) {
            track.name = `${match[1]}.${match[2]}`;
          }
        }

        // RetargetClip may return non-empty tracks whose bone paths do not
        // exist on this GLB. Such a clip appears "loaded" but drives no pose,
        // leaving the character in its bind/T-pose. Keep only tracks that can
        // bind to a real target bone and reject a clip with no valid bindings.
        const targetBoneNames = new Set(targetBones.map((bone) => bone.name));
        retargeted.tracks = retargeted.tracks.filter((track) => {
          const separator = track.name.lastIndexOf('.');
          const nodeName = separator >= 0 ? track.name.slice(0, separator) : '';
          return targetBoneNames.has(nodeName);
        });
        if (clipName.startsWith('Idle_') || clipName.startsWith('Run_')) {
          const animatedNames = retargeted.tracks.map((track) => {
            const separator = track.name.lastIndexOf('.');
            return (separator >= 0 ? track.name.slice(0, separator) : '').toLowerCase().replace(/[^a-z]/g, '');
          });
          const hasLeftArmPose = animatedNames.some((name) => name.endsWith('leftarm') || name.endsWith('leftforearm'));
          const hasRightArmPose = animatedNames.some((name) => name.endsWith('rightarm') || name.endsWith('rightforearm'));
          const hasLeftLegPose = animatedNames.some((name) => name.endsWith('leftupleg') || name.endsWith('leftleg') || name.endsWith('leftfoot'));
          const hasRightLegPose = animatedNames.some((name) => name.endsWith('rightupleg') || name.endsWith('rightleg') || name.endsWith('rightfoot'));
          if ((clipName.startsWith('Idle_') && (!hasLeftArmPose || !hasRightArmPose)) ||
              (clipName.startsWith('Run_') && (!hasLeftArmPose || !hasRightArmPose || !hasLeftLegPose || !hasRightLegPose))) {
            console.warn(`[AssetManager] Rejected '${clipName}' from ${url}: required limb tracks are missing; keeping the safe idle/run fallback.`);
            return null;
          }
        }
        if (retargeted.tracks.length === 0) {
          console.warn(`[AssetManager] Retargeted '${clipName}' from ${url} has no tracks bound to the Wukong rig.`);
          return null;
        }

        console.log(
          `[AssetManager] ✅ '${clipName}' → ${retargeted.tracks.length} rotation tracks, ${retargeted.duration.toFixed(2)}s`
        );
        return retargeted;
      }
    } catch (err) {
      console.warn(`[AssetManager] ❌ Failed to load clip from ${url}`, err);
    }
    return null;
  }

  /** Read compact quaternion tracks baked for the Wukong rig, avoiding FBX
   * scene construction on the main thread. Keep every mapped bone, including
   * Hips: its authored rotation is part of the full body pose for kicks,
   * jumps, pickups, and landings. */
  private async loadStartupClipData(path: string, clipName: string, targetRoot: THREE.Object3D): Promise<THREE.AnimationClip | null> {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}${path}?v=${__APP_VERSION__}-anim-json`);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
      const clip = THREE.AnimationClip.parse(await response.json());
      const targetBones = new Map<string, string>();
      targetRoot.traverse((child) => {
        if ((child as THREE.Bone).isBone) targetBones.set(child.name.toLowerCase().replace(/[^a-z]/g, ''), child.name);
      });
      clip.name = clipName;
      clip.tracks = clip.tracks.filter((track) => {
        if (!track.name.endsWith('.quaternion')) return false;
        const split = track.name.lastIndexOf('.');
        const sourceName = track.name.slice(0, split).toLowerCase().replace(/[^a-z]/g, '');
        const targetName = targetBones.get(sourceName);
        if (!targetName) return false;
        track.name = `${targetName}.quaternion`;
        return true;
      });
      if (!clip.tracks.length) throw new Error(`No compatible quaternion tracks in ${path}`);
      console.info(`[AssetManager] Prepared compact ${clipName} clip`, { tracks: clip.tracks.length, durationMs: clip.duration });
      return clip;
    } catch (error) {
      console.warn(`[AssetManager] Compact startup clip ${clipName} unavailable; its procedural fallback remains active.`, error);
      return null;
    }
  }

  public async loadStartupPlayerClips(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    const entries = await Promise.all([
      // The compact idle-unarmed file was extracted from Idle.fbx (the armed
      // stance) and its FBX quaternions were applied without retargeting. That
      // changes the GLB's bind-space pose and can leave Wukong pitched forward
      // at spawn. Use the authored unarmed idle and the same skeleton-aware
      // retargeting path that kept the previous build upright.
      this.loadAndRetargetClip(
        `${import.meta.env.BASE_URL}assets/characters/wukong/iddle_2.fbx?v=spawn-idle-retarget-v1`,
        'Idle_Unarmed',
        targetRoot,
        this.playerTranslationScale
      ).then(async (clip) => clip ?? this.loadAndRetargetClip(
        `${import.meta.env.BASE_URL}assets/characters/wukong/iddle.fbx?v=spawn-idle-retarget-fallback-v1`,
        'Idle_Unarmed',
        targetRoot,
        this.playerTranslationScale
      )),
      this.loadStartupClipData('assets/characters/wukong/run-unarmed.json', 'Run_Unarmed', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/jump-unarmed.json', 'Jump_Unarmed', targetRoot),
      // Combat input is available from the first playable frame. These compact
      // track-only clips avoid the multi-megabyte FBX parse while ensuring the
      // kick and staff attack never depend on the optional paused-game loader.
      this.loadStartupClipData('assets/characters/wukong/kick.json', 'Wukong_NoWood_Kick', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/atack-jump.json', 'Atack_Jump', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/staff-attack.json', 'atack_wood', targetRoot),
      // Prepare the remaining playable one-shots while the opening story is
      // on screen. Their compact JSON tracks are small; waiting for a later
      // pause left traversal, recovery, and damage reactions without clips.
      this.loadStartupClipData('assets/characters/wukong/reaction.json', 'Reaction', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/double-jump.json', 'Wukong_NoWood_DoubleJump', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/fall.json', 'Fall_Unarmed', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/idle-armed.json', 'Idle_Armed', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/continue.json', 'Continue', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/hard-landing.json', 'Wukong_NoWood_HardLanding', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/dodge-back.json', 'Dodge_Back', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/swing-to-land.json', 'Swing_To_Land', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/swing-to-land2.json', 'Swing_To_Land2', targetRoot),
      this.loadStartupClipData('assets/characters/wukong/take-item.json', 'TakeItem', targetRoot),
    ]);
    const idle = entries[0];
    const run = entries[1];
    const jump = entries[2];
    const clips = entries.filter((clip): clip is THREE.AnimationClip => !!clip);
    if (run) {
      const armedRun = run.clone();
      armedRun.name = 'Run_Armed';
      clips.push(armedRun);
    }
    if (jump) {
      const armedJump = jump.clone();
      armedJump.name = 'Jump_Armed';
      clips.push(armedJump);
    }
    const fall = clips.find((clip) => clip.name === 'Fall_Unarmed');
    if (fall) {
      const armedFall = fall.clone();
      armedFall.name = 'Fall_Armed';
      clips.push(armedFall);
    }
    const staffAttack = clips.find((clip) => clip.name === 'atack_wood');
    if (staffAttack) {
      const castAlias = staffAttack.clone();
      castAlias.name = 'CastSpell';
      clips.push(castAlias);
    }
    if (!idle) console.warn('[AssetManager] Authored idle clip missing; keeping the rig-safe fallback pose.');
    return clips;
  }

  private async loadAndRetargetGltfClip(
    url: string,
    clipName: string,
    targetRoot: THREE.Object3D
  ): Promise<{ clip: THREE.AnimationClip; externalMeshes: THREE.Object3D[] } | null> {
    try {
      const gltf = await this.withAssetTimeout(this.gltfLoader.loadAsync(url), url);
      if (gltf.animations && gltf.animations.length > 0) {
        const rawClip = gltf.animations[0];

        // Strip position and scale tracks
        rawClip.tracks = rawClip.tracks.filter(t => {
          if (t.name.endsWith('.position')) return false;
          if (t.name.endsWith('.scale')) return false;
          return true;
        });

        const targetClone = SkeletonUtils.clone(targetRoot);
        const targetBones: THREE.Bone[] = [];
        targetClone.traverse((c: THREE.Object3D) => { if ((c as THREE.Bone).isBone) targetBones.push(c as THREE.Bone); });
        (targetClone as any).skeleton = new THREE.Skeleton(targetBones);
        targetClone.updateMatrixWorld(true);

        const sourceBones: THREE.Bone[] = [];
        gltf.scene.traverse((c: THREE.Object3D) => { if ((c as THREE.Bone).isBone) sourceBones.push(c as THREE.Bone); });
        (gltf.scene as any).skeleton = new THREE.Skeleton(sourceBones);
        gltf.scene.updateMatrixWorld(true);

        const sourceBoneNames = new Map<string, string>();
        sourceBones.forEach((b: THREE.Bone) => {
          sourceBoneNames.set(b.name.toLowerCase().replace(/[:_\-\s]/g, ''), b.name);
        });

        const targetToSourceBoneName = (targetBone: THREE.Bone) => {
          const norm = targetBone.name.toLowerCase().replace(/[:_\-\s]/g, '');
          return sourceBoneNames.get(norm) || targetBone.name;
        };

        const sourceHipName = sourceBoneNames.get('mixamorighips') || 'mixamorig:Hips';

        let retargeted = SkeletonUtils.retargetClip(targetClone, gltf.scene, rawClip, {
          // @ts-ignore
          preserveBonePositions: true,
          hip: sourceHipName,
          getBoneName: targetToSourceBoneName,
          scale: 1.0
        });

        retargeted.name = clipName;

        retargeted.tracks = retargeted.tracks.filter(t => {
          if (t.name.endsWith('.scale')) return false;
          if (t.name.endsWith('.position')) return false;
          return true;
        });

        for (const track of retargeted.tracks) {
          const match = track.name.match(/\.bones\[(.*?)\]\.(.*)/);
          if (match) {
            track.name = `${match[1]}.${match[2]}`;
          }
        }

        console.log(
          `[AssetManager] ✅ GLB '${clipName}' → ${retargeted.tracks.length} rotation tracks, ${retargeted.duration.toFixed(2)}s`
        );
        
        // Extract the Cylinder staff from the GLB
        const externalMeshes: THREE.Object3D[] = [];
        const cylinder = gltf.scene.getObjectByName('Cylinder');
        if (cylinder) {
          console.log(`[AssetManager] Extracted external mesh 'Cylinder' from GLB`);
          externalMeshes.push(cylinder);
        }

        return { clip: retargeted, externalMeshes };
      }
    } catch (err) {
      console.warn(`[AssetManager] ❌ Failed to load GLB clip from ${url}`, err);
    }
    return null;
  }

  public async loadPlayerModel(): Promise<LoadedPlayerData> {
    try {
      // ── 1. Load base character mesh (unarmed pose) ──
      console.log('[AssetManager] Loading base character model...');
      let playerModel: THREE.Group | null = null;
      let translationScaleFactor = 1.0; // Default factor (no scaling for fallback FBX)

      // Try loading player.glb first (custom character Lisar)
      try {
        console.log('[AssetManager] Loading the rigged Wukong 2.0 model via GLTFLoader...');
        const modelUrl = import.meta.env.BASE_URL + `assets/characters/wukong_2.0_rigged.glb?v=${__APP_VERSION__}-garment-depth`;
        const gltf = await this.withAssetTimeout(this.gltfLoader.loadAsync(modelUrl), modelUrl);
        playerModel = gltf.scene;
        console.log('[AssetManager] ✅ Loaded rigged Wukong 2.0 successfully');

        // Look for embedded staff mesh "Vaculo" and remove it permanently
        playerModel.traverse((child) => {
          if (child.name.toLowerCase().includes('vaculo') || child.name.toLowerCase().includes('baculo')) {
            child.visible = false;
            if ((child as THREE.Mesh).isMesh) {
              (child as THREE.Mesh).geometry = new THREE.BufferGeometry();
            }
            if (child.parent) {
              child.parent.remove(child);
            }
            console.log('[AssetManager] Permanently stripped embedded staff (Vaculo) from player.glb');
          }
        });

        // Keep the imported bind pose intact. Moving Hips without rebuilding the
        // skin inverse-bind matrices shears the skinned meshes and stretches them
        // into long triangles during the character animations.

        // Detect Armature scale to compensate for it in the animation retargeting translation scale
        const armature = playerModel.getObjectByName('Armature');
        let armScale = 1.0;
        if (armature) {
          armScale = armature.scale.x;
        }
        
        // Convert FBX centimeters to GLTF meters (0.01) AND divide by the armature scale.
        // If armature scale is S, translation must be (FBX_val * 0.01) / S
        translationScaleFactor = 0.01 / armScale;
        console.log(`[AssetManager] GLTF detected. Armature scale = ${armScale.toFixed(4)}. Base scale factor = ${translationScaleFactor.toFixed(5)}`);
      } catch (err) {
        console.warn('[AssetManager] Wukong 2.0 model failed to load, falling back to FBX', err);
      }

      // Fallback to FBX if GLTF failed
      if (!playerModel) {
        try {
          const idleUrl = import.meta.env.BASE_URL + 'assets/characters/wukong/iddle.fbx';
          playerModel = await this.withAssetTimeout(this.fbxLoader.loadAsync(idleUrl), idleUrl);
        } catch {
          console.warn('[AssetManager] Wukong idle FBX failed, trying the project Wukong fallback');
          const fallbackUrl = import.meta.env.BASE_URL + 'assets/characters/Wukong_NoWood.fbx';
          playerModel = await this.withAssetTimeout(this.fbxLoader.loadAsync(fallbackUrl), fallbackUrl);
        }
      }

      this.playerTranslationScale = translationScaleFactor;

      // Print skeleton bone names for debugging
      const boneNames: string[] = [];
      playerModel.traverse((child) => {
        if ((child as any).isBone) {
          boneNames.push(child.name);
          // Normalize bone local scale to (1.0, 1.0, 1.0) to prevent asymmetrical limb deformation
          child.scale.set(1.0, 1.0, 1.0);
        }
      });

      // Load and normalize the authored weapon before gameplay. Equipping it
      // must only clone an already-parsed GLB, never fetch or parse a model.
      const staffModelPromise = this.loadStaffModel();
      playerModel.updateMatrixWorld(true);
      console.log('[AssetManager] Skeleton bones normalized and verified (1.0, 1.0, 1.0 scale):', boneNames.slice(0, 15).join(', '));

      // ── 2. Auto-scale to ~1.7m AND pin feet to Y=0 ──
      const bbox = new THREE.Box3().setFromObject(playerModel);
      const size = new THREE.Vector3();
      bbox.getSize(size);
      if (size.y > 0) {
        const scaleFactor = 1.7 / size.y;
        playerModel.scale.setScalar(scaleFactor);
        console.log(`[AssetManager] Auto-scaled by ${scaleFactor.toFixed(3)} (${size.y.toFixed(2)}m → 1.7m)`);
      }

      // Pin feet to Y=0: recalculate bbox after scaling, then offset the model
      // so bbox.min.y = 0 (feet touch the ground, same as NPC).
      // NOTE: This is still needed for the initial T-pose visual alignment.
      // The AnimationMixer no longer drives Hips position, so this offset is stable.
      {
        const bboxAfterScale = new THREE.Box3().setFromObject(playerModel);
        const feetOffset = bboxAfterScale.min.y;
        if (Math.abs(feetOffset) > 0.001) {
          playerModel.position.y -= feetOffset;
          console.log(`[AssetManager] Pinned feet to Y=0 in T-pose (shifted by ${(-feetOffset).toFixed(4)}m)`);
        }
      }

      // ── 2b. Enable shadows and optimize materials for premium visual look (anisotropy, matte skin, PBR roughness) ──
      playerModel.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;

          // Skin deformation can move hair and other attached parts beyond the
          // bind-pose bounds. Keep the small hero model visible through turns,
          // crouches and close camera angles instead of culling those meshes.
          child.frustumCulled = false;
          
          const mesh = child as THREE.Mesh;
          const material = mesh.material;
          if (material) {
            const meshName = mesh.name.toLowerCase();
            const garmentSurface = meshName.includes('chamarra') || meshName.includes('short') || meshName.includes('pantalon');
            const processMat = (mat: any) => {
              mat.shadowSide = THREE.DoubleSide;
              // The rigged source has intentionally layered shirt/body and
              // trouser/body surfaces. A small depth bias keeps the outer
              // garment in front where skin or the red undershirt nearly
              // touches it, without hiding or deleting any character mesh.
              if (garmentSurface) {
                mat.polygonOffset = true;
                mat.polygonOffsetFactor = -1.5;
                mat.polygonOffsetUnits = -1;
                mat.depthTest = true;
                mat.depthWrite = true;
              }
              
              // Disable transparency on opaque meshes to fix sorting glitches
              if (mat.transparent && mat.opacity >= 0.99) {
                mat.transparent = false;
                mat.depthWrite = true;
              }
              
              // Sharp textures with high-grade anisotropic filtering
              if (mat.map) {
                mat.map.anisotropy = isLowPowerDevice() ? 4 : 16;
                mat.map.minFilter = THREE.LinearMipmapLinearFilter;
                mat.map.magFilter = THREE.LinearFilter;
                mat.map.needsUpdate = true;
              }
              
              // PBR material optimizations for professional finish
              const name = meshName;
              if (name.includes('cabeza') || name.includes('skin') || name.includes('face') || name.includes('pierna') || name.includes('brazo')) {
                mat.roughness = 0.85; // Skin: matte
                mat.metalness = 0.0;
              } else if (name.includes('hair') || name.includes('cabello') || name.includes('ceja')) {
                mat.roughness = 0.75;
                mat.metalness = 0.1;
              } else if (name.includes('vaculo') || name.includes('baculo') || name.includes('metal') || name.includes('oro') || name.includes('gold')) {
                mat.roughness = 0.2; // Shiny gold
                mat.metalness = 0.85;
                if (name.includes('vaculo')) {
                  mat.emissive = new THREE.Color(0x3a2e00);
                  mat.emissiveIntensity = 0.2;
                }
              } else {
                mat.roughness = 0.65; // Clothes
                mat.metalness = 0.05;
              }
              mat.needsUpdate = true;
            };

            if (Array.isArray(material)) {
              material.forEach(processMat);
            } else {
              processMat(material);
            }
          }
        }
      });

      // ── 3. Player staff prop is managed authoritatively by PlayerController via StaffFactory ──

      // Load compact animation-only payloads. Parsing the original ~3.8 MB
      // FBX files also built three complete skinned meshes that were discarded
      // immediately; compact tracks remove that multi-second CPU stall.
      const clips = await this.loadStartupPlayerClips(playerModel);
      const staffModel = await staffModelPromise;
      console.log(`[AssetManager] 🎬 Total clips loaded: ${clips.length} → [${clips.map((c) => c.name).join(', ')}]`);

      return { model: playerModel, clips, staffModel };
    } catch (err) {
      console.error('[AssetManager] Failed to load player model:', err);
      return { model: this.createProceduralPlayer(), clips: [], staffModel: null };
    }
  }

  /** Load the damage reaction first so combat does not start without hit feedback. */
  public async loadDeferredStartupClips(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    const specs: Array<[string, string, string, string, boolean?]> = [
    ];
    // The old path parsed six 3.7 MB FBX scenes on the live game thread. The
    // compact JSON keeps the authored quaternion curves while avoiding the
    // unused mesh, skin, and material construction. Load the small payloads in
    // parallel; the large legacy parser is only a recovery path if a compact
    // file is missing from a nonstandard development checkout.
    const entries = await Promise.all(specs.map(async ([compactPath, name, fbxPath, version, hasGltfFallback]) => {
      try {
        let clip = await this.loadStartupClipData(compactPath, name, targetRoot);
        if (!clip) clip = await this.loadAndRetargetClip(
          `${import.meta.env.BASE_URL}${fbxPath}?v=${version}`, name, targetRoot, this.playerTranslationScale,
        );
        if (!clip && hasGltfFallback) {
          clip = (await this.loadAndRetargetGltfClip(
            import.meta.env.BASE_URL + 'assets/characters/atack_wood.glb',
            name,
            targetRoot
          ))?.clip ?? null;
        }
        return clip;
      } catch (error) {
        console.warn(`[AssetManager] Deferred animation ${name} could not be prepared.`, error);
      }
      return null;
    }));
    const clips = entries.filter((clip): clip is THREE.AnimationClip => !!clip?.tracks.length);
    const staffAttack = clips.find((clip) => clip.name === 'atack_wood');
    if (staffAttack) {
      const castAlias = staffAttack.clone();
      castAlias.name = 'CastSpell';
      clips.push(castAlias);
    }
    const fall = clips.find((clip) => clip.name === 'Fall_Unarmed');
    if (fall) {
      const armedFall = fall.clone();
      armedFall.name = 'Fall_Armed';
      clips.push(armedFall);
    }
    return clips;
  }

  private async loadStaffModel(): Promise<THREE.Group | null> {
    const url = `${import.meta.env.BASE_URL}assets/characters/baculo.glb?v=${__APP_VERSION__}-staff3d`;
    try {
      const gltf = await this.withAssetTimeout(this.gltfLoader.loadAsync(url), url);
      const source = gltf.scene;
      const model = new THREE.Group();
      model.name = 'baculo_glb_normalized';
      model.add(source);
      model.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(source);
      const size = bounds.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.y, size.z);
      if (!Number.isFinite(length) || length < 0.001) throw new Error('baculo.glb has empty or invalid bounds');

      // Normalize and center in a clean wrapper space. Applying a world-space
      // Box3 center directly to gltf.scene.position mixes coordinate spaces
      // when the GLB contains transformed/negative-scale child nodes; the
      // socket then sits on Wukong while the actual baculo geometry flies away.
      const normalization = 1.22 / length;
      const center = bounds.getCenter(new THREE.Vector3());
      model.position.copy(center).multiplyScalar(-normalization);
      model.scale.setScalar(normalization);
      model.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      });
      model.updateMatrixWorld(true);
      console.info(`[AssetManager] Loaded baculo.glb (normalized to 1.22 m; source ${length.toFixed(2)} m).`);
      return model;
    } catch (error) {
      console.error('[AssetManager] Could not preload baculo.glb; gameplay will use its safe fallback staff.', error);
      return null;
    }
  }

  /** Prepare the short game-over pose before controls are enabled. */
  public async loadContinueAnimation(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip | null> {
    const url = `${import.meta.env.BASE_URL}assets/characters/wukong/continue.fbx?v=20261027-gameover`;
    return this.loadAndRetargetClip(url, 'Continue', targetRoot, this.playerTranslationScale);
  }

  /** Prefer compact track-only payloads so support animations never parse FBX during play. */
  public async loadGameplaySupportClips(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    const specs: Array<[string, string, string, string]> = [
    ];
    const entries = await Promise.all(specs.map(async ([compactFile, sourceFile, name, version]) => {
      let clip = await this.loadStartupClipData(`assets/characters/wukong/${compactFile}`, name, targetRoot);
      if (!clip) {
        try {
          clip = await this.loadAndRetargetClip(
            `${import.meta.env.BASE_URL}assets/characters/wukong/${encodeURIComponent(sourceFile)}?v=${version}`,
            name,
            targetRoot,
            this.playerTranslationScale,
          );
        } catch (error) {
          console.warn(`[AssetManager] Optional support animation ${name} could not be prepared.`, error);
        }
      }
      return clip;
    }));
    return entries.filter((clip): clip is THREE.AnimationClip => !!clip?.tracks.length);
  }

  /** Load nonessential animation variants after the initial playable encounter. */
  public async loadLatePlayerClips(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    const specs: Array<[string, string, string]> = [
      ['assets/characters/wukong/wukong_naruto_run.fbx', 'Wukong_Naruto_Run', '20261025-naruto-run'],
      ['assets/characters/wukong/Death From Right.fbx', 'Death_From_Right', '20261029-death'],
      ['assets/characters/wukong/Step Backward.fbx', 'Step_Backward', '20261029-step-backward']
    ];
    const clips: THREE.AnimationClip[] = [];
    for (const [path, name, version] of specs) {
      await new Promise<void>((resolve) => {
        const ric = (window as any).requestIdleCallback as ((cb: () => void, options?: { timeout: number }) => number) | undefined;
        if (ric) ric(resolve, { timeout: 4000 });
        else window.setTimeout(resolve, 500);
      });
      const clip = await this.loadAndRetargetClip(
        `${import.meta.env.BASE_URL}${path}?v=${version}`,
        name,
        targetRoot,
        this.playerTranslationScale
      );
      if (clip?.tracks.length) clips.push(clip);
    }
    return clips;
  }

  /** Load the larger optional traversal/combat clips after the first playable frame. */
  public async loadSupplementalPlayerClips(targetRoot: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    const specs: Array<[string, string]> = [
      ['iddle.fbx', 'Idle_Kick'],
      ['Falling To Landing.fbx', 'Wukong_NoWood_HardLanding'],
      ['atack_jump.fbx', 'Atack_Jump'],
      ['esquivar_paso_atras.fbx', 'Dodge_Back'],
      ['Swing To Land.fbx', 'Swing_To_Land'],
      ['Swing To Land2.fbx', 'Swing_To_Land2'],
      ['Climbing.fbx', 'Climbing'],
      ['Climbing To Top.fbx', 'Climbing_To_Top']
    ];
    const clips: THREE.AnimationClip[] = [];
    for (const [file, name] of specs) {
      // Yield between FBX parsing/retarget passes to avoid one long main-thread stall.
      await new Promise<void>(resolve => {
        const ric = (window as any).requestIdleCallback as ((cb: () => void, options?: { timeout: number }) => number) | undefined;
        if (ric) ric(resolve, { timeout: 2500 });
        else window.setTimeout(resolve, 350);
      });
      const clip = await this.loadAndRetargetClip(
        `${import.meta.env.BASE_URL}assets/characters/wukong/${encodeURIComponent(file)}?v=20261026-supplemental`,
        name,
        targetRoot,
        this.playerTranslationScale
      );
      if (clip && clip.tracks.length) clips.push(clip);
    }
    return clips;
  }


  public createProceduralPlayer(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'ProceduralPlayer';

    const robeMat = new THREE.MeshStandardMaterial({ color: 0x1f1838, roughness: 0.6, metalness: 0.2 });
    const goldTrimMat = new THREE.MeshStandardMaterial({ color: 0xf3c644, metalness: 0.8, roughness: 0.3 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xffd3b6, roughness: 0.8 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0xeeeeff, roughness: 0.7 });
    const staffWoodMat = new THREE.MeshStandardMaterial({ color: 0x4a2e1b, roughness: 0.8 });

    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.48, 1.3, 12), robeMat);
    body.position.y = 0.75;
    body.name = 'body';
    body.castShadow = true;
    group.add(body);

    const sash = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.36, 0.12, 12), goldTrimMat);
    sash.position.y = 0.75;
    group.add(sash);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), skinMat);
    head.position.y = 1.52;
    head.castShadow = true;
    group.add(head);

    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), hairMat);
    hair.position.y = 1.54;
    group.add(hair);

    const eyeGeo = new THREE.SphereGeometry(0.035, 8, 8);
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x3df3ff });
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.08, 1.54, 0.21);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.08, 1.54, 0.21);
    group.add(eyeL, eyeR);

    const staffGroup = new THREE.Group();
    staffGroup.name = 'magic_wand';
    staffGroup.position.set(0.42, 0.85, 0.2);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.025, 1.8, 10), staffWoodMat);
    shaft.position.y = 0.4;
    staffGroup.add(shaft);

    const headRing = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.025, 8, 16), goldTrimMat);
    headRing.position.y = 1.25;
    staffGroup.add(headRing);

    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 12), new THREE.MeshBasicMaterial({ color: 0x3df3ff }));
    orb.position.y = 1.25;
    orb.name = 'staff_crystal_tip';
    staffGroup.add(orb);

    const staffLight = new THREE.PointLight(0x3df3ff, 2.5, 4.0);
    staffLight.position.y = 1.25;
    staffGroup.add(staffLight);

    group.add(staffGroup);

    const legGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.38, 8);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x120d20 });
    const legL = new THREE.Mesh(legGeo, legMat);
    legL.name = 'leg_L';
    legL.position.set(-0.14, 0.19, 0);
    legL.castShadow = true;
    const legR = new THREE.Mesh(legGeo, legMat);
    legR.name = 'leg_R';
    legR.position.set(0.14, 0.19, 0);
    legR.castShadow = true;
    group.add(legL, legR);

    return group;
  }
}
