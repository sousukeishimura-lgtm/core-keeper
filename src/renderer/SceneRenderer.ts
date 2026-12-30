import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  HeldVisualKind,
  PlayerAppearance,
  appearanceKey,
  getAmbientParticleProfile,
  getBiomeAtmosphere,
  getSlashArcStyle,
  isRareDropItem,
  resolveHeldVisualKind,
  wrapAmbientCoord,
} from '../../shared/appearance';
import type { RemotePlayerSnapshot } from '../../shared/protocol';
import { getEnemyDef, getItemDef } from '../data/registry';
import {
  BASE_CAMERA_FOV_DEG,
  DASH_FOV_KICK_DEG,
  type EnemyHitReaction,
  computeEnemyHitReaction,
  computeHoverPulseScale,
  stepDashFovKick,
} from '../simulation/GameFeelMath';
import {
  type CharacterRigAnimOutput,
  type CharacterRigAnimState,
  type SmoothCameraState,
  createCharacterRigAnimOutput,
  createCharacterRigAnimState,
  createSmoothCameraState,
  dampScalar,
  sampleSmoothCameraShake,
  stepCharacterRigAnim,
  stepSmoothCamera,
} from '../simulation/CharacterMotion';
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
  shadow: THREE.Mesh;
  body: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  cloakPivot: THREE.Group;
  cloakLowerPivot: THREE.Group;
  cloak: THREE.Mesh;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  heldAnchor: THREE.Group;
  heldFlame: THREE.Object3D | null;
  heldKind: HeldVisualKind;
  shieldMesh: THREE.Group;
  hairGroup: THREE.Group;
  armorHelmGroup: THREE.Group;
  headlampMat: THREE.MeshBasicMaterial;
  headlampGlow: THREE.Sprite;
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
  smoothVx: number;
  smoothVy: number;
  swingPhase: number;
  lastDashGhostSec: number;
  anim: CharacterRigAnimState;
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
  smoothHop: number;
  smoothSquash: number;
  smoothBank: number;
}

interface DropVisual {
  group: THREE.Group;
  gem: THREE.Mesh;
  gemMat: THREE.MeshStandardMaterial;
  baseColor: THREE.Color;
  halo: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  beacon: THREE.Mesh | null;
  beaconMat: THREE.MeshBasicMaterial | null;
  isRare: boolean;
}

interface ProjectileVisual {
  group: THREE.Group;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  glow: THREE.Sprite;
  glowMat: THREE.SpriteMaterial;
  colorHex: string;
}

interface SlashBurst {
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
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface DashGhost {
  group: THREE.Group;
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

interface AmbientParticle {
  ox: number;
  oy: number;
  oz: number;
  phase: number;
  speedMul: number;
  sizeMul: number;
  useSecondary: boolean;
}

const MAX_PARTICLES = 220;
const MAX_AMBIENT_PARTICLES = 112;
const MAX_PROJECTILE_POOL = 64;
const MAX_DROP_POOL = 48;
const CORE_RELIC_KEYS = ['core_slime', 'core_worm', 'core_mage'] as const;
const AMBIENT_SPREAD_XZ = 28;
const AMBIENT_HEIGHT_MAX = 3.2;

const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitPoint = new THREE.Vector3();
const _sampleLight = new THREE.Color();
const _tintLight = new THREE.Color();
const _shakeOut = { x: 0, z: 0 };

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
  private reducedMotionMql: MediaQueryList | null = null;
  private onReducedMotionChange = (e: MediaQueryListEvent): void => {
    this.reducedMotion = e.matches;
    this.chunkMeshes.setReducedMotion(this.reducedMotion);
  };

  // Shared outlines & shadow materials
  private outlineMat: THREE.MeshBasicMaterial;
  private actorShadowGeo: THREE.PlaneGeometry;
  private actorShadowMat: THREE.MeshBasicMaterial;

  // Composite 3D Hero Entity
  private explorerRig: ExplorerRig;
  private shieldDome: THREE.Group;
  private shieldDomeMat: THREE.MeshBasicMaterial;
  private guardRingMat: THREE.MeshBasicMaterial;
  private remoteShieldDomeMat: THREE.MeshBasicMaterial;
  private remoteGuardRingMat: THREE.MeshBasicMaterial;
  private hemiLight: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private sceneFog: THREE.FogExp2;
  private sceneBgColor: THREE.Color;
  private currentFogColor = new THREE.Color(0x070911);
  private targetFogColor = new THREE.Color(0x070911);
  private targetHemiSky = new THREE.Color(0x7ca7d6);
  private targetHemiGround = new THREE.Color(0x231814);
  private targetKeyColor = new THREE.Color(0xffe0b2);
  private currentFogDensity = 0.019;
  private targetFogDensity = 0.019;
  private atmosphereInitialized = false;
  private biomeFootstepDustHex = '#c7a480';
  private footstepDustColorHex: string | null = null;
  private playerLight: THREE.PointLight;
  private playerLightBaseIntensity = 1.45;
  private playerLightMode: 'torch' | 'staff' | 'default' = 'default';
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
  private lastAmbientFocusX = Number.NaN;
  private lastAmbientFocusZ = Number.NaN;

  // Pooled 3D debris/spark particle InstancedMesh
  private particleMesh: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private particleCursor = 0;
  private particleColorDirty = false;

  // Pooled ambient biome cave particles (dust motes, spores, rising embers)
  private ambientMesh: THREE.InstancedMesh;
  private ambientMat: THREE.MeshBasicMaterial;
  private ambientParticles: AmbientParticle[] = [];
  private ambientBiomeId = 'dirt_cavern';
  private ambientColorPrimary = new THREE.Color('#93c5fd');
  private ambientColorSecondary = new THREE.Color('#fde68a');
  private ambientSpeedY = 0.09;
  private envMapTarget: THREE.WebGLRenderTarget | null = null;
  private ambientDriftSpeed = 0.24;
  private ambientBaseScale = 0.052;

  // Dropped item pickups (pooled)
  private dropMeshes = new Map<number, DropVisual>();
  private dropPool: DropVisual[] = [];
  private dropGeo: THREE.OctahedronGeometry;
  private dropHaloGeo: THREE.PlaneGeometry;
  private dropBeaconGeo: THREE.CylinderGeometry;

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  // Enemies, Remote Allies, Projectiles, Slash Arcs, Guard Rings & Dash Ghosts
  private enemyVisuals = new Map<number, EnemyVisual>();
  private remotePlayerVisuals = new Map<string, RemotePlayerVisual>();
  private projectileMeshes = new Map<number, ProjectileVisual>();
  private projectilePool: ProjectileVisual[] = [];
  private activeDropIds = new Set<number>();
  private activeEnemyUids = new Set<number>();
  private activeProjUids = new Set<number>();
  private activeRemoteIds = new Set<string>();
  private projectileGeo: THREE.SphereGeometry;
  private slashGeoCache = new Map<HeldVisualKind, { outer: THREE.RingGeometry; core: THREE.RingGeometry }>();
  private slashBursts: SlashBurst[] = [];
  private slashBurstPool: SlashBurst[] = [];
  private ringBurstGeo: THREE.RingGeometry;
  private ringBursts: RingBurst[] = [];
  private ringBurstPool: RingBurst[] = [];
  private dashGhostGeo: THREE.BoxGeometry;
  private dashGhosts: DashGhost[] = [];
  private dashGhostPool: DashGhost[] = [];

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

  // Camera smoothing, reusable rig anim output & shake trauma
  private camTargetX = 0.5;
  private camTargetZ = 3.2;
  private camSpring: SmoothCameraState = createSmoothCameraState(0.5, 3.2);
  private explorerAnim: CharacterRigAnimState = createCharacterRigAnimState(0);
  private readonly rigAnimOut: CharacterRigAnimOutput = createCharacterRigAnimOutput();
  private trauma = 0;
  private currentDpr = 1;
  private onResizeCallback?: () => void;
  private activeParticleCount = 0;
  private hoverPulseTimer = 0;
  private hoverHasWall = false;
  private dashFovKickOffset = 0;
  private bossFightActive = false;
  private bossAtmosphereBlend = 0;
  private readonly enemyHitReactionScratch: EnemyHitReaction = {
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    emissiveIntensity: 0,
  };
  private readonly pendingRingBursts: Array<{
    wx: number;
    wz: number;
    colorHex: string;
    delaySec: number;
    particles: number;
  }> = [];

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
    this.currentDpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.currentDpr);
    this.renderer.shadowMap.enabled = false;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);
    this.floatingText = new FloatingTextOverlay(this.container);

    this.scene = new THREE.Scene();
    this.sceneBgColor = new THREE.Color(0x070911);
    this.scene.background = this.sceneBgColor;
    this.sceneFog = new THREE.FogExp2(0x070911, 0.019);
    this.scene.fog = this.sceneFog;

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
    this.hemiLight = new THREE.HemisphereLight(0x7ca7d6, 0x231814, 0.38);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffe0b2, 0.72);
    this.keyLight.position.set(8, 18, 10);
    this.scene.add(this.keyLight);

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
    this.chunkMeshes.setReducedMotion(this.reducedMotion);
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        this.reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
        this.reducedMotionMql.addEventListener?.('change', this.onReducedMotionChange);
      } catch {
        this.reducedMotionMql = null;
      }
    }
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
    this.dropBeaconGeo = new THREE.CylinderGeometry(0.025, 0.28, 2.2, 8, 1, true);
    this.projectileGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.ringBurstGeo = new THREE.RingGeometry(0.72, 1.0, 24);
    this.ringBurstGeo.rotateX(-Math.PI / 2);
    this.dashGhostGeo = new THREE.BoxGeometry(0.42, 0.86, 0.26);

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
      this.ringBurstGeo,
      this.dashGhostGeo,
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
    this.remoteShieldDomeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.remoteGuardRingMat = new THREE.MeshBasicMaterial({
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
    this.sharedSkip.add(this.remoteShieldDomeMat);
    this.sharedSkip.add(this.remoteGuardRingMat);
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
    const pArr = this.particleMesh.instanceMatrix.array;
    pArr.fill(0);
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
      const off = i * 16;
      pArr[off + 13] = -50;
      pArr[off + 15] = 1;
      this.particleMesh.setColorAt(i, this.particles[i].color);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;

    // Pooled ambient cave dust motes / glowing spores / rising embers
    const ambGeo = new THREE.OctahedronGeometry(1, 0);
    this.ambientMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ambientMesh = new THREE.InstancedMesh(ambGeo, this.ambientMat, MAX_AMBIENT_PARTICLES);
    this.ambientMesh.frustumCulled = false;
    const ambArr = this.ambientMesh.instanceMatrix.array;
    ambArr.fill(0);
    for (let i = 0; i < MAX_AMBIENT_PARTICLES; i++) {
      this.ambientParticles.push({
        ox: (Math.random() - 0.5) * AMBIENT_SPREAD_XZ,
        oy: 0.25 + Math.random() * AMBIENT_HEIGHT_MAX,
        oz: (Math.random() - 0.5) * AMBIENT_SPREAD_XZ,
        phase: Math.random() * Math.PI * 2,
        speedMul: 0.65 + Math.random() * 0.75,
        sizeMul: 0.65 + Math.random() * 0.9,
        useSecondary: i % 3 === 0,
      });
      ambArr[i * 16 + 15] = 1;
    }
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

    // Legs / chunky cuffed boots (hip-pivoted Groups so boot + outline swing seamlessly together)
    const leftLeg = new THREE.Group();
    leftLeg.position.set(-0.095, 0.24, 0.01);
    this.addOutlinedBox(leftLeg, 0.145, 0.24, 0.175, 0, -0.12, 0, bootMat, 1.15);
    body.add(leftLeg);

    const rightLeg = new THREE.Group();
    rightLeg.position.set(0.095, 0.24, 0.01);
    this.addOutlinedBox(rightLeg, 0.145, 0.24, 0.175, 0, -0.12, 0, bootMat, 1.15);
    body.add(rightLeg);

    // Waist-pivoted torso group (y=0.24 in body space -> exact rest coords subtract 0.24)
    const torso = new THREE.Group();
    torso.position.set(0, 0.24, 0);
    body.add(torso);

    // Chunky pixel-textured torso tunic/armor + waist belt & brass buckle
    this.addOutlinedBox(torso, 0.36, 0.34, 0.24, 0, 0.19, 0, tunicMat, 1.1);
    this.addOutlinedBox(torso, 0.385, 0.075, 0.265, 0, 0.06, 0, leatherMat, 1.08);
    const buckle = new THREE.Mesh(this.unitBoxGeo, brassMat);
    buckle.scale.set(0.085, 0.075, 0.04);
    buckle.position.set(0, 0.06, 0.138);
    torso.add(buckle);

    // Adventurer leather backpack + rolled bedroll (back face at z = -0.235)
    this.addOutlinedBox(torso, 0.26, 0.24, 0.12, 0, 0.2, -0.175, packMat, 1.11);
    this.addOutlinedBox(torso, 0.28, 0.075, 0.085, 0, 0.34, -0.195, cloakMat, 1.1);

    // Scarf collar + 2-segment shoulder-pivoted hanging cape tail (zero clipping, delayed tip flow)
    this.addOutlinedBox(torso, 0.42, 0.11, 0.3, 0, 0.345, 0, cloakMat, 1.09);
    const cloakPivot = new THREE.Group();
    cloakPivot.position.set(0, 0.27, -0.255);
    cloakPivot.rotation.x = 0.12;
    const cloak = new THREE.Mesh(this.unitBoxGeo, cloakMat);
    cloak.scale.set(0.32, 0.18, 0.04);
    cloak.position.set(0, -0.09, -0.02);
    cloakPivot.add(cloak);
    const cloakLowerPivot = new THREE.Group();
    cloakLowerPivot.position.set(0, -0.17, -0.02);
    cloakLowerPivot.rotation.x = 0.06;
    const cloakLower = new THREE.Mesh(this.unitBoxGeo, cloakMat);
    cloakLower.scale.set(0.29, 0.16, 0.036);
    cloakLower.position.set(0, -0.08, 0);
    cloakLowerPivot.add(cloakLower);
    cloakPivot.add(cloakLowerPivot);
    torso.add(cloakPivot);

    // Neck-pivoted head group (world y=0.63 -> exact rest coords subtract 0.63)
    const head = new THREE.Group();
    head.position.set(0, 0.39, 0);
    torso.add(head);

    // Expressive pixel-art head (face on +Z front face)
    const headMats = [skinMat, skinMat, skinMat, skinMat, faceMat, skinMat];
    this.addOutlinedBox(head, 0.31, 0.28, 0.29, 0, 0.14, 0, headMats, 1.11);

    // Default adventurer hair + subtle leather headband & compact lamp clip (shown when unarmored)
    const hairGroup = new THREE.Group();
    this.addOutlinedBox(hairGroup, 0.33, 0.085, 0.32, 0, 0.29, -0.01, hairMat, 1.1);
    this.addOutlinedBox(hairGroup, 0.32, 0.21, 0.075, 0, 0.16, -0.142, hairMat, 1.09);
    this.addOutlinedBox(hairGroup, 0.055, 0.16, 0.19, -0.155, 0.17, -0.03, hairMat, 1.12);
    this.addOutlinedBox(hairGroup, 0.055, 0.16, 0.19, 0.155, 0.17, -0.03, hairMat, 1.12);
    this.addOutlinedBox(hairGroup, 0.31, 0.068, 0.05, 0, 0.245, 0.138, hairMat, 1.08);
    // Leather headband + small brass lamp clip
    const hairBand = new THREE.Mesh(this.unitBoxGeo, leatherMat);
    hairBand.scale.set(0.34, 0.042, 0.315);
    hairBand.position.set(0, 0.255, 0.005);
    hairGroup.add(hairBand);
    const clipLamp = new THREE.Mesh(this.unitBoxGeo, headlampMat);
    clipLamp.scale.set(0.085, 0.055, 0.055);
    clipLamp.position.set(0, 0.255, 0.165);
    hairGroup.add(clipLamp);
    head.add(hairGroup);

    // Equipped armored helmet (stepped Core Keeper-style domed helm with visor brim & crest)
    const armorHelmGroup = new THREE.Group();
    armorHelmGroup.visible = false;
    this.addOutlinedBox(armorHelmGroup, 0.35, 0.085, 0.33, 0, 0.27, 0, helmetMat, 1.1);
    this.addOutlinedBox(armorHelmGroup, 0.29, 0.1, 0.27, 0, 0.345, -0.01, helmetMat, 1.1);
    this.addOutlinedBox(armorHelmGroup, 0.075, 0.05, 0.29, 0, 0.4, -0.01, brassMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.06, 0.13, 0.14, -0.165, 0.16, -0.02, helmetMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.06, 0.13, 0.14, 0.165, 0.16, -0.02, helmetMat, 1.12);
    this.addOutlinedBox(armorHelmGroup, 0.31, 0.04, 0.11, 0, 0.265, 0.17, leatherMat, 1.1);
    const headlampBezel = new THREE.Mesh(this.unitBoxGeo, brassMat);
    headlampBezel.scale.set(0.115, 0.085, 0.06);
    headlampBezel.position.set(0, 0.305, 0.155);
    armorHelmGroup.add(headlampBezel);
    const headlamp = new THREE.Mesh(this.unitBoxGeo, headlampMat);
    headlamp.scale.set(0.085, 0.06, 0.05);
    headlamp.position.set(0, 0.305, 0.178);
    armorHelmGroup.add(headlamp);
    head.add(armorHelmGroup);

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
    headlampGlow.position.set(0, 0.28, 0.235);
    head.add(headlampGlow);

    // Left arm + hand + swappable offhand Shield
    const leftArm = new THREE.Group();
    leftArm.position.set(-0.245, 0.28, 0.02);
    torso.add(leftArm);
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
    rightArm.position.set(0.245, 0.28, 0.03);
    torso.add(rightArm);
    this.addOutlinedBox(rightArm, 0.13, 0.19, 0.13, 0, -0.065, 0, tunicMat, 1.14);
    this.addOutlinedBox(rightArm, 0.095, 0.085, 0.095, 0, -0.185, 0.015, skinMat, 1.14);

    const heldAnchor = new THREE.Group();
    heldAnchor.position.set(0.02, -0.17, 0.11);
    heldAnchor.rotation.y = 0.24;
    rightArm.add(heldAnchor);

    const rig: ExplorerRig = {
      root,
      shadow,
      body,
      torso,
      head,
      cloakPivot,
      cloakLowerPivot,
      cloak,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      heldAnchor,
      heldFlame: null,
      heldKind: 'none',
      shieldMesh,
      hairGroup,
      armorHelmGroup,
      headlampMat,
      headlampGlow,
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
    rig.heldKind = resolveHeldVisualKind(appearance?.heldItemId);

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
      this.playerLightBaseIntensity = 2.65;
      this.playerLightMode = 'torch';
      this.playerLight.intensity = 2.65;
      this.playerLight.distance = 12.2;
      this.explorerRig.headlampMat.color.setHex(0xffe4a8);
    } else if (kind === 'staff') {
      const def = appearance.heldItemId ? getItemDef(appearance.heldItemId) : undefined;
      this.playerLight.color.set(def?.accentHex ?? '#38bdf8');
      this.playerLightBaseIntensity = 1.95;
      this.playerLightMode = 'staff';
      this.playerLight.intensity = 1.95;
      this.playerLight.distance = 9.2;
      this.explorerRig.headlampMat.color.set(def?.accentHex ?? '#e0f2fe');
    } else {
      this.playerLight.color.setHex(0xcfe2ff);
      this.playerLightBaseIntensity = 1.45;
      this.playerLightMode = 'default';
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

    // Stepped octagonal base
    const base1 = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.84, 0.22, 8), stoneMat);
    base1.position.y = 0.11;
    root.add(base1);

    const base2 = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.62, 0.24, 8), stoneMat);
    base2.position.y = 0.34;
    root.add(base2);

    const brassTrim = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.045, 8, 24), brassMat);
    brassTrim.rotation.x = Math.PI / 2;
    brassTrim.position.y = 0.46;
    root.add(brassTrim);

    // 4 corner rune pillars
    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.68, 0.14), stoneMat);
      pillar.position.set(Math.cos(angle) * 0.56, 0.46, Math.sin(angle) * 0.56);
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

  public setFootstepTint(hex: string | null): void {
    this.footstepDustColorHex = hex;
  }

  public setAmbientBiome(biomeId: string): void {
    if (this.ambientBiomeId === biomeId && this.ambientMesh.count > 0 && this.atmosphereInitialized) {
      return;
    }
    this.ambientBiomeId = biomeId;
    const profile = getAmbientParticleProfile(biomeId);
    const atmosphere = getBiomeAtmosphere(biomeId);
    this.ambientColorPrimary.set(profile.colorHex);
    this.ambientColorSecondary.set(profile.secondaryHex);
    this.ambientSpeedY = profile.speedY;
    this.ambientDriftSpeed = profile.driftSpeed;
    this.ambientBaseScale = profile.scale;
    this.ambientMat.opacity = this.reducedMotion ? profile.opacity * 0.45 : profile.opacity;

    this.targetFogColor.set(atmosphere.fogHex);
    this.targetFogDensity = atmosphere.fogDensity;
    this.targetHemiSky.set(atmosphere.hemiSkyHex);
    this.targetHemiGround.set(atmosphere.hemiGroundHex);
    this.targetKeyColor.set(atmosphere.keyLightHex);
    this.biomeFootstepDustHex = atmosphere.footstepDustHex;

    if (!this.atmosphereInitialized) {
      this.atmosphereInitialized = true;
      this.currentFogColor.copy(this.targetFogColor);
      this.currentFogDensity = this.targetFogDensity;
      this.sceneBgColor.copy(this.currentFogColor);
      this.sceneFog.color.copy(this.currentFogColor);
      this.sceneFog.density = this.currentFogDensity;
      this.hemiLight.color.copy(this.targetHemiSky);
      this.hemiLight.groundColor.copy(this.targetHemiGround);
      this.keyLight.color.copy(this.targetKeyColor);
      this.chunkMeshes.setAtmosphere(this.currentFogColor, this.currentFogDensity, 0.5, 0.5);
    }

    for (let i = 0; i < MAX_AMBIENT_PARTICLES; i++) {
      const ap = this.ambientParticles[i];
      this.ambientMesh.setColorAt(
        i,
        ap.useSecondary ? this.ambientColorSecondary : this.ambientColorPrimary,
      );
    }
    if (this.ambientMesh.instanceColor) {
      this.ambientMesh.instanceColor.needsUpdate = true;
    }
  }

  public setBossFightVisuals(active: boolean): void {
    this.bossFightActive = active;
  }

  public getPixelRatio(): number {
    return this.currentDpr;
  }

  public setOnResizeCallback(cb: (() => void) | undefined): void {
    this.onResizeCallback = cb;
  }

  public setAdaptivePixelRatio(dpr: number): void {
    const clamped = this.isSoftwareGl ? 1 : Math.max(0.5, Math.min(2, dpr));
    if (Math.abs(clamped - this.currentDpr) < 1e-4) return;
    this.currentDpr = clamped;
    this.renderer.setPixelRatio(clamped);
    const width = Math.max(1, Math.floor(this.canvasRect.width || this.container.clientWidth || 1));
    const height = Math.max(1, Math.floor(this.canvasRect.height || this.container.clientHeight || 1));
    this.renderer.setSize(width, height, false);
    this.floatingText.resize(width, height, clamped);
  }

  public handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    this.canvasRect = { left: rect.left, top: rect.top, width, height };
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.currentDpr);
    this.renderer.setSize(width, height, false);
    this.floatingText.resize(width, height, this.currentDpr);
    this.onResizeCallback?.();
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
      if (!p.active) this.activeParticleCount++;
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
    let sb: SlashBurst | undefined;
    if (this.slashBursts.length >= 16) {
      sb = this.slashBursts.shift();
    } else if (this.slashBurstPool.length > 0) {
      sb = this.slashBurstPool.pop();
    }
    if (!sb) {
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
      sb = {
        group,
        outerMesh,
        coreMesh,
        outerMat,
        coreMat,
        life: 0,
        maxLife: style.durationSec,
        baseYaw: yawAngle,
      };
    } else {
      sb.outerMesh.geometry = geos.outer;
      sb.coreMesh.geometry = geos.core;
      sb.outerMat.color.set(colorHex);
      sb.outerMat.opacity = 0.62;
      sb.coreMat.color.set(style.coreHex);
      sb.coreMat.opacity = 0.92;
      sb.life = 0;
      sb.maxLife = style.durationSec;
      sb.baseYaw = yawAngle;
    }
    sb.outerMesh.scale.setScalar(style.glowScale * 0.88);
    sb.group.position.set(wx, 0.46, wz);
    sb.group.rotation.y = yawAngle;
    sb.group.scale.setScalar(0.95);
    sb.group.visible = true;
    this.slashBursts.push(sb);
  }

  public spawnGuardBurst(wx: number, wz: number, colorHex = '#7dd3fc'): void {
    let rb: RingBurst | undefined;
    if (this.ringBursts.length >= 16) {
      rb = this.ringBursts.shift();
    } else if (this.ringBurstPool.length > 0) {
      rb = this.ringBurstPool.pop();
    }
    if (!rb) {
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
      rb = { mesh, mat, life: 0, maxLife: 0.34, maxScale: 1.85 };
    } else {
      rb.mat.color.set(colorHex);
      rb.mat.opacity = 0.88;
      rb.life = 0;
      rb.maxLife = 0.34;
      rb.maxScale = 1.85;
    }
    rb.mesh.position.set(wx, 0.08, wz);
    rb.mesh.scale.setScalar(0.5);
    rb.mesh.visible = true;
    this.ringBursts.push(rb);
    this.spawnParticles(wx, 0.6, wz, colorHex, 10, 3.4);
  }

  public spawnDashGhost(wx: number, wz: number, yaw: number, colorHex = '#38bdf8'): void {
    if (this.reducedMotion) return;
    let dg: DashGhost | undefined;
    if (this.dashGhosts.length >= 6) {
      dg = this.dashGhosts.shift();
    } else if (this.dashGhostPool.length > 0) {
      dg = this.dashGhostPool.pop();
    }
    if (!dg) {
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const group = new THREE.Group();
      const torso = new THREE.Mesh(this.unitBoxGeo, mat);
      torso.scale.set(0.36, 0.36, 0.24);
      torso.position.set(0, 0.42, 0);
      group.add(torso);
      const head = new THREE.Mesh(this.unitBoxGeo, mat);
      head.scale.set(0.3, 0.26, 0.28);
      head.position.set(0, 0.75, 0.02);
      group.add(head);
      const cape = new THREE.Mesh(this.unitBoxGeo, mat);
      cape.scale.set(0.31, 0.34, 0.05);
      cape.position.set(0, 0.38, -0.26);
      cape.rotation.x = 0.55;
      group.add(cape);
      this.scene.add(group);
      dg = { group, mat, life: 0, maxLife: 0.24 };
    } else {
      dg.mat.color.set(colorHex);
      dg.mat.opacity = 0.42;
      dg.life = 0;
      dg.maxLife = 0.24;
    }
    dg.group.position.set(wx, 0.02, wz);
    dg.group.rotation.set(0.18, yaw, 0);
    dg.group.scale.set(1, 1, 1);
    dg.group.visible = true;
    this.dashGhosts.push(dg);
  }

  public syncChunk(chunk: ChunkData, getTileAt?: (tx: number, ty: number) => number): void {
    this.chunkMeshes.syncChunk(chunk, getTileAt);
  }

  public getChunkInstanceStats(
    out?: { groundInstances: number; wallInstances: number },
  ): { groundInstances: number; wallInstances: number } {
    return this.chunkMeshes.getInstanceStats(out);
  }

  public removeChunk(key: string): void {
    this.chunkMeshes.removeChunk(key);
  }

  public clearChunks(): void {
    this.chunkMeshes.clearAll();
  }

  public triggerDashFovKick(): void {
    if (this.reducedMotion) return;
    this.dashFovKickOffset = DASH_FOV_KICK_DEG;
  }

  public spawnBossDefeatBurst(wx: number, wz: number, colorHex = '#fbbf24'): void {
    this.spawnGuardBurst(wx, wz, colorHex);
    this.spawnParticles(wx, 0.55, wz, colorHex, this.reducedMotion ? 10 : 24, 4.2);
    if (this.reducedMotion) return;
    this.pendingRingBursts.push(
      { wx, wz, colorHex: '#fef08a', delaySec: 0.14, particles: 16 },
      { wx, wz, colorHex, delaySec: 0.3, particles: 18 },
    );
  }

  public pulseHoverCursor(strength = 1): void {
    if (this.reducedMotion) return;
    this.hoverPulseTimer = Math.max(this.hoverPulseTimer, 0.12 * Math.max(0.4, Math.min(1.5, strength)));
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
    this.hoverHasWall = hasWall;
    this.hoverCursor.visible = true;
    this.hoverCursor.position.set(tx + 0.5, hasWall ? 0.45 : 0.08, ty + 0.5);
    this.hoverCursor.scale.set(1, hasWall ? 1 : 0.16, 1);
    this.hoverMat.color.setHex(inReach ? 0xfbbf24 : 0xef4444);
    this.hoverMat.opacity = inReach ? 0.95 : 0.45;
    this.hoverTopRim.visible = hasWall;
    this.hoverTopMat.color.setHex(inReach ? 0xfde047 : 0xf87171);
    this.hoverTopMat.opacity = inReach ? 0.85 : 0.35;
  }

  public updateDroppedItems(items: DroppedItem[], elapsedSec: number, alpha = 1): void {
    if (items.length === 0 && this.dropMeshes.size === 0) return;
    const activeIds = this.activeDropIds;
    activeIds.clear();
    for (const item of items) {
      activeIds.add(item.id);
      let vis = this.dropMeshes.get(item.id);
      if (!vis) {
        const def = getItemDef(item.itemId);
        const color = def?.accentHex ?? '#f59e0b';
        const isRare = isRareDropItem(item.itemId);
        const pooled = this.dropPool.pop();
        if (pooled) {
          vis = pooled;
          vis.baseColor.set(color);
          vis.isRare = isRare;
          vis.gemMat.color.copy(vis.baseColor);
          vis.gemMat.emissive.copy(vis.baseColor);
          vis.gemMat.emissiveIntensity = isRare ? 0.72 : 0.36;
          vis.gem.scale.setScalar(isRare ? 1.24 : 1.0);
          vis.haloMat.color.copy(vis.baseColor);
          vis.haloMat.opacity = isRare ? 0.58 : 0.26;
          vis.halo.scale.setScalar(isRare ? 1.4 : 0.72);
          if (isRare) {
            if (!vis.beacon || !vis.beaconMat) {
              vis.beaconMat = new THREE.MeshBasicMaterial({
                color: vis.baseColor.clone(),
                transparent: true,
                opacity: 0.24,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
              });
              vis.beacon = new THREE.Mesh(this.dropBeaconGeo, vis.beaconMat);
              vis.beacon.position.y = 0.95;
              vis.group.add(vis.beacon);
            } else {
              vis.beaconMat.color.copy(vis.baseColor);
              vis.beaconMat.opacity = 0.28;
              vis.beacon.visible = true;
            }
          } else if (vis.beacon) {
            vis.beacon.visible = false;
          }
          vis.group.visible = true;
        } else {
          const baseColor = new THREE.Color(color);
          const group = new THREE.Group();

          const gemMat = new THREE.MeshStandardMaterial({
            color: baseColor.clone(),
            emissive: baseColor.clone(),
            emissiveIntensity: isRare ? 0.72 : 0.36,
            roughness: 0.24,
            metalness: 0.58,
          });
          const gem = new THREE.Mesh(this.dropGeo, gemMat);
          gem.scale.setScalar(isRare ? 1.24 : 1.0);
          group.add(gem);

          const shadow = new THREE.Mesh(this.actorShadowGeo, this.actorShadowMat);
          shadow.scale.set(0.42, 1, 0.42);
          shadow.position.y = -0.2;
          group.add(shadow);

          const haloMat = new THREE.MeshBasicMaterial({
            map: this.textures.lightHaloTexture,
            color: baseColor,
            transparent: true,
            opacity: isRare ? 0.58 : 0.26,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          });
          const halo = new THREE.Mesh(this.dropHaloGeo, haloMat);
          halo.position.y = -0.19;
          halo.scale.setScalar(isRare ? 1.4 : 0.72);
          group.add(halo);

          let beacon: THREE.Mesh | null = null;
          let beaconMat: THREE.MeshBasicMaterial | null = null;
          if (isRare) {
            beaconMat = new THREE.MeshBasicMaterial({
              color: baseColor,
              transparent: true,
              opacity: 0.28,
              side: THREE.DoubleSide,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            });
            beacon = new THREE.Mesh(this.dropBeaconGeo, beaconMat);
            beacon.position.y = 0.95;
            group.add(beacon);
          }

          this.scene.add(group);
          vis = { group, gem, gemMat, baseColor, halo, haloMat, beacon, beaconMat, isRare };
        }
        this.dropMeshes.set(item.id, vis);
      }

      const bob = Math.sin(elapsedSec * 4.5 + item.id) * 0.065;
      const rx = item.x - item.vx * 0.05 * (1 - alpha);
      const ry = item.y - item.vy * 0.05 * (1 - alpha);
      vis.group.position.set(rx, 0.25 + bob, ry);
      vis.gem.rotation.y = elapsedSec * 2.4 + item.id;
      vis.halo.position.y = -0.21 - bob;

      const lum = this.lighting.sampleLight(rx, ry, _sampleLight);
      const visScale = Math.min(1.2, Math.max(vis.isRare ? 0.65 : 0.35, lum * 0.75 + 0.25));
      vis.gemMat.color.copy(vis.baseColor).multiplyScalar(visScale);

      if (vis.isRare) {
        const pulse = 0.85 + Math.sin(elapsedSec * 6.5 + item.id) * 0.2;
        vis.halo.scale.setScalar(1.38 * pulse);
        vis.haloMat.opacity = 0.45 + pulse * 0.2;
        if (vis.beacon && vis.beaconMat) {
          vis.beacon.position.y = 0.95 - bob;
          vis.beacon.rotation.y = this.reducedMotion ? 0 : elapsedSec * 0.8 + item.id;
          vis.beaconMat.opacity = this.reducedMotion
            ? 0.28
            : 0.26 + Math.sin(elapsedSec * 4.6 + item.id) * 0.14;
        }
      }
    }

    for (const [id, vis] of this.dropMeshes.entries()) {
      if (!activeIds.has(id)) {
        if (this.dropPool.length < MAX_DROP_POOL) {
          vis.group.visible = false;
          this.dropPool.push(vis);
        } else {
          this.scene.remove(vis.group);
          vis.gemMat.dispose();
          vis.haloMat.dispose();
          vis.beaconMat?.dispose();
        }
        this.dropMeshes.delete(id);
      }
    }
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
      smoothHop: 0,
      smoothSquash: 1,
      smoothBank: 0,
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

    for (const enemy of enemies) {
      activeUids.add(enemy.uid);
      let vis = this.enemyVisuals.get(enemy.uid);
      if (!vis) {
        vis = this.buildEnemyVisual(enemy);
        this.enemyVisuals.set(enemy.uid, vis);
      }

      const prev = prevPositions.get(enemy.uid);
      const rx = prev ? prev.x + (enemy.x - prev.x) * alpha : enemy.x;
      const ry = prev ? prev.y + (enemy.y - prev.y) * alpha : enemy.y;
      vis.root.position.set(rx, 0, ry);

      let targetBank = 0;
      const speed = Math.hypot(enemy.vx, enemy.vy);
      if (speed > 0.15) {
        const targetYaw = Math.atan2(enemy.vx, enemy.vy);
        let diff = targetYaw - vis.bodyGroup.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        vis.bodyGroup.rotation.y += diff * rotAlpha;
        targetBank = Math.max(-0.18, Math.min(0.18, -diff * 0.16));
      }

      if (enemy.state === 'dying') {
        const t = Math.max(0, 1 - enemy.dyingTimer / 0.35);
        vis.bodyGroup.scale.setScalar(Math.max(0.05, 1 - t));
        vis.bodyGroup.rotation.z = t * 1.4;
      } else {
        vis.smoothBank = dampScalar(vis.smoothBank, this.reducedMotion ? 0 : targetBank, 12, dt);
        vis.bodyGroup.rotation.z = vis.smoothBank;
        const targetHop =
          enemy.policy === 'leaper' || enemy.policy === 'boss_slime'
            ? Math.abs(Math.sin(elapsedSec * 5.2 + enemy.uid)) * 0.24
            : enemy.policy === 'kiter' || enemy.policy === 'boss_mage'
              ? 0.2 + Math.sin(elapsedSec * 3.4 + enemy.uid) * 0.12
              : Math.abs(Math.sin(elapsedSec * 7.0 + enemy.uid)) * 0.045 * Math.min(1, speed / 2.2);
        vis.smoothHop = dampScalar(vis.smoothHop, targetHop, 14, dt);
        vis.bodyGroup.position.y = vis.smoothHop;

        if (enemy.hitFlashTimer > 0 && !this.reducedMotion) {
          const hitReact = computeEnemyHitReaction(
            enemy.hitFlashTimer,
            0.14,
            this.enemyHitReactionScratch,
          );
          vis.smoothSquash = dampScalar(vis.smoothSquash, hitReact.scaleX, 22, dt);
          vis.bodyGroup.scale.set(hitReact.scaleX, hitReact.scaleY, hitReact.scaleZ);
        } else {
          const targetSquash =
            enemy.state === 'windup'
              ? this.reducedMotion
                ? 1.06
                : 1 + Math.sin(elapsedSec * 22) * 0.12
              : 1;
          vis.smoothSquash = dampScalar(vis.smoothSquash, targetSquash, 18, dt);
          vis.bodyGroup.scale.set(vis.smoothSquash, 1 / vis.smoothSquash, vis.smoothSquash);
        }
      }

      // Lightmap sampling so cave shadows naturally cloak distant monsters
      const lum = this.lighting.sampleLight(rx, ry, _sampleLight);
      const shade = Math.min(1.18, Math.max(enemy.isBoss ? 0.42 : 0.24, lum * 0.72 + 0.18));
      vis.bodyMat.color.copy(vis.baseBodyColor).multiplyScalar(shade);
      vis.accentMat.color.copy(vis.baseAccentColor).multiplyScalar(shade);

      if (enemy.hitFlashTimer > 0) {
        const hitReact = computeEnemyHitReaction(
          enemy.hitFlashTimer,
          0.14,
          this.enemyHitReactionScratch,
        );
        vis.bodyMat.emissive.setHex(0xffffff);
        vis.bodyMat.emissiveIntensity = this.reducedMotion
          ? Math.min(0.65, hitReact.emissiveIntensity)
          : 0.65 + hitReact.emissiveIntensity;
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
            : this.reducedMotion
              ? 0.65
              : 0.45 + 0.4 * (0.5 + 0.5 * Math.sin(elapsedSec * 9));
        vis.telegraphInner.scale.setScalar(progress);
        vis.telegraphInnerMat.opacity = 0.16 + progress * 0.26;
        vis.telegraphMat.opacity = this.reducedMotion
          ? 0.65
          : 0.55 + Math.sin(elapsedSec * 24) * 0.28;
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
    if (projectiles.length === 0 && this.projectileMeshes.size === 0) return;
    const active = this.activeProjUids;
    active.clear();
    const trailProb = 1 - Math.pow(1 - 0.28, Math.max(0, dt) * 60);
    for (const proj of projectiles) {
      active.add(proj.uid);
      let vis = this.projectileMeshes.get(proj.uid);
      if (!vis) {
        const pooled = this.projectilePool.pop();
        if (pooled) {
          vis = pooled;
          vis.colorHex = proj.colorHex;
          vis.coreMat.color.set(proj.colorHex);
          vis.glowMat.color.set(proj.colorHex);
          vis.core.scale.setScalar(Math.max(0.65, proj.radius * 2.1));
          vis.glow.scale.setScalar(Math.max(0.95, proj.radius * 3.4));
          vis.group.visible = true;
        } else {
          const group = new THREE.Group();
          const coreMat = new THREE.MeshBasicMaterial({ color: proj.colorHex });
          const core = new THREE.Mesh(this.projectileGeo, coreMat);
          core.scale.setScalar(Math.max(0.65, proj.radius * 2.1));
          group.add(core);

          const glowMat = new THREE.SpriteMaterial({
            map: this.textures.glowSpriteTexture,
            color: proj.colorHex,
            transparent: true,
            opacity: 0.78,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          });
          const glow = new THREE.Sprite(glowMat);
          glow.scale.setScalar(Math.max(0.95, proj.radius * 3.4));
          group.add(glow);

          this.scene.add(group);
          vis = { group, core, coreMat, glow, glowMat, colorHex: proj.colorHex };
        }
        this.projectileMeshes.set(proj.uid, vis);
      }
      const rx = proj.x - proj.vx * 0.05 * (1 - alpha);
      const ry = proj.y - proj.vy * 0.05 * (1 - alpha);
      vis.group.position.set(rx, 0.56, ry);

      // Lightweight trailing sparks (framerate-independent probability)
      if (!this.reducedMotion && Math.random() < trailProb) {
        this.spawnParticles(rx, 0.54, ry, vis.colorHex, 1, 0.7);
      }
    }

    for (const [uid, vis] of this.projectileMeshes.entries()) {
      if (!active.has(uid)) {
        if (this.projectilePool.length < MAX_PROJECTILE_POOL) {
          vis.group.visible = false;
          this.projectilePool.push(vis);
        } else {
          this.scene.remove(vis.group);
          vis.coreMat.dispose();
          vis.glowMat.dispose();
        }
        this.projectileMeshes.delete(uid);
      }
    }
  }

  public updateCoreRelics(
    socketedCoreIds: ReadonlySet<string> | ReadonlyArray<string>,
    greatBarrierUnlocked: boolean,
    elapsedSec: number,
  ): void {
    const isSet = socketedCoreIds instanceof Set;
    const count = isSet
      ? (socketedCoreIds as ReadonlySet<string>).size
      : (socketedCoreIds as ReadonlyArray<string>).length;
    for (let i = 0; i < 3; i++) {
      const orb = this.coreRelicOrbs[i];
      if (!orb) continue;
      const active = isSet
        ? (socketedCoreIds as ReadonlySet<string>).has(CORE_RELIC_KEYS[i])
        : (socketedCoreIds as ReadonlyArray<string>).includes(CORE_RELIC_KEYS[i]);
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

  private applyRigAnim(rig: ExplorerRig, anim: CharacterRigAnimOutput): void {
    rig.body.rotation.y = anim.yaw;
    rig.body.position.y = anim.bodyY;
    rig.body.scale.set(anim.scaleX, anim.scaleY, anim.scaleZ);
    rig.leftLeg.rotation.x = anim.leftLegRotX;
    rig.rightLeg.rotation.x = anim.rightLegRotX;
    rig.leftLeg.position.y = 0.24 + anim.leftLegLiftY;
    rig.rightLeg.position.y = 0.24 + anim.rightLegLiftY;
    rig.torso.rotation.set(anim.bodyPitchX, anim.torsoTwistY, anim.bodyRollZ);
    rig.head.rotation.set(anim.headPitchX, anim.headYawY, 0);
    rig.leftArm.rotation.set(anim.leftArmRotX, 0, anim.leftArmRotZ);
    rig.rightArm.rotation.set(anim.rightArmRotX, 0, anim.rightArmRotZ);
    rig.heldAnchor.rotation.set(anim.heldItemPitchX, 0.24, anim.heldItemRollZ);
    rig.cloakPivot.rotation.set(anim.cloakPitchX, 0, anim.cloakRollZ);
    rig.cloakLowerPivot.rotation.set(anim.cloakTipPitchX, 0, anim.cloakTipRollZ);
    rig.shadow.scale.set(1.02 * anim.shadowScale, 1, 1.02 * anim.shadowScale);
  }

  private spawnFootstepDust(
    wx: number,
    wz: number,
    yaw: number,
    footSide: -1 | 1,
    colorHex?: string,
  ): void {
    const dustColor = colorHex ?? this.footstepDustColorHex ?? this.biomeFootstepDustHex;
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const backX = -Math.sin(yaw);
    const backZ = -Math.cos(yaw);
    for (let i = 0; i < 2; i++) {
      const idx = this.particleCursor;
      const p = this.particles[idx];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      const lateral = footSide * 0.1 + (Math.random() - 0.5) * 0.08;
      if (!p.active) this.activeParticleCount++;
      p.active = true;
      p.x = wx + rightX * lateral + backX * (0.08 + Math.random() * 0.08);
      p.y = 0.04 + Math.random() * 0.03;
      p.z = wz + rightZ * lateral + backZ * (0.08 + Math.random() * 0.08);
      p.vx = backX * (0.35 + Math.random() * 0.4) + (Math.random() - 0.5) * 0.35;
      p.vy = 0.55 + Math.random() * 0.4;
      p.vz = backZ * (0.35 + Math.random() * 0.4) + (Math.random() - 0.5) * 0.35;
      p.life = 0;
      p.maxLife = 0.2 + Math.random() * 0.12;
      p.scale = 0.34 + Math.random() * 0.18;
      p.color.set(dustColor);
      this.particleMesh.setColorAt(idx, p.color);
    }
    this.particleColorDirty = true;
  }

  public updateVisuals(
    phase: GamePhase,
    player: PlayerState,
    ambient: [number, number, number],
    lights: LightSource[],
    isOpaque: (tx: number, ty: number) => boolean,
    dt: number,
    elapsedSec: number,
    fillOpacityGrid?: (originX: number, originY: number, size: number, outOpaque: Uint8Array) => void,
  ): void {
    const focusX = phase === 'title' ? 0.5 : player.x;
    const focusZ = phase === 'title' ? 0.5 : player.y;

    // 0. Smoothly interpolate biome atmosphere, lighting, and unified shader distance fog
    const atmoAlpha = 1 - Math.exp(-3.2 * Math.max(0, dt));
    this.currentFogColor.lerp(this.targetFogColor, atmoAlpha);
    this.currentFogDensity += (this.targetFogDensity - this.currentFogDensity) * atmoAlpha;
    this.bossAtmosphereBlend = dampScalar(
      this.bossAtmosphereBlend,
      phase === 'playing' && this.bossFightActive ? 1 : 0,
      3.5,
      Math.max(0, dt),
    );
    const effFogDensity =
      this.currentFogDensity * (1 + this.bossAtmosphereBlend * (this.reducedMotion ? 0.06 : 0.14));
    const effExposure =
      1.14 + this.bossAtmosphereBlend * (this.reducedMotion ? 0.03 : 0.08);
    if (Math.abs(this.renderer.toneMappingExposure - effExposure) > 0.002) {
      this.renderer.toneMappingExposure = effExposure;
    }
    this.sceneBgColor.copy(this.currentFogColor);
    this.sceneFog.color.copy(this.currentFogColor);
    this.sceneFog.density = effFogDensity;
    this.hemiLight.color.lerp(this.targetHemiSky, atmoAlpha);
    this.hemiLight.groundColor.lerp(this.targetHemiGround, atmoAlpha);
    this.keyLight.color.lerp(this.targetKeyColor, atmoAlpha);
    this.chunkMeshes.setAtmosphere(this.currentFogColor, effFogDensity, focusX, focusZ);

    // 1. Update composite Abyssal Core monument when near viewport
    if (phase === 'title' || (Math.abs(player.x) <= 48 && Math.abs(player.y) <= 48)) {
      this.coreCrystal.position.y = 1.15 + Math.sin(elapsedSec * 2.2) * 0.08;
      this.coreCrystal.rotation.y = elapsedSec * 0.85;
      this.coreRingA.rotation.x = elapsedSec * 0.9;
      this.coreRingA.rotation.y = elapsedSec * 0.5;
      this.coreRingB.rotation.z = -elapsedSec * 0.7;
      this.coreRingB.rotation.x = Math.PI / 3 + Math.sin(elapsedSec * 0.6) * 0.3;
    }

    // 2. Update Explorer transform and continuous zero-alloc procedural animation
    const rig = this.explorerRig;
    rig.root.position.set(player.x, 0, player.y);
    const speed = Math.hypot(player.vx, player.vy);
    const isDashing = speed > 8.2;
    const isSwinging = player.swingTimer > 0;
    const swingProgress = isSwinging
      ? 1 - player.swingTimer / Math.max(0.05, player.swingDuration)
      : 0;

    const anim = stepCharacterRigAnim(
      this.explorerAnim,
      {
        vx: player.vx,
        vy: player.vy,
        facingX: player.facingX,
        facingY: player.facingY,
        blocking: player.blocking,
        swinging: isSwinging,
        swingProgress,
        dashing: isDashing,
        elapsedSec,
        reducedMotion: this.reducedMotion,
      },
      dt,
      this.rigAnimOut,
    );
    this.applyRigAnim(rig, anim);

    const showShield = anim.blockBlend > 0.02;
    this.shieldDome.visible = showShield;
    if (showShield) {
      this.shieldDome.scale.setScalar(0.62 + 0.38 * anim.blockBlend);
      this.shieldDomeMat.opacity = 0.24 * anim.blockBlend;
      this.guardRingMat.opacity = 0.74 * anim.blockBlend;
      this.shieldDome.rotation.y = elapsedSec * 2.4;
    }

    if (anim.footstepPlanted && !this.reducedMotion) {
      this.spawnFootstepDust(player.x, player.y, anim.yaw, anim.footSide);
    }

    // Articulated dash afterimage trail during high-speed bursts
    if (isDashing && elapsedSec - this.lastDashGhostMs > 0.042) {
      this.lastDashGhostMs = elapsedSec;
      this.spawnDashGhost(player.x, player.y, anim.yaw, '#38bdf8');
    }

    if (rig.heldFlame) {
      const flicker = 0.9 + Math.sin(elapsedSec * 16) * 0.16;
      rig.heldFlame.scale.setScalar(0.11 * flicker);
      rig.heldFlame.rotation.y = elapsedSec * 3.2;
    }

    // Organic held light flicker & soft headlamp pulse
    const lightPulse = this.reducedMotion
      ? 1
      : this.playerLightMode === 'torch'
        ? 1 + Math.sin(elapsedSec * 11.5) * 0.08 + Math.sin(elapsedSec * 23.0 + 1.1) * 0.04
        : this.playerLightMode === 'staff'
          ? 1 + Math.sin(elapsedSec * 4.2) * 0.07
          : 1 + Math.sin(elapsedSec * 2.4) * 0.03;
    this.playerLight.intensity = this.playerLightBaseIntensity * lightPulse;
    rig.headlampGlow.scale.setScalar(0.3 * (0.94 + 0.08 * lightPulse));

    // Sample dynamic lightmap so explorer sits naturally inside warm torchlight vs cool shadows
    this.tintRigByLight(rig, player.x, player.y, 0.46);
    this.playerLight.position.set(player.x, 1.4, player.y);

    // Update layered slash arcs (pooled)
    for (let i = this.slashBursts.length - 1; i >= 0; i--) {
      const sb = this.slashBursts[i];
      sb.life += dt;
      if (sb.life >= sb.maxLife) {
        sb.group.visible = false;
        this.slashBursts.splice(i, 1);
        this.slashBurstPool.push(sb);
      } else {
        const p = sb.life / sb.maxLife;
        sb.outerMat.opacity = 0.62 * (1 - p);
        sb.coreMat.opacity = 0.92 * (1 - p * p);
        sb.group.scale.setScalar(0.95 + p * 0.42);
        sb.group.rotation.y = sb.baseYaw + (p - 0.5) * 0.45;
      }
    }

    // Update expanding guard/impact rings (pooled)
    for (let i = this.ringBursts.length - 1; i >= 0; i--) {
      const rb = this.ringBursts[i];
      rb.life += dt;
      if (rb.life >= rb.maxLife) {
        rb.mesh.visible = false;
        this.ringBursts.splice(i, 1);
        this.ringBurstPool.push(rb);
      } else {
        const p = rb.life / rb.maxLife;
        rb.mat.opacity = 0.88 * (1 - p);
        rb.mesh.scale.setScalar(0.5 + p * (rb.maxScale - 0.5));
      }
    }

    // Update articulated dash afterimage ghosts (pooled, smooth opacity & taper easing)
    for (let i = this.dashGhosts.length - 1; i >= 0; i--) {
      const dg = this.dashGhosts[i];
      dg.life += dt;
      if (dg.life >= dg.maxLife) {
        dg.group.visible = false;
        this.dashGhosts.splice(i, 1);
        this.dashGhostPool.push(dg);
      } else {
        const p = dg.life / dg.maxLife;
        const fade = (1 - p) * (1 - p);
        dg.mat.opacity = 0.44 * fade;
        dg.group.scale.set(1 - p * 0.14, 1 + p * 0.06, 1 - p * 0.14);
      }
    }

    if (this.hoverPulseTimer > 0 && this.hoverCursor.visible) {
      this.hoverPulseTimer = Math.max(0, this.hoverPulseTimer - dt);
      const hs = computeHoverPulseScale(this.hoverPulseTimer);
      this.hoverCursor.scale.set(hs, (this.hoverHasWall ? 1 : 0.16) * hs, hs);
    }

    for (let i = this.pendingRingBursts.length - 1; i >= 0; i--) {
      const b = this.pendingRingBursts[i];
      b.delaySec -= dt;
      if (b.delaySec <= 0) {
        this.pendingRingBursts.splice(i, 1);
        this.spawnGuardBurst(b.wx, b.wz, b.colorHex);
        this.spawnParticles(b.wx, 0.5, b.wz, b.colorHex, b.particles, 3.8);
      }
    }

    // 3. Camera choreography (analytical critically damped spring + smooth shake + dash FOV kick)
    this.dashFovKickOffset = stepDashFovKick(this.dashFovKickOffset, dt, this.reducedMotion);
    const fovKick = Math.max(anim.dashFovKick * 1.35, this.dashFovKickOffset);
    const targetFov = phase === 'playing' ? BASE_CAMERA_FOV_DEG + fovKick : BASE_CAMERA_FOV_DEG;
    if (Math.abs(targetFov - this.camera.fov) > 0.002) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    if (phase === 'title') {
      const dampAlpha = 1 - Math.exp(-6.5 * dt);
      const orbitAngle = this.reducedMotion ? 0 : elapsedSec * 0.18;
      const focusOrbX = 0.5 + Math.cos(orbitAngle) * 1.6;
      const focusOrbZ = 0.5 + Math.sin(orbitAngle) * 1.2;
      this.camTargetX += (focusOrbX - this.camTargetX) * dampAlpha;
      this.camTargetZ += (focusOrbZ - this.camTargetZ) * dampAlpha;
      this.camSpring.x = this.camTargetX;
      this.camSpring.z = this.camTargetZ;
      this.camSpring.vx = 0;
      this.camSpring.vz = 0;
      this.camSpring.lookAheadX = 0;
      this.camSpring.lookAheadZ = 0;
      this.camera.position.set(
        this.camTargetX - 2.4 + Math.sin(orbitAngle * 0.5) * 0.8,
        15.2,
        this.camTargetZ + 9.2,
      );
      this.camera.lookAt(this.camTargetX - 1.8, 0.4, this.camTargetZ);
    } else {
      stepSmoothCamera(
        this.camSpring,
        player.x,
        player.y,
        player.vx,
        player.vy,
        dt,
        this.reducedMotion,
      );
      this.camTargetX = this.camSpring.x;
      this.camTargetZ = this.camSpring.z;

      sampleSmoothCameraShake(this.trauma, elapsedSec, this.reducedMotion, _shakeOut);
      if (this.trauma > 0.005) {
        this.trauma = Math.max(0, this.trauma - dt * 2.8);
      }

      const aspect = this.canvasRect.width / Math.max(1, this.canvasRect.height);
      const portraitZoomOut = aspect < 0.85 ? 1 + (0.85 - Math.max(0.45, aspect)) * 0.72 : 1;

      this.camera.position.set(
        this.camTargetX + _shakeOut.x,
        15.8 * portraitZoomOut,
        this.camTargetZ + 8.6 * portraitZoomOut + _shakeOut.z,
      );
      this.camera.lookAt(
        this.camTargetX + _shakeOut.x * 0.4,
        0,
        this.camTargetZ - 0.25 + _shakeOut.z * 0.4,
      );
    }

    // 4. Update dynamic wall-occluded lightmap
    this.lighting.update(
      focusX,
      focusZ,
      ambient,
      lights,
      isOpaque,
      elapsedSec,
      fillOpacityGrid,
    );

    // 5. Animate torches, ground halos, debris particles & ambient cave motes
    this.chunkMeshes.animateProps(elapsedSec, focusX, focusZ);
    this.updateParticles(dt);
    this.updateAmbientParticles(focusX, focusZ, elapsedSec);

    // 6. Render frame & 2D projected floating combat/heal text overlay
    this.renderer.render(this.scene, this.camera);
    this.floatingText.updateAndRender(dt, this.camera);
  }

  private updateAmbientParticles(focusX: number, focusZ: number, elapsedSec: number): void {
    if (
      this.reducedMotion &&
      Math.abs(focusX - this.lastAmbientFocusX) < 0.05 &&
      Math.abs(focusZ - this.lastAmbientFocusZ) < 0.05
    ) {
      return;
    }
    this.lastAmbientFocusX = focusX;
    this.lastAmbientFocusZ = focusZ;

    const t = this.reducedMotion ? 0 : elapsedSec;
    const half = AMBIENT_SPREAD_XZ * 0.5;
    const ambArr = this.ambientMesh.instanceMatrix.array;
    for (let i = 0; i < MAX_AMBIENT_PARTICLES; i++) {
      const ap = this.ambientParticles[i];
      // World-space drift wrapped toroidally around focus so motes float independently of player motion
      const rawWx = ap.ox + Math.sin(t * this.ambientDriftSpeed + ap.phase) * 0.85;
      const rawWz = ap.oz + Math.cos(t * this.ambientDriftSpeed * 0.8 + ap.phase * 1.3) * 0.85;
      const wx = wrapAmbientCoord(rawWx, focusX, AMBIENT_SPREAD_XZ);
      const wz = wrapAmbientCoord(rawWz, focusZ, AMBIENT_SPREAD_XZ);
      const rawY = ap.oy + t * this.ambientSpeedY * ap.speedMul;
      const wrappedY = ((rawY % AMBIENT_HEIGHT_MAX) + AMBIENT_HEIGHT_MAX) % AMBIENT_HEIGHT_MAX;
      const wy = 0.22 + wrappedY;

      // Softly fade near horizontal wrap bounds and vertical ceiling/floor so recycling never pops
      const edgeX = Math.max(0, Math.min(1, (half - Math.abs(wx - focusX)) * 0.5));
      const edgeZ = Math.max(0, Math.min(1, (half - Math.abs(wz - focusZ)) * 0.5));
      const yNorm = wrappedY / AMBIENT_HEIGHT_MAX;
      const edgeY = Math.max(0, Math.min(1, Math.min(yNorm / 0.12, (1 - yNorm) / 0.15)));
      const twinkle = 0.72 + Math.sin(t * 2.4 + ap.phase * 3.1) * 0.28;
      const s = this.ambientBaseScale * ap.sizeMul * twinkle * edgeX * edgeZ * edgeY;
      const off = i * 16;
      ambArr[off] = s;
      ambArr[off + 5] = s;
      ambArr[off + 10] = s;
      ambArr[off + 12] = wx;
      ambArr[off + 13] = wy;
      ambArr[off + 14] = wz;
    }
    this.ambientMesh.instanceMatrix.needsUpdate = true;
  }

  private updateParticles(dt: number): void {
    if (this.activeParticleCount <= 0 && !this.particleColorDirty) {
      this.particleMesh.visible = false;
      return;
    }
    this.particleMesh.visible = true;
    let anyChanged = false;
    const pArr = this.particleMesh.instanceMatrix.array;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyChanged = true;
      p.life += dt;
      const off = i * 16;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.activeParticleCount = Math.max(0, this.activeParticleCount - 1);
        pArr[off] = 0;
        pArr[off + 5] = 0;
        pArr[off + 10] = 0;
        pArr[off + 12] = 0;
        pArr[off + 13] = -50;
        pArr[off + 14] = 0;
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
      pArr[off] = s;
      pArr[off + 5] = s;
      pArr[off + 10] = s;
      pArr[off + 12] = p.x;
      pArr[off + 13] = p.y;
      pArr[off + 14] = p.z;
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
    visualVersion?: number,
    focusX?: number,
    focusZ?: number,
  ): void {
    this.automationRenderer.sync(devices, boulders, elapsedSec, dt, visualVersion, focusX, focusZ);
  }

  public updateCattleAndBombs(
    cattle: CattleEntity[],
    bombs: ActiveBomb[],
    elapsedSec: number,
    dt = 1 / 60,
    focusX?: number,
    focusZ?: number,
  ): void {
    this.cattleRenderer.syncCattle(cattle, elapsedSec, dt, focusX, focusZ);
    this.cattleRenderer.syncBombs(bombs, elapsedSec, focusX, focusZ, this.reducedMotion);
  }

  public getDrawCalls(): number {
    return this.renderer.info.render.calls;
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
    const domeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.76, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
      this.remoteShieldDomeMat,
    );
    domeMesh.position.y = 0.05;
    shieldDome.add(domeMesh);
    const guardRing = new THREE.Mesh(new THREE.RingGeometry(0.64, 0.82, 20), this.remoteGuardRingMat);
    guardRing.rotation.x = -Math.PI / 2;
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
      smoothVx: 0,
      smoothVy: 0,
      swingPhase: 0,
      lastDashGhostSec: 0,
      anim: createCharacterRigAnimState(yaw),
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
    const safeDt = Math.max(0.001, dt);
    let maxRemoteBlockBlend = 0;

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
        vis.smoothVx = 0;
        vis.smoothVy = 0;
      } else {
        vis.x += (remote.x - vis.x) * posBlend;
        vis.y += (remote.y - vis.y) * posBlend;
        const instVx = (vis.x - prevX) / safeDt;
        const instVy = (vis.y - prevY) / safeDt;
        vis.smoothVx = dampScalar(vis.smoothVx, instVx, 14, dt);
        vis.smoothVy = dampScalar(vis.smoothVy, instVy, 14, dt);
      }
      vis.rig.root.position.set(vis.x, 0, vis.y);

      const isBlocking = Boolean(remote.blocking && !remote.dead);
      const isSwinging = Boolean(remote.swinging);
      if (isSwinging) {
        vis.swingPhase = Math.min(1, vis.swingPhase + dt * 5.2);
      } else {
        vis.swingPhase = 0;
      }

      const anim = stepCharacterRigAnim(
        vis.anim,
        {
          vx: vis.smoothVx,
          vy: vis.smoothVy,
          facingX: remote.facingX || 0,
          facingY: remote.facingY || 1,
          blocking: isBlocking,
          swinging: isSwinging,
          swingProgress: vis.swingPhase,
          dashing: Boolean(remote.dashing),
          elapsedSec,
          reducedMotion: this.reducedMotion,
        },
        dt,
        this.rigAnimOut,
      );
      vis.yaw = anim.yaw;
      this.applyRigAnim(vis.rig, anim);

      const showShield = anim.blockBlend > 0.02 && !remote.dead;
      vis.shieldDome.visible = showShield;
      if (showShield) {
        vis.shieldDome.scale.setScalar(0.62 + 0.38 * anim.blockBlend);
        vis.shieldDome.rotation.y = elapsedSec * 2.4;
        if (anim.blockBlend > maxRemoteBlockBlend) maxRemoteBlockBlend = anim.blockBlend;
      }

      if (anim.footstepPlanted && !this.reducedMotion && !remote.dead) {
        this.spawnFootstepDust(vis.x, vis.y, anim.yaw, anim.footSide);
      }

      if (remote.dashing && !remote.dead && elapsedSec - vis.lastDashGhostSec > 0.055) {
        vis.lastDashGhostSec = elapsedSec;
        this.spawnDashGhost(vis.x, vis.y, anim.yaw, remote.color || '#38bdf8');
      }

      if (vis.rig.heldFlame) {
        const flicker = 0.9 + Math.sin(elapsedSec * 15 + vis.x) * 0.16;
        vis.rig.heldFlame.scale.setScalar(0.11 * flicker);
      }

      this.tintRigByLight(vis.rig, vis.x, vis.y, 0.42);
      vis.rig.root.visible = !remote.dead;
    }

    if (maxRemoteBlockBlend > 0.02) {
      this.remoteShieldDomeMat.opacity = 0.22 * maxRemoteBlockBlend;
      this.remoteGuardRingMat.opacity = 0.72 * maxRemoteBlockBlend;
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
    this.pendingRingBursts.length = 0;
    this.resizeObserver.disconnect();
    this.reducedMotionMql?.removeEventListener?.('change', this.onReducedMotionChange);
    this.reducedMotionMql = null;
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.chunkMeshes.dispose();
    this.automationRenderer.dispose();
    this.cattleRenderer.dispose();
    this.floatingText.dispose();
    this.lighting.dispose();
    this.atlas.dispose();

    for (const vis of this.dropMeshes.values()) {
      this.scene.remove(vis.group);
      vis.gemMat.dispose();
      vis.haloMat.dispose();
      vis.beaconMat?.dispose();
    }
    this.dropMeshes.clear();
    for (const vis of this.dropPool) {
      this.scene.remove(vis.group);
      vis.gemMat.dispose();
      vis.haloMat.dispose();
      vis.beaconMat?.dispose();
    }
    this.dropPool = [];

    this.clearRemotePlayers();
    for (const vis of this.enemyVisuals.values()) {
      this.scene.remove(vis.root);
      this.scene.remove(vis.telegraphGroup);
      this.disposeObjectTree(vis.root, this.sharedSkip);
      this.disposeObjectTree(vis.telegraphGroup, this.sharedSkip);
    }
    this.enemyVisuals.clear();

    for (const vis of this.projectileMeshes.values()) {
      this.scene.remove(vis.group);
      vis.coreMat.dispose();
      vis.glowMat.dispose();
    }
    this.projectileMeshes.clear();
    for (const vis of this.projectilePool) {
      this.scene.remove(vis.group);
      vis.coreMat.dispose();
      vis.glowMat.dispose();
    }
    this.projectilePool = [];

    for (const sb of this.slashBursts) {
      this.scene.remove(sb.group);
      sb.outerMat.dispose();
      sb.coreMat.dispose();
    }
    this.slashBursts = [];
    for (const sb of this.slashBurstPool) {
      this.scene.remove(sb.group);
      sb.outerMat.dispose();
      sb.coreMat.dispose();
    }
    this.slashBurstPool = [];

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
    for (const rb of this.ringBurstPool) {
      this.scene.remove(rb.mesh);
      rb.mat.dispose();
    }
    this.ringBurstPool = [];

    for (const dg of this.dashGhosts) {
      this.scene.remove(dg.group);
      dg.mat.dispose();
    }
    this.dashGhosts = [];
    for (const dg of this.dashGhostPool) {
      this.scene.remove(dg.group);
      dg.mat.dispose();
    }
    this.dashGhostPool = [];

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
    this.shieldDomeMat.dispose();
    this.guardRingMat.dispose();
    this.remoteShieldDomeMat.dispose();
    this.remoteGuardRingMat.dispose();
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
    this.ringBurstGeo.dispose();
    this.dashGhostGeo.dispose();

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
