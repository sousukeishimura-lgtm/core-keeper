import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  HeldVisualKind,
  PlayerAppearance,
  appearanceKey,
  getAmbientParticleProfile,
  getSlashArcStyle,
  isRareDropItem,
  resolveHeldVisualKind,
} from '../../shared/appearance';
import type { RemotePlayerSnapshot } from '../../shared/protocol';
import { getEnemyDef, getItemDef } from '../data/registry';
import {
  ActiveBomb,
  AutomationDevice,
  CattleEntity,
  DroppedItem,
  EnemyInstance,
  GamePhase,
  OreBoulderEntity,
  PlayerState,
  ProjectileInstance,
} from '../types/entity';
import { ChunkData, LightSource } from '../types/world';
import { AutomationRenderer } from './AutomationRenderer';
import { CattleRenderer } from './CattleRenderer';
import { ChunkMeshManager } from './ChunkMeshManager';
import { FloatingTextKind, FloatingTextOverlay } from './FloatingTextOverlay';
import { LightingSystem } from './LightingSystem';
import { ProceduralAtlasBundle, createProceduralAtlas } from './ProceduralAtlas';
import { ProceduralTextureBundle, createProceduralTextures } from './ProceduralTextures';
import {
  DynamicInstancedPool,
  createInstancedBillboardGlowMaterial,
  isWithinRenderRadiusSq,
} from './RenderOptimizations';

/**
 * Returns true if an Object3D's geometry is safe to dispose (skips shared THREE.Sprite default geometry
 * and any explicitly shared geometry in `skip`) (Unit 14c P4-14).
 */
export function shouldDisposeObjectGeometry(
  obj: { isSprite?: boolean; geometry?: THREE.BufferGeometry },
  skip?: Set<THREE.BufferGeometry | THREE.Material>,
): boolean {
  if (obj.isSprite) return false;
  return Boolean(obj.geometry && !skip?.has(obj.geometry));
}

interface ExplorerRig {
  root: THREE.Group;
  body: THREE.Group;
  cloak: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  heldAnchor: THREE.Group;
  heldFlame: THREE.Object3D | null;
  shieldMesh: THREE.Group;
  hairGroup: THREE.Group;
  armorHelmGroup: THREE.Group;
  headlampMat: THREE.MeshBasicMaterial;
  tunicMat: THREE.MeshStandardMaterial;
  cloakMat: THREE.MeshStandardMaterial;
  helmetMat: THREE.MeshStandardMaterial;
  bootMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  faceMat: THREE.MeshStandardMaterial;
  packMat: THREE.MeshStandardMaterial;
  hairMat: THREE.MeshStandardMaterial;
  leatherMat: THREE.MeshStandardMaterial;
  shieldMat: THREE.MeshStandardMaterial;
  baseTunicColor: THREE.Color;
  baseCloakColor: THREE.Color;
  baseHelmetColor: THREE.Color;
  baseBootColor: THREE.Color;
  baseSkinColor: THREE.Color;
  baseHairColor: THREE.Color;
  baseLeatherColor: THREE.Color;
  appearanceHash: string;
}

export function buildRigAppearanceCacheKey(
  appearance: PlayerAppearance | undefined,
  fallbackTunicHex?: string,
): string {
  return `${appearanceKey(appearance)}|${fallbackTunicHex ?? ''}`;
}

interface RemotePlayerVisual {
  rig: ExplorerRig;
  shieldDome: THREE.Group;
  nameSprite: THREE.Sprite;
  nameTexture: THREE.CanvasTexture;
  nameMat: THREE.SpriteMaterial;
  nickname: string;
  color: string;
  fallbackTunicHex: string;
  x: number;
  y: number;
  yaw: number;
  swingPhase: number;
}

interface EnemyVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  baseBodyColor: THREE.Color;
  baseAccentColor: THREE.Color;
  baseEmissive: THREE.Color;
  baseEmissiveIntensity: number;
  telegraphGroup: THREE.Group;
  telegraphInner: THREE.Mesh;
  telegraphMat: THREE.MeshBasicMaterial;
  telegraphInnerMat: THREE.MeshBasicMaterial;
  windupMaxSec: number;
  hpBarBg: THREE.Mesh | null;
  hpBarFill: THREE.Mesh | null;
  segmentMeshes?: THREE.Mesh[];
  orbitOrbs?: THREE.Mesh[];
}

interface SlashBurst {
  active: boolean;
  group: THREE.Group;
  outerMesh: THREE.Mesh;
  coreMesh: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  baseYaw: number;
}

interface RingBurst {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface DashGhost {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale: number;
  color: THREE.Color;
}

const MAX_PARTICLES = 220;
const MAX_AMBIENT_PARTICLES = 112;
const AMBIENT_SPREAD_XZ = 28;
const AMBIENT_HEIGHT_MAX = 3.2;
const MAX_SLASH_BURSTS = 16;
const MAX_RING_BURSTS = 16;
const MAX_DASH_GHOSTS = 6;
const DROP_RENDER_RADIUS_SQ = 26 * 26;
const ENEMY_RENDER_RADIUS_SQ = 28 * 28;
const BOSS_RENDER_RADIUS_SQ = 38 * 38;
const PROJ_RENDER_RADIUS_SQ = 28 * 28;

const _pMat = new THREE.Matrix4();
const _pPos = new THREE.Vector3();
const _pQuat = new THREE.Quaternion();
const _pScale = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitPoint = new THREE.Vector3();
const _sampleLight = new THREE.Color();
const _tintLight = new THREE.Color();
const _instColor = new THREE.Color();

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function detectReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

/**
 * Three.js 2.5D top-down renderer inspired by Core Keeper:
 * - Procedural pixel-textured 2.5D Explorer rigs with dynamic equipment/held-item sync & outlines
 * - Dynamic wall-occluded lightmap sampling across actors, enemies, and loot drops
 * - Layered weapon-colored slash arcs, guard bursts, dash afterimages, glow trails & ambient cave particles
 */
export class SceneRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly isSoftwareGl: boolean;
  public readonly atlas: ProceduralAtlasBundle;
  public readonly textures: ProceduralTextureBundle;
  public readonly lighting: LightingSystem;
  public readonly chunkMeshes: ChunkMeshManager;
  public readonly automationRenderer: AutomationRenderer;
  public readonly cattleRenderer: CattleRenderer;
  public readonly floatingText: FloatingTextOverlay;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private canvasRect = { left: 0, top: 0, width: 1280, height: 720 };
  private reducedMotion = detectReducedMotion();

  // Shared outlines & shadow materials
  private outlineMat: THREE.MeshBasicMaterial;
  private actorShadowGeo: THREE.PlaneGeometry;
  private actorShadowMat: THREE.MeshBasicMaterial;

  // Composite 3D Hero Entity
  private explorerRig: ExplorerRig;
  private shieldDome: THREE.Group;
  private shieldDomeMat: THREE.MeshBasicMaterial;
  private guardRingMat: THREE.MeshBasicMaterial;
  private playerLight: THREE.PointLight;
  private lastDashGhostMs = 0;

  // Abyssal Core Monument + pulsing rune ground halo
  private coreMonument: THREE.Group;
  private coreCrystal: THREE.Mesh;
  private coreCrystalMat: THREE.MeshStandardMaterial;
  private coreRingA: THREE.Mesh;
  private coreRingB: THREE.Mesh;
  private coreHalo: THREE.Mesh;
  private coreHaloMat: THREE.MeshBasicMaterial;
  private coreRuneRing: THREE.Mesh;
  private coreRelicOrbs: THREE.Mesh[] = [];

  // Hover tile selection cursor (3D wireframe box + top-face auto-aim lock rim)
  private hoverCursor: THREE.Group;
  private hoverWire: THREE.LineSegments;
  private hoverMat: THREE.LineBasicMaterial;
  private hoverTopRim: THREE.Mesh;
  private hoverTopMat: THREE.MeshBasicMaterial;
  private lastHoverKey = '';
  private lastPlayerLightKey = '';

  // Pooled 3D debris/spark particle InstancedMesh
  private particleMesh: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private particleCursor = 0;
  private particleColorDirty = false;

  // 100% GPU-animated ambient biome cave particles (dust motes, spores, rising embers)
  private ambientMesh: THREE.InstancedMesh;
  private ambientMat: THREE.ShaderMaterial;
  private ambientBiomeId = '';
  private envMapTarget: THREE.WebGLRenderTarget | null = null;

  // Instanced dropped item pickups (4 draw calls max regardless of drop count)
  private dropGeo: THREE.OctahedronGeometry;
  private dropHaloGeo: THREE.PlaneGeometry;
  private dropBeaconGeo: THREE.CylinderGeometry;
  private dropGemMat: THREE.MeshStandardMaterial;
  private dropHaloMat: THREE.MeshBasicMaterial;
  private dropBeaconMat: THREE.MeshBasicMaterial;
  private dropGemPool: DynamicInstancedPool;
  private dropShadowPool: DynamicInstancedPool;
  private dropHaloPool: DynamicInstancedPool;
  private dropBeaconPool: DynamicInstancedPool;
  private dropDefCache = new Map<string, { color: THREE.Color; isRare: boolean }>();
  private hadActiveDrops = false;

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  // Enemies, Remote Allies, Instanced Projectiles, Pooled Slash Arcs, Guard Rings & Dash Ghosts
  private enemyVisuals = new Map<number, EnemyVisual>();
  private remotePlayerVisuals = new Map<string, RemotePlayerVisual>();
  private activeEnemyUids = new Set<number>();
  private activeRemoteIds = new Set<string>();
  private projectileGeo: THREE.SphereGeometry;
  private projGlowQuadGeo: THREE.PlaneGeometry;
  private projCoreMat: THREE.MeshBasicMaterial;
  private projGlowMat: THREE.ShaderMaterial;
  private projCorePool: DynamicInstancedPool;
  private projGlowPool: DynamicInstancedPool;
  private hadActiveProjectiles = false;
  private remoteDomeGeo: THREE.SphereGeometry;
  private remoteGuardRingGeo: THREE.RingGeometry;
  private slashGeoCache = new Map<HeldVisualKind, { outer: THREE.RingGeometry; core: THREE.RingGeometry }>();
  private slashBursts: SlashBurst[] = [];
  private ringBurstGeo: THREE.RingGeometry;
  private ringBursts: RingBurst[] = [];
  private dashGhostGeo: THREE.BoxGeometry;
  private dashGhosts: DashGhost[] = [];

  // Shared unit geometry & static material pools
  private unitSphereGeo: THREE.SphereGeometry;
  private unitBoxGeo: THREE.BoxGeometry;
  private unitOctaGeo: THREE.OctahedronGeometry;
  private unitConeGeo: THREE.ConeGeometry;
  private unitCylGeo: THREE.CylinderGeometry;
  private unitCircleGeo: THREE.CircleGeometry;
  private unitRingGeo: THREE.RingGeometry;
  private unitPlaneGeo: THREE.PlaneGeometry;
  private enemyHpBgMat: THREE.MeshBasicMaterial;
  private enemyHpFillMat: THREE.MeshBasicMaterial;
  private enemyEyeBossMat: THREE.MeshBasicMaterial;
  private enemyEyeMobMat: THREE.MeshBasicMaterial;
  private enemyCrownMat: THREE.MeshStandardMaterial;
  private enemyMandibleMat: THREE.MeshStandardMaterial;
  private torchWoodMat: THREE.MeshStandardMaterial;
  private torchFlameMat: THREE.MeshBasicMaterial;
  private heldTorchGlowMat: THREE.SpriteMaterial;
  private readonly heldItemMatPool = new Map<string, THREE.MeshStandardMaterial>();
  private sharedSkip: Set<THREE.BufferGeometry | THREE.Material>;

  // Camera smoothing & shake trauma
  private camTargetX = 0.5;
  private camTargetZ = 3.2;
  private explorerYaw = 0;
  private trauma = 0;
  private walkPhase = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = false;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);
    this.floatingText = new FloatingTextOverlay(this.container);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x06080f);
    this.scene.fog = new THREE.FogExp2(0x06080f, 0.019);

    // Subtle studio environment reflections for metallic helmets & blades without washing out emissives
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new RoomEnvironment();
    this.envMapTarget = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = this.envMapTarget.texture;
    this.scene.environmentIntensity = 0.36;
    envScene.dispose();
    pmrem.dispose();

    // Narrow-FOV tilted 2.5D top-down camera (~60 deg pitch)
    this.camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.5, 160);
    this.camera.position.set(0.5, 16.5, 11.5);
    this.camera.lookAt(0.5, 0, 2.5);

    // Restrained global ambient rig so characters sit inside torch pools & cave shadows
    const hemi = new THREE.HemisphereLight(0x7ca7d6, 0x1a1518, 0.38);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe0b2, 0.72);
    keyLight.position.set(8, 18, 10);
    this.scene.add(keyLight);

    this.playerLight = new THREE.PointLight(0xffcb85, 2.0, 10.5, 1.75);
    this.playerLight.position.set(0.5, 1.4, 3.5);
    this.scene.add(this.playerLight);

    // Procedural texture & atlas bundles
    this.atlas = createProceduralAtlas(this.renderer.capabilities.getMaxAnisotropy());
    this.textures = createProceduralTextures();

    const adaptiveLightSize =
      this.isSoftwareGl || (typeof window !== 'undefined' && window.innerWidth < 800) ? 36 : undefined;
    this.lighting = new LightingSystem(adaptiveLightSize);
    this.chunkMeshes = new ChunkMeshManager(
      this.atlas,
      this.lighting,
      this.textures.lightHaloTexture,
      this.textures.glowSpriteTexture,
    );
    this.scene.add(this.chunkMeshes.root);
    this.automationRenderer = new AutomationRenderer(this.scene);
    this.cattleRenderer = new CattleRenderer(this.scene, this.textures.contactShadowTexture);

    // Shared unit geometries & outline/shadow materials
    this.unitSphereGeo = new THREE.SphereGeometry(1, 12, 10);
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.unitOctaGeo = new THREE.OctahedronGeometry(1, 0);
    this.unitConeGeo = new THREE.ConeGeometry(1, 1, 7);
    this.unitCylGeo = new THREE.CylinderGeometry(1, 0.78, 1, 8);
    this.unitCircleGeo = new THREE.CircleGeometry(1, 16);
    this.unitRingGeo = new THREE.RingGeometry(0.84, 1.0, 28);
    this.unitPlaneGeo = new THREE.PlaneGeometry(1, 1);

    this.outlineMat = new THREE.MeshBasicMaterial({
      color: 0x0b0e17,
      side: THREE.BackSide,
    });
    this.actorShadowGeo = new THREE.PlaneGeometry(1, 1);
    this.actorShadowGeo.rotateX(-Math.PI / 2);
    this.actorShadowMat = new THREE.MeshBasicMaterial({
      map: this.textures.contactShadowTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });

    this.enemyHpBgMat = new THREE.MeshBasicMaterial({ color: 0x0b0e17, side: THREE.DoubleSide });
    this.enemyHpFillMat = new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide });
    this.enemyEyeBossMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    this.enemyEyeMobMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    this.enemyCrownMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.22,
      metalness: 0.85,
    });
    this.enemyMandibleMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.4 });
    this.torchWoodMat = new THREE.MeshStandardMaterial({ color: 0x7c4f2b, roughness: 0.85 });
    this.torchFlameMat = new THREE.MeshBasicMaterial({ color: 0xfcd34d });
    this.heldTorchGlowMat = new THREE.SpriteMaterial({
      map: this.textures.glowSpriteTexture,
      color: 0xffb347,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.dropGeo = new THREE.OctahedronGeometry(0.17, 0);
    this.dropHaloGeo = new THREE.PlaneGeometry(1, 1);
    this.dropHaloGeo.rotateX(-Math.PI / 2);
    this.dropBeaconGeo = new THREE.CylinderGeometry(0.03, 0.22, 1.35, 8, 1, true);
    this.projectileGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.projGlowQuadGeo = new THREE.PlaneGeometry(1, 1);
    this.ringBurstGeo = new THREE.RingGeometry(0.72, 1.0, 24);
    this.ringBurstGeo.rotateX(-Math.PI / 2);
    this.dashGhostGeo = new THREE.BoxGeometry(0.42, 0.86, 0.26);
    this.remoteDomeGeo = new THREE.SphereGeometry(0.76, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
    this.remoteGuardRingGeo = new THREE.RingGeometry(0.64, 0.82, 20);
    this.remoteGuardRingGeo.rotateX(-Math.PI / 2);

    // Instanced dropped item pools (zero per-drop material allocations; 4 draw calls total)
    this.dropGemMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.58,
    });
    this.dropGemMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef USE_INSTANCING_COLOR
          totalEmissiveRadiance += vColor.rgb * 0.44;
        #endif`,
      );
    };
    this.dropHaloMat = new THREE.MeshBasicMaterial({
      map: this.textures.lightHaloTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dropBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dropGemPool = new DynamicInstancedPool(this.scene, this.dropGeo, this.dropGemMat, {
      initialCapacity: 64,
      useColor: true,
    });
    this.dropShadowPool = new DynamicInstancedPool(this.scene, this.actorShadowGeo, this.actorShadowMat, {
      initialCapacity: 64,
    });
    this.dropHaloPool = new DynamicInstancedPool(this.scene, this.dropHaloGeo, this.dropHaloMat, {
      initialCapacity: 64,
      useColor: true,
      renderOrder: 2,
    });
    this.dropBeaconPool = new DynamicInstancedPool(this.scene, this.dropBeaconGeo, this.dropBeaconMat, {
      initialCapacity: 16,
      useColor: true,
      renderOrder: 4,
    });

    // Instanced projectile pools (2 draw calls total, zero per-projectile allocations)
    this.projCoreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.projGlowMat = createInstancedBillboardGlowMaterial(this.textures.glowSpriteTexture, 0.78);
    this.projCorePool = new DynamicInstancedPool(this.scene, this.projectileGeo, this.projCoreMat, {
      initialCapacity: 32,
      useColor: true,
    });
    this.projGlowPool = new DynamicInstancedPool(this.scene, this.projGlowQuadGeo, this.projGlowMat, {
      initialCapacity: 32,
      useColor: true,
      renderOrder: 6,
    });

    this.sharedSkip = new Set<THREE.BufferGeometry | THREE.Material>([
      this.unitSphereGeo,
      this.unitBoxGeo,
      this.unitOctaGeo,
      this.unitConeGeo,
      this.unitCylGeo,
      this.unitCircleGeo,
      this.unitRingGeo,
      this.unitPlaneGeo,
      this.actorShadowGeo,
      this.actorShadowMat,
      this.outlineMat,
      this.enemyHpBgMat,
      this.enemyHpFillMat,
      this.enemyEyeBossMat,
      this.enemyEyeMobMat,
      this.enemyCrownMat,
      this.enemyMandibleMat,
      this.torchWoodMat,
      this.torchFlameMat,
      this.heldTorchGlowMat,
      this.dropGeo,
      this.dropHaloGeo,
      this.dropBeaconGeo,
      this.projectileGeo,
      this.projGlowQuadGeo,
      this.ringBurstGeo,
      this.dashGhostGeo,
      this.remoteDomeGeo,
      this.remoteGuardRingGeo,
    ]);

    // Build local 2.5D pixel-textured Explorer
    this.explorerRig = this.buildExplorerRig('#c24136', '#2f5e7d');
    this.shieldDome = new THREE.Group();
    this.shieldDome.visible = false;
    this.shieldDomeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const domeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.78, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
      this.shieldDomeMat,
    );
    domeMesh.position.y = 0.05;
    this.shieldDome.add(domeMesh);

    this.guardRingMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const guardRing = new THREE.Mesh(new THREE.RingGeometry(0.66, 0.84, 24), this.guardRingMat);
    guardRing.rotation.x = -Math.PI / 2;
    guardRing.position.y = 0.05;
    this.shieldDome.add(guardRing);
    this.sharedSkip.add(this.shieldDomeMat);
    this.sharedSkip.add(this.guardRingMat);
    this.explorerRig.root.add(this.shieldDome);
    this.scene.add(this.explorerRig.root);

    // Build Abyssal Core Monument with additive rune ground halo
    const core = this.buildCoreMonument();
    this.coreMonument = core.root;
    this.coreCrystal = core.crystal;
    this.coreCrystalMat = core.crystalMat;
    this.coreRingA = core.ringA;
    this.coreRingB = core.ringB;
    this.coreHalo = core.halo;
    this.coreHaloMat = core.haloMat;
    this.coreRuneRing = core.runeRing;
    this.coreRelicOrbs = core.relicOrbs;
    this.scene.add(this.coreMonument);

    // Tile hover cursor frame + crisp top-face targeting reticle
    this.hoverCursor = new THREE.Group();
    const tmpBox = new THREE.BoxGeometry(1.04, 0.9, 1.04);
    const boxEdges = new THREE.EdgesGeometry(tmpBox);
    tmpBox.dispose();
    this.hoverMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.95 });
    this.hoverWire = new THREE.LineSegments(boxEdges, this.hoverMat);
    this.hoverCursor.add(this.hoverWire);

    const rimGeo = new THREE.RingGeometry(0.46, 0.62, 4);
    rimGeo.rotateZ(Math.PI / 4);
    rimGeo.rotateX(-Math.PI / 2);
    this.hoverTopMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.hoverTopRim = new THREE.Mesh(rimGeo, this.hoverTopMat);
    this.hoverTopRim.position.y = 0.455;
    this.hoverCursor.add(this.hoverTopRim);
    this.hoverCursor.visible = false;
    this.scene.add(this.hoverCursor);

    // Zero-GC pooled debris/spark particles
    const pGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
    const pMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, MAX_PARTICLES);
    this.particleMesh.frustumCulled = false;
    this.scene.add(this.particleMesh);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        scale: 0,
        color: new THREE.Color(0xffffff),
      });
      _pPos.set(0, -50, 0);
      _pScale.set(0, 0, 0);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.particleMesh.setMatrixAt(i, _pMat);
      this.particleMesh.setColorAt(i, this.particles[i].color);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;

    // 100% GPU-animated ambient cave dust motes / glowing spores / rising embers (0 CPU, 0 uploads/frame)
    const ambGeo = new THREE.OctahedronGeometry(1, 0);
    const aOrigin = new Float32Array(MAX_AMBIENT_PARTICLES * 3);
    const aParams = new Float32Array(MAX_AMBIENT_PARTICLES * 4);
    for (let i = 0; i < MAX_AMBIENT_PARTICLES; i++) {
      aOrigin[i * 3] = (Math.random() - 0.5) * AMBIENT_SPREAD_XZ;
      aOrigin[i * 3 + 1] = 0.25 + Math.random() * AMBIENT_HEIGHT_MAX;
      aOrigin[i * 3 + 2] = (Math.random() - 0.5) * AMBIENT_SPREAD_XZ;
      aParams[i * 4] = Math.random() * Math.PI * 2; // phase
      aParams[i * 4 + 1] = 0.65 + Math.random() * 0.75; // speedMul
      aParams[i * 4 + 2] = 0.65 + Math.random() * 0.9; // sizeMul
      aParams[i * 4 + 3] = i % 3 === 0 ? 1.0 : 0.0; // useSecondary
    }
    ambGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
    ambGeo.setAttribute('aParams', new THREE.InstancedBufferAttribute(aParams, 4));

    this.ambientMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uFocus: { value: new THREE.Vector2(0.5, 0.5) },
        uColorPrimary: { value: new THREE.Color('#93c5fd') },
        uColorSecondary: { value: new THREE.Color('#fde68a') },
        uOpacity: { value: 0.52 },
        uDriftSpeed: { value: 0.24 },
        uSpeedY: { value: 0.09 },
        uBaseScale: { value: 0.052 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aOrigin;
        attribute vec4 aParams;

        uniform float uTime;
        uniform vec2 uFocus;
        uniform vec3 uColorPrimary;
        uniform vec3 uColorSecondary;
        uniform float uDriftSpeed;
        uniform float uSpeedY;
        uniform float uBaseScale;

        varying vec3 vColor;

        void main() {
          float phase = aParams.x;
          float speedMul = aParams.y;
          float sizeMul = aParams.z;
          float useSec = aParams.w;
          vColor = mix(uColorPrimary, uColorSecondary, useSec);

          const float SPREAD = ${AMBIENT_SPREAD_XZ.toFixed(1)};
          const float HALF_SPREAD = ${(AMBIENT_SPREAD_XZ * 0.5).toFixed(1)};
          const float H_MAX = ${AMBIENT_HEIGHT_MAX.toFixed(1)};

          float rawWx = aOrigin.x + sin(uTime * uDriftSpeed + phase) * 0.85;
          float rawWz = aOrigin.z + cos(uTime * uDriftSpeed * 0.8 + phase * 1.3) * 0.85;
          float wx = mod(rawWx - uFocus.x + HALF_SPREAD, SPREAD) + uFocus.x - HALF_SPREAD;
          float wz = mod(rawWz - uFocus.y + HALF_SPREAD, SPREAD) + uFocus.y - HALF_SPREAD;

          float wrappedY = mod(aOrigin.y + uTime * uSpeedY * speedMul, H_MAX);
          float wy = 0.22 + wrappedY;

          float edgeX = clamp((HALF_SPREAD - abs(wx - uFocus.x)) * 0.5, 0.0, 1.0);
          float edgeZ = clamp((HALF_SPREAD - abs(wz - uFocus.y)) * 0.5, 0.0, 1.0);
          float yNorm = wrappedY / H_MAX;
          float edgeY = clamp(min(yNorm / 0.12, (1.0 - yNorm) / 0.15), 0.0, 1.0);
          float twinkle = 0.72 + sin(uTime * 2.4 + phase * 3.1) * 0.28;
          float s = uBaseScale * sizeMul * twinkle * edgeX * edgeZ * edgeY;

          vec3 worldPos = vec3(wx, wy, wz) + position * s;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec3 vColor;

        void main() {
          gl_FragColor = vec4(vColor, uOpacity);
        }
      `,
    });

    this.ambientMesh = new THREE.InstancedMesh(ambGeo, this.ambientMat, MAX_AMBIENT_PARTICLES);
    this.ambientMesh.frustumCulled = false;
    this.ambientMesh.updateMatrix();
    this.ambientMesh.matrixAutoUpdate = false;
    this.scene.add(this.ambientMesh);
    this.setAmbientBiome('dirt_cavern');

    // WebGL context loss safety
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);

    // ResizeObserver for crisp responsive viewport + exact mouse raycasting
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
    this.handleResize();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
  }

  private addOutlinedBox(
    parent: THREE.Object3D,
    sx: number,
    sy: number,
    sz: number,
    px: number,
    py: number,
    pz: number,
    mat: THREE.Material | THREE.Material[],
    outlineThickness = 1.1,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.unitBoxGeo, mat);
    mesh.scale.set(sx, sy, sz);
    mesh.position.set(px, py, pz);
    parent.add(mesh);

    const outline = new THREE.Mesh(this.unitBoxGeo, this.outlineMat);
    outline.scale.set(sx * outlineThickness, sy * outlineThickness, sz * outlineThickness);
    outline.position.set(px, py, pz);
    parent.add(outline);
    return mesh;
  }

  private buildExplorerRig(cloakHex: string, tunicHex: string): ExplorerRig {
    const root = new THREE.Group();

    // Soft grounded radial contact shadow disc
    const shadow = new THREE.Mesh(this.actorShadowGeo, this.actorShadowMat);
    shadow.scale.set(1.02, 1, 1.02);
    shadow.position.y = 0.018;
    root.add(shadow);

    const body = new THREE.Group();
    root.add(body);

    const baseBootColor = new THREE.Color(0x4a2f1d);
    const baseTunicColor = new THREE.Color(tunicHex);
    const baseCloakColor = new THREE.Color(cloakHex);
    const baseSkinColor = new THREE.Color(0xf2c7a2);
    const baseHelmetColor = new THREE.Color(0xc99a4c);
    const baseHairColor = new THREE.Color(0x5b3720);
    const baseLeatherColor = new THREE.Color(0x3f2718);

    const bootMat = new THREE.MeshStandardMaterial({ color: baseBootColor.clone(), roughness: 0.82 });
    const tunicMat = new THREE.MeshStandardMaterial({
      color: baseTunicColor.clone(),
      map: this.textures.armorTexture,
      roughness: 0.62,
      metalness: 0.16,
    });
    const cloakMat = new THREE.MeshStandardMaterial({
      color: baseCloakColor.clone(),
      map: this.textures.cloakTexture,
      roughness: 0.78,
    });
    const skinMat = new THREE.MeshStandardMaterial({ color: baseSkinColor.clone(), roughness: 0.65 });
    const hairMat = new THREE.MeshStandardMaterial({ color: baseHairColor.clone(), roughness: 0.86 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: baseLeatherColor.clone(), roughness: 0.85 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9a74a, roughness: 0.28, metalness: 0.82 });
    const faceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.faceTexture,
      roughness: 0.58,
      emissive: new THREE.Color(0x3a2c24),
      emissiveIntensity: 0.25,
    });
    const helmetMat = new THREE.MeshStandardMaterial({
      color: baseHelmetColor.clone(),
      roughness: 0.32,
      metalness: 0.68,
    });
    const headlampMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
    const packMat = new THREE.MeshStandardMaterial({ color: 0x6e4b2c, roughness: 0.84 });
    const shieldMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.35,
      metalness: 0.65,
    });

    // Legs / chunky cuffed boots
    const leftLeg = this.addOutlinedBox(body, 0.145, 0.24, 0.175, -0.095, 0.12, 0.01, bootMat, 1.15);
    const rightLeg = this.addOutlinedBox(body, 0.145, 0.24, 0.175, 0.095, 0.12, 0.01, bootMat, 1.15);

    // Chunky pixel-textured torso tunic/armor + waist belt & brass buckle
    this.addOutlinedBox(body, 0.36, 0.34, 0.24, 0, 0.43, 0, tunicMat, 1.1);
    this.addOutlinedBox(body, 0.385, 0.075, 0.265, 0, 0.30, 0, leatherMat, 1.08);
    const buckle = new THREE.Mesh(this.unitBoxGeo, brassMat);
    buckle.scale.set(0.085, 0.075, 0.04);
    buckle.position.set(0, 0.30, 0.138);
    body.add(buckle);

    // Adventurer leather backpack + rolled bedroll (back face at z = -0.235)
    this.addOutlinedBox(body, 0.26, 0.24, 0.12, 0, 0.44, -0.175, packMat, 1.11);
    this.addOutlinedBox(body, 0.28, 0.075, 0.085, 0, 0.58, -0.195, cloakMat, 1.1);

    // Scarf collar + cleanly spaced hanging cape tail (front face at z = -0.255 -> zero clipping!)
    this.addOutlinedBox(body, 0.42, 0.11, 0.30, 0, 0.585, 0, cloakMat, 1.09);
    const cloak = new THREE.Mesh(this.unitBoxGeo, cloakMat);
    cloak.scale.set(0.32, 0.30, 0.04);
    cloak.position.set(0, 0.36, -0.275);
    cloak.rotation.x = 0.14;
    body.add(cloak);

    // Expressive pixel-art head (face on +Z front face)
    const headMats = [skinMat, skinMat, skinMat, skinMat, faceMat, skinMat];
    this.addOutlinedBox(body, 0.31, 0.28, 0.29, 0, 0.77, 0, headMats, 1.11);

    // Default adventurer hair + subtle leather headband & compact lamp clip (shown when unarmored)
    const hairGroup = new THREE.Group();
    this.addOutlinedBox(hairGroup, 0.33, 0.085, 0.32, 0, 0.92, -0.01, hairMat, 1.1);
    this.addOutlinedBox(hairGroup, 0.32, 0.21, 0.075, 0, 0.79, -0.142, hairMat, 1.09);
    this.addOutlinedBox(hairGroup, 0.055, 0.16, 0.19, -0.155, 0.80, -0.03, hairMat, 1.12);
    this.addOutlinedBox(hairGroup, 0.055, 0.16, 0.19, 0.155, 0.80, -0.03, hairMat, 1.12);
    this.addOutlinedBox(hairGroup, 0.31, 0.068, 0.05, 0, 0.875, 0.138, hairMat, 1.08);
    // Leather headband + small brass lamp clip
    const hairBand = new THREE.Mesh(this.unitBoxGeo, leatherMat);
    hairBand.scale.set(0.34, 0.042, 0.315);
    hairBand.position.set(0, 0.885, 0.005);
    hairGroup.add(hairBand);
    const clipLamp = new THREE.Mesh(this.unitBoxGeo, headlampMat);
    clipLamp.scale.set(0.085, 0.055, 0.055);
    clipLamp.position.set(0, 0.885, 0.165);
    hairGroup.add(clipLamp);
    body.add(hairGroup);

    // Equipped armored helmet (stepped Core Keeper-style domed helm with visor brim & crest)
    const armorHelmGroup = new THREE.Group();
    armorHelmGroup.visible = false;
    this.addOutlinedBox(armorHelmGroup, 0.35, 0.085, 0.33, 0, 0.90, 0, helmetMat, 1.1);
    this.addOutlinedBox(armorHelmGroup, 0.29, 0.10, 0.27, 0, 0.975, -0.01, helmetMat, 1.1);
    this.addOutlinedBox(armorHelmGroup, 0.075, 0.05, 0.29, 0, 1.03, -0.01, brassMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.06, 0.13, 0.14, -0.165, 0.79, -0.02, helmetMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.06, 0.13, 0.14, 0.165, 0.79, -0.02, helmetMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.31, 0.04, 0.11, 0, 0.895, 0.17, leatherMat, 1.1);
    const headlampBezel = new THREE.Mesh(this.unitBoxGeo, brassMat);
    headlampBezel.scale.set(0.115, 0.085, 0.06);
    headlampBezel.position.set(0, 0.935, 0.155);
    armorHelmGroup.add(headlampBezel);
    const headlamp = new THREE.Mesh(this.unitBoxGeo, headlampMat);
    headlamp.scale.set(0.085, 0.06, 0.05);
    headlamp.position.set(0, 0.935, 0.178);
    armorHelmGroup.add(headlamp);
    body.add(armorHelmGroup);

    // Subtle soft headlamp glow shared across both default hair clip and equipped helmet
    const headlampGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.glowSpriteTexture,
        color: 0xffe8a3,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    headlampGlow.scale.setScalar(0.3);
    headlampGlow.position.set(0, 0.91, 0.235);
    body.add(headlampGlow);

    // Left arm + hand + swappable offhand Shield
    const leftArm = new THREE.Group();
    leftArm.position.set(-0.245, 0.52, 0.02);
    body.add(leftArm);
    this.addOutlinedBox(leftArm, 0.13, 0.19, 0.13, 0, -0.065, 0, tunicMat, 1.14);
    this.addOutlinedBox(leftArm, 0.095, 0.085, 0.095, 0, -0.185, 0.015, skinMat, 1.14);

    const shieldMesh = new THREE.Group();
    shieldMesh.visible = false;
    shieldMesh.position.set(-0.075, -0.11, 0.12);
    const shieldPlate = this.addOutlinedBox(shieldMesh, 0.28, 0.34, 0.06, 0, 0, 0, shieldMat, 1.14);
    shieldPlate.castShadow = false;
    const shieldBoss = new THREE.Mesh(this.unitBoxGeo, brassMat);
    shieldBoss.scale.set(0.1, 0.1, 0.08);
    shieldBoss.position.set(0, 0, 0.03);
    shieldMesh.add(shieldBoss);
    leftArm.add(shieldMesh);

    // Right arm + hand + dynamic held item anchor
    const rightArm = new THREE.Group();
    rightArm.position.set(0.245, 0.52, 0.03);
    body.add(rightArm);
    this.addOutlinedBox(rightArm, 0.13, 0.19, 0.13, 0, -0.065, 0, tunicMat, 1.14);
    this.addOutlinedBox(rightArm, 0.095, 0.085, 0.095, 0, -0.185, 0.015, skinMat, 1.14);

    const heldAnchor = new THREE.Group();
    heldAnchor.position.set(0.02, -0.17, 0.11);
    heldAnchor.rotation.y = 0.24;
    rightArm.add(heldAnchor);

    const rig: ExplorerRig = {
      root,
      body,
      cloak,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      heldAnchor,
      heldFlame: null,
      shieldMesh,
      hairGroup,
      armorHelmGroup,
      headlampMat,
      tunicMat,
      cloakMat,
      helmetMat,
      bootMat,
      skinMat,
      faceMat,
      packMat,
      hairMat,
      leatherMat,
      shieldMat,
      baseTunicColor,
      baseCloakColor,
      baseHelmetColor,
      baseBootColor,
      baseSkinColor,
      baseHairColor,
      baseLeatherColor,
      appearanceHash: '',
    };

    // Start with default copper pickaxe silhouette
    this.applyAppearanceToRig(rig, { heldItemId: 'copper_pickaxe' });
    return rig;
  }

  private clearGroupChildren(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      this.disposeObjectTree(child, this.sharedSkip);
    }
  }

  private buildHeldItemMesh(itemId: string | null | undefined): {
    group: THREE.Group;
    flame: THREE.Object3D | null;
  } {
    const group = new THREE.Group();
    const kind = resolveHeldVisualKind(itemId);
    if (kind === 'none' || !itemId) {
      return { group, flame: null };
    }

    const def = getItemDef(itemId);
    const accentHex = def?.accentHex ?? '#e07a3c';
    const makeAccentMat = () => this.getHeldItemMaterial(kind, accentHex);

    let flame: THREE.Object3D | null = null;

    if (kind === 'pickaxe') {
      const handle = new THREE.Mesh(this.unitBoxGeo, this.torchWoodMat);
      handle.scale.set(0.055, 0.055, 0.56);
      handle.position.set(0, 0, 0.2);
      group.add(handle);
      this.addOutlinedBox(group, 0.44, 0.075, 0.1, 0, 0, 0.44, makeAccentMat(), 1.14);
    } else if (kind === 'sword') {
      const grip = new THREE.Mesh(this.unitBoxGeo, this.torchWoodMat);
      grip.scale.set(0.055, 0.055, 0.2);
      grip.position.set(0, 0, 0.04);
      group.add(grip);
      this.addOutlinedBox(group, 0.24, 0.07, 0.06, 0, 0, 0.14, this.enemyCrownMat, 1.16);
      this.addOutlinedBox(group, 0.1, 0.04, 0.62, 0, 0, 0.46, makeAccentMat(), 1.18);
    } else if (kind === 'axe') {
      const handle = new THREE.Mesh(this.unitBoxGeo, this.torchWoodMat);
      handle.scale.set(0.06, 0.06, 0.62);
      handle.position.set(0, 0, 0.22);
      group.add(handle);
      this.addOutlinedBox(group, 0.28, 0.22, 0.12, 0.06, 0, 0.46, makeAccentMat(), 1.14);
    } else if (kind === 'staff') {
      const shaft = new THREE.Mesh(this.unitBoxGeo, this.torchWoodMat);
      shaft.scale.set(0.055, 0.055, 0.72);
      shaft.position.set(0, 0, 0.26);
      group.add(shaft);
      const orb = new THREE.Mesh(this.unitOctaGeo, makeAccentMat());
      orb.scale.setScalar(0.115);
      orb.position.set(0, 0.02, 0.64);
      group.add(orb);
      flame = orb;
    } else if (kind === 'torch') {
      const stick = new THREE.Mesh(this.unitBoxGeo, this.torchWoodMat);
      stick.scale.set(0.065, 0.34, 0.065);
      stick.position.set(0, 0.1, 0.12);
      stick.rotation.x = 0.22;
      group.add(stick);
      const f = new THREE.Mesh(this.unitOctaGeo, this.torchFlameMat);
      f.scale.setScalar(0.11);
      f.position.set(0, 0.3, 0.16);
      group.add(f);
      const glow = new THREE.Sprite(this.heldTorchGlowMat);
      glow.scale.setScalar(0.62);
      glow.position.set(0, 0.32, 0.16);
      group.add(glow);
      flame = f;
    } else if (kind === 'bomb') {
      const bomb = new THREE.Mesh(this.unitSphereGeo, makeAccentMat());
      bomb.scale.setScalar(0.15);
      bomb.position.set(0, 0.02, 0.18);
      group.add(bomb);
      const spark = new THREE.Mesh(this.unitOctaGeo, this.torchFlameMat);
      spark.scale.setScalar(0.055);
      spark.position.set(0, 0.2, 0.18);
      group.add(spark);
      flame = spark;
    } else if (kind === 'consumable') {
      const vial = new THREE.Mesh(this.unitCylGeo, makeAccentMat());
      vial.scale.set(0.09, 0.18, 0.09);
      vial.position.set(0, 0.03, 0.16);
      group.add(vial);
    } else {
      // block / station / chest / bridge
      this.addOutlinedBox(group, 0.22, 0.22, 0.22, 0, 0.02, 0.18, makeAccentMat(), 1.14);
    }

    return { group, flame };
  }

  private getHeldItemMaterial(kind: HeldVisualKind, accentHex: string): THREE.MeshStandardMaterial {
    const key = `${kind}:${accentHex}`;
    let mat = this.heldItemMatPool.get(key);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: accentHex,
        roughness: 0.28,
        metalness: kind === 'consumable' || kind === 'block' ? 0.2 : 0.78,
        emissive: kind === 'staff' ? new THREE.Color(accentHex) : new THREE.Color(0x000000),
        emissiveIntensity: kind === 'staff' ? 0.85 : 0,
      });
      this.heldItemMatPool.set(key, mat);
      this.sharedSkip.add(mat);
    }
    return mat;
  }

  private applyAppearanceToRig(
    rig: ExplorerRig,
    appearance: PlayerAppearance | undefined,
    fallbackTunicHex?: string,
  ): void {
    const hash = buildRigAppearanceCacheKey(appearance, fallbackTunicHex);
    if (rig.appearanceHash === hash) return;
    rig.appearanceHash = hash;

    // Held item mesh swap
    this.clearGroupChildren(rig.heldAnchor);
    const held = this.buildHeldItemMesh(appearance?.heldItemId);
    rig.heldAnchor.add(held.group);
    rig.heldFlame = held.flame;

    // Offhand shield reflection
    const shieldDef = appearance?.shieldItemId ? getItemDef(appearance.shieldItemId) : undefined;
    rig.shieldMesh.visible = Boolean(appearance?.shieldItemId);
    if (shieldDef) {
      rig.shieldMat.color.set(shieldDef.accentHex);
    }

    // Armor tint & helmet visibility reflection (hair when unarmored, stepped helm when equipped)
    const helmDef = appearance?.helmetItemId ? getItemDef(appearance.helmetItemId) : undefined;
    const chestDef = appearance?.chestItemId ? getItemDef(appearance.chestItemId) : undefined;
    const legsDef = appearance?.legsItemId ? getItemDef(appearance.legsItemId) : undefined;

    const hasHelm = Boolean(helmDef);
    rig.hairGroup.visible = !hasHelm;
    rig.armorHelmGroup.visible = hasHelm;

    rig.baseHelmetColor.set(helmDef?.accentHex ?? '#c99a4c');
    rig.baseTunicColor.set(chestDef?.accentHex ?? fallbackTunicHex ?? '#2f5e7d');
    rig.baseBootColor.set(legsDef?.accentHex ?? '#4a2f1d');

    rig.helmetMat.color.copy(rig.baseHelmetColor);
    rig.tunicMat.color.copy(rig.baseTunicColor);
    rig.bootMat.color.copy(rig.baseBootColor);
  }

  public updatePlayerAppearance(appearance: PlayerAppearance): void {
    this.applyAppearanceToRig(this.explorerRig, appearance, '#2f5e7d');

    const heldId = appearance.heldItemId ?? '';
    if (this.lastPlayerLightKey === heldId) return;
    this.lastPlayerLightKey = heldId;

    // Sync held light tint & warmth for crisp Core Keeper exploration feel
    const kind = resolveHeldVisualKind(appearance.heldItemId);
    if (kind === 'torch') {
      this.playerLight.color.setHex(0xffb454);
      this.playerLight.intensity = 2.65;
      this.playerLight.distance = 12.2;
      this.explorerRig.headlampMat.color.setHex(0xffe4a8);
    } else if (kind === 'staff') {
      const def = appearance.heldItemId ? getItemDef(appearance.heldItemId) : undefined;
      this.playerLight.color.set(def?.accentHex ?? '#38bdf8');
      this.playerLight.intensity = 1.95;
      this.playerLight.distance = 9.2;
      this.explorerRig.headlampMat.color.set(def?.accentHex ?? '#e0f2fe');
    } else {
      this.playerLight.color.setHex(0xcfe2ff);
      this.playerLight.intensity = 1.45;
      this.playerLight.distance = 8.4;
      this.explorerRig.headlampMat.color.setHex(0xfff3c4);
    }
  }

  private tintRigByLight(rig: ExplorerRig, wx: number, wz: number, minLum: number): void {
    const lum = this.lighting.sampleLight(wx, wz, _sampleLight);
    const scale = Math.min(1.18, Math.max(minLum, lum * 0.72 + minLum * 0.45));
    // Warm/cool color pull without erasing character readability
    const maxC = Math.max(0.01, _sampleLight.r, _sampleLight.g, _sampleLight.b);
    _tintLight.setRGB(
      (0.45 + 0.55 * (_sampleLight.r / maxC)) * scale,
      (0.45 + 0.55 * (_sampleLight.g / maxC)) * scale,
      (0.45 + 0.55 * (_sampleLight.b / maxC)) * scale,
    );
    rig.tunicMat.color.copy(rig.baseTunicColor).multiply(_tintLight);
    rig.cloakMat.color.copy(rig.baseCloakColor).multiply(_tintLight);
    rig.helmetMat.color.copy(rig.baseHelmetColor).multiply(_tintLight);
    rig.bootMat.color.copy(rig.baseBootColor).multiply(_tintLight);
    rig.skinMat.color.copy(rig.baseSkinColor).multiply(_tintLight);
    rig.hairMat.color.copy(rig.baseHairColor).multiply(_tintLight);
    rig.leatherMat.color.copy(rig.baseLeatherColor).multiply(_tintLight);
  }

  private buildCoreMonument() {
    const root = new THREE.Group();
    root.position.set(0.5, 0, 0.5);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x333c4a, roughness: 0.78, metalness: 0.15 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a24d, roughness: 0.24, metalness: 0.85 });
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x00c8ff,
      emissiveIntensity: 1.95,
      roughness: 0.12,
      metalness: 0.08,
    });

    const haloMat = new THREE.MeshBasicMaterial({
      map: this.textures.lightHaloTexture,
      color: 0x00c8ff,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const halo = new THREE.Mesh(this.dropHaloGeo, haloMat);
    halo.position.y = 0.045;
    halo.scale.setScalar(6.2);
    halo.renderOrder = 2;
    root.add(halo);

    // Crisp rotating arcane rune ring beneath the pedestal
    const runeRing = new THREE.Mesh(
      this.unitRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    runeRing.rotation.x = -Math.PI / 2;
    runeRing.position.y = 0.055;
    runeRing.scale.setScalar(1.38);
    runeRing.renderOrder = 3;
    root.add(runeRing);

    // Stepped octagonal base (static matrices frozen once)
    const base1 = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.84, 0.22, 8), stoneMat);
    base1.position.y = 0.11;
    base1.updateMatrix();
    base1.matrixAutoUpdate = false;
    root.add(base1);

    const base2 = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.62, 0.24, 8), stoneMat);
    base2.position.y = 0.34;
    base2.updateMatrix();
    base2.matrixAutoUpdate = false;
    root.add(base2);

    const brassTrim = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.045, 8, 24), brassMat);
    brassTrim.rotation.x = Math.PI / 2;
    brassTrim.position.y = 0.46;
    brassTrim.updateMatrix();
    brassTrim.matrixAutoUpdate = false;
    root.add(brassTrim);

    // 4 corner rune pillars (shared geometry, frozen static matrices)
    const pillarGeo = new THREE.BoxGeometry(0.14, 0.68, 0.14);
    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const pillar = new THREE.Mesh(pillarGeo, stoneMat);
      pillar.position.set(Math.cos(angle) * 0.56, 0.46, Math.sin(angle) * 0.56);
      pillar.updateMatrix();
      pillar.matrixAutoUpdate = false;
      root.add(pillar);
    }

    // Levitating Abyssal Core crystal + vivid additive cyan glow aura
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), crystalMat);
    crystal.position.y = 1.15;
    root.add(crystal);

    const coreGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.glowSpriteTexture,
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    coreGlow.position.y = 1.15;
    coreGlow.scale.setScalar(2.15);
    coreGlow.renderOrder = 6;
    root.add(coreGlow);

    // Counter-rotating arcane brass rings
    const ringA = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.028, 6, 24), brassMat);
    ringA.position.y = 1.15;
    root.add(ringA);

    const ringB = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.022, 6, 24), crystalMat);
    ringB.position.y = 1.15;
    root.add(ringB);

    // 3 socketable Boss Core Relic orbs (hidden until socketed)
    const relicColors = [0x4ade80, 0xf97316, 0xc084fc];
    const relicOrbs: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const orb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.14, 0),
        new THREE.MeshStandardMaterial({
          color: relicColors[i],
          emissive: relicColors[i],
          emissiveIntensity: 1.8,
          roughness: 0.15,
        }),
      );
      orb.visible = false;
      root.add(orb);
      relicOrbs.push(orb);
    }

    return { root, crystal, crystalMat, ringA, ringB, halo, haloMat, runeRing, relicOrbs };
  }

  public setAmbientBiome(biomeId: string): void {
    if (this.ambientBiomeId === biomeId) return;
    this.ambientBiomeId = biomeId;
    const profile = getAmbientParticleProfile(biomeId);
    const u = this.ambientMat.uniforms;
    (u.uColorPrimary.value as THREE.Color).set(profile.colorHex);
    (u.uColorSecondary.value as THREE.Color).set(profile.secondaryHex);
    u.uSpeedY.value = profile.speedY;
    u.uDriftSpeed.value = profile.driftSpeed;
    u.uBaseScale.value = profile.scale;
    u.uOpacity.value = this.reducedMotion ? profile.opacity * 0.45 : profile.opacity;
  }

  public handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    this.canvasRect = { left: rect.left, top: rect.top, width, height };
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.floatingText.resize(width, height, this.renderer.getPixelRatio());
  }

  public screenToWorldTile(clientX: number, clientY: number): { wx: number; wz: number; tx: number; ty: number } {
    const nx = ((clientX - this.canvasRect.left) / this.canvasRect.width) * 2 - 1;
    const ny = -((clientY - this.canvasRect.top) / this.canvasRect.height) * 2 + 1;
    _ndc.set(nx, ny);
    _raycaster.setFromCamera(_ndc, this.camera);
    _raycaster.ray.intersectPlane(_groundPlane, _hitPoint);
    return {
      wx: _hitPoint.x,
      wz: _hitPoint.z,
      tx: Math.floor(_hitPoint.x),
      ty: Math.floor(_hitPoint.z),
    };
  }

  public addCameraTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  public spawnFloatingText(
    wx: number,
    wy: number,
    wz: number,
    text: string,
    kind: FloatingTextKind,
  ): void {
    this.floatingText.spawn(wx, wy, wz, text, kind);
  }

  public spawnParticles(
    wx: number,
    wy: number,
    wz: number,
    hexColor: string,
    count: number,
    speed = 2.6,
  ): void {
    for (let i = 0; i < count; i++) {
      const idx = this.particleCursor;
      const p = this.particles[idx];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      const angle = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.75) * speed;
      p.active = true;
      p.x = wx + (Math.random() - 0.5) * 0.35;
      p.y = wy + Math.random() * 0.25;
      p.z = wz + (Math.random() - 0.5) * 0.35;
      p.vx = Math.cos(angle) * spd;
      p.vy = 1.6 + Math.random() * 2.4;
      p.vz = Math.sin(angle) * spd;
      p.life = 0;
      p.maxLife = 0.28 + Math.random() * 0.34;
      p.scale = 0.65 + Math.random() * 0.85;
      p.color.set(hexColor);
      this.particleMesh.setColorAt(idx, p.color);
    }
    if (count > 0) {
      this.particleColorDirty = true;
    }
  }

  private getSlashGeos(kind: HeldVisualKind): { outer: THREE.RingGeometry; core: THREE.RingGeometry } {
    let entry = this.slashGeoCache.get(kind);
    if (!entry) {
      const style = getSlashArcStyle(kind);
      const outer = new THREE.RingGeometry(
        style.innerRadius,
        style.outerRadius,
        16,
        1,
        -style.arcSpan * 0.5,
        style.arcSpan,
      );
      outer.rotateX(-Math.PI / 2);
      const core = new THREE.RingGeometry(
        style.outerRadius - 0.16,
        style.outerRadius + 0.04,
        16,
        1,
        -style.arcSpan * 0.42,
        style.arcSpan * 0.84,
      );
      core.rotateX(-Math.PI / 2);
      entry = { outer, core };
      this.slashGeoCache.set(kind, entry);
    }
    return entry;
  }

  public spawnSlashArc(
    wx: number,
    wz: number,
    yawAngle: number,
    colorHex: string,
    kind: HeldVisualKind = 'sword',
  ): void {
    const style = getSlashArcStyle(kind);
    const geos = this.getSlashGeos(kind);

    let slot = this.slashBursts.find((s) => !s.active);
    if (!slot) {
      if (this.slashBursts.length < MAX_SLASH_BURSTS) {
        const group = new THREE.Group();
        const outerMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.62,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const outerMesh = new THREE.Mesh(geos.outer, outerMat);
        group.add(outerMesh);

        const coreMat = new THREE.MeshBasicMaterial({
          color: style.coreHex,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const coreMesh = new THREE.Mesh(geos.core, coreMat);
        coreMesh.position.y = 0.02;
        group.add(coreMesh);

        this.scene.add(group);
        slot = {
          active: false,
          group,
          outerMesh,
          coreMesh,
          outerMat,
          coreMat,
          life: 0,
          maxLife: style.durationSec,
          baseYaw: yawAngle,
        };
        this.slashBursts.push(slot);
      } else {
        // Recycle oldest active burst in-place without allocating materials
        slot = this.slashBursts.reduce((a, b) => (b.life > a.life ? b : a));
      }
    }

    slot.active = true;
    slot.life = 0;
    slot.maxLife = style.durationSec;
    slot.baseYaw = yawAngle;
    slot.outerMesh.geometry = geos.outer;
    slot.outerMesh.scale.setScalar(style.glowScale * 0.88);
    slot.coreMesh.geometry = geos.core;
    slot.outerMat.color.set(colorHex);
    slot.outerMat.opacity = 0.62;
    slot.coreMat.color.set(style.coreHex);
    slot.coreMat.opacity = 0.92;
    slot.group.position.set(wx, 0.46, wz);
    slot.group.rotation.y = yawAngle;
    slot.group.scale.setScalar(0.95);
    slot.group.visible = true;
  }

  public spawnGuardBurst(wx: number, wz: number, colorHex = '#7dd3fc'): void {
    let slot = this.ringBursts.find((r) => !r.active);
    if (!slot) {
      if (this.ringBursts.length < MAX_RING_BURSTS) {
        const mat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.88,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.ringBurstGeo, mat);
        this.scene.add(mesh);
        slot = { active: false, mesh, mat, life: 0, maxLife: 0.34, maxScale: 1.85 };
        this.ringBursts.push(slot);
      } else {
        slot = this.ringBursts.reduce((a, b) => (b.life > a.life ? b : a));
      }
    }

    slot.active = true;
    slot.life = 0;
    slot.maxLife = 0.34;
    slot.maxScale = 1.85;
    slot.mat.color.set(colorHex);
    slot.mat.opacity = 0.88;
    slot.mesh.position.set(wx, 0.08, wz);
    slot.mesh.scale.setScalar(0.5);
    slot.mesh.visible = true;
    this.spawnParticles(wx, 0.6, wz, colorHex, 10, 3.4);
  }

  public spawnDashGhost(wx: number, wz: number, yaw: number, colorHex = '#38bdf8'): void {
    if (this.reducedMotion) return;
    let slot = this.dashGhosts.find((g) => !g.active);
    if (!slot) {
      if (this.dashGhosts.length < MAX_DASH_GHOSTS) {
        const mat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.42,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.dashGhostGeo, mat);
        this.scene.add(mesh);
        slot = { active: false, mesh, mat, life: 0, maxLife: 0.24 };
        this.dashGhosts.push(slot);
      } else {
        slot = this.dashGhosts.reduce((a, b) => (b.life > a.life ? b : a));
      }
    }

    slot.active = true;
    slot.life = 0;
    slot.maxLife = 0.24;
    slot.mat.color.set(colorHex);
    slot.mat.opacity = 0.42;
    slot.mesh.position.set(wx, 0.48, wz);
    slot.mesh.rotation.y = yaw;
    slot.mesh.visible = true;
  }

  public syncChunk(chunk: ChunkData): void {
    this.chunkMeshes.syncChunk(chunk);
  }

  public removeChunk(key: string): void {
    this.chunkMeshes.removeChunk(key);
  }

  public clearChunks(): void {
    this.chunkMeshes.clearAll();
  }

  public updateHoverCursor(tx: number | null, ty: number | null, inReach: boolean, hasWall: boolean): void {
    if (tx === null || ty === null) {
      if (this.hoverCursor.visible) {
        this.hoverCursor.visible = false;
        this.lastHoverKey = '';
      }
      return;
    }
    const key = `${tx},${ty},${inReach ? 1 : 0},${hasWall ? 1 : 0}`;
    if (this.lastHoverKey === key && this.hoverCursor.visible) return;
    this.lastHoverKey = key;
    this.hoverCursor.visible = true;
    this.hoverCursor.position.set(tx + 0.5, hasWall ? 0.45 : 0.08, ty + 0.5);
    this.hoverCursor.scale.set(1, hasWall ? 1 : 0.16, 1);
    this.hoverMat.color.setHex(inReach ? 0xfbbf24 : 0xef4444);
    this.hoverMat.opacity = inReach ? 0.95 : 0.45;
    this.hoverTopRim.visible = hasWall;
    this.hoverTopMat.color.setHex(inReach ? 0xfde047 : 0xf87171);
    this.hoverTopMat.opacity = inReach ? 0.85 : 0.35;
  }

  private getDropVisualMeta(itemId: string): { color: THREE.Color; isRare: boolean } {
    let cached = this.dropDefCache.get(itemId);
    if (!cached) {
      const def = getItemDef(itemId);
      cached = {
        color: new THREE.Color(def?.accentHex ?? '#f59e0b'),
        isRare: isRareDropItem(itemId),
      };
      this.dropDefCache.set(itemId, cached);
    }
    return cached;
  }

  public updateDroppedItems(items: DroppedItem[], elapsedSec: number, alpha = 1): void {
    if (items.length === 0 && !this.hadActiveDrops) return;

    this.dropGemPool.reset();
    this.dropShadowPool.reset();
    this.dropHaloPool.reset();
    this.dropBeaconPool.reset();

    const fx = this.camTargetX;
    const fz = this.camTargetZ;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rx = item.x - item.vx * 0.05 * (1 - alpha);
      const ry = item.y - item.vy * 0.05 * (1 - alpha);
      if (!isWithinRenderRadiusSq(rx, ry, fx, fz, DROP_RENDER_RADIUS_SQ)) continue;

      const meta = this.getDropVisualMeta(item.itemId);
      const isRare = meta.isRare;
      const bob = Math.sin(elapsedSec * 4.5 + item.id) * 0.065;

      // 1. Rotating loot gem (lightmap-tinted via per-instance color)
      const lum = this.lighting.sampleLight(rx, ry, _sampleLight);
      const visScale = Math.min(1.2, Math.max(isRare ? 0.65 : 0.35, lum * 0.75 + 0.25));
      _instColor.copy(meta.color).multiplyScalar(visScale);
      const gemScale = isRare ? 1.24 : 1.0;
      _pPos.set(rx, 0.25 + bob, ry);
      _pQuat.setFromAxisAngle(_upAxis, elapsedSec * 2.4 + item.id);
      _pScale.set(gemScale, gemScale, gemScale);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.dropGemPool.push(_pMat, _instColor);

      // 2. Contact shadow
      _pPos.set(rx, 0.05, ry);
      _pQuat.identity();
      _pScale.set(0.42, 1, 0.42);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.dropShadowPool.push(_pMat);

      // 3. Additive ground halo (additive brightness = baseColor * opacity)
      if (isRare) {
        const pulse = 0.85 + Math.sin(elapsedSec * 6.5 + item.id) * 0.2;
        const hs = 1.38 * pulse;
        _pPos.set(rx, 0.04, ry);
        _pScale.set(hs, hs, hs);
        _pMat.compose(_pPos, _pQuat, _pScale);
        _instColor.copy(meta.color).multiplyScalar(0.45 + pulse * 0.2);
        this.dropHaloPool.push(_pMat, _instColor);

        // 4. Rare loot vertical light beacon
        _pPos.set(rx, 0.75, ry);
        _pScale.set(1, 1, 1);
        _pMat.compose(_pPos, _pQuat, _pScale);
        _instColor.copy(meta.color).multiplyScalar(0.16 + Math.sin(elapsedSec * 4.8 + item.id) * 0.08);
        this.dropBeaconPool.push(_pMat, _instColor);
      } else {
        _pPos.set(rx, 0.04, ry);
        _pScale.set(0.72, 0.72, 0.72);
        _pMat.compose(_pPos, _pQuat, _pScale);
        _instColor.copy(meta.color).multiplyScalar(0.26);
        this.dropHaloPool.push(_pMat, _instColor);
      }
    }

    this.dropGemPool.flush();
    this.dropShadowPool.flush();
    this.dropHaloPool.flush();
    this.dropBeaconPool.flush();
    this.hadActiveDrops = this.dropGemPool.count > 0;
  }

  private buildEnemyVisual(enemy: EnemyInstance): EnemyVisual {
    const def = getEnemyDef(enemy.defId);
    const primaryHex = def?.primaryHex ?? '#4ade80';
    const accentHex = def?.accentHex ?? '#166534';
    const r = enemy.radius;

    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    // Soft radial contact shadow disc
    const shadow = new THREE.Mesh(this.actorShadowGeo, this.actorShadowMat);
    shadow.scale.set(r * 2.35, 1, r * 2.35);
    shadow.position.y = 0.02;
    root.add(shadow);

    const baseBodyColor = new THREE.Color(primaryHex);
    const baseAccentColor = new THREE.Color(accentHex);
    const baseEmissive = baseBodyColor.clone();
    const baseEmissiveIntensity = enemy.isBoss ? 0.42 : 0.22;

    const bodyMat = new THREE.MeshStandardMaterial({
      color: baseBodyColor.clone(),
      emissive: baseEmissive.clone(),
      emissiveIntensity: baseEmissiveIntensity,
      roughness: 0.36,
      metalness: enemy.policy === 'kiter' || enemy.policy === 'boss_mage' ? 0.45 : 0.12,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: baseAccentColor.clone(),
      roughness: 0.55,
      metalness: 0.22,
    });
    const eyeMat = enemy.isBoss ? this.enemyEyeBossMat : this.enemyEyeMobMat;

    let segmentMeshes: THREE.Mesh[] | undefined;
    let orbitOrbs: THREE.Mesh[] | undefined;

    if (enemy.policy === 'leaper' || enemy.policy === 'boss_slime') {
      const dome = new THREE.Mesh(this.unitSphereGeo, bodyMat);
      dome.scale.set(r * 0.98, r * 0.74, r * 0.98);
      dome.position.y = r * 0.65;
      bodyGroup.add(dome);
      const domeOut = new THREE.Mesh(this.unitSphereGeo, this.outlineMat);
      domeOut.scale.set(r * 1.07, r * 0.82, r * 1.07);
      domeOut.position.y = r * 0.65;
      bodyGroup.add(domeOut);

      const core = new THREE.Mesh(this.unitOctaGeo, accentMat);
      core.scale.setScalar(r * 0.42);
      core.position.y = r * 0.58;
      bodyGroup.add(core);

      const eyeL = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeL.scale.set(r * 0.24, r * 0.24, r * 0.14);
      eyeL.position.set(-r * 0.32, r * 0.78, r * 0.78);
      bodyGroup.add(eyeL);

      const eyeR = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeR.scale.set(r * 0.24, r * 0.24, r * 0.14);
      eyeR.position.set(r * 0.32, r * 0.78, r * 0.78);
      bodyGroup.add(eyeR);

      if (enemy.isBoss) {
        const crown = new THREE.Mesh(this.unitCylGeo, this.enemyCrownMat);
        crown.scale.set(r * 0.48, r * 0.35, r * 0.48);
        crown.position.y = r * 1.48;
        bodyGroup.add(crown);
      }
    } else if (
      enemy.policy === 'charger' ||
      enemy.policy === 'boss_worm' ||
      enemy.policy === 'boss_dragon'
    ) {
      const head = new THREE.Mesh(this.unitSphereGeo, bodyMat);
      head.scale.setScalar(r * 0.9);
      head.position.y = r * 0.75;
      bodyGroup.add(head);
      const headOut = new THREE.Mesh(this.unitSphereGeo, this.outlineMat);
      headOut.scale.setScalar(r * 0.99);
      headOut.position.y = r * 0.75;
      bodyGroup.add(headOut);

      const eyeL = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeL.scale.set(r * 0.18, r * 0.16, r * 0.12);
      eyeL.position.set(-r * 0.34, r * 0.92, r * 0.72);
      bodyGroup.add(eyeL);
      const eyeR = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeR.scale.set(r * 0.18, r * 0.16, r * 0.12);
      eyeR.position.set(r * 0.34, r * 0.92, r * 0.72);
      bodyGroup.add(eyeR);

      const mandL = new THREE.Mesh(this.unitConeGeo, this.enemyMandibleMat);
      mandL.scale.set(r * 0.24, r * 0.72, r * 0.24);
      mandL.rotation.x = Math.PI / 2;
      mandL.position.set(-r * 0.36, r * 0.62, r * 0.92);
      bodyGroup.add(mandL);

      const mandR = new THREE.Mesh(this.unitConeGeo, this.enemyMandibleMat);
      mandR.scale.set(r * 0.24, r * 0.72, r * 0.24);
      mandR.rotation.x = Math.PI / 2;
      mandR.position.set(r * 0.36, r * 0.62, r * 0.92);
      bodyGroup.add(mandR);

      if (enemy.isBoss) {
        segmentMeshes = [];
        const segCount = enemy.policy === 'boss_dragon' ? 5 : 4;
        for (let i = 0; i < segCount; i++) {
          const seg = new THREE.Mesh(
            this.unitSphereGeo,
            i % 2 === 0 ? accentMat : bodyMat,
          );
          seg.scale.setScalar(r * (0.78 - i * 0.08));
          seg.position.set(0, r * 0.68, -(i + 1) * r * 1.1);
          bodyGroup.add(seg);
          segmentMeshes.push(seg);
        }
      } else {
        const tail = new THREE.Mesh(this.unitSphereGeo, accentMat);
        tail.scale.setScalar(r * 0.66);
        tail.position.set(0, r * 0.55, -r * 0.85);
        bodyGroup.add(tail);
      }
    } else {
      // Arcane Sentinel / Lich Mage Boss
      const cloak = new THREE.Mesh(this.unitConeGeo, accentMat);
      cloak.scale.set(r * 0.78, r * 1.7, r * 0.78);
      cloak.position.y = r * 0.95;
      bodyGroup.add(cloak);
      const cloakOut = new THREE.Mesh(this.unitConeGeo, this.outlineMat);
      cloakOut.scale.set(r * 0.86, r * 1.78, r * 0.86);
      cloakOut.position.y = r * 0.95;
      bodyGroup.add(cloakOut);

      const hood = new THREE.Mesh(this.unitOctaGeo, bodyMat);
      hood.scale.setScalar(r * 0.52);
      hood.position.y = r * 1.75;
      bodyGroup.add(hood);
      const hoodOut = new THREE.Mesh(this.unitOctaGeo, this.outlineMat);
      hoodOut.scale.setScalar(r * 0.59);
      hoodOut.position.y = r * 1.75;
      bodyGroup.add(hoodOut);

      const eyeL = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeL.scale.set(r * 0.16, r * 0.14, r * 0.12);
      eyeL.position.set(-r * 0.18, r * 1.78, r * 0.36);
      bodyGroup.add(eyeL);

      const eyeR = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeR.scale.set(r * 0.16, r * 0.14, r * 0.12);
      eyeR.position.set(r * 0.18, r * 1.78, r * 0.36);
      bodyGroup.add(eyeR);

      orbitOrbs = [];
      const orbCount = enemy.isBoss ? 3 : 2;
      for (let i = 0; i < orbCount; i++) {
        const orb = new THREE.Mesh(this.unitOctaGeo, bodyMat);
        orb.scale.setScalar(r * 0.22);
        bodyGroup.add(orb);
        orbitOrbs.push(orb);
      }
    }

    // High-tier regular enemy horns/crest
    if (!enemy.isBoss && (r >= 0.52 || enemy.maxHp >= 250)) {
      const crownY =
        enemy.policy === 'kiter'
          ? r * 2.18
          : enemy.policy === 'charger'
            ? r * 1.48
            : r * 1.32;
      const hornL = new THREE.Mesh(this.unitConeGeo, accentMat);
      hornL.scale.set(r * 0.18, r * 0.46, r * 0.18);
      hornL.position.set(-r * 0.24, crownY, r * 0.05);
      hornL.rotation.z = 0.26;
      bodyGroup.add(hornL);

      const hornR = new THREE.Mesh(this.unitConeGeo, accentMat);
      hornR.scale.set(r * 0.18, r * 0.46, r * 0.18);
      hornR.position.set(r * 0.24, crownY, r * 0.05);
      hornR.rotation.z = -0.26;
      bodyGroup.add(hornR);
    }

    // Progress-driven ground attack telegraph ring during windup
    const telegraphGroup = new THREE.Group();
    telegraphGroup.visible = false;
    const telegraphMat = new THREE.MeshBasicMaterial({
      color: 0xf87171,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(this.unitRingGeo, telegraphMat);
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.04;
    telegraphGroup.add(outerRing);

    const telegraphInnerMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    const telegraphInner = new THREE.Mesh(this.unitCircleGeo, telegraphInnerMat);
    telegraphInner.scale.setScalar(0.15);
    telegraphInner.rotation.x = -Math.PI / 2;
    telegraphInner.position.y = 0.036;
    telegraphGroup.add(telegraphInner);
    this.scene.add(telegraphGroup);

    // Overhead mini HP bar for damaged regular mobs
    let hpBarBg: THREE.Mesh | null = null;
    let hpBarFill: THREE.Mesh | null = null;
    if (!enemy.isBoss) {
      hpBarBg = new THREE.Mesh(this.unitPlaneGeo, this.enemyHpBgMat);
      hpBarBg.scale.set(0.95, 0.13, 1);
      hpBarBg.position.set(0, r * 2.15 + 0.45, 0);
      hpBarBg.rotation.x = -Math.PI / 3;
      hpBarBg.visible = false;
      root.add(hpBarBg);

      hpBarFill = new THREE.Mesh(this.unitPlaneGeo, this.enemyHpFillMat);
      hpBarFill.scale.set(0.9, 0.09, 1);
      hpBarFill.position.set(0, r * 2.15 + 0.455, 0.01);
      hpBarFill.rotation.x = -Math.PI / 3;
      hpBarFill.visible = false;
      root.add(hpBarFill);
    }

    this.scene.add(root);
    return {
      root,
      bodyGroup,
      bodyMat,
      accentMat,
      baseBodyColor,
      baseAccentColor,
      baseEmissive,
      baseEmissiveIntensity,
      telegraphGroup,
      telegraphInner,
      telegraphMat,
      telegraphInnerMat,
      windupMaxSec: def?.windupSec ?? 0.65,
      hpBarBg,
      hpBarFill,
      segmentMeshes,
      orbitOrbs,
    };
  }

  public updateEnemies(
    enemies: EnemyInstance[],
    elapsedSec: number,
    dt: number,
    prevPositions: Map<number, { x: number; y: number }>,
    alpha: number,
  ): void {
    if (enemies.length === 0 && this.enemyVisuals.size === 0) return;
    const activeUids = this.activeEnemyUids;
    activeUids.clear();
    const rotAlpha = 1 - Math.exp(-14 * dt);

    const fx = this.camTargetX;
    const fz = this.camTargetZ;

    for (const enemy of enemies) {
      activeUids.add(enemy.uid);
      const prev = prevPositions.get(enemy.uid);
      const rx = prev ? prev.x + (enemy.x - prev.x) * alpha : enemy.x;
      const ry = prev ? prev.y + (enemy.y - prev.y) * alpha : enemy.y;

      let vis = this.enemyVisuals.get(enemy.uid);
      const cullSq = enemy.isBoss ? BOSS_RENDER_RADIUS_SQ : ENEMY_RENDER_RADIUS_SQ;
      if (!isWithinRenderRadiusSq(rx, ry, fx, fz, cullSq)) {
        if (vis) {
          vis.root.visible = false;
          vis.telegraphGroup.visible = false;
        }
        continue;
      }
      if (!vis) {
        vis = this.buildEnemyVisual(enemy);
        this.enemyVisuals.set(enemy.uid, vis);
      }
      vis.root.visible = true;
      vis.root.position.set(rx, 0, ry);

      const speed = Math.hypot(enemy.vx, enemy.vy);
      if (speed > 0.15) {
        const targetYaw = Math.atan2(enemy.vx, enemy.vy);
        let diff = targetYaw - vis.bodyGroup.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        vis.bodyGroup.rotation.y += diff * rotAlpha;
      }

      if (enemy.state === 'dying') {
        const t = Math.max(0, 1 - enemy.dyingTimer / 0.35);
        vis.bodyGroup.scale.setScalar(Math.max(0.05, 1 - t));
        vis.bodyGroup.rotation.z = t * 1.4;
      } else {
        vis.bodyGroup.rotation.z = 0;
        const hop =
          enemy.policy === 'leaper' || enemy.policy === 'boss_slime'
            ? Math.abs(Math.sin(elapsedSec * 5.2 + enemy.uid)) * 0.24
            : enemy.policy === 'kiter' || enemy.policy === 'boss_mage'
              ? 0.2 + Math.sin(elapsedSec * 3.4 + enemy.uid) * 0.12
              : 0;
        vis.bodyGroup.position.y = hop;
        const squash = enemy.state === 'windup' ? 1 + Math.sin(elapsedSec * 22) * 0.12 : 1;
        vis.bodyGroup.scale.set(squash, 1 / squash, squash);
      }

      // Lightmap sampling so cave shadows naturally cloak distant monsters
      const lum = this.lighting.sampleLight(rx, ry, _sampleLight);
      const shade = Math.min(1.18, Math.max(enemy.isBoss ? 0.42 : 0.24, lum * 0.72 + 0.18));
      vis.bodyMat.color.copy(vis.baseBodyColor).multiplyScalar(shade);
      vis.accentMat.color.copy(vis.baseAccentColor).multiplyScalar(shade);

      if (enemy.hitFlashTimer > 0) {
        vis.bodyMat.emissive.setHex(0xffffff);
        vis.bodyMat.emissiveIntensity = 1.5;
      } else {
        vis.bodyMat.emissive.copy(vis.baseEmissive);
        vis.bodyMat.emissiveIntensity =
          enemy.state === 'windup' ? vis.baseEmissiveIntensity + 0.28 : vis.baseEmissiveIntensity;
      }

      if (vis.orbitOrbs) {
        for (let i = 0; i < vis.orbitOrbs.length; i++) {
          const a = elapsedSec * 2.4 + (i * Math.PI * 2) / vis.orbitOrbs.length;
          vis.orbitOrbs[i].position.set(
            Math.cos(a) * (enemy.radius * 1.35),
            enemy.radius * 1.25 + Math.sin(elapsedSec * 4 + i) * 0.12,
            Math.sin(a) * (enemy.radius * 1.35),
          );
          vis.orbitOrbs[i].rotation.y = elapsedSec * 3;
        }
      }

      if (vis.segmentMeshes) {
        for (let i = 0; i < vis.segmentMeshes.length; i++) {
          vis.segmentMeshes[i].position.x = Math.sin(elapsedSec * 6.5 - i * 0.9) * 0.35;
        }
      }

      // Expanding inner warning fill inside attack telegraph ring
      if (enemy.state === 'windup' && enemy.telegraphRadius > 0.2) {
        vis.telegraphGroup.visible = true;
        vis.telegraphGroup.position.set(enemy.telegraphX, 0, enemy.telegraphY);
        vis.telegraphGroup.scale.setScalar(enemy.telegraphRadius);
        const progress =
          enemy.stateTimer > 0
            ? Math.max(0.15, Math.min(0.95, 1 - enemy.stateTimer / Math.max(0.15, vis.windupMaxSec)))
            : 0.45 + 0.4 * (0.5 + 0.5 * Math.sin(elapsedSec * 9));
        vis.telegraphInner.scale.setScalar(progress);
        vis.telegraphInnerMat.opacity = 0.16 + progress * 0.26;
        vis.telegraphMat.opacity = 0.55 + Math.sin(elapsedSec * 24) * 0.28;
      } else {
        vis.telegraphGroup.visible = false;
      }

      if (vis.hpBarBg && vis.hpBarFill) {
        const showBar = enemy.state !== 'dying' && enemy.hp < enemy.maxHp;
        vis.hpBarBg.visible = showBar;
        vis.hpBarFill.visible = showBar;
        if (showBar) {
          const ratio = Math.max(0.02, enemy.hp / Math.max(1, enemy.maxHp));
          vis.hpBarFill.scale.x = 0.9 * ratio;
          vis.hpBarFill.position.x = -0.45 * (1 - ratio);
        }
      }
    }

    for (const [uid, vis] of this.enemyVisuals.entries()) {
      if (!activeUids.has(uid)) {
        this.scene.remove(vis.root);
        this.scene.remove(vis.telegraphGroup);
        this.disposeObjectTree(vis.root, this.sharedSkip);
        this.disposeObjectTree(vis.telegraphGroup, this.sharedSkip);
        this.enemyVisuals.delete(uid);
      }
    }
  }

  public updateProjectiles(projectiles: ProjectileInstance[], alpha = 1, dt = 1 / 60): void {
    if (projectiles.length === 0 && !this.hadActiveProjectiles) return;

    this.projCorePool.reset();
    this.projGlowPool.reset();

    const fx = this.camTargetX;
    const fz = this.camTargetZ;
    const trailProb = 1 - Math.pow(1 - 0.28, Math.max(0, dt) * 60);
    _pQuat.identity();

    for (let i = 0; i < projectiles.length; i++) {
      const proj = projectiles[i];
      const rx = proj.x - proj.vx * 0.05 * (1 - alpha);
      const ry = proj.y - proj.vy * 0.05 * (1 - alpha);
      if (!isWithinRenderRadiusSq(rx, ry, fx, fz, PROJ_RENDER_RADIUS_SQ)) continue;

      _instColor.set(proj.colorHex);
      const coreScale = Math.max(0.65, proj.radius * 2.1);
      _pPos.set(rx, 0.56, ry);
      _pScale.set(coreScale, coreScale, coreScale);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.projCorePool.push(_pMat, _instColor);

      const glowScale = Math.max(0.95, proj.radius * 3.4);
      _pScale.set(glowScale, glowScale, glowScale);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.projGlowPool.push(_pMat, _instColor);

      // Lightweight trailing sparks (framerate-independent probability)
      if (!this.reducedMotion && Math.random() < trailProb) {
        this.spawnParticles(rx, 0.54, ry, proj.colorHex, 1, 0.7);
      }
    }

    this.projCorePool.flush();
    this.projGlowPool.flush();
    this.hadActiveProjectiles = this.projCorePool.count > 0;
  }

  public updateCoreRelics(
    socketedCoreIds: ReadonlySet<string> | ReadonlyArray<string>,
    greatBarrierUnlocked: boolean,
    elapsedSec: number,
  ): void {
    const coreKeys = ['core_slime', 'core_worm', 'core_mage'];
    const isSet = socketedCoreIds instanceof Set;
    const count = isSet
      ? (socketedCoreIds as ReadonlySet<string>).size
      : (socketedCoreIds as ReadonlyArray<string>).length;
    for (let i = 0; i < 3; i++) {
      const orb = this.coreRelicOrbs[i];
      if (!orb) continue;
      const active = isSet
        ? (socketedCoreIds as ReadonlySet<string>).has(coreKeys[i])
        : (socketedCoreIds as ReadonlyArray<string>).includes(coreKeys[i]);
      orb.visible = active;
      if (active) {
        const angle = elapsedSec * 1.6 + (i * Math.PI * 2) / 3;
        orb.position.set(
          Math.cos(angle) * 0.92,
          1.15 + Math.sin(elapsedSec * 3 + i) * 0.14,
          Math.sin(angle) * 0.92,
        );
        orb.rotation.y = elapsedSec * 2.5;
      }
    }
    this.coreCrystalMat.emissiveIntensity = greatBarrierUnlocked
      ? 2.4 + Math.sin(elapsedSec * 4) * 0.35
      : 1.85 + count * 0.28;
    const haloScale = 6.0 + count * 0.75 + (greatBarrierUnlocked ? 1.1 : 0);
    const haloPulse = 0.95 + Math.sin(elapsedSec * 2.6) * 0.06;
    this.coreHalo.scale.setScalar(haloScale * haloPulse);
    this.coreHaloMat.opacity = 0.56 + count * 0.08 + (greatBarrierUnlocked ? 0.14 : 0);
    this.coreRuneRing.rotation.z = elapsedSec * 0.35;
    this.coreRuneRing.scale.setScalar(1.38 + Math.sin(elapsedSec * 2.1) * 0.05);
  }

  public updateVisuals(
    phase: GamePhase,
    player: PlayerState,
    ambient: [number, number, number],
    lights: LightSource[],
    isOpaque: (tx: number, ty: number) => boolean,
    dt: number,
    elapsedSec: number,
  ): void {
    // 1. Update composite Abyssal Core monument
    this.coreCrystal.position.y = 1.15 + Math.sin(elapsedSec * 2.2) * 0.08;
    this.coreCrystal.rotation.y = elapsedSec * 0.85;
    this.coreRingA.rotation.x = elapsedSec * 0.9;
    this.coreRingA.rotation.y = elapsedSec * 0.5;
    this.coreRingB.rotation.z = -elapsedSec * 0.7;
    this.coreRingB.rotation.x = Math.PI / 3 + Math.sin(elapsedSec * 0.6) * 0.3;

    // 2. Update Explorer transform, yaw, gait, cape sway, shield pose, and held flame flicker
    const rig = this.explorerRig;
    rig.root.position.set(player.x, 0, player.y);
    const targetYaw = Math.atan2(player.facingX, player.facingY);
    let yawDiff = targetYaw - this.explorerYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.explorerYaw += yawDiff * (1 - Math.exp(-36 * dt));
    rig.body.rotation.y = this.explorerYaw;

    this.shieldDome.visible = player.blocking;
    if (player.blocking) {
      this.shieldDome.rotation.y = elapsedSec * 2.4;
      rig.leftArm.rotation.x = -0.95;
      rig.leftArm.rotation.z = 0.25;
    } else {
      rig.leftArm.rotation.x *= Math.exp(-24 * dt);
      rig.leftArm.rotation.z *= Math.exp(-24 * dt);
    }

    const speed = Math.hypot(player.vx, player.vy);
    const decay = Math.exp(-28 * dt);
    if (speed > 0.12) {
      this.walkPhase += speed * dt * 2.75;
      const strideBlend = Math.min(1, speed / 3.4);
      const swing = Math.sin(this.walkPhase) * 0.62 * strideBlend;
      rig.leftLeg.rotation.x = swing;
      rig.rightLeg.rotation.x = -swing;
      if (!player.blocking) {
        rig.leftArm.rotation.x = -swing * 0.58;
      }
      const targetBob = Math.abs(Math.sin(this.walkPhase)) * 0.072 * strideBlend;
      rig.body.position.y += (targetBob - rig.body.position.y) * (1 - Math.exp(-30 * dt));
      rig.cloak.rotation.x = 0.24 + strideBlend * 0.36 + Math.sin(this.walkPhase * 2) * 0.08;
    } else {
      rig.leftLeg.rotation.x *= decay;
      rig.rightLeg.rotation.x *= decay;
      const idleBob = Math.sin(elapsedSec * 2.6) * 0.015;
      rig.body.position.y += (idleBob - rig.body.position.y) * (1 - Math.exp(-18 * dt));
      rig.cloak.rotation.x = 0.14 + Math.sin(elapsedSec * 2.1) * 0.04;
    }

    // Subtle dash afterimage trail during high-speed bursts
    if (speed > 9.5 && elapsedSec - this.lastDashGhostMs > 0.045) {
      this.lastDashGhostMs = elapsedSec;
      this.spawnDashGhost(player.x, player.y, this.explorerYaw, '#38bdf8');
    }

    if (player.swingTimer > 0) {
      const p = 1 - player.swingTimer / Math.max(0.05, player.swingDuration);
      const arc = p < 0.25 ? -0.78 * (p / 0.25) : Math.sin(((p - 0.25) / 0.75) * Math.PI) * 1.55 - 0.42;
      rig.rightArm.rotation.x = -arc;
    } else {
      rig.rightArm.rotation.x *= Math.exp(-26 * dt);
    }

    if (rig.heldFlame) {
      const flicker = 0.9 + Math.sin(elapsedSec * 16) * 0.16;
      rig.heldFlame.scale.setScalar(0.11 * flicker);
      rig.heldFlame.rotation.y = elapsedSec * 3.2;
    }

    // Sample dynamic lightmap so explorer sits naturally inside warm torchlight vs cool shadows
    this.tintRigByLight(rig, player.x, player.y, 0.46);
    this.playerLight.position.set(player.x, 1.4, player.y);

    // Update pooled layered slash arcs (zero allocation/disposal)
    for (let i = 0; i < this.slashBursts.length; i++) {
      const sb = this.slashBursts[i];
      if (!sb.active) continue;
      sb.life += dt;
      if (sb.life >= sb.maxLife) {
        sb.active = false;
        sb.group.visible = false;
      } else {
        const p = sb.life / sb.maxLife;
        sb.outerMat.opacity = 0.62 * (1 - p);
        sb.coreMat.opacity = 0.92 * (1 - p * p);
        sb.group.scale.setScalar(0.95 + p * 0.42);
        sb.group.rotation.y = sb.baseYaw + (p - 0.5) * 0.45;
      }
    }

    // Update pooled expanding guard/impact rings
    for (let i = 0; i < this.ringBursts.length; i++) {
      const rb = this.ringBursts[i];
      if (!rb.active) continue;
      rb.life += dt;
      if (rb.life >= rb.maxLife) {
        rb.active = false;
        rb.mesh.visible = false;
      } else {
        const p = rb.life / rb.maxLife;
        rb.mat.opacity = 0.88 * (1 - p);
        rb.mesh.scale.setScalar(0.5 + p * (rb.maxScale - 0.5));
      }
    }

    // Update pooled dash afterimage ghosts
    for (let i = 0; i < this.dashGhosts.length; i++) {
      const dg = this.dashGhosts[i];
      if (!dg.active) continue;
      dg.life += dt;
      if (dg.life >= dg.maxLife) {
        dg.active = false;
        dg.mesh.visible = false;
      } else {
        dg.mat.opacity = 0.42 * (1 - dg.life / dg.maxLife);
      }
    }

    // 3. Camera choreography
    if (phase === 'title') {
      const dampAlpha = 1 - Math.exp(-6.5 * dt);
      const orbitAngle = elapsedSec * 0.18;
      const focusX = 0.5 + Math.cos(orbitAngle) * 1.6;
      const focusZ = 0.5 + Math.sin(orbitAngle) * 1.2;
      this.camTargetX += (focusX - this.camTargetX) * dampAlpha;
      this.camTargetZ += (focusZ - this.camTargetZ) * dampAlpha;
      this.camera.position.set(
        this.camTargetX - 2.4 + Math.sin(orbitAngle * 0.5) * 0.8,
        15.2,
        this.camTargetZ + 9.2,
      );
      this.camera.lookAt(this.camTargetX - 1.8, 0.4, this.camTargetZ);
    } else {
      const distSq =
        (player.x - this.camTargetX) * (player.x - this.camTargetX) +
        (player.y - this.camTargetZ) * (player.y - this.camTargetZ);
      if (distSq > 64) {
        this.camTargetX = player.x;
        this.camTargetZ = player.y;
      } else {
        const dampAlpha = 1 - Math.exp(-32 * dt);
        this.camTargetX += (player.x - this.camTargetX) * dampAlpha;
        this.camTargetZ += (player.y - this.camTargetZ) * dampAlpha;
      }

      let shakeX = 0;
      let shakeZ = 0;
      if (this.trauma > 0.005) {
        const mag = this.trauma * this.trauma * 0.26;
        shakeX = (Math.random() - 0.5) * 2 * mag;
        shakeZ = (Math.random() - 0.5) * 2 * mag;
        this.trauma = Math.max(0, this.trauma - dt * 2.8);
      }

      const aspect = this.canvasRect.width / Math.max(1, this.canvasRect.height);
      const portraitZoomOut = aspect < 0.85 ? 1 + (0.85 - Math.max(0.45, aspect)) * 0.72 : 1;

      this.camera.position.set(
        this.camTargetX + shakeX,
        15.8 * portraitZoomOut,
        this.camTargetZ + 8.6 * portraitZoomOut + shakeZ,
      );
      this.camera.lookAt(
        this.camTargetX + shakeX * 0.4,
        0,
        this.camTargetZ - 0.25 + shakeZ * 0.4,
      );
    }

    // 4. Update dynamic wall-occluded lightmap
    this.lighting.update(
      phase === 'title' ? 0.5 : player.x,
      phase === 'title' ? 0.5 : player.y,
      ambient,
      lights,
      isOpaque,
      elapsedSec,
    );

    // 5. Animate torches, ground halos, debris particles & ambient cave motes
    this.chunkMeshes.animateProps(elapsedSec);
    this.updateParticles(dt);
    this.updateAmbientParticles(
      phase === 'title' ? 0.5 : player.x,
      phase === 'title' ? 0.5 : player.y,
      elapsedSec,
    );

    // 6. Render frame & 2D projected floating combat/heal text overlay
    this.renderer.render(this.scene, this.camera);
    this.floatingText.updateAndRender(dt, this.camera);
  }

  private updateAmbientParticles(focusX: number, focusZ: number, elapsedSec: number): void {
    // Pure GPU shader update: 0 loops, 0 matrix uploads
    this.ambientMat.uniforms.uTime.value = this.reducedMotion ? 0 : elapsedSec;
    (this.ambientMat.uniforms.uFocus.value as THREE.Vector2).set(focusX, focusZ);
  }

  private updateParticles(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyChanged = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _pPos.set(0, -50, 0);
        _pScale.set(0, 0, 0);
        _pMat.compose(_pPos, _pQuat, _pScale);
        this.particleMesh.setMatrixAt(i, _pMat);
        continue;
      }
      p.vy -= 9.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      // Gentle floor bounce for mining chips & sparks
      if (p.y < 0.05) {
        p.y = 0.05;
        p.vy = -p.vy * 0.35;
        p.vx *= 0.72;
        p.vz *= 0.72;
      }
      p.z += p.vz * dt;
      const s = p.scale * (1 - p.life / p.maxLife);
      _pPos.set(p.x, p.y, p.z);
      _pScale.set(s, s, s);
      _pMat.compose(_pPos, _pQuat, _pScale);
      this.particleMesh.setMatrixAt(i, _pMat);
    }
    if (anyChanged) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.particleColorDirty && this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
      this.particleColorDirty = false;
    }
  }

  public updateAutomation(
    devices: Map<string, AutomationDevice>,
    boulders: Map<string, OreBoulderEntity>,
    elapsedSec: number,
    dt: number,
  ): void {
    this.automationRenderer.sync(devices, boulders, elapsedSec, dt, this.camTargetX, this.camTargetZ);
  }

  public updateCattleAndBombs(
    cattle: CattleEntity[],
    bombs: ActiveBomb[],
    elapsedSec: number,
  ): void {
    this.cattleRenderer.syncCattle(cattle, elapsedSec, this.camTargetX, this.camTargetZ);
    this.cattleRenderer.syncBombs(bombs, elapsedSec, this.camTargetX, this.camTargetZ);
  }

  public getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  public getRenderStats(): {
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
  } {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  private createNicknameSprite(nickname: string, accentHex: string): {
    sprite: THREE.Sprite;
    texture: THREE.CanvasTexture;
    mat: THREE.SpriteMaterial;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const label = nickname.slice(0, 20) || 'Explorer';
      ctx.font = '700 24px "Noto Sans JP", sans-serif';
      const measured = Math.min(232, Math.ceil(ctx.measureText(label).width) + 28);
      const bx = Math.floor((canvas.width - measured) / 2);
      const by = 14;
      const bh = 36;

      ctx.fillStyle = 'rgba(11, 14, 21, 0.82)';
      ctx.fillRect(bx, by, measured, bh);
      ctx.strokeStyle = accentHex;
      ctx.lineWidth = 2;
      ctx.strokeRect(bx + 1, by + 1, measured - 2, bh - 2);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f8f3e6';
      ctx.fillText(label, canvas.width / 2, by + bh / 2 + 1, measured - 16);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const mat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.1, 0.525, 1);
    sprite.position.set(0, 1.44, 0);
    sprite.renderOrder = 20;
    return { sprite, texture, mat };
  }

  private buildRemoteExplorerVisual(remote: RemotePlayerSnapshot): RemotePlayerVisual {
    const accent = new THREE.Color(remote.color || '#38bdf8');
    const tunicHex = `#${accent.clone().multiplyScalar(0.55).getHexString()}`;
    const rig = this.buildExplorerRig(remote.color || '#38bdf8', tunicHex);

    const shieldDome = new THREE.Group();
    shieldDome.visible = false;
    const domeMesh = new THREE.Mesh(this.remoteDomeGeo, this.shieldDomeMat);
    domeMesh.position.y = 0.05;
    shieldDome.add(domeMesh);
    const guardRing = new THREE.Mesh(this.remoteGuardRingGeo, this.guardRingMat);
    guardRing.position.y = 0.05;
    shieldDome.add(guardRing);
    rig.root.add(shieldDome);

    const { sprite: nameSprite, texture: nameTexture, mat: nameMat } = this.createNicknameSprite(
      remote.nickname,
      remote.color || '#38bdf8',
    );
    rig.root.add(nameSprite);

    this.applyAppearanceToRig(rig, remote.appearance, tunicHex);

    const yaw = Math.atan2(remote.facingX || 0, remote.facingY || 1);
    rig.root.position.set(remote.x, 0, remote.y);
    rig.body.rotation.y = yaw;
    this.scene.add(rig.root);

    return {
      rig,
      shieldDome,
      nameSprite,
      nameTexture,
      nameMat,
      nickname: remote.nickname,
      color: remote.color,
      fallbackTunicHex: tunicHex,
      x: remote.x,
      y: remote.y,
      yaw,
      swingPhase: 0,
    };
  }

  private disposeRemoteVisual(vis: RemotePlayerVisual): void {
    this.scene.remove(vis.rig.root);
    vis.nameTexture.dispose();
    vis.nameMat.dispose();
    this.disposeObjectTree(vis.rig.root, this.sharedSkip);
  }

  public clearRemotePlayers(): void {
    for (const vis of this.remotePlayerVisuals.values()) {
      this.disposeRemoteVisual(vis);
    }
    this.remotePlayerVisuals.clear();
  }

  public updateRemotePlayers(
    remotes: RemotePlayerSnapshot[],
    elapsedSec: number,
    dt: number,
  ): void {
    if (remotes.length === 0 && this.remotePlayerVisuals.size === 0) return;
    const activeIds = this.activeRemoteIds;
    activeIds.clear();
    const posBlend = 1 - Math.exp(-14 * dt);

    for (const remote of remotes) {
      activeIds.add(remote.playerId);
      let vis = this.remotePlayerVisuals.get(remote.playerId);
      if (!vis) {
        vis = this.buildRemoteExplorerVisual(remote);
        this.remotePlayerVisuals.set(remote.playerId, vis);
      } else if (vis.nickname !== remote.nickname || vis.color !== remote.color) {
        vis.rig.root.remove(vis.nameSprite);
        vis.nameTexture.dispose();
        vis.nameMat.dispose();
        const rebuilt = this.createNicknameSprite(remote.nickname, remote.color || '#38bdf8');
        vis.nameSprite = rebuilt.sprite;
        vis.nameTexture = rebuilt.texture;
        vis.nameMat = rebuilt.mat;
        vis.rig.root.add(vis.nameSprite);
        vis.rig.baseCloakColor.set(remote.color || '#38bdf8');
        vis.fallbackTunicHex = `#${_tintLight.set(remote.color || '#38bdf8').multiplyScalar(0.55).getHexString()}`;
        vis.nickname = remote.nickname;
        vis.color = remote.color;
      }

      this.applyAppearanceToRig(vis.rig, remote.appearance, vis.fallbackTunicHex);

      const prevX = vis.x;
      const prevY = vis.y;
      const jumpDist = Math.hypot(remote.x - vis.x, remote.y - vis.y);
      if (jumpDist > 4) {
        vis.x = remote.x;
        vis.y = remote.y;
      } else {
        vis.x += (remote.x - vis.x) * posBlend;
        vis.y += (remote.y - vis.y) * posBlend;
      }
      vis.rig.root.position.set(vis.x, 0, vis.y);

      const targetYaw = Math.atan2(remote.facingX || 0, remote.facingY || 1);
      let diff = targetYaw - vis.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      vis.yaw += diff * Math.min(1, dt * 14);
      vis.rig.body.rotation.y = vis.yaw;

      const moveSpeed = Math.hypot(vis.x - prevX, vis.y - prevY) / Math.max(0.001, dt);
      const stride = Math.min(1, moveSpeed / 4.2);
      const walkWave = Math.sin(elapsedSec * 12) * stride;
      vis.rig.leftLeg.rotation.x = walkWave * 0.55;
      vis.rig.rightLeg.rotation.x = -walkWave * 0.55;
      vis.rig.body.position.y = Math.abs(walkWave) * 0.045 + (remote.dashing ? 0.08 : 0);
      vis.rig.cloak.rotation.x = 0.16 + stride * 0.34;

      const isBlocking = Boolean(remote.blocking && !remote.dead);
      vis.shieldDome.visible = isBlocking;
      if (isBlocking) {
        vis.shieldDome.rotation.y = elapsedSec * 2.4;
        vis.rig.leftArm.rotation.x = -0.95;
        vis.rig.leftArm.rotation.z = 0.25;
      } else {
        vis.rig.leftArm.rotation.x = -walkWave * 0.35;
        vis.rig.leftArm.rotation.z *= Math.exp(-14 * dt);
      }

      if (remote.swinging) {
        vis.swingPhase = Math.min(1, vis.swingPhase + dt * 6.5);
        vis.rig.rightArm.rotation.x = -1.25 + Math.sin(vis.swingPhase * Math.PI) * 1.95;
      } else {
        vis.swingPhase = 0;
        vis.rig.rightArm.rotation.x = -0.15 - walkWave * 0.22;
      }

      if (vis.rig.heldFlame) {
        const flicker = 0.9 + Math.sin(elapsedSec * 15 + vis.x) * 0.16;
        vis.rig.heldFlame.scale.setScalar(0.11 * flicker);
      }

      this.tintRigByLight(vis.rig, vis.x, vis.y, 0.42);
      vis.rig.root.visible = !remote.dead;
    }

    for (const [id, vis] of this.remotePlayerVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.disposeRemoteVisual(vis);
        this.remotePlayerVisuals.delete(id);
      }
    }
  }

  private disposeObjectTree(
    root: THREE.Object3D,
    skip?: Set<THREE.BufferGeometry | THREE.Material>,
  ): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const candidate = obj as {
        isSprite?: boolean;
        geometry?: THREE.BufferGeometry;
        material?: THREE.Material | THREE.Material[];
      };
      if (shouldDisposeObjectGeometry(candidate, skip) && candidate.geometry) {
        geos.add(candidate.geometry);
      }
      if (candidate.material) {
        if (Array.isArray(candidate.material)) {
          for (const m of candidate.material) {
            if (!skip?.has(m)) mats.add(m);
          }
        } else if (!skip?.has(candidate.material)) {
          mats.add(candidate.material);
        }
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.chunkMeshes.dispose();
    this.automationRenderer.dispose();
    this.cattleRenderer.dispose();
    this.floatingText.dispose();
    this.lighting.dispose();
    this.atlas.dispose();

    this.dropGemPool.dispose();
    this.dropShadowPool.dispose();
    this.dropHaloPool.dispose();
    this.dropBeaconPool.dispose();
    this.dropGemMat.dispose();
    this.dropHaloMat.dispose();
    this.dropBeaconMat.dispose();
    this.dropDefCache.clear();

    this.clearRemotePlayers();
    for (const vis of this.enemyVisuals.values()) {
      this.scene.remove(vis.root);
      this.scene.remove(vis.telegraphGroup);
      this.disposeObjectTree(vis.root, this.sharedSkip);
      this.disposeObjectTree(vis.telegraphGroup, this.sharedSkip);
    }
    this.enemyVisuals.clear();

    this.projCorePool.dispose();
    this.projGlowPool.dispose();
    this.projCoreMat.dispose();
    this.projGlowMat.dispose();

    for (const sb of this.slashBursts) {
      this.scene.remove(sb.group);
      sb.outerMat.dispose();
      sb.coreMat.dispose();
    }
    this.slashBursts = [];

    for (const entry of this.slashGeoCache.values()) {
      entry.outer.dispose();
      entry.core.dispose();
    }
    this.slashGeoCache.clear();

    for (const rb of this.ringBursts) {
      this.scene.remove(rb.mesh);
      rb.mat.dispose();
    }
    this.ringBursts = [];

    for (const dg of this.dashGhosts) {
      this.scene.remove(dg.mesh);
      dg.mat.dispose();
    }
    this.dashGhosts = [];

    this.scene.remove(this.explorerRig.root);
    this.disposeObjectTree(this.explorerRig.root, this.sharedSkip);
    this.scene.remove(this.coreMonument);
    this.disposeObjectTree(this.coreMonument, this.sharedSkip);

    // Dispose shared geometries & materials
    this.unitSphereGeo.dispose();
    this.unitBoxGeo.dispose();
    this.unitOctaGeo.dispose();
    this.unitConeGeo.dispose();
    this.unitCylGeo.dispose();
    this.unitCircleGeo.dispose();
    this.unitRingGeo.dispose();
    this.unitPlaneGeo.dispose();
    this.actorShadowGeo.dispose();
    this.actorShadowMat.dispose();
    this.outlineMat.dispose();
    this.enemyHpBgMat.dispose();
    this.enemyHpFillMat.dispose();
    this.enemyEyeBossMat.dispose();
    this.enemyEyeMobMat.dispose();
    this.enemyCrownMat.dispose();
    this.enemyMandibleMat.dispose();
    this.torchWoodMat.dispose();
    this.torchFlameMat.dispose();
    this.heldTorchGlowMat.dispose();
    for (const mat of this.heldItemMatPool.values()) {
      mat.dispose();
    }
    this.heldItemMatPool.clear();
    this.dropGeo.dispose();
    this.dropHaloGeo.dispose();
    this.dropBeaconGeo.dispose();
    this.projectileGeo.dispose();
    this.projGlowQuadGeo.dispose();
    this.ringBurstGeo.dispose();
    this.dashGhostGeo.dispose();
    this.remoteDomeGeo.dispose();
    this.remoteGuardRingGeo.dispose();

    this.particleMesh.geometry.dispose();
    (this.particleMesh.material as THREE.Material).dispose();
    this.particleMesh.dispose();
    this.ambientMesh.geometry.dispose();
    this.ambientMat.dispose();
    this.ambientMesh.dispose();

    this.hoverWire.geometry.dispose();
    this.hoverMat.dispose();
    this.hoverTopRim.geometry.dispose();
    this.hoverTopMat.dispose();
    this.textures.dispose();
    if (this.envMapTarget) {
      this.envMapTarget.dispose();
      this.envMapTarget = null;
    } else {
      this.scene.environment?.dispose();
    }
    this.scene.environment = null;
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
