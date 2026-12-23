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

const SECTOR_SIZE = 16; // 4x4 frustum-culled GPU sectors per 64x64 logical chunk
const SECTORS_PER_AXIS = CHUNK_SIZE / SECTOR_SIZE;
const SECTOR_TILES = SECTOR_SIZE * SECTOR_SIZE;

interface FlameEntry {
  mesh: THREE.Object3D;
  halo?: THREE.Mesh;
  x: number;
  z: number;
  baseHaloScale?: number;
}

interface SectorVisual {
  group: THREE.Group;
  groundMesh: THREE.InstancedMesh;
  gUvTop: Float32Array;
  gUvFront: Float32Array;
  gUvOverlay: Float32Array;
  gEmissive: Float32Array;
  wallMesh: THREE.InstancedMesh;
  wUvTop: Float32Array;
  wUvFront: Float32Array;
  wUvOverlay: Float32Array;
  wEmissive: Float32Array;
  overlayMesh: THREE.InstancedMesh;
  bUvTop: Float32Array;
  propMeshes: THREE.Object3D[];
  flameMeshes: FlameEntry[];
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
const _scale = new THREE.Vector3(1, 1, 1);

/**
 * Renders 64x64 logical chunks using frustum-culled 16x16 InstancedMesh sectors
 * with dirtySectorMask partial in-place updates + 2-pass wall-occluded HDR lightmap shading.
 */
export class ChunkMeshManager {
  public readonly root = new THREE.Group();
  private visuals = new Map<string, ChunkVisual>();
  private sectorsWithFlames = new Set<SectorVisual>();

  private groundGeoBase: THREE.PlaneGeometry;
  private wallGeoBase: THREE.BoxGeometry;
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
  private torchFlameMat: THREE.MeshBasicMaterial;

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
  private emberMat: THREE.MeshBasicMaterial;
  private anvilIronMat: THREE.MeshStandardMaterial;
  private runeEmeraldMat: THREE.MeshStandardMaterial;
  private potBodyGeo: THREE.CylinderGeometry;
  private potBrothGeo: THREE.CylinderGeometry;
  private potIronMat: THREE.MeshStandardMaterial;
  private potBrothMat: THREE.MeshStandardMaterial;
  private tierTrimMats = new Map<number, THREE.MeshStandardMaterial>();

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

  // Shared additive ground light halo & glow sprite assets
  private haloGeo: THREE.PlaneGeometry;
  private torchHaloMat: THREE.MeshBasicMaterial | null = null;
  private emberHaloMat: THREE.MeshBasicMaterial | null = null;
  private mushroomHaloMat: THREE.MeshBasicMaterial | null = null;
  private runeHaloMat: THREE.MeshBasicMaterial | null = null;
  private torchGlowSpriteMat: THREE.SpriteMaterial | null = null;
  private emberGlowSpriteMat: THREE.SpriteMaterial | null = null;
  private runeGlowSpriteMat: THREE.SpriteMaterial | null = null;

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

    this.haloGeo = new THREE.PlaneGeometry(1, 1);
    this.haloGeo.rotateX(-Math.PI / 2);
    if (lightHaloTexture) {
      const makeHaloMat = (color: number, opacity: number) =>
        new THREE.MeshBasicMaterial({
          map: lightHaloTexture,
          color,
          transparent: true,
          opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
      this.torchHaloMat = makeHaloMat(0xff9224, 0.72);
      this.emberHaloMat = makeHaloMat(0xff6b1a, 0.62);
      this.mushroomHaloMat = makeHaloMat(0x00d8ff, 0.58);
      this.runeHaloMat = makeHaloMat(0x10e890, 0.54);
    }
    if (glowSpriteTexture) {
      const makeSpriteMat = (color: number, opacity: number) =>
        new THREE.SpriteMaterial({
          map: glowSpriteTexture,
          color,
          transparent: true,
          opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
      this.torchGlowSpriteMat = makeSpriteMat(0xff9f2e, 0.85);
      this.emberGlowSpriteMat = makeSpriteMat(0xff6b22, 0.78);
      this.runeGlowSpriteMat = makeSpriteMat(0x22f3a0, 0.76);
    }

    this.groundGeoBase = new THREE.PlaneGeometry(1, 1);
    this.groundGeoBase.rotateX(-Math.PI / 2);

    this.wallGeoBase = new THREE.BoxGeometry(1, WALL_HEIGHT, 1);

    this.overlayGeoBase = new THREE.PlaneGeometry(1, 1);
    this.overlayGeoBase.rotateX(-Math.PI / 2);

    this.groundMaterial = this.createTileShaderMaterial(false);
    this.wallMaterial = this.createTileShaderMaterial(true);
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
    this.torchFlameMat = new THREE.MeshBasicMaterial({ color: 0xffb332 });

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
    this.emberMat = new THREE.MeshBasicMaterial({ color: 0xff5a12 });
    this.anvilIronMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.32, metalness: 0.75 });
    this.runeEmeraldMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 0.85,
      roughness: 0.2,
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
  }

  private createTileShaderMaterial(isWall: boolean): THREE.ShaderMaterial {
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
          bool isTopFace = ${isWall ? 'vNormal.y > 0.5' : 'true'};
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
            // Core Keeper-inspired contrast: deep cool slate shadows vs warm torch pools
            vec3 rawLight = texture2D(uLightMap, lmUv).rgb;
            vec3 curved = pow(max(rawLight, vec3(0.0)), vec3(1.12));
            light = max(vec3(0.028, 0.034, 0.056), curved * 2.48);
          }

          // Directional shading + vertical wall AO/top bevel for crisp 2.5D relief
          float faceShade = 1.0;
          ${
            isWall
              ? `
          if (vNormal.y > 0.5) {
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
          `
              : ''
          }

          vec3 litColor = tex.rgb * light * faceShade;
          float pulse = 0.7 + 0.3 * sin(uTime * 3.8 + vWorldPos.x * 1.9 + vWorldPos.z * 2.3);
          float sparkle = pow(max(0.0, sin(uTime * 2.9 + vWorldPos.x * 4.3 - vWorldPos.z * 3.7)), 6.0);
          litColor += tex.rgb * (oreGlow * (0.95 * pulse + 0.55 * sparkle) + ${isWall ? '0.0' : 'vEmissive * 0.85 * pulse'});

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

  private createCompositeTorch(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const post = new THREE.Mesh(this.torchPostGeo, this.torchPostMat);
    post.position.y = 0.28;
    g.add(post);

    const collar = new THREE.Mesh(this.torchCollarGeo, this.torchCollarMat);
    collar.position.y = 0.54;
    g.add(collar);

    const flame = new THREE.Mesh(this.torchFlameGeo, this.torchFlameMat);
    flame.position.y = 0.72;
    flame.name = 'torch_flame';
    g.add(flame);

    if (this.torchHaloMat) {
      const halo = new THREE.Mesh(this.haloGeo, this.torchHaloMat);
      halo.position.y = 0.045;
      halo.scale.setScalar(6.2);
      halo.name = 'ground_halo';
      halo.renderOrder = 2;
      g.add(halo);
    }
    if (this.torchGlowSpriteMat) {
      const glow = new THREE.Sprite(this.torchGlowSpriteMat);
      glow.position.y = 0.76;
      glow.scale.setScalar(1.25);
      glow.renderOrder = 6;
      g.add(glow);
    }

    return g;
  }

  private createCompositeMushroom(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const stem1 = new THREE.Mesh(this.mushStemGeo, this.mushStemMat);
    stem1.position.set(-0.1, 0.12, 0.06);
    g.add(stem1);

    const cap1 = new THREE.Mesh(this.mushCapGeo, this.mushCapMat);
    cap1.position.set(-0.1, 0.28, 0.06);
    g.add(cap1);

    const stem2 = new THREE.Mesh(this.mushStemGeo, this.mushStemMat);
    stem2.position.set(0.14, 0.09, -0.1);
    stem2.scale.setScalar(0.72);
    g.add(stem2);

    const cap2 = new THREE.Mesh(this.mushCapGeo, this.mushCapMat);
    cap2.position.set(0.14, 0.2, -0.1);
    cap2.scale.setScalar(0.72);
    g.add(cap2);

    if (this.mushroomHaloMat) {
      const halo = new THREE.Mesh(this.haloGeo, this.mushroomHaloMat);
      halo.position.y = 0.04;
      halo.scale.setScalar(3.0);
      halo.name = 'ground_halo';
      halo.renderOrder = 2;
      g.add(halo);
    }

    return g;
  }

  private getTierTrimMaterial(overlayId: OverlayId, hex: string): THREE.MeshStandardMaterial {
    let mat = this.tierTrimMats.get(overlayId);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.36,
        metalness: 0.45,
      });
      this.tierTrimMats.set(overlayId, mat);
    }
    return mat;
  }

  private createCompositeChest(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const body = new THREE.Mesh(this.chestBodyGeo, this.woodMidMat);
    body.position.y = 0.26;
    g.add(body);

    const band = new THREE.Mesh(this.chestBandGeo, this.brassMat);
    band.position.y = 0.36;
    g.add(band);

    const clasp = new THREE.Mesh(this.chestClaspGeo, this.brassMat);
    clasp.position.set(0, 0.32, 0.32);
    g.add(clasp);

    return g;
  }

  private createCompositeFurnace(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const body = new THREE.Mesh(this.furnaceBodyGeo, this.stoneFurnaceMat);
    body.position.y = 0.34;
    g.add(body);

    const chimney = new THREE.Mesh(this.furnaceChimneyGeo, this.stoneFurnaceMat);
    chimney.position.set(-0.18, 0.82, -0.14);
    g.add(chimney);

    const ember = new THREE.Mesh(this.furnaceEmberGeo, this.emberMat);
    ember.position.set(0, 0.22, 0.38);
    ember.name = 'torch_flame';
    g.add(ember);

    if (this.emberHaloMat) {
      const halo = new THREE.Mesh(this.haloGeo, this.emberHaloMat);
      halo.position.set(0, 0.045, 0.45);
      halo.scale.setScalar(3.2);
      halo.name = 'ground_halo';
      halo.renderOrder = 2;
      g.add(halo);
    }
    if (this.emberGlowSpriteMat) {
      const glow = new THREE.Sprite(this.emberGlowSpriteMat);
      glow.position.set(0, 0.28, 0.48);
      glow.scale.setScalar(0.95);
      glow.renderOrder = 6;
      g.add(glow);
    }

    return g;
  }

  private createCompositeReinforceBench(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const base = new THREE.Mesh(this.stationBaseGeo, this.woodDarkMat);
    base.position.y = 0.21;
    g.add(base);

    const anvil = new THREE.Mesh(this.anvilGeo, this.anvilIronMat);
    anvil.position.set(-0.08, 0.52, 0);
    g.add(anvil);

    const rune = new THREE.Mesh(this.runeCrystalGeo, this.runeEmeraldMat);
    rune.position.set(0.24, 0.62, 0);
    rune.name = 'torch_flame';
    g.add(rune);

    if (this.runeHaloMat) {
      const halo = new THREE.Mesh(this.haloGeo, this.runeHaloMat);
      halo.position.y = 0.045;
      halo.scale.setScalar(2.6);
      halo.name = 'ground_halo';
      halo.renderOrder = 2;
      g.add(halo);
    }
    if (this.runeGlowSpriteMat) {
      const glow = new THREE.Sprite(this.runeGlowSpriteMat);
      glow.position.set(0.24, 0.64, 0);
      glow.scale.setScalar(0.75);
      glow.renderOrder = 6;
      g.add(glow);
    }

    return g;
  }

  private createCompositeWorkbench(wx: number, wz: number, overlayId: OverlayId, hex: string): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const base = new THREE.Mesh(this.stationBaseGeo, this.woodDarkMat);
    base.position.y = 0.21;
    g.add(base);

    const top = new THREE.Mesh(this.stationTopGeo, this.getTierTrimMaterial(overlayId, hex));
    top.position.y = 0.48;
    g.add(top);

    const clamp = new THREE.Mesh(this.chestClaspGeo, this.brassMat);
    clamp.position.set(-0.25, 0.56, 0.24);
    g.add(clamp);

    return g;
  }

  private createCompositeCookingPot(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const ember = new THREE.Mesh(this.furnaceEmberGeo, this.emberMat);
    ember.position.set(0, 0.08, 0);
    ember.scale.set(1.1, 0.5, 2.2);
    ember.name = 'torch_flame';
    g.add(ember);

    const pot = new THREE.Mesh(this.potBodyGeo, this.potIronMat);
    pot.position.y = 0.34;
    g.add(pot);

    const broth = new THREE.Mesh(this.potBrothGeo, this.potBrothMat);
    broth.position.y = 0.54;
    g.add(broth);

    if (this.emberHaloMat) {
      const halo = new THREE.Mesh(this.haloGeo, this.emberHaloMat);
      halo.position.y = 0.045;
      halo.scale.setScalar(3.0);
      halo.name = 'ground_halo';
      halo.renderOrder = 2;
      g.add(halo);
    }
    if (this.emberGlowSpriteMat) {
      const glow = new THREE.Sprite(this.emberGlowSpriteMat);
      glow.position.y = 0.22;
      glow.scale.setScalar(0.9);
      glow.renderOrder = 6;
      g.add(glow);
    }

    return g;
  }

  private createCompositeFeedingTrough(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const base = new THREE.Mesh(this.troughBaseGeo, this.woodDarkMat);
    base.position.y = 0.08;
    g.add(base);

    const sideFront = new THREE.Mesh(this.troughSideGeo, this.woodMidMat);
    sideFront.position.set(0, 0.2, 0.24);
    g.add(sideFront);

    const sideBack = new THREE.Mesh(this.troughSideGeo, this.woodMidMat);
    sideBack.position.set(0, 0.2, -0.24);
    g.add(sideBack);

    const endL = new THREE.Mesh(this.troughEndGeo, this.woodDarkMat);
    endL.position.set(-0.39, 0.2, 0);
    g.add(endL);

    const endR = new THREE.Mesh(this.troughEndGeo, this.woodDarkMat);
    endR.position.set(0.39, 0.2, 0);
    g.add(endR);

    const hay = new THREE.Mesh(this.troughHayGeo, this.hayMat);
    hay.position.set(0, 0.22, 0);
    g.add(hay);

    const berryA = new THREE.Mesh(this.troughBerryGeo, this.berryMat);
    berryA.position.set(-0.18, 0.33, 0.05);
    g.add(berryA);

    const berryB = new THREE.Mesh(this.troughBerryGeo, this.berryMat);
    berryB.position.set(0.14, 0.34, -0.04);
    g.add(berryB);

    const berryC = new THREE.Mesh(this.troughBerryGeo, this.berryMat);
    berryC.position.set(0.02, 0.32, 0.08);
    g.add(berryC);

    return g;
  }

  private createCompositeHardenedSap(wx: number, wz: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(wx + 0.5, 0, wz + 0.5);

    const core = new THREE.Mesh(this.sapCoreGeo, this.sapAmberMat);
    core.position.set(0, 0.22, 0);
    core.scale.set(1.05, 1.35, 0.95);
    core.rotation.set(0.15, 0.4, -0.1);
    g.add(core);

    const dot1 = new THREE.Mesh(this.sapDotGeo, this.sapAmberMat);
    dot1.position.set(-0.18, 0.11, 0.14);
    g.add(dot1);

    const dot2 = new THREE.Mesh(this.sapDotGeo, this.sapAmberMat);
    dot2.position.set(0.19, 0.12, -0.11);
    dot2.scale.setScalar(0.82);
    g.add(dot2);

    return g;
  }

  private allocateSector(chunk: ChunkData, sx: number, sy: number, chunkGroup: THREE.Group): SectorVisual {
    const startX = chunk.cx * CHUNK_SIZE + sx * SECTOR_SIZE;
    const startY = chunk.cy * CHUNK_SIZE + sy * SECTOR_SIZE;
    const boundingSphere = new THREE.Sphere(
      new THREE.Vector3(startX + SECTOR_SIZE * 0.5, 0.4, startY + SECTOR_SIZE * 0.5),
      SECTOR_SIZE * 1.15,
    );

    const sectorGroup = new THREE.Group();

    // 1. Ground InstancedMesh (fixed 256 instances, persistent buffers updated in-place)
    const groundGeo = this.groundGeoBase.clone();
    const gUvTop = new Float32Array(SECTOR_TILES * 4);
    const gUvFront = new Float32Array(SECTOR_TILES * 4);
    const gUvOverlay = new Float32Array(SECTOR_TILES * 4);
    const gEmissive = new Float32Array(SECTOR_TILES);
    groundGeo.setAttribute('aUvTop', new THREE.InstancedBufferAttribute(gUvTop, 4));
    groundGeo.setAttribute('aUvFront', new THREE.InstancedBufferAttribute(gUvFront, 4));
    groundGeo.setAttribute('aUvOverlay', new THREE.InstancedBufferAttribute(gUvOverlay, 4));
    groundGeo.setAttribute('aEmissive', new THREE.InstancedBufferAttribute(gEmissive, 1));
    const groundMesh = new THREE.InstancedMesh(groundGeo, this.groundMaterial, SECTOR_TILES);
    groundMesh.boundingSphere = boundingSphere.clone();
    groundMesh.frustumCulled = true;
    sectorGroup.add(groundMesh);

    // 2. Wall InstancedMesh (persistent capacity 256, count updated in-place with zero GC)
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
    sectorGroup.add(overlayMesh);

    chunkGroup.add(sectorGroup);
    return {
      group: sectorGroup,
      groundMesh,
      gUvTop,
      gUvFront,
      gUvOverlay,
      gEmissive,
      wallMesh,
      wUvTop,
      wUvFront,
      wUvOverlay,
      wEmissive,
      overlayMesh,
      bUvTop,
      propMeshes: [],
      flameMeshes: [],
      propSignature: '',
    };
  }

  private updateSector(chunk: ChunkData, sx: number, sy: number, sector: SectorVisual): void {
    const startX = chunk.cx * CHUNK_SIZE + sx * SECTOR_SIZE;
    const startY = chunk.cy * CHUNK_SIZE + sy * SECTOR_SIZE;
    const localStartX = sx * SECTOR_SIZE;
    const localStartY = sy * SECTOR_SIZE;

    // Compute lightweight signature of composite 3D prop tiles so wall damage ticks skip prop recreation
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
      for (let i = 0; i < sector.propMeshes.length; i++) {
        sector.group.remove(sector.propMeshes[i]);
      }
      sector.propMeshes.length = 0;
      sector.flameMeshes.length = 0;
    }

    const { gUvTop, gUvFront, gUvOverlay, gEmissive, wUvTop, wUvFront, wUvOverlay, wEmissive, bUvTop } = sector;
    gUvOverlay.fill(0);
    wUvOverlay.fill(0);
    wEmissive.fill(0);

    let gi = 0;
    let wi = 0;
    let bi = 0;

    for (let dy = 0; dy < SECTOR_SIZE; dy++) {
      const wz = startY + dy;
      for (let dx = 0; dx < SECTOR_SIZE; dx++) {
        const wx = startX + dx;
        const cell = chunk.cells[localIndex(localStartX + dx, localStartY + dy)];
        const groundId = getGroundId(cell);
        const wallId = getWallId(cell);
        const overlayId = getOverlayId(cell);
        const damageStage = getDamageStage(cell);

        const groundDef = getGroundDef(groundId);
        const gRect = this.atlas.getUvRect(groundDef.atlasTile);

        const groundY = groundId === GroundId.Void ? -0.45 : groundDef.isWater || groundDef.isLava ? -0.1 : 0;
        _pos.set(wx + 0.5, groundY, wz + 0.5);
        _mat4.compose(_pos, _quat, _scale);
        sector.groundMesh.setMatrixAt(gi, _mat4);
        gUvTop.set(gRect, gi * 4);
        gUvFront.set(gRect, gi * 4);
        gEmissive[gi] = groundDef.isLava ? 1.0 : 0.0;
        gi++;

        if (wallId !== WallId.None) {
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
        } else if (overlayId === OverlayId.WoodBridge) {
          const bridgeDef = getOverlayDef(OverlayId.WoodBridge)!;
          _pos.set(wx + 0.5, 0.025, wz + 0.5);
          _mat4.compose(_pos, _quat, _scale);
          sector.overlayMesh.setMatrixAt(bi, _mat4);
          bUvTop.set(this.atlas.getUvRect(bridgeDef.atlasTile), bi * 4);
          bi++;
        } else if (rebuildProps && overlayId === OverlayId.Torch) {
          const torch = this.createCompositeTorch(wx, wz);
          sector.group.add(torch);
          sector.propMeshes.push(torch);
          const flame = torch.getObjectByName('torch_flame');
          const halo = torch.getObjectByName('ground_halo') as THREE.Mesh | undefined;
          if (flame) {
            sector.flameMeshes.push({
              mesh: flame,
              halo,
              baseHaloScale: halo?.scale.x,
              x: torch.position.x,
              z: torch.position.z,
            });
          }
        } else if (rebuildProps && overlayId === OverlayId.GlowMushroom) {
          const mush = this.createCompositeMushroom(wx, wz);
          sector.group.add(mush);
          sector.propMeshes.push(mush);
        } else if (rebuildProps && overlayId === OverlayId.WoodenChest) {
          const chest = this.createCompositeChest(wx, wz);
          sector.group.add(chest);
          sector.propMeshes.push(chest);
        } else if (rebuildProps && overlayId === OverlayId.Furnace) {
          const furn = this.createCompositeFurnace(wx, wz);
          sector.group.add(furn);
          sector.propMeshes.push(furn);
          const flame = furn.getObjectByName('torch_flame');
          const halo = furn.getObjectByName('ground_halo') as THREE.Mesh | undefined;
          if (flame) {
            sector.flameMeshes.push({
              mesh: flame,
              halo,
              baseHaloScale: halo?.scale.x,
              x: furn.position.x,
              z: furn.position.z,
            });
          }
        } else if (rebuildProps && overlayId === OverlayId.ReinforceBench) {
          const rb = this.createCompositeReinforceBench(wx, wz);
          sector.group.add(rb);
          sector.propMeshes.push(rb);
          const rune = rb.getObjectByName('torch_flame');
          const halo = rb.getObjectByName('ground_halo') as THREE.Mesh | undefined;
          if (rune) {
            sector.flameMeshes.push({
              mesh: rune,
              halo,
              baseHaloScale: halo?.scale.x,
              x: rb.position.x,
              z: rb.position.z,
            });
          }
        } else if (
          rebuildProps &&
          overlayId >= OverlayId.WorkbenchBasic &&
          overlayId <= OverlayId.WorkbenchSolar
        ) {
          const ovDef = getOverlayDef(overlayId);
          const wb = this.createCompositeWorkbench(wx, wz, overlayId, ovDef?.baseHex ?? '#a87744');
          sector.group.add(wb);
          sector.propMeshes.push(wb);
        } else if (rebuildProps && overlayId === OverlayId.CookingPot) {
          const pot = this.createCompositeCookingPot(wx, wz);
          sector.group.add(pot);
          sector.propMeshes.push(pot);
          const flame = pot.getObjectByName('torch_flame');
          const halo = pot.getObjectByName('ground_halo') as THREE.Mesh | undefined;
          if (flame) {
            sector.flameMeshes.push({
              mesh: flame,
              halo,
              baseHaloScale: halo?.scale.x,
              x: pot.position.x,
              z: pot.position.z,
            });
          }
        } else if (rebuildProps && overlayId === OverlayId.FeedingTrough) {
          const trough = this.createCompositeFeedingTrough(wx, wz);
          sector.group.add(trough);
          sector.propMeshes.push(trough);
        } else if (rebuildProps && overlayId === OverlayId.HardenedSap) {
          const sap = this.createCompositeHardenedSap(wx, wz);
          sector.group.add(sap);
          sector.propMeshes.push(sap);
        }
      }
    }

    // Mark updated attributes for GPU upload
    sector.groundMesh.instanceMatrix.needsUpdate = true;
    (sector.groundMesh.geometry.getAttribute('aUvTop') as THREE.BufferAttribute).needsUpdate = true;
    (sector.groundMesh.geometry.getAttribute('aUvFront') as THREE.BufferAttribute).needsUpdate = true;
    (sector.groundMesh.geometry.getAttribute('aUvOverlay') as THREE.BufferAttribute).needsUpdate = true;
    (sector.groundMesh.geometry.getAttribute('aEmissive') as THREE.BufferAttribute).needsUpdate = true;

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

    if (rebuildProps) {
      if (sector.flameMeshes.length > 0) {
        this.sectorsWithFlames.add(sector);
      } else {
        this.sectorsWithFlames.delete(sector);
      }
    }
  }

  public syncChunk(chunk: ChunkData): void {
    let visual = this.visuals.get(chunk.key);
    let mask = chunk.dirtySectorMask ?? 0xffff;

    if (!visual) {
      const group = new THREE.Group();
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

    chunk.dirtyMesh = false;
    chunk.dirtySectorMask = 0;
  }

  public animateProps(elapsedSec: number): void {
    if (this.sectorsWithFlames.size === 0) return;
    for (const sector of this.sectorsWithFlames) {
      const flames = sector.flameMeshes;
      for (let i = 0; i < flames.length; i++) {
        const entry = flames[i];
        const flicker = 0.88 + Math.sin(elapsedSec * 14 + entry.x * 3.1) * 0.14;
        entry.mesh.scale.set(
          flicker,
          0.92 + Math.cos(elapsedSec * 19 + entry.z) * 0.18,
          flicker,
        );
        entry.mesh.rotation.y = elapsedSec * 2.2;
        if (entry.halo && entry.baseHaloScale) {
          const haloPulse = 0.94 + Math.sin(elapsedSec * 9.5 + entry.x * 2.3 + entry.z * 1.7) * 0.08;
          entry.halo.scale.setScalar(entry.baseHaloScale * haloPulse);
        }
      }
    }
  }

  public removeChunk(key: string): void {
    const existing = this.visuals.get(key);
    if (!existing) return;
    this.root.remove(existing.group);
    for (const s of existing.sectors) {
      this.sectorsWithFlames.delete(s);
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
  }

  public dispose(): void {
    this.clearAll();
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
    this.torchFlameMat.dispose();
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
    this.emberMat.dispose();
    this.anvilIronMat.dispose();
    this.runeEmeraldMat.dispose();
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
    this.torchHaloMat?.dispose();
    this.emberHaloMat?.dispose();
    this.mushroomHaloMat?.dispose();
    this.runeHaloMat?.dispose();
    this.torchGlowSpriteMat?.dispose();
    this.emberGlowSpriteMat?.dispose();
    this.runeGlowSpriteMat?.dispose();
    for (const mat of this.tierTrimMats.values()) {
      mat.dispose();
    }
    this.tierTrimMats.clear();
  }
}
