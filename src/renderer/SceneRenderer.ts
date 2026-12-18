import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { getEnemyDef, getItemDef } from '../data/registry';
import { ChunkData, LightSource } from '../types/world';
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
import { AutomationRenderer } from './AutomationRenderer';
import { CattleRenderer } from './CattleRenderer';
import { ChunkMeshManager } from './ChunkMeshManager';
import { FloatingTextKind, FloatingTextOverlay } from './FloatingTextOverlay';
import { LightingSystem } from './LightingSystem';
import { ProceduralAtlasBundle, createProceduralAtlas } from './ProceduralAtlas';
import type { RemotePlayerSnapshot } from '../../shared/protocol';

interface RemotePlayerVisual {
  root: THREE.Group;
  body: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  nameSprite: THREE.Sprite;
  nameTexture: THREE.CanvasTexture;
  nameMat: THREE.SpriteMaterial;
  cloakMat: THREE.MeshStandardMaterial;
  tunicMat: THREE.MeshStandardMaterial;
  nickname: string;
  color: string;
  x: number;
  y: number;
  yaw: number;
  swingPhase: number;
}

interface EnemyVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  baseEmissiveIntensity: number;
  telegraphGroup: THREE.Group;
  telegraphMat: THREE.MeshBasicMaterial;
  hpBarBg: THREE.Mesh | null;
  hpBarFill: THREE.Mesh | null;
  segmentMeshes?: THREE.Mesh[];
  orbitOrbs?: THREE.Mesh[];
}

interface SlashBurst {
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
const _pMat = new THREE.Matrix4();
const _pPos = new THREE.Vector3();
const _pQuat = new THREE.Quaternion();
const _pScale = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitPoint = new THREE.Vector3();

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

/**
 * Three.js 2.5D top-down renderer with composite 3D Explorer, Abyssal Core Monument,
 * pooled particles, dynamic wall-occluded lightmap, and software-WebGL pacing.
 */
export class SceneRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly isSoftwareGl: boolean;
  public readonly atlas: ProceduralAtlasBundle;
  public readonly lighting: LightingSystem;
  public readonly chunkMeshes: ChunkMeshManager;
  public readonly automationRenderer: AutomationRenderer;
  public readonly cattleRenderer: CattleRenderer;
  public readonly floatingText: FloatingTextOverlay;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private canvasRect = { left: 0, top: 0, width: 1280, height: 720 };

  // Composite 3D Hero Entities
  private explorerGroup: THREE.Group;
  private explorerBody: THREE.Group;
  private explorerRightArm: THREE.Group;
  private explorerLeftLeg: THREE.Mesh;
  private explorerRightLeg: THREE.Mesh;
  private shieldDome: THREE.Group;
  private playerLight: THREE.PointLight;

  private coreMonument: THREE.Group;
  private coreCrystal: THREE.Mesh;
  private coreCrystalMat: THREE.MeshStandardMaterial;
  private coreRingA: THREE.Mesh;
  private coreRingB: THREE.Mesh;
  private coreRelicOrbs: THREE.Mesh[] = [];

  // Hover tile selection cursor (3D wireframe box + top-face auto-aim lock rim)
  private hoverCursor: THREE.Group;
  private hoverWire: THREE.LineSegments;
  private hoverMat: THREE.LineBasicMaterial;
  private hoverTopRim: THREE.Mesh;
  private hoverTopMat: THREE.MeshBasicMaterial;

  // Pooled 3D particle InstancedMesh
  private particleMesh: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private particleCursor = 0;
  private particleColorDirty = false;

  // Dropped item pickups
  private dropMeshes = new Map<number, THREE.Group>();
  private dropGeo: THREE.OctahedronGeometry;
  private dropShadowGeo: THREE.CircleGeometry;
  private dropShadowMat: THREE.MeshBasicMaterial;
  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  // Phase 2 Enemies, Projectiles & Slash Bursts
  private enemyVisuals = new Map<number, EnemyVisual>();
  private remotePlayerVisuals = new Map<string, RemotePlayerVisual>();
  private projectileMeshes = new Map<number, THREE.Mesh>();
  private projectileGeo: THREE.SphereGeometry;
  private slashGeo: THREE.RingGeometry;
  private slashBursts: SlashBurst[] = [];

  // Shared unit geometry & static material pools for enemies (prevents per-spawn GPU allocation)
  private unitSphereGeo: THREE.SphereGeometry;
  private unitBoxGeo: THREE.BoxGeometry;
  private unitOctaGeo: THREE.OctahedronGeometry;
  private unitConeGeo: THREE.ConeGeometry;
  private unitCylGeo: THREE.CylinderGeometry;
  private unitCircleGeo: THREE.CircleGeometry;
  private unitRingGeo: THREE.RingGeometry;
  private unitPlaneGeo: THREE.PlaneGeometry;
  private enemyShadowMat: THREE.MeshBasicMaterial;
  private enemyTelegraphInnerMat: THREE.MeshBasicMaterial;
  private enemyHpBgMat: THREE.MeshBasicMaterial;
  private enemyHpFillMat: THREE.MeshBasicMaterial;
  private enemyEyeBossMat: THREE.MeshBasicMaterial;
  private enemyEyeMobMat: THREE.MeshBasicMaterial;
  private enemyCrownMat: THREE.MeshStandardMaterial;
  private enemyMandibleMat: THREE.MeshStandardMaterial;
  private sharedEnemySkip: Set<THREE.BufferGeometry | THREE.Material>;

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
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = false; // Wall occlusion handled by exact 2-pass lightmap!
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);
    this.floatingText = new FloatingTextOverlay(this.container);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090b10);
    this.scene.fog = new THREE.FogExp2(0x090b10, 0.016);

    // Studio environment map for PBR metallics (Explorer helmet, pickaxe, Core brass)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(envScene, 0.04).texture;
    envScene.dispose();
    pmrem.dispose();

    // Narrow-FOV tilted 2.5D top-down camera (~60 deg pitch)
    this.camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.5, 160);
    this.camera.position.set(0.5, 16.5, 11.5);
    this.camera.lookAt(0.5, 0, 2.5);

    // Balanced warm/cool subterranean lighting rig for 3D actors & props
    const hemi = new THREE.HemisphereLight(0x88b4dc, 0x261f1b, 0.72);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe1b8, 1.15);
    keyLight.position.set(8, 18, 10);
    this.scene.add(keyLight);

    this.playerLight = new THREE.PointLight(0xffcb85, 2.6, 11, 1.6);
    this.playerLight.position.set(0.5, 1.4, 3.5);
    this.scene.add(this.playerLight);

    // Core procedural subsystems
    this.atlas = createProceduralAtlas(this.renderer.capabilities.getMaxAnisotropy());
    const adaptiveLightSize =
      this.isSoftwareGl || (typeof window !== 'undefined' && window.innerWidth < 800) ? 36 : undefined;
    this.lighting = new LightingSystem(adaptiveLightSize);
    this.chunkMeshes = new ChunkMeshManager(this.atlas, this.lighting);
    this.scene.add(this.chunkMeshes.root);
    this.automationRenderer = new AutomationRenderer(this.scene);
    this.cattleRenderer = new CattleRenderer(this.scene);

    // Build Composite 3D Explorer & Core Monument
    const exp = this.buildCompositeExplorer();
    this.explorerGroup = exp.root;
    this.explorerBody = exp.body;
    this.explorerRightArm = exp.rightArm;
    this.explorerLeftLeg = exp.leftLeg;
    this.explorerRightLeg = exp.rightLeg;
    this.shieldDome = exp.shieldDome;
    this.scene.add(this.explorerGroup);

    const core = this.buildCoreMonument();
    this.coreMonument = core.root;
    this.coreCrystal = core.crystal;
    this.coreCrystalMat = core.crystalMat;
    this.coreRingA = core.ringA;
    this.coreRingB = core.ringB;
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

    // Zero-GC Pooled Particle InstancedMesh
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

    this.dropGeo = new THREE.OctahedronGeometry(0.17, 0);
    this.dropShadowGeo = new THREE.CircleGeometry(0.18, 10);
    this.dropShadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    this.projectileGeo = new THREE.SphereGeometry(0.2, 8, 8);
    this.slashGeo = new THREE.RingGeometry(0.45, 1.18, 12, 1, -Math.PI * 0.42, Math.PI * 0.84);
    this.slashGeo.rotateX(-Math.PI / 2);

    // Initialize shared enemy unit geometry & material pools
    this.unitSphereGeo = new THREE.SphereGeometry(1, 12, 10);
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.unitOctaGeo = new THREE.OctahedronGeometry(1, 0);
    this.unitConeGeo = new THREE.ConeGeometry(1, 1, 7);
    this.unitCylGeo = new THREE.CylinderGeometry(1, 0.75, 1, 6);
    this.unitCircleGeo = new THREE.CircleGeometry(1, 16);
    this.unitRingGeo = new THREE.RingGeometry(0.84, 1.0, 24);
    this.unitPlaneGeo = new THREE.PlaneGeometry(1, 1);

    this.enemyShadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.enemyTelegraphInnerMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    this.enemyHpBgMat = new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.DoubleSide });
    this.enemyHpFillMat = new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide });
    this.enemyEyeBossMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    this.enemyEyeMobMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.enemyCrownMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.22,
      metalness: 0.85,
    });
    this.enemyMandibleMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.4 });

    this.sharedEnemySkip = new Set<THREE.BufferGeometry | THREE.Material>([
      this.unitSphereGeo,
      this.unitBoxGeo,
      this.unitOctaGeo,
      this.unitConeGeo,
      this.unitCylGeo,
      this.unitCircleGeo,
      this.unitRingGeo,
      this.unitPlaneGeo,
      this.enemyShadowMat,
      this.enemyTelegraphInnerMat,
      this.enemyHpBgMat,
      this.enemyHpFillMat,
      this.enemyEyeBossMat,
      this.enemyEyeMobMat,
      this.enemyCrownMat,
      this.enemyMandibleMat,
    ]);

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

  private buildCompositeExplorer() {
    const root = new THREE.Group();

    // Soft grounded contact shadow disc
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.38, 16), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.018;
    root.add(shadow);

    const body = new THREE.Group();
    root.add(body);

    const bootMat = new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.85 });
    const tunicMat = new THREE.MeshStandardMaterial({ color: 0x2c4b66, roughness: 0.72 });
    const cloakMat = new THREE.MeshStandardMaterial({ color: 0x8f342c, roughness: 0.8 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c29b, roughness: 0.65 });
    const helmetMat = new THREE.MeshStandardMaterial({
      color: 0xc29346,
      roughness: 0.28,
      metalness: 0.75,
    });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
    const packMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.82 });

    // Legs / boots
    const legGeo = new THREE.BoxGeometry(0.14, 0.26, 0.16);
    const leftLeg = new THREE.Mesh(legGeo, bootMat);
    leftLeg.position.set(-0.1, 0.13, 0);
    body.add(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, bootMat);
    rightLeg.position.set(0.1, 0.13, 0);
    body.add(rightLeg);

    // Torso tunic
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.24), tunicMat);
    torso.position.y = 0.44;
    body.add(torso);

    // Adventurer backpack
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 0.14), packMat);
    pack.position.set(0, 0.46, -0.17);
    body.add(pack);

    // Cloak shoulder mantle
    const cloak = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.28), cloakMat);
    cloak.position.set(0, 0.57, -0.02);
    body.add(cloak);

    // Head
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.26, 0.26), skinMat);
    head.position.y = 0.74;
    body.add(head);

    // Brass miner's helmet + glowing headlamp
    const helmet = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.15, 8), helmetMat);
    helmet.position.y = 0.88;
    body.add(helmet);

    const headlamp = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.08), lampMat);
    headlamp.position.set(0, 0.87, 0.17);
    body.add(headlamp);

    // Right arm + composite Pickaxe pivot
    const rightArm = new THREE.Group();
    rightArm.position.set(0.24, 0.52, 0.04);
    body.add(rightArm);

    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.24, 0.12), tunicMat);
    sleeve.position.y = -0.08;
    rightArm.add(sleeve);

    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.032, 0.58, 6),
      new THREE.MeshStandardMaterial({ color: 0x7c4f2b, roughness: 0.85 }),
    );
    handle.rotation.x = Math.PI / 2;
    handle.position.set(0, -0.12, 0.24);
    rightArm.add(handle);

    const pickHead = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.06, 0.09),
      new THREE.MeshStandardMaterial({ color: 0xe07a3c, roughness: 0.3, metalness: 0.78 }),
    );
    pickHead.position.set(0, -0.12, 0.48);
    rightArm.add(pickHead);

    // 360-degree Shield Block dome + ground guard ring
    const shieldDome = new THREE.Group();
    shieldDome.visible = false;
    const domeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.76, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    domeMesh.position.y = 0.05;
    shieldDome.add(domeMesh);

    const guardRing = new THREE.Mesh(
      new THREE.RingGeometry(0.68, 0.84, 24),
      new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    guardRing.rotation.x = -Math.PI / 2;
    guardRing.position.y = 0.05;
    shieldDome.add(guardRing);
    root.add(shieldDome);

    return { root, body, rightArm, leftLeg, rightLeg, shieldDome };
  }

  private buildCoreMonument() {
    const root = new THREE.Group();
    root.position.set(0.5, 0, 0.5);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x333c4a, roughness: 0.78, metalness: 0.15 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xc29346, roughness: 0.26, metalness: 0.82 });
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 1.25,
      roughness: 0.16,
      metalness: 0.2,
    });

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

    // Levitating Abyssal Core crystal
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), crystalMat);
    crystal.position.y = 1.15;
    root.add(crystal);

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
          emissiveIntensity: 1.4,
          roughness: 0.15,
        }),
      );
      orb.visible = false;
      root.add(orb);
      relicOrbs.push(orb);
    }

    return { root, crystal, crystalMat, ringA, ringB, relicOrbs };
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
      this.hoverCursor.visible = false;
      return;
    }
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
    const activeIds = new Set<number>();
    for (const item of items) {
      activeIds.add(item.id);
      let mesh = this.dropMeshes.get(item.id);
      if (!mesh) {
        const def = getItemDef(item.itemId);
        const color = def?.accentHex ?? '#f59e0b';
        mesh = new THREE.Group();
        const gem = new THREE.Mesh(
          this.dropGeo,
          new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.35,
            roughness: 0.28,
            metalness: 0.55,
          }),
        );
        mesh.add(gem);
        const shadow = new THREE.Mesh(this.dropShadowGeo, this.dropShadowMat);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = -0.18;
        mesh.add(shadow);
        this.scene.add(mesh);
        this.dropMeshes.set(item.id, mesh);
      }
      const bob = Math.sin(elapsedSec * 4.5 + item.id) * 0.06;
      const rx = item.x - item.vx * 0.05 * (1 - alpha);
      const ry = item.y - item.vy * 0.05 * (1 - alpha);
      mesh.position.set(rx, 0.24 + bob, ry);
      mesh.children[0].rotation.y = elapsedSec * 2.2 + item.id;
    }

    for (const [id, mesh] of this.dropMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(mesh);
        const gem = mesh.children[0] as THREE.Mesh | undefined;
        if (gem && gem.material && !Array.isArray(gem.material)) {
          gem.material.dispose();
        }
        this.dropMeshes.delete(id);
      }
    }
  }

  public spawnSlashArc(wx: number, wz: number, yawAngle: number, colorHex: string): void {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.slashGeo, mat);
    mesh.position.set(wx, 0.45, wz);
    mesh.rotation.y = yawAngle;
    this.scene.add(mesh);
    this.slashBursts.push({ mesh, mat, life: 0, maxLife: 0.18 });
  }

  private buildEnemyVisual(enemy: EnemyInstance): EnemyVisual {
    const def = getEnemyDef(enemy.defId);
    const primaryHex = def?.primaryHex ?? '#4ade80';
    const accentHex = def?.accentHex ?? '#166534';
    const r = enemy.radius;

    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    // Contact shadow disc (shared unit circle & material)
    const shadow = new THREE.Mesh(this.unitCircleGeo, this.enemyShadowMat);
    shadow.scale.setScalar(r * 0.95);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    root.add(shadow);

    const baseEmissive = new THREE.Color(primaryHex);
    const baseEmissiveIntensity = enemy.isBoss ? 0.35 : 0.16;
    const bodyMat = new THREE.MeshStandardMaterial({
      color: primaryHex,
      emissive: baseEmissive.clone(),
      emissiveIntensity: baseEmissiveIntensity,
      roughness: 0.38,
      metalness: enemy.policy === 'kiter' || enemy.policy === 'boss_mage' ? 0.45 : 0.12,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      roughness: 0.55,
      metalness: 0.25,
    });
    const eyeMat = enemy.isBoss ? this.enemyEyeBossMat : this.enemyEyeMobMat;

    let segmentMeshes: THREE.Mesh[] | undefined;
    let orbitOrbs: THREE.Mesh[] | undefined;

    if (enemy.policy === 'leaper' || enemy.policy === 'boss_slime') {
      const dome = new THREE.Mesh(this.unitSphereGeo, bodyMat);
      dome.scale.set(r * 0.95 * 1.05, r * 0.95 * 0.78, r * 0.95 * 1.05);
      dome.position.y = r * 0.65;
      bodyGroup.add(dome);

      const core = new THREE.Mesh(this.unitOctaGeo, accentMat);
      core.scale.setScalar(r * 0.4);
      core.position.y = r * 0.58;
      bodyGroup.add(core);

      const eyeL = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeL.scale.set(r * 0.22, r * 0.22, r * 0.14);
      eyeL.position.set(-r * 0.32, r * 0.78, r * 0.76);
      bodyGroup.add(eyeL);

      const eyeR = new THREE.Mesh(this.unitBoxGeo, eyeMat);
      eyeR.scale.set(r * 0.22, r * 0.22, r * 0.14);
      eyeR.position.set(r * 0.32, r * 0.78, r * 0.76);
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

      const hood = new THREE.Mesh(this.unitOctaGeo, bodyMat);
      hood.scale.setScalar(r * 0.52);
      hood.position.y = r * 1.75;
      bodyGroup.add(hood);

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

    // High-tier regular enemy silhouette marker: small horns/crest spikes reusing shared unitConeGeo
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

    // Windup ground attack telegraph ring (shared ring & circle geometries)
    const telegraphGroup = new THREE.Group();
    telegraphGroup.visible = false;
    const telegraphMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(this.unitRingGeo, telegraphMat);
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.04;
    telegraphGroup.add(outerRing);

    const innerFill = new THREE.Mesh(this.unitCircleGeo, this.enemyTelegraphInnerMat);
    innerFill.scale.setScalar(0.84);
    innerFill.rotation.x = -Math.PI / 2;
    innerFill.position.y = 0.035;
    telegraphGroup.add(innerFill);
    this.scene.add(telegraphGroup);

    // Overhead mini HP bar for regular enemies (shared unit plane & materials)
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
      baseEmissive,
      baseEmissiveIntensity,
      telegraphGroup,
      telegraphMat,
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
    const activeUids = new Set<number>();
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

      const speed = Math.hypot(enemy.vx, enemy.vy);
      if (speed > 0.15) {
        const targetYaw = Math.atan2(enemy.vx, enemy.vy);
        let diff = targetYaw - vis.bodyGroup.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        vis.bodyGroup.rotation.y += diff * rotAlpha;
      }

      // Archetype idle / movement bounce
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

      // Hit flash white emissive pulse
      if (enemy.hitFlashTimer > 0) {
        vis.bodyMat.emissive.setHex(0xffffff);
        vis.bodyMat.emissiveIntensity = 1.4;
      } else {
        vis.bodyMat.emissive.copy(vis.baseEmissive);
        vis.bodyMat.emissiveIntensity = vis.baseEmissiveIntensity;
      }

      // Orbiting arcane crystals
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

      // Worm body segments slither wave
      if (vis.segmentMeshes) {
        for (let i = 0; i < vis.segmentMeshes.length; i++) {
          vis.segmentMeshes[i].position.x = Math.sin(elapsedSec * 6.5 - i * 0.9) * 0.35;
        }
      }

      // Ground attack telegraph ring during windup
      if (enemy.state === 'windup' && enemy.telegraphRadius > 0.2) {
        vis.telegraphGroup.visible = true;
        vis.telegraphGroup.position.set(enemy.telegraphX, 0, enemy.telegraphY);
        vis.telegraphGroup.scale.setScalar(enemy.telegraphRadius);
        vis.telegraphMat.opacity = 0.45 + Math.sin(elapsedSec * 24) * 0.25;
      } else {
        vis.telegraphGroup.visible = false;
      }

      // Overhead mini HP bar on damaged regular mobs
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
        this.disposeObjectTree(vis.root, this.sharedEnemySkip);
        this.disposeObjectTree(vis.telegraphGroup, this.sharedEnemySkip);
        this.enemyVisuals.delete(uid);
      }
    }
  }

  public updateProjectiles(projectiles: ProjectileInstance[], alpha = 1): void {
    const active = new Set<number>();
    for (const proj of projectiles) {
      active.add(proj.uid);
      let mesh = this.projectileMeshes.get(proj.uid);
      if (!mesh) {
        mesh = new THREE.Mesh(
          this.projectileGeo,
          new THREE.MeshBasicMaterial({ color: proj.colorHex }),
        );
        mesh.scale.setScalar(Math.max(0.65, proj.radius * 2.2));
        this.scene.add(mesh);
        this.projectileMeshes.set(proj.uid, mesh);
      }
      const rx = proj.x - proj.vx * 0.05 * (1 - alpha);
      const ry = proj.y - proj.vy * 0.05 * (1 - alpha);
      mesh.position.set(rx, 0.55, ry);
    }

    for (const [uid, mesh] of this.projectileMeshes.entries()) {
      if (!active.has(uid)) {
        this.scene.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        this.projectileMeshes.delete(uid);
      }
    }
  }

  public updateCoreRelics(socketedCoreIds: string[], greatBarrierUnlocked: boolean, elapsedSec: number): void {
    const coreKeys = ['core_slime', 'core_worm', 'core_mage'];
    for (let i = 0; i < 3; i++) {
      const orb = this.coreRelicOrbs[i];
      if (!orb) continue;
      const active = socketedCoreIds.includes(coreKeys[i]);
      orb.visible = active;
      if (active) {
        const angle = elapsedSec * 1.6 + (i * Math.PI * 2) / 3;
        orb.position.set(Math.cos(angle) * 0.92, 1.15 + Math.sin(elapsedSec * 3 + i) * 0.14, Math.sin(angle) * 0.92);
        orb.rotation.y = elapsedSec * 2.5;
      }
    }
    this.coreCrystalMat.emissiveIntensity = greatBarrierUnlocked
      ? 2.2 + Math.sin(elapsedSec * 4) * 0.35
      : 1.25 + socketedCoreIds.length * 0.25;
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

    // 2. Update Explorer transform, silky shortest-angle yaw, stride gait, and shield dome
    this.explorerGroup.position.set(player.x, 0, player.y);
    const targetYaw = Math.atan2(player.facingX, player.facingY);
    let yawDiff = targetYaw - this.explorerYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.explorerYaw += yawDiff * (1 - Math.exp(-18 * dt));
    this.explorerBody.rotation.y = this.explorerYaw;

    this.shieldDome.visible = player.blocking;
    if (player.blocking) {
      this.shieldDome.rotation.y = elapsedSec * 2.2;
    }

    const speed = Math.hypot(player.vx, player.vy);
    const decay = Math.exp(-14 * dt);
    if (speed > 0.12) {
      this.walkPhase += speed * dt * 2.55;
      const strideBlend = Math.min(1, speed / 3.2);
      const swing = Math.sin(this.walkPhase) * 0.58 * strideBlend;
      this.explorerLeftLeg.rotation.x = swing;
      this.explorerRightLeg.rotation.x = -swing;
      const targetBob = Math.abs(Math.sin(this.walkPhase)) * 0.065 * strideBlend;
      this.explorerBody.position.y += (targetBob - this.explorerBody.position.y) * (1 - Math.exp(-18 * dt));
    } else {
      this.explorerLeftLeg.rotation.x *= decay;
      this.explorerRightLeg.rotation.x *= decay;
      const idleBob = Math.sin(elapsedSec * 2.6) * 0.015;
      this.explorerBody.position.y += (idleBob - this.explorerBody.position.y) * (1 - Math.exp(-12 * dt));
    }

    if (player.swingTimer > 0) {
      const p = 1 - player.swingTimer / Math.max(0.05, player.swingDuration);
      const arc = p < 0.25 ? -0.7 * (p / 0.25) : Math.sin(((p - 0.25) / 0.75) * Math.PI) * 1.45 - 0.4;
      this.explorerRightArm.rotation.x = -arc;
    } else {
      this.explorerRightArm.rotation.x *= Math.exp(-16 * dt);
    }

    // Update melee slash burst fades
    for (let i = this.slashBursts.length - 1; i >= 0; i--) {
      const sb = this.slashBursts[i];
      sb.life += dt;
      if (sb.life >= sb.maxLife) {
        this.scene.remove(sb.mesh);
        sb.mat.dispose();
        this.slashBursts.splice(i, 1);
      } else {
        const p = sb.life / sb.maxLife;
        sb.mat.opacity = 0.78 * (1 - p);
        sb.mesh.scale.setScalar(1 + p * 0.45);
      }
    }

    this.playerLight.position.set(player.x, 1.4, player.y);

    // 3. Camera choreography: Live Tour on Title Screen vs silky damped follow in Playing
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
      // Snap cleanly on large teleports (> 8 tiles), otherwise buttery exponential follow
      const distSq =
        (player.x - this.camTargetX) * (player.x - this.camTargetX) +
        (player.y - this.camTargetZ) * (player.y - this.camTargetZ);
      if (distSq > 64) {
        this.camTargetX = player.x;
        this.camTargetZ = player.y;
      } else {
        const dampAlpha = 1 - Math.exp(-12.5 * dt);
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

    // 4. Update dynamic 2-pass wall-occluded lightmap
    this.lighting.update(
      phase === 'title' ? 0.5 : player.x,
      phase === 'title' ? 0.5 : player.y,
      ambient,
      lights,
      isOpaque,
      elapsedSec,
    );

    // 5. Animate torches & pooled particles
    this.chunkMeshes.animateProps(elapsedSec);
    this.updateParticles(dt);

    // 6. Render frame & 2D projected floating combat/heal text overlay
    this.renderer.render(this.scene, this.camera);
    this.floatingText.updateAndRender(dt, this.camera);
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
      p.y = Math.max(0.05, p.y + p.vy * dt);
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
    this.automationRenderer.sync(devices, boulders, elapsedSec, dt);
  }

  public updateCattleAndBombs(
    cattle: CattleEntity[],
    bombs: ActiveBomb[],
    elapsedSec: number,
  ): void {
    this.cattleRenderer.syncCattle(cattle, elapsedSec);
    this.cattleRenderer.syncBombs(bombs, elapsedSec);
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
    sprite.position.set(0, 1.38, 0);
    sprite.renderOrder = 20;
    return { sprite, texture, mat };
  }

  private buildRemoteExplorerVisual(remote: RemotePlayerSnapshot): RemotePlayerVisual {
    const root = new THREE.Group();
    const shadow = new THREE.Mesh(this.unitCircleGeo, this.enemyShadowMat);
    shadow.scale.set(0.38, 0.38, 1);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.018;
    root.add(shadow);

    const body = new THREE.Group();
    root.add(body);

    const accent = new THREE.Color(remote.color || '#38bdf8');
    const tunicColor = accent.clone().multiplyScalar(0.55);
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.85 });
    const tunicMat = new THREE.MeshStandardMaterial({ color: tunicColor, roughness: 0.7 });
    const cloakMat = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.65 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c29b, roughness: 0.65 });
    const helmetMat = new THREE.MeshStandardMaterial({
      color: 0xc29346,
      roughness: 0.3,
      metalness: 0.72,
    });
    const pickMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.3,
      metalness: 0.78,
    });
    const handleMat = new THREE.MeshStandardMaterial({ color: 0x7c4f2b, roughness: 0.85 });

    const leftLeg = new THREE.Mesh(this.unitBoxGeo, bootMat);
    leftLeg.scale.set(0.14, 0.26, 0.16);
    leftLeg.position.set(-0.1, 0.13, 0);
    body.add(leftLeg);

    const rightLeg = new THREE.Mesh(this.unitBoxGeo, bootMat);
    rightLeg.scale.set(0.14, 0.26, 0.16);
    rightLeg.position.set(0.1, 0.13, 0);
    body.add(rightLeg);

    const torso = new THREE.Mesh(this.unitBoxGeo, tunicMat);
    torso.scale.set(0.36, 0.36, 0.24);
    torso.position.y = 0.44;
    body.add(torso);

    const cloak = new THREE.Mesh(this.unitBoxGeo, cloakMat);
    cloak.scale.set(0.44, 0.16, 0.3);
    cloak.position.set(0, 0.57, -0.02);
    body.add(cloak);

    const head = new THREE.Mesh(this.unitBoxGeo, skinMat);
    head.scale.set(0.28, 0.26, 0.26);
    head.position.y = 0.74;
    body.add(head);

    const helmet = new THREE.Mesh(this.unitCylGeo, helmetMat);
    helmet.scale.set(0.2, 0.15, 0.2);
    helmet.position.y = 0.88;
    body.add(helmet);

    const rightArm = new THREE.Group();
    rightArm.position.set(0.24, 0.52, 0.04);
    body.add(rightArm);

    const sleeve = new THREE.Mesh(this.unitBoxGeo, tunicMat);
    sleeve.scale.set(0.12, 0.24, 0.12);
    sleeve.position.y = -0.08;
    rightArm.add(sleeve);

    const handle = new THREE.Mesh(this.unitBoxGeo, handleMat);
    handle.scale.set(0.055, 0.055, 0.52);
    handle.position.set(0, -0.12, 0.24);
    rightArm.add(handle);

    const pickHead = new THREE.Mesh(this.unitBoxGeo, pickMat);
    pickHead.scale.set(0.4, 0.06, 0.09);
    pickHead.position.set(0, -0.12, 0.46);
    rightArm.add(pickHead);

    const { sprite: nameSprite, texture: nameTexture, mat: nameMat } = this.createNicknameSprite(
      remote.nickname,
      remote.color || '#38bdf8',
    );
    root.add(nameSprite);

    const yaw = Math.atan2(remote.facingX || 0, remote.facingY || 1);
    root.position.set(remote.x, 0, remote.y);
    body.rotation.y = yaw;
    this.scene.add(root);

    return {
      root,
      body,
      rightArm,
      leftLeg,
      rightLeg,
      nameSprite,
      nameTexture,
      nameMat,
      cloakMat,
      tunicMat,
      nickname: remote.nickname,
      color: remote.color,
      x: remote.x,
      y: remote.y,
      yaw,
      swingPhase: 0,
    };
  }

  private disposeRemoteVisual(vis: RemotePlayerVisual): void {
    this.scene.remove(vis.root);
    vis.nameTexture.dispose();
    vis.nameMat.dispose();
    this.disposeObjectTree(vis.root, this.sharedEnemySkip);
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
    const activeIds = new Set<string>();
    const posBlend = 1 - Math.exp(-14 * dt);

    for (const remote of remotes) {
      activeIds.add(remote.playerId);
      let vis = this.remotePlayerVisuals.get(remote.playerId);
      if (!vis) {
        vis = this.buildRemoteExplorerVisual(remote);
        this.remotePlayerVisuals.set(remote.playerId, vis);
      } else if (vis.nickname !== remote.nickname || vis.color !== remote.color) {
        vis.root.remove(vis.nameSprite);
        vis.nameTexture.dispose();
        vis.nameMat.dispose();
        const rebuilt = this.createNicknameSprite(remote.nickname, remote.color || '#38bdf8');
        vis.nameSprite = rebuilt.sprite;
        vis.nameTexture = rebuilt.texture;
        vis.nameMat = rebuilt.mat;
        vis.root.add(vis.nameSprite);
        const accent = new THREE.Color(remote.color || '#38bdf8');
        vis.cloakMat.color.copy(accent);
        vis.tunicMat.color.copy(accent).multiplyScalar(0.55);
        vis.nickname = remote.nickname;
        vis.color = remote.color;
      }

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
      vis.root.position.set(vis.x, 0, vis.y);

      const targetYaw = Math.atan2(remote.facingX || 0, remote.facingY || 1);
      let diff = targetYaw - vis.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      vis.yaw += diff * Math.min(1, dt * 14);
      vis.body.rotation.y = vis.yaw;

      const moveSpeed = Math.hypot(vis.x - prevX, vis.y - prevY) / Math.max(0.001, dt);
      const stride = Math.min(1, moveSpeed / 4.2);
      const walkWave = Math.sin(elapsedSec * 12) * stride;
      vis.leftLeg.rotation.x = walkWave * 0.55;
      vis.rightLeg.rotation.x = -walkWave * 0.55;
      vis.body.position.y = Math.abs(walkWave) * 0.04 + (remote.dashing ? 0.08 : 0);

      if (remote.swinging) {
        vis.swingPhase = Math.min(1, vis.swingPhase + dt * 6.5);
        vis.rightArm.rotation.x = -1.25 + Math.sin(vis.swingPhase * Math.PI) * 1.95;
      } else {
        vis.swingPhase = 0;
        vis.rightArm.rotation.x = -0.15 - walkWave * 0.22;
      }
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
        geometry?: THREE.BufferGeometry;
        material?: THREE.Material | THREE.Material[];
      };
      if (candidate.geometry && !skip?.has(candidate.geometry)) {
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

    const sharedDropSkip = new Set<THREE.BufferGeometry | THREE.Material>([
      this.dropGeo,
      this.dropShadowGeo,
      this.dropShadowMat,
    ]);
    for (const mesh of this.dropMeshes.values()) {
      this.scene.remove(mesh);
      this.disposeObjectTree(mesh, sharedDropSkip);
    }
    this.dropMeshes.clear();

    this.dropGeo.dispose();
    this.dropShadowGeo.dispose();
    this.dropShadowMat.dispose();
    this.projectileGeo.dispose();
    this.slashGeo.dispose();

    this.clearRemotePlayers();
    for (const vis of this.enemyVisuals.values()) {
      this.scene.remove(vis.root);
      this.scene.remove(vis.telegraphGroup);
      this.disposeObjectTree(vis.root, this.sharedEnemySkip);
      this.disposeObjectTree(vis.telegraphGroup, this.sharedEnemySkip);
    }
    this.enemyVisuals.clear();

    // Dispose shared enemy unit geometries & static materials
    this.unitSphereGeo.dispose();
    this.unitBoxGeo.dispose();
    this.unitOctaGeo.dispose();
    this.unitConeGeo.dispose();
    this.unitCylGeo.dispose();
    this.unitCircleGeo.dispose();
    this.unitRingGeo.dispose();
    this.unitPlaneGeo.dispose();
    this.enemyShadowMat.dispose();
    this.enemyTelegraphInnerMat.dispose();
    this.enemyHpBgMat.dispose();
    this.enemyHpFillMat.dispose();
    this.enemyEyeBossMat.dispose();
    this.enemyEyeMobMat.dispose();
    this.enemyCrownMat.dispose();
    this.enemyMandibleMat.dispose();

    for (const mesh of this.projectileMeshes.values()) {
      this.scene.remove(mesh);
      (mesh.material as THREE.Material).dispose();
    }
    this.projectileMeshes.clear();

    for (const sb of this.slashBursts) {
      this.scene.remove(sb.mesh);
      sb.mat.dispose();
    }
    this.slashBursts = [];

    this.scene.remove(this.explorerGroup);
    this.disposeObjectTree(this.explorerGroup);
    this.scene.remove(this.coreMonument);
    this.disposeObjectTree(this.coreMonument);

    this.particleMesh.geometry.dispose();
    (this.particleMesh.material as THREE.Material).dispose();
    this.particleMesh.dispose();
    this.hoverWire.geometry.dispose();
    this.hoverMat.dispose();
    this.hoverTopRim.geometry.dispose();
    this.hoverTopMat.dispose();
    this.scene.environment?.dispose();
    this.scene.environment = null;
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
