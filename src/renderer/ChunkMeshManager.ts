import * as THREE from 'three';
import { getGroundDef, getOverlayDef, getWallDef } from '../data/registry';
import {
  CHUNK_SIZE,
  ChunkData,
  GroundId,
  OverlayId,
  WallId,
  getDamageStage,
  getGroundId,
  getOverlayId,
  getWallId,
  localIndex,
} from '../types/world';
import { LightingSystem } from './LightingSystem';
import { ProceduralAtlasBundle } from './ProceduralAtlas';
import {
  DynamicInstancedPool,
  createCulledWallGeometry,
  createInstancedBillboardGlowMaterial,
  shouldEmitGroundInstance,
} from './RenderOptimizations';

const SECTOR_SIZE = 16; // 4x4 frustum-culled GPU sectors per 64x64 logical chunk
const SECTORS_PER_AXIS = CHUNK_SIZE / SECTOR_SIZE;
const SECTOR_TILES = SECTOR_SIZE * SECTOR_SIZE;

interface SectorPropRecord {
  wx: number;
  wz: number;
  overlayId: OverlayId;
}

interface AnimatedRuneEntry {
  index: number;
  x: number;
  y: number;
  z: number;
}

interface SectorVisual {
  group: THREE.Group;
  groundMesh: THREE.InstancedMesh;
  gUvTop: Float32Array;
  gEmissive: Float32Array;
  wallMesh: THREE.InstancedMesh;
  wUvTop: Float32Array;
  wUvFront: Float32Array;
  wUvOverlay: Float32Array;
  wEmissive: Float32Array;
  overlayMesh: THREE.InstancedMesh;
  bUvTop: Float32Array;
  propRecords: SectorPropRecord[];
  propSignature: string;
}

interface ChunkVisual {
  group: THREE.Group;
  sectors: SectorVisual[];
}

const WALL_HEIGHT = 0.86;
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3(1, 1, 1);
const _color = new THREE.Color();
const _upAxis = new THREE.Vector3(0, 1, 0);

// Precomputed additive tint colors (base color * original opacity for exact additive equivalence)
const _torchHaloTint = new THREE.Color(0xff9224).multiplyScalar(0.72);
const _emberHaloTint = new THREE.Color(0xff6b1a).multiplyScalar(0.62);
const _mushroomHaloTint = new THREE.Color(0x00d8ff).multiplyScalar(0.58);
const _runeHaloTint = new THREE.Color(0x10e890).multiplyScalar(0.54);
const _torchGlowTint = new THREE.Color(0xff9f2e).multiplyScalar(0.85);
const _emberGlowTint = new THREE.Color(0xff6b22).multiplyScalar(0.78);
const _runeGlowTint = new THREE.Color(0x22f3a0).multiplyScalar(0.76);

/**
 * Renders 64x64 logical chunks using frustum-culled 16x16 InstancedMesh sectors
 * with dirtySectorMask partial in-place updates, 4-face culled walls, occluded
 * ground skipping, GPU-animated instanced props/halos/billboards, and 2-pass
 * wall-occluded HDR lightmap shading.
 */
export class ChunkMeshManager {
  public readonly root = new THREE.Group();
  private readonly propRoot = new THREE.Group();
  private visuals = new Map<string, ChunkVisual>();
  private propsDirty = false;
  private animatedRunes: AnimatedRuneEntry[] = [];

  private groundGeoBase: THREE.PlaneGeometry;
  private wallGeoBase: THREE.BufferGeometry;
  private overlayGeoBase: THREE.PlaneGeometry;

  private groundMaterial: THREE.ShaderMaterial;
  private wallMaterial: THREE.ShaderMaterial;
  private overlayMaterial: THREE.ShaderMaterial;

  // Shared 3D composite prop geometries & materials
  private torchPostGeo: THREE.CylinderGeometry;
  private torchCollarGeo: THREE.CylinderGeometry;
  private torchFlameGeo: THREE.OctahedronGeometry;
  private torchPostMat: THREE.MeshStandardMaterial;
  private torchCollarMat: THREE.MeshStandardMaterial;
  private torchFlameShaderMat: THREE.ShaderMaterial;

  private mushStemGeo: THREE.CylinderGeometry;
  private mushCapGeo: THREE.ConeGeometry;
  private mushStemMat: THREE.MeshStandardMaterial;
  private mushCapMat: THREE.MeshStandardMaterial;

  // Phase 2 composite stations & chests
  private stationBaseGeo: THREE.BoxGeometry;
  private stationTopGeo: THREE.BoxGeometry;
  private chestBodyGeo: THREE.BoxGeometry;
  private chestBandGeo: THREE.BoxGeometry;
  private chestClaspGeo: THREE.BoxGeometry;
  private furnaceBodyGeo: THREE.BoxGeometry;
  private furnaceChimneyGeo: THREE.CylinderGeometry;
  private furnaceEmberGeo: THREE.BoxGeometry;
  private anvilGeo: THREE.BoxGeometry;
  private runeCrystalGeo: THREE.OctahedronGeometry;

  private woodDarkMat: THREE.MeshStandardMaterial;
  private woodMidMat: THREE.MeshStandardMaterial;
  private brassMat: THREE.MeshStandardMaterial;
  private stoneFurnaceMat: THREE.MeshStandardMaterial;
  private emberFlameShaderMat: THREE.ShaderMaterial;
  private anvilIronMat: THREE.MeshStandardMaterial;
  private runeEmeraldMat: THREE.MeshStandardMaterial;
  private workbenchTopMat: THREE.MeshStandardMaterial;
  private potBodyGeo: THREE.CylinderGeometry;
  private potBrothGeo: THREE.CylinderGeometry;
  private potIronMat: THREE.MeshStandardMaterial;
  private potBrothMat: THREE.MeshStandardMaterial;

  // Phase 4 Ranching 3D props: FeedingTrough (70) & HardenedSap (71)
  private troughBaseGeo: THREE.BoxGeometry;
  private troughSideGeo: THREE.BoxGeometry;
  private troughEndGeo: THREE.BoxGeometry;
  private troughHayGeo: THREE.BoxGeometry;
  private troughBerryGeo: THREE.SphereGeometry;
  private hayMat: THREE.MeshStandardMaterial;
  private berryMat: THREE.MeshStandardMaterial;

  private sapCoreGeo: THREE.OctahedronGeometry;
  private sapDotGeo: THREE.SphereGeometry;
  private sapAmberMat: THREE.MeshStandardMaterial;

  // Shared additive ground light halo & GPU billboard glow assets
  private haloGeo: THREE.PlaneGeometry;
  private glowQuadGeo: THREE.PlaneGeometry;
  private pulsingHaloMat: THREE.ShaderMaterial | null = null;
  private staticHaloMat: THREE.MeshBasicMaterial | null = null;
  private glowBillboardMat: THREE.ShaderMaterial | null = null;

  // Global InstancedMesh pools for all chunk 3D props (rebuilt only when prop tiles change)
  private allPropPools: DynamicInstancedPool[] = [];
  private torchPostPool: DynamicInstancedPool;
  private torchCollarPool: DynamicInstancedPool;
  private torchFlamePool: DynamicInstancedPool;
  private mushStemPool: DynamicInstancedPool;
  private mushCapPool: DynamicInstancedPool;
  private chestBodyPool: DynamicInstancedPool;
  private chestBandPool: DynamicInstancedPool;
  private brassClaspPool: DynamicInstancedPool;
  private furnaceBodyPool: DynamicInstancedPool;
  private furnaceChimneyPool: DynamicInstancedPool;
  private furnaceEmberPool: DynamicInstancedPool;
  private stationBasePool: DynamicInstancedPool;
  private workbenchTopPool: DynamicInstancedPool;
  private anvilPool: DynamicInstancedPool;
  private runeCrystalPool: DynamicInstancedPool;
  private potBodyPool: DynamicInstancedPool;
  private potBrothPool: DynamicInstancedPool;
  private troughBasePool: DynamicInstancedPool;
  private troughSidePool: DynamicInstancedPool;
  private troughEndPool: DynamicInstancedPool;
  private troughHayPool: DynamicInstancedPool;
  private troughBerryPool: DynamicInstancedPool;
  private sapCorePool: DynamicInstancedPool;
  private sapDotPool: DynamicInstancedPool;
  private pulsingHaloPool: DynamicInstancedPool | null = null;
  private staticHaloPool: DynamicInstancedPool | null = null;
  private glowBillboardPool: DynamicInstancedPool | null = null;

  private atlas: ProceduralAtlasBundle;
  private lighting: LightingSystem;

  constructor(
    atlas: ProceduralAtlasBundle,
    lighting: LightingSystem,
    lightHaloTexture?: THREE.Texture,
    glowSpriteTexture?: THREE.Texture,
  ) {
    this.atlas = atlas;
    this.lighting = lighting;

    this.root.updateMatrix();
    this.root.matrixAutoUpdate = false;
    this.propRoot.updateMatrix();
    this.propRoot.matrixAutoUpdate = false;
    this.root.add(this.propRoot);

    this.haloGeo = new THREE.PlaneGeometry(1, 1);
    this.haloGeo.rotateX(-Math.PI / 2);
    this.glowQuadGeo = new THREE.PlaneGeometry(1, 1);

    if (lightHaloTexture) {
      this.pulsingHaloMat = this.createPulsingHaloMaterial(lightHaloTexture);
      this.staticHaloMat = new THREE.MeshBasicMaterial({
        map: lightHaloTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    }
    if (glowSpriteTexture) {
      this.glowBillboardMat = createInstancedBillboardGlowMaterial(glowSpriteTexture, 1.0);
    }

    this.groundGeoBase = new THREE.PlaneGeometry(1, 1);
    this.groundGeoBase.rotateX(-Math.PI / 2);

    // 4-face camera-culled wall geometry (omits invisible -Y bottom and -Z back faces: -33% tris/verts)
    this.wallGeoBase = createCulledWallGeometry(WALL_HEIGHT);

    this.overlayGeoBase = new THREE.PlaneGeometry(1, 1);
    this.overlayGeoBase.rotateX(-Math.PI / 2);

    this.groundMaterial = this.createGroundShaderMaterial();
    this.wallMaterial = this.createWallShaderMaterial();
    this.overlayMaterial = this.createOverlayShaderMaterial();

    this.torchPostGeo = new THREE.CylinderGeometry(0.065, 0.085, 0.56, 6);
    this.torchCollarGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.1, 6);
    this.torchFlameGeo = new THREE.OctahedronGeometry(0.15, 0);
    this.torchPostMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.88 });
    this.torchCollarMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.35,
      metalness: 0.72,
    });
    this.torchFlameShaderMat = this.createFlameShaderMaterial(0xffb332);

    this.mushStemGeo = new THREE.CylinderGeometry(0.06, 0.08, 0.24, 6);
    this.mushCapGeo = new THREE.ConeGeometry(0.24, 0.18, 7);
    this.mushStemMat = new THREE.MeshStandardMaterial({ color: 0xd6d3c9, roughness: 0.85 });
    this.mushCapMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.9,
      roughness: 0.28,
    });

    this.stationBaseGeo = new THREE.BoxGeometry(0.84, 0.42, 0.76);
    this.stationTopGeo = new THREE.BoxGeometry(0.9, 0.12, 0.82);
    this.chestBodyGeo = new THREE.BoxGeometry(0.76, 0.52, 0.62);
    this.chestBandGeo = new THREE.BoxGeometry(0.8, 0.1, 0.66);
    this.chestClaspGeo = new THREE.BoxGeometry(0.14, 0.16, 0.08);
    this.furnaceBodyGeo = new THREE.BoxGeometry(0.82, 0.68, 0.78);
    this.furnaceChimneyGeo = new THREE.CylinderGeometry(0.14, 0.18, 0.36, 6);
    this.furnaceEmberGeo = new THREE.BoxGeometry(0.4, 0.28, 0.08);
    this.anvilGeo = new THREE.BoxGeometry(0.54, 0.24, 0.34);
    this.runeCrystalGeo = new THREE.OctahedronGeometry(0.12, 0);

    this.woodDarkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a1e, roughness: 0.86 });
    this.woodMidMat = new THREE.MeshStandardMaterial({ color: 0x9c6638, roughness: 0.78 });
    this.brassMat = new THREE.MeshStandardMaterial({ color: 0xc29346, roughness: 0.28, metalness: 0.8 });
    this.stoneFurnaceMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.82 });
    this.emberFlameShaderMat = this.createFlameShaderMaterial(0xff5a12);
    this.anvilIronMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.32, metalness: 0.75 });
    this.runeEmeraldMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 0.85,
      roughness: 0.2,
    });
    this.workbenchTopMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.36,
      metalness: 0.45,
    });
    this.potBodyGeo = new THREE.CylinderGeometry(0.36, 0.3, 0.42, 10);
    this.potBrothGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.06, 10);
    this.potIronMat = new THREE.MeshStandardMaterial({
      color: 0x262d38,
      roughness: 0.42,
      metalness: 0.72,
    });
    this.potBrothMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0xea580c,
      emissiveIntensity: 0.75,
      roughness: 0.22,
    });

    // FeedingTrough (OverlayId 70) shared assets
    this.troughBaseGeo = new THREE.BoxGeometry(0.84, 0.12, 0.56);
    this.troughSideGeo = new THREE.BoxGeometry(0.86, 0.28, 0.08);
    this.troughEndGeo = new THREE.BoxGeometry(0.08, 0.28, 0.52);
    this.troughHayGeo = new THREE.BoxGeometry(0.66, 0.16, 0.38);
    this.troughBerryGeo = new THREE.SphereGeometry(0.065, 6, 6);
    this.hayMat = new THREE.MeshStandardMaterial({ color: 0xd9a841, roughness: 0.88 });
    this.berryMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0x9f1239,
      emissiveIntensity: 0.35,
      roughness: 0.35,
    });

    // HardenedSap (OverlayId 71) shared assets
    this.sapCoreGeo = new THREE.OctahedronGeometry(0.22, 0);
    this.sapDotGeo = new THREE.SphereGeometry(0.11, 7, 6);
    this.sapAmberMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.65,
      roughness: 0.2,
      metalness: 0.15,
    });

    // Initialize global InstancedMesh prop pools
    const addPool = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      cap: number,
      useColor = false,
      renderOrder = 0,
    ) => {
      const pool = new DynamicInstancedPool(this.propRoot, geo, mat, {
        initialCapacity: cap,
        useColor,
        renderOrder,
        frustumCulled: false,
      });
      this.allPropPools.push(pool);
      return pool;
    };

    this.torchPostPool = addPool(this.torchPostGeo, this.torchPostMat, 64);
    this.torchCollarPool = addPool(this.torchCollarGeo, this.torchCollarMat, 64);
    this.torchFlamePool = addPool(this.torchFlameGeo, this.torchFlameShaderMat, 64);
    this.mushStemPool = addPool(this.mushStemGeo, this.mushStemMat, 64);
    this.mushCapPool = addPool(this.mushCapGeo, this.mushCapMat, 64);
    this.chestBodyPool = addPool(this.chestBodyGeo, this.woodMidMat, 32);
    this.chestBandPool = addPool(this.chestBandGeo, this.brassMat, 32);
    this.brassClaspPool = addPool(this.chestClaspGeo, this.brassMat, 32);
    this.furnaceBodyPool = addPool(this.furnaceBodyGeo, this.stoneFurnaceMat, 16);
    this.furnaceChimneyPool = addPool(this.furnaceChimneyGeo, this.stoneFurnaceMat, 16);
    this.furnaceEmberPool = addPool(this.furnaceEmberGeo, this.emberFlameShaderMat, 16);
    this.stationBasePool = addPool(this.stationBaseGeo, this.woodDarkMat, 16);
    this.workbenchTopPool = addPool(this.stationTopGeo, this.workbenchTopMat, 16, true);
    this.anvilPool = addPool(this.anvilGeo, this.anvilIronMat, 8);
    this.runeCrystalPool = addPool(this.runeCrystalGeo, this.runeEmeraldMat, 8);
    this.potBodyPool = addPool(this.potBodyGeo, this.potIronMat, 8);
    this.potBrothPool = addPool(this.potBrothGeo, this.potBrothMat, 8);
    this.troughBasePool = addPool(this.troughBaseGeo, this.woodDarkMat, 16);
    this.troughSidePool = addPool(this.troughSideGeo, this.woodMidMat, 32);
    this.troughEndPool = addPool(this.troughEndGeo, this.woodDarkMat, 32);
    this.troughHayPool = addPool(this.troughHayGeo, this.hayMat, 16);
    this.troughBerryPool = addPool(this.troughBerryGeo, this.berryMat, 48);
    this.sapCorePool = addPool(this.sapCoreGeo, this.sapAmberMat, 16);
    this.sapDotPool = addPool(this.sapDotGeo, this.sapAmberMat, 32);

    if (this.pulsingHaloMat) {
      this.pulsingHaloPool = addPool(this.haloGeo, this.pulsingHaloMat, 64, true, 2);
    }
    if (this.staticHaloMat) {
      this.staticHaloPool = addPool(this.haloGeo, this.staticHaloMat, 32, true, 2);
    }
    if (this.glowBillboardMat) {
      this.glowBillboardPool = addPool(this.glowQuadGeo, this.glowBillboardMat, 64, true, 6);
    }
  }

  private createFlameShaderMaterial(colorHex: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.lighting.uniforms.uTime,
        uColor: { value: new THREE.Color(colorHex) },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;

        void main() {
          vec3 instPos = instanceMatrix[3].xyz;
          float flicker = 0.88 + sin(uTime * 14.0 + instPos.x * 3.1) * 0.14;
          float flickerY = 0.92 + cos(uTime * 19.0 + instPos.z) * 0.18;
          float angle = uTime * 2.2;
          float c = cos(angle);
          float s = sin(angle);

          vec3 p = vec3(position.x * flicker, position.y * flickerY, position.z * flicker);
          vec3 rotP = vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(rotP, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        void main() {
          gl_FragColor = vec4(uColor, 1.0);
        }
      `,
    });
  }

  private createPulsingHaloMaterial(texture: THREE.Texture): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uMap: { value: texture },
        uTime: this.lighting.uniforms.uTime,
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vTint;

        void main() {
          vUv = uv;
          #ifdef USE_INSTANCING_COLOR
            vTint = instanceColor;
          #else
            vTint = vec3(1.0);
          #endif
          vec3 instPos = instanceMatrix[3].xyz;
          float pulse = 0.94 + sin(uTime * 9.5 + instPos.x * 2.3 + instPos.z * 1.7) * 0.08;
          vec3 scaledPos = position * pulse;
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(scaledPos, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying vec3 vTint;

        void main() {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < 0.004) discard;
          gl_FragColor = vec4(tex.rgb * vTint, tex.a);
        }
      `,
    });
  }

  /**
   * Streamlined ground shader: drops unused aUvFront/aUvOverlay attributes and
   * guards trig pulse behind vEmissive > 0 (skipping trig on non-lava floors).
   */
  private createGroundShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: this.atlas.texture },
        uLightMap: this.lighting.uniforms.uLightMap,
        uLightOrigin: this.lighting.uniforms.uLightOrigin,
        uLightSize: this.lighting.uniforms.uLightSize,
        uTime: this.lighting.uniforms.uTime,
      },
      vertexShader: /* glsl */ `
        attribute vec4 aUvTop;
        attribute float aEmissive;

        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec3 vWorldPos;
        varying float vEmissive;

        void main() {
          vLocalUv = uv;
          vUvTop = aUvTop;
          vEmissive = aEmissive;
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uAtlas;
        uniform sampler2D uLightMap;
        uniform vec2 uLightOrigin;
        uniform float uLightSize;
        uniform float uTime;

        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec3 vWorldPos;
        varying float vEmissive;

        void main() {
          vec2 atlasUv = mix(vUvTop.xy, vUvTop.zw, vLocalUv);
          vec4 tex = texture2D(uAtlas, atlasUv);

          // Sample wall-occluded dynamic lightmap in world XZ space
          vec2 lmUv = (vWorldPos.xz - uLightOrigin) / uLightSize;
          vec3 light = vec3(0.032, 0.038, 0.064);
          if (lmUv.x >= 0.0 && lmUv.x <= 1.0 && lmUv.y >= 0.0 && lmUv.y <= 1.0) {
            vec3 rawLight = texture2D(uLightMap, lmUv).rgb;
            vec3 curved = pow(max(rawLight, vec3(0.0)), vec3(1.12));
            light = max(vec3(0.028, 0.034, 0.056), curved * 2.48);
          }

          vec3 litColor = tex.rgb * light;
          if (vEmissive > 0.0) {
            float pulse = 0.7 + 0.3 * sin(uTime * 3.8 + vWorldPos.x * 1.9 + vWorldPos.z * 2.3);
            litColor += tex.rgb * (vEmissive * 0.85 * pulse);
          }

          // Filmic shoulder keeping overlapping torchlight warm & golden without blowing out
          litColor = litColor / (1.0 + litColor * 0.24);
          gl_FragColor = vec4(litColor, 1.0);
        }
      `,
    });
  }

  private createWallShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: this.atlas.texture },
        uLightMap: this.lighting.uniforms.uLightMap,
        uLightOrigin: this.lighting.uniforms.uLightOrigin,
        uLightSize: this.lighting.uniforms.uLightSize,
        uTime: this.lighting.uniforms.uTime,
      },
      vertexShader: /* glsl */ `
        attribute vec4 aUvTop;
        attribute vec4 aUvFront;
        attribute vec4 aUvOverlay;
        attribute float aEmissive;

        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec4 vUvFront;
        varying vec4 vUvOverlay;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vEmissive;

        void main() {
          vLocalUv = uv;
          vUvTop = aUvTop;
          vUvFront = aUvFront;
          vUvOverlay = aUvOverlay;
          vEmissive = aEmissive;
          vNormal = normal;
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uAtlas;
        uniform sampler2D uLightMap;
        uniform vec2 uLightOrigin;
        uniform float uLightSize;
        uniform float uTime;

        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec4 vUvFront;
        varying vec4 vUvOverlay;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vEmissive;

        void main() {
          bool isTopFace = vNormal.y > 0.5;
          vec4 rect = isTopFace ? vUvTop : vUvFront;
          vec2 atlasUv = mix(rect.xy, rect.zw, vLocalUv);
          vec4 tex = texture2D(uAtlas, atlasUv);

          // Blend ore vein or fracture crack overlay cleanly
          float oreGlow = 0.0;
          if (vUvOverlay.z > 0.0) {
            vec2 ovUv = mix(vUvOverlay.xy, vUvOverlay.zw, vLocalUv);
            vec4 ovTex = texture2D(uAtlas, ovUv);
            if (ovTex.a > 0.1) {
              tex.rgb = mix(tex.rgb, ovTex.rgb, ovTex.a);
              oreGlow = vEmissive * ovTex.a;
            }
          }

          // Sample wall-occluded dynamic lightmap in world XZ space
          vec2 lmUv = (vWorldPos.xz - uLightOrigin) / uLightSize;
          vec3 light = vec3(0.032, 0.038, 0.064);
          if (lmUv.x >= 0.0 && lmUv.x <= 1.0 && lmUv.y >= 0.0 && lmUv.y <= 1.0) {
            vec3 rawLight = texture2D(uLightMap, lmUv).rgb;
            vec3 curved = pow(max(rawLight, vec3(0.0)), vec3(1.12));
            light = max(vec3(0.028, 0.034, 0.056), curved * 2.48);
          }

          // Directional shading + vertical wall AO/top bevel for crisp 2.5D relief
          float faceShade;
          if (isTopFace) {
            faceShade = 1.16;
            float edge = min(min(vLocalUv.x, 1.0 - vLocalUv.x), min(vLocalUv.y, 1.0 - vLocalUv.y));
            faceShade += smoothstep(0.14, 0.0, edge) * 0.1;
          } else if (vNormal.z > 0.5) {
            float aoBottom = mix(0.68, 1.05, smoothstep(0.0, 0.48, vLocalUv.y));
            float topRim = smoothstep(0.84, 1.0, vLocalUv.y) * 0.14;
            faceShade = 0.94 * aoBottom + topRim;
          } else {
            float aoBottom = mix(0.66, 1.02, smoothstep(0.0, 0.48, vLocalUv.y));
            faceShade = 0.72 * aoBottom;
          }

          vec3 litColor = tex.rgb * light * faceShade;
          if (oreGlow > 0.0) {
            float pulse = 0.7 + 0.3 * sin(uTime * 3.8 + vWorldPos.x * 1.9 + vWorldPos.z * 2.3);
            float sparkle = pow(max(0.0, sin(uTime * 2.9 + vWorldPos.x * 4.3 - vWorldPos.z * 3.7)), 6.0);
            litColor += tex.rgb * (oreGlow * (0.95 * pulse + 0.55 * sparkle));
          }

          // Filmic shoulder keeping overlapping torchlight warm & golden without blowing out
          litColor = litColor / (1.0 + litColor * 0.24);
          gl_FragColor = vec4(litColor, 1.0);
        }
      `,
    });
  }

  private createOverlayShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      uniforms: {
        uAtlas: { value: this.atlas.texture },
        uLightMap: this.lighting.uniforms.uLightMap,
        uLightOrigin: this.lighting.uniforms.uLightOrigin,
        uLightSize: this.lighting.uniforms.uLightSize,
      },
      vertexShader: /* glsl */ `
        attribute vec4 aUvTop;
        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec3 vWorldPos;

        void main() {
          vLocalUv = uv;
          vUvTop = aUvTop;
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uAtlas;
        uniform sampler2D uLightMap;
        uniform vec2 uLightOrigin;
        uniform float uLightSize;

        varying vec2 vLocalUv;
        varying vec4 vUvTop;
        varying vec3 vWorldPos;

        void main() {
          vec2 atlasUv = mix(vUvTop.xy, vUvTop.zw, vLocalUv);
          vec4 tex = texture2D(uAtlas, atlasUv);
          if (tex.a < 0.15) discard;
          vec2 lmUv = (vWorldPos.xz - uLightOrigin) / uLightSize;
          vec3 light = vec3(0.04, 0.045, 0.07);
          if (lmUv.x >= 0.0 && lmUv.x <= 1.0 && lmUv.y >= 0.0 && lmUv.y <= 1.0) {
            vec3 rawLight = texture2D(uLightMap, lmUv).rgb;
            light = max(vec3(0.032, 0.038, 0.06), pow(max(rawLight, vec3(0.0)), vec3(1.12)) * 2.48);
          }
          vec3 col = tex.rgb * light;
          col = col / (1.0 + col * 0.24);
          gl_FragColor = vec4(col, tex.a);
        }
      `,
    });
  }

  private pushUnit(pool: DynamicInstancedPool, x: number, y: number, z: number, color?: THREE.Color): void {
    _pos.set(x, y, z);
    _quat.identity();
    _scale.set(1, 1, 1);
    _mat4.compose(_pos, _quat, _scale);
    pool.push(_mat4, color);
  }

  private pushScaled(
    pool: DynamicInstancedPool,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    color?: THREE.Color,
  ): void {
    _pos.set(x, y, z);
    _quat.identity();
    _scale.set(sx, sy, sz);
    _mat4.compose(_pos, _quat, _scale);
    pool.push(_mat4, color);
  }

  private rebuildPropPools(): void {
    this.propsDirty = false;
    this.animatedRunes.length = 0;

    for (let i = 0; i < this.allPropPools.length; i++) {
      this.allPropPools[i].reset();
    }

    for (const chunkVis of this.visuals.values()) {
      const sectors = chunkVis.sectors;
      for (let s = 0; s < sectors.length; s++) {
        const records = sectors[s].propRecords;
        for (let r = 0; r < records.length; r++) {
          const rec = records[r];
          const cx = rec.wx + 0.5;
          const cz = rec.wz + 0.5;
          const ov = rec.overlayId;

          if (ov === OverlayId.Torch) {
            this.pushUnit(this.torchPostPool, cx, 0.28, cz);
            this.pushUnit(this.torchCollarPool, cx, 0.54, cz);
            this.pushUnit(this.torchFlamePool, cx, 0.72, cz);
            if (this.pulsingHaloPool) {
              this.pushScaled(this.pulsingHaloPool, cx, 0.045, cz, 6.2, 6.2, 6.2, _torchHaloTint);
            }
            if (this.glowBillboardPool) {
              this.pushScaled(this.glowBillboardPool, cx, 0.76, cz, 1.25, 1.25, 1.25, _torchGlowTint);
            }
          } else if (ov === OverlayId.GlowMushroom) {
            this.pushUnit(this.mushStemPool, cx - 0.1, 0.12, cz + 0.06);
            this.pushUnit(this.mushCapPool, cx - 0.1, 0.28, cz + 0.06);
            this.pushScaled(this.mushStemPool, cx + 0.14, 0.09, cz - 0.1, 0.72, 0.72, 0.72);
            this.pushScaled(this.mushCapPool, cx + 0.14, 0.2, cz - 0.1, 0.72, 0.72, 0.72);
            if (this.staticHaloPool) {
              this.pushScaled(this.staticHaloPool, cx, 0.04, cz, 3.0, 3.0, 3.0, _mushroomHaloTint);
            }
          } else if (ov === OverlayId.WoodenChest) {
            this.pushUnit(this.chestBodyPool, cx, 0.26, cz);
            this.pushUnit(this.chestBandPool, cx, 0.36, cz);
            this.pushUnit(this.brassClaspPool, cx, 0.32, cz + 0.32);
          } else if (ov === OverlayId.Furnace) {
            this.pushUnit(this.furnaceBodyPool, cx, 0.34, cz);
            this.pushUnit(this.furnaceChimneyPool, cx - 0.18, 0.82, cz - 0.14);
            this.pushUnit(this.furnaceEmberPool, cx, 0.22, cz + 0.38);
            if (this.pulsingHaloPool) {
              this.pushScaled(this.pulsingHaloPool, cx, 0.045, cz + 0.45, 3.2, 3.2, 3.2, _emberHaloTint);
            }
            if (this.glowBillboardPool) {
              this.pushScaled(this.glowBillboardPool, cx, 0.28, cz + 0.48, 0.95, 0.95, 0.95, _emberGlowTint);
            }
          } else if (ov === OverlayId.ReinforceBench) {
            this.pushUnit(this.stationBasePool, cx, 0.21, cz);
            this.pushUnit(this.anvilPool, cx - 0.08, 0.52, cz);
            const runeIdx = this.runeCrystalPool.count;
            this.pushUnit(this.runeCrystalPool, cx + 0.24, 0.62, cz);
            this.animatedRunes.push({ index: runeIdx, x: cx + 0.24, y: 0.62, z: cz });
            if (this.pulsingHaloPool) {
              this.pushScaled(this.pulsingHaloPool, cx, 0.045, cz, 2.6, 2.6, 2.6, _runeHaloTint);
            }
            if (this.glowBillboardPool) {
              this.pushScaled(this.glowBillboardPool, cx + 0.24, 0.64, cz, 0.75, 0.75, 0.75, _runeGlowTint);
            }
          } else if (ov >= OverlayId.WorkbenchBasic && ov <= OverlayId.WorkbenchSolar) {
            const ovDef = getOverlayDef(ov);
            _color.set(ovDef?.baseHex ?? '#a87744');
            this.pushUnit(this.stationBasePool, cx, 0.21, cz);
            this.pushUnit(this.workbenchTopPool, cx, 0.48, cz, _color);
            this.pushUnit(this.brassClaspPool, cx - 0.25, 0.56, cz + 0.24);
          } else if (ov === OverlayId.CookingPot) {
            this.pushScaled(this.furnaceEmberPool, cx, 0.08, cz, 1.1, 0.5, 2.2);
            this.pushUnit(this.potBodyPool, cx, 0.34, cz);
            this.pushUnit(this.potBrothPool, cx, 0.54, cz);
            if (this.pulsingHaloPool) {
              this.pushScaled(this.pulsingHaloPool, cx, 0.045, cz, 3.0, 3.0, 3.0, _emberHaloTint);
            }
            if (this.glowBillboardPool) {
              this.pushScaled(this.glowBillboardPool, cx, 0.22, cz, 0.9, 0.9, 0.9, _emberGlowTint);
            }
          } else if (ov === OverlayId.FeedingTrough) {
            this.pushUnit(this.troughBasePool, cx, 0.08, cz);
            this.pushUnit(this.troughSidePool, cx, 0.2, cz + 0.24);
            this.pushUnit(this.troughSidePool, cx, 0.2, cz - 0.24);
            this.pushUnit(this.troughEndPool, cx - 0.39, 0.2, cz);
            this.pushUnit(this.troughEndPool, cx + 0.39, 0.2, cz);
            this.pushUnit(this.troughHayPool, cx, 0.22, cz);
            this.pushUnit(this.troughBerryPool, cx - 0.18, 0.33, cz + 0.05);
            this.pushUnit(this.troughBerryPool, cx + 0.14, 0.34, cz - 0.04);
            this.pushUnit(this.troughBerryPool, cx + 0.02, 0.32, cz + 0.08);
          } else if (ov === OverlayId.HardenedSap) {
            _pos.set(cx, 0.22, cz);
            _euler.set(0.15, 0.4, -0.1);
            _quat.setFromEuler(_euler);
            _scale.set(1.05, 1.35, 0.95);
            _mat4.compose(_pos, _quat, _scale);
            this.sapCorePool.push(_mat4);
            this.pushUnit(this.sapDotPool, cx - 0.18, 0.11, cz + 0.14);
            this.pushScaled(this.sapDotPool, cx + 0.19, 0.12, cz - 0.11, 0.82, 0.82, 0.82);
          }
        }
      }
    }

    for (let i = 0; i < this.allPropPools.length; i++) {
      this.allPropPools[i].flush();
    }
  }

  private allocateSector(chunk: ChunkData, sx: number, sy: number, chunkGroup: THREE.Group): SectorVisual {
    const startX = chunk.cx * CHUNK_SIZE + sx * SECTOR_SIZE;
    const startY = chunk.cy * CHUNK_SIZE + sy * SECTOR_SIZE;
    const boundingSphere = new THREE.Sphere(
      new THREE.Vector3(startX + SECTOR_SIZE * 0.5, 0.4, startY + SECTOR_SIZE * 0.5),
      SECTOR_SIZE * 1.15,
    );

    const sectorGroup = new THREE.Group();
    sectorGroup.updateMatrix();
    sectorGroup.matrixAutoUpdate = false;

    // 1. Ground InstancedMesh (only emits unoccluded floor tiles; streamlined attributes)
    const groundGeo = this.groundGeoBase.clone();
    const gUvTop = new Float32Array(SECTOR_TILES * 4);
    const gEmissive = new Float32Array(SECTOR_TILES);
    groundGeo.setAttribute('aUvTop', new THREE.InstancedBufferAttribute(gUvTop, 4));
    groundGeo.setAttribute('aEmissive', new THREE.InstancedBufferAttribute(gEmissive, 1));
    const groundMesh = new THREE.InstancedMesh(groundGeo, this.groundMaterial, SECTOR_TILES);
    groundMesh.boundingSphere = boundingSphere.clone();
    groundMesh.frustumCulled = true;
    groundMesh.count = 0;
    groundMesh.visible = false;
    groundMesh.updateMatrix();
    groundMesh.matrixAutoUpdate = false;
    sectorGroup.add(groundMesh);

    // 2. Wall InstancedMesh (4-face culled geometry, persistent capacity 256)
    const wallGeo = this.wallGeoBase.clone();
    const wUvTop = new Float32Array(SECTOR_TILES * 4);
    const wUvFront = new Float32Array(SECTOR_TILES * 4);
    const wUvOverlay = new Float32Array(SECTOR_TILES * 4);
    const wEmissive = new Float32Array(SECTOR_TILES);
    wallGeo.setAttribute('aUvTop', new THREE.InstancedBufferAttribute(wUvTop, 4));
    wallGeo.setAttribute('aUvFront', new THREE.InstancedBufferAttribute(wUvFront, 4));
    wallGeo.setAttribute('aUvOverlay', new THREE.InstancedBufferAttribute(wUvOverlay, 4));
    wallGeo.setAttribute('aEmissive', new THREE.InstancedBufferAttribute(wEmissive, 1));
    const wallMesh = new THREE.InstancedMesh(wallGeo, this.wallMaterial, SECTOR_TILES);
    wallMesh.boundingSphere = boundingSphere.clone();
    wallMesh.frustumCulled = true;
    wallMesh.count = 0;
    wallMesh.visible = false;
    wallMesh.updateMatrix();
    wallMesh.matrixAutoUpdate = false;
    sectorGroup.add(wallMesh);

    // 3. Bridge Overlay InstancedMesh (persistent capacity 256, count updated in-place)
    const ovGeo = this.overlayGeoBase.clone();
    const bUvTop = new Float32Array(SECTOR_TILES * 4);
    ovGeo.setAttribute('aUvTop', new THREE.InstancedBufferAttribute(bUvTop, 4));
    const overlayMesh = new THREE.InstancedMesh(ovGeo, this.overlayMaterial, SECTOR_TILES);
    overlayMesh.boundingSphere = boundingSphere.clone();
    overlayMesh.frustumCulled = true;
    overlayMesh.count = 0;
    overlayMesh.visible = false;
    overlayMesh.updateMatrix();
    overlayMesh.matrixAutoUpdate = false;
    sectorGroup.add(overlayMesh);

    chunkGroup.add(sectorGroup);
    return {
      group: sectorGroup,
      groundMesh,
      gUvTop,
      gEmissive,
      wallMesh,
      wUvTop,
      wUvFront,
      wUvOverlay,
      wEmissive,
      overlayMesh,
      bUvTop,
      propRecords: [],
      propSignature: '',
    };
  }

  private updateSector(chunk: ChunkData, sx: number, sy: number, sector: SectorVisual): void {
    const startX = chunk.cx * CHUNK_SIZE + sx * SECTOR_SIZE;
    const startY = chunk.cy * CHUNK_SIZE + sy * SECTOR_SIZE;
    const localStartX = sx * SECTOR_SIZE;
    const localStartY = sy * SECTOR_SIZE;

    // Lightweight signature of composite 3D prop tiles so wall damage ticks skip prop rebuilds
    let propSig = '';
    for (let dy = 0; dy < SECTOR_SIZE; dy++) {
      const rowBase = (localStartY + dy) * CHUNK_SIZE + localStartX;
      for (let dx = 0; dx < SECTOR_SIZE; dx++) {
        const cell = chunk.cells[rowBase + dx];
        if (getWallId(cell) === WallId.None) {
          const ov = getOverlayId(cell);
          if (ov !== OverlayId.None && ov !== OverlayId.WoodBridge) {
            propSig += `${dx},${dy}:${ov};`;
          }
        }
      }
    }
    const rebuildProps = propSig !== sector.propSignature;
    if (rebuildProps) {
      sector.propSignature = propSig;
      sector.propRecords.length = 0;
      this.propsDirty = true;
    }

    const { gUvTop, gEmissive, wUvTop, wUvFront, wUvOverlay, wEmissive, bUvTop } = sector;
    wUvOverlay.fill(0);
    wEmissive.fill(0);

    let gi = 0;
    let wi = 0;
    let bi = 0;
    _quat.identity();
    _scale.set(1, 1, 1);

    for (let dy = 0; dy < SECTOR_SIZE; dy++) {
      const wz = startY + dy;
      for (let dx = 0; dx < SECTOR_SIZE; dx++) {
        const wx = startX + dx;
        const cell = chunk.cells[localIndex(localStartX + dx, localStartY + dy)];
        const groundId = getGroundId(cell);
        const wallId = getWallId(cell);
        const overlayId = getOverlayId(cell);
        const damageStage = getDamageStage(cell);

        // Skip ground quads hidden underneath solid walls (~50-70% overdraw & vertex savings)
        if (shouldEmitGroundInstance(wallId)) {
          const groundDef = getGroundDef(groundId);
          const gRect = this.atlas.getUvRect(groundDef.atlasTile);
          const groundY =
            groundId === GroundId.Void ? -0.45 : groundDef.isWater || groundDef.isLava ? -0.1 : 0;
          _pos.set(wx + 0.5, groundY, wz + 0.5);
          _mat4.compose(_pos, _quat, _scale);
          sector.groundMesh.setMatrixAt(gi, _mat4);
          gUvTop.set(gRect, gi * 4);
          gEmissive[gi] = groundDef.isLava ? 1.0 : 0.0;
          gi++;

          if (overlayId === OverlayId.WoodBridge) {
            const bridgeDef = getOverlayDef(OverlayId.WoodBridge)!;
            _pos.set(wx + 0.5, 0.025, wz + 0.5);
            _mat4.compose(_pos, _quat, _scale);
            sector.overlayMesh.setMatrixAt(bi, _mat4);
            bUvTop.set(this.atlas.getUvRect(bridgeDef.atlasTile), bi * 4);
            bi++;
          } else if (rebuildProps && overlayId !== OverlayId.None) {
            sector.propRecords.push({ wx, wz, overlayId });
          }
        } else {
          const wallDef = getWallDef(wallId);
          if (wallDef) {
            _pos.set(wx + 0.5, WALL_HEIGHT * 0.5, wz + 0.5);
            _mat4.compose(_pos, _quat, _scale);
            sector.wallMesh.setMatrixAt(wi, _mat4);
            wUvTop.set(this.atlas.getUvRect(wallDef.atlasTop), wi * 4);
            wUvFront.set(this.atlas.getUvRect(wallDef.atlasFront), wi * 4);

            if (damageStage > 0) {
              wUvOverlay.set(this.atlas.getUvRect(69 + damageStage), wi * 4);
              wEmissive[wi] = 0;
            } else if (overlayId !== OverlayId.None) {
              const ovDef = getOverlayDef(overlayId);
              if (ovDef?.isOre) {
                wUvOverlay.set(this.atlas.getUvRect(ovDef.atlasTile), wi * 4);
                wEmissive[wi] = 1.0;
              }
            }
            wi++;
          }
        }
      }
    }

    // Upload only active instance ranges
    sector.groundMesh.count = gi;
    sector.groundMesh.visible = gi > 0;
    if (gi > 0) {
      sector.groundMesh.instanceMatrix.needsUpdate = true;
      (sector.groundMesh.geometry.getAttribute('aUvTop') as THREE.BufferAttribute).needsUpdate = true;
      (sector.groundMesh.geometry.getAttribute('aEmissive') as THREE.BufferAttribute).needsUpdate = true;
    }

    sector.wallMesh.count = wi;
    sector.wallMesh.visible = wi > 0;
    if (wi > 0) {
      sector.wallMesh.instanceMatrix.needsUpdate = true;
      (sector.wallMesh.geometry.getAttribute('aUvTop') as THREE.BufferAttribute).needsUpdate = true;
      (sector.wallMesh.geometry.getAttribute('aUvFront') as THREE.BufferAttribute).needsUpdate = true;
      (sector.wallMesh.geometry.getAttribute('aUvOverlay') as THREE.BufferAttribute).needsUpdate = true;
      (sector.wallMesh.geometry.getAttribute('aEmissive') as THREE.BufferAttribute).needsUpdate = true;
    }

    sector.overlayMesh.count = bi;
    sector.overlayMesh.visible = bi > 0;
    if (bi > 0) {
      sector.overlayMesh.instanceMatrix.needsUpdate = true;
      (sector.overlayMesh.geometry.getAttribute('aUvTop') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public syncChunk(chunk: ChunkData): void {
    let visual = this.visuals.get(chunk.key);
    let mask = chunk.dirtySectorMask ?? 0xffff;

    if (!visual) {
      const group = new THREE.Group();
      group.updateMatrix();
      group.matrixAutoUpdate = false;
      const sectors: SectorVisual[] = [];
      for (let sy = 0; sy < SECTORS_PER_AXIS; sy++) {
        for (let sx = 0; sx < SECTORS_PER_AXIS; sx++) {
          sectors.push(this.allocateSector(chunk, sx, sy, group));
        }
      }
      this.root.add(group);
      visual = { group, sectors };
      this.visuals.set(chunk.key, visual);
      mask = 0xffff;
    } else if (mask === 0) {
      mask = 0xffff;
    }

    for (let sy = 0; sy < SECTORS_PER_AXIS; sy++) {
      for (let sx = 0; sx < SECTORS_PER_AXIS; sx++) {
        const idx = sy * SECTORS_PER_AXIS + sx;
        if (((mask >> idx) & 1) === 0) continue;
        this.updateSector(chunk, sx, sy, visual.sectors[idx]);
      }
    }

    if (this.propsDirty) {
      this.rebuildPropPools();
    }

    chunk.dirtyMesh = false;
    chunk.dirtySectorMask = 0;
  }

  public animateProps(elapsedSec: number): void {
    if (this.propsDirty) {
      this.rebuildPropPools();
    }
    // Torch flames, furnace embers, and all pulsing ground halos animate 100% on GPU via uTime.
    // Only reinforce bench emerald crystals (PBR material, typically 0-4 in world) animate here.
    const runes = this.animatedRunes;
    if (runes.length === 0) return;
    _quat.setFromAxisAngle(_upAxis, elapsedSec * 2.2);
    for (let i = 0; i < runes.length; i++) {
      const entry = runes[i];
      const flicker = 0.88 + Math.sin(elapsedSec * 14 + entry.x * 3.1) * 0.14;
      const flickerY = 0.92 + Math.cos(elapsedSec * 19 + entry.z) * 0.18;
      _pos.set(entry.x, entry.y, entry.z);
      _scale.set(flicker, flickerY, flicker);
      _mat4.compose(_pos, _quat, _scale);
      this.runeCrystalPool.mesh.setMatrixAt(entry.index, _mat4);
    }
    this.runeCrystalPool.mesh.instanceMatrix.needsUpdate = true;
  }

  public removeChunk(key: string): void {
    const existing = this.visuals.get(key);
    if (!existing) return;
    this.root.remove(existing.group);
    for (const s of existing.sectors) {
      if (s.propRecords.length > 0) {
        this.propsDirty = true;
      }
      s.groundMesh.geometry.dispose();
      s.groundMesh.dispose();
      s.wallMesh.geometry.dispose();
      s.wallMesh.dispose();
      s.overlayMesh.geometry.dispose();
      s.overlayMesh.dispose();
    }
    this.visuals.delete(key);
  }

  public clearAll(): void {
    for (const key of Array.from(this.visuals.keys())) {
      this.removeChunk(key);
    }
    if (this.propsDirty) {
      this.rebuildPropPools();
    }
  }

  public dispose(): void {
    this.clearAll();
    for (let i = 0; i < this.allPropPools.length; i++) {
      this.allPropPools[i].dispose();
    }
    this.allPropPools.length = 0;
    this.animatedRunes.length = 0;

    this.groundGeoBase.dispose();
    this.wallGeoBase.dispose();
    this.overlayGeoBase.dispose();
    this.groundMaterial.dispose();
    this.wallMaterial.dispose();
    this.overlayMaterial.dispose();
    this.torchPostGeo.dispose();
    this.torchCollarGeo.dispose();
    this.torchFlameGeo.dispose();
    this.torchPostMat.dispose();
    this.torchCollarMat.dispose();
    this.torchFlameShaderMat.dispose();
    this.mushStemGeo.dispose();
    this.mushCapGeo.dispose();
    this.mushStemMat.dispose();
    this.mushCapMat.dispose();
    this.stationBaseGeo.dispose();
    this.stationTopGeo.dispose();
    this.chestBodyGeo.dispose();
    this.chestBandGeo.dispose();
    this.chestClaspGeo.dispose();
    this.furnaceBodyGeo.dispose();
    this.furnaceChimneyGeo.dispose();
    this.furnaceEmberGeo.dispose();
    this.anvilGeo.dispose();
    this.runeCrystalGeo.dispose();
    this.woodDarkMat.dispose();
    this.woodMidMat.dispose();
    this.brassMat.dispose();
    this.stoneFurnaceMat.dispose();
    this.emberFlameShaderMat.dispose();
    this.anvilIronMat.dispose();
    this.runeEmeraldMat.dispose();
    this.workbenchTopMat.dispose();
    this.potBodyGeo.dispose();
    this.potBrothGeo.dispose();
    this.potIronMat.dispose();
    this.potBrothMat.dispose();
    this.troughBaseGeo.dispose();
    this.troughSideGeo.dispose();
    this.troughEndGeo.dispose();
    this.troughHayGeo.dispose();
    this.troughBerryGeo.dispose();
    this.hayMat.dispose();
    this.berryMat.dispose();
    this.sapCoreGeo.dispose();
    this.sapDotGeo.dispose();
    this.sapAmberMat.dispose();
    this.haloGeo.dispose();
    this.glowQuadGeo.dispose();
    this.pulsingHaloMat?.dispose();
    this.staticHaloMat?.dispose();
    this.glowBillboardMat?.dispose();
  }
}
