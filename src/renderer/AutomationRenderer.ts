import * as THREE from 'three';
import { getLampLightFactor } from '../simulation/AutomationSystem';
import { AutomationDevice, AutomationDeviceKind, OreBoulderEntity } from '../types/entity';
import { Direction } from '../types/world';
import { freezeStaticHierarchy, isWithinRenderRadiusSq } from './RenderOptimizations';

const AUTO_RENDER_RADIUS_SQ = 28 * 28;

type PowerTier = 'off' | 'weak' | 'on';

interface DeviceVisual {
  kind: AutomationDeviceKind;
  root: THREE.Group;
  primaryMeshes: THREE.Mesh[];
  powerTier: PowerTier;
  accentMesh?: THREE.Object3D;
  doorLeft?: THREE.Mesh;
  doorRight?: THREE.Mesh;
  armBoom?: THREE.Group;
  leverHandle?: THREE.Group;
}

interface BoulderVisual {
  root: THREE.Group;
  oreItemId: string;
}

interface DynamicInstancedPool {
  mesh: THREE.InstancedMesh;
  capacity: number;
  count: number;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

const _mat4 = new THREE.Matrix4();

function dirToYaw(dir: Direction): number {
  // Direction: 0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X)
  // Default model forward is +Z (South = 0 rad)
  switch (dir) {
    case 0:
      return Math.PI;
    case 1:
      return Math.PI / 2;
    case 2:
      return 0;
    case 3:
      return -Math.PI / 2;
  }
}

function oreHexForId(oreItemId: string): number {
  switch (oreItemId) {
    case 'tin_ore':
      return 0xcbd5e1;
    case 'iron_ore':
      return 0x94a3b8;
    case 'gold_ore':
      return 0xfacc15;
    case 'crimson_ore':
      return 0xef4444;
    default:
      return 0xe07a3c;
  }
}

/**
 * Dynamic 3D renderer for Phase 4 electrical automation machines, power conduits,
 * logic circuits, logistics machinery, and giant ore boulders.
 * Uses InstancedMesh batching for wires & conveyors and pooled materials by kind/power tier.
 */
export class AutomationRenderer {
  public readonly root = new THREE.Group();

  private deviceVisuals = new Map<string, DeviceVisual>();
  private boulderVisuals = new Map<string, BoulderVisual>();

  // Pooled materials by device kind & power tier + boulder ore material pool
  private deviceMatPool = new Map<string, THREE.MeshStandardMaterial>();
  private boulderOreMatPool = new Map<string, THREE.MeshStandardMaterial>();

  // Shared static materials (disposed cleanly on teardown)
  private steelDarkMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.55 });
  private steelLightMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.7 });
  private brassMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.3, metalness: 0.78 });
  private beltMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85, metalness: 0.1 });
  private chevronMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0x78350f,
    emissiveIntensity: 0.45,
    roughness: 0.4,
  });
  private rockMat = new THREE.MeshStandardMaterial({ color: 0x3b4252, roughness: 0.88, metalness: 0.1 });
  private woodMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.82 });

  // Wire shared power-tier materials for InstancedMesh batching
  private wireOffMat = new THREE.MeshStandardMaterial({
    color: 0x92400e,
    emissive: 0x06b6d4,
    emissiveIntensity: 0,
    roughness: 0.35,
    metalness: 0.55,
  });
  private wireWeakMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.48,
    roughness: 0.35,
    metalness: 0.55,
  });
  private wireStrongMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x06b6d4,
    emissiveIntensity: 1.05,
    roughness: 0.3,
    metalness: 0.55,
  });

  // Shared geometries
  private wireCrossGeo = new THREE.BoxGeometry(0.86, 0.045, 0.12);
  private wireCrossGeoZ = new THREE.BoxGeometry(0.12, 0.045, 0.86);
  private wireHalfGeoX = new THREE.BoxGeometry(0.5, 0.048, 0.11);
  private wireHalfGeoZ = new THREE.BoxGeometry(0.11, 0.048, 0.5);
  private wireSleeveGeoX = new THREE.BoxGeometry(0.5, 0.03, 0.19);
  private wireSleeveGeoZ = new THREE.BoxGeometry(0.19, 0.03, 0.5);
  private wireNodeGeo = new THREE.BoxGeometry(0.24, 0.065, 0.24);
  private wireHubCoreGeo = new THREE.BoxGeometry(0.14, 0.075, 0.14);
  private genBaseGeo = new THREE.BoxGeometry(0.78, 0.34, 0.78);
  private genRotorGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.46, 8);
  private genCapGeo = new THREE.TorusGeometry(0.32, 0.045, 6, 16);
  private leverStickGeo = new THREE.BoxGeometry(0.08, 0.46, 0.08);
  private leverKnobGeo = new THREE.SphereGeometry(0.11, 8, 8);
  private pcbBaseGeo = new THREE.BoxGeometry(0.76, 0.1, 0.76);
  private pcbCoreGeo = new THREE.BoxGeometry(0.32, 0.14, 0.32);
  private arrowTipGeo = new THREE.ConeGeometry(0.14, 0.26, 4);
  private lampBaseGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.14, 8);
  private lampBulbGeo = new THREE.SphereGeometry(0.2, 10, 8);
  private doorFrameGeo = new THREE.BoxGeometry(0.12, 0.96, 0.26);
  private doorLeafGeo = new THREE.BoxGeometry(0.42, 0.88, 0.16);
  private doorStripGeo = new THREE.BoxGeometry(0.96, 0.08, 0.28);
  private conveyorBedGeo = new THREE.BoxGeometry(0.92, 0.08, 0.96);
  private conveyorRailGeo = new THREE.BoxGeometry(0.08, 0.14, 0.96);
  private conveyorCleatGeo = new THREE.BoxGeometry(0.56, 0.03, 0.11);
  private drillBodyGeo = new THREE.BoxGeometry(0.62, 0.48, 0.56);
  private drillIndicatorGeo = new THREE.BoxGeometry(0.24, 0.08, 0.24);
  private drillBitGeo = new THREE.ConeGeometry(0.22, 0.46, 8);
  private armBaseGeo = new THREE.CylinderGeometry(0.24, 0.32, 0.22, 8);
  private armPostGeo = new THREE.CylinderGeometry(0.1, 0.12, 0.4, 8);
  private armBarGeo = new THREE.BoxGeometry(0.14, 0.12, 0.68);
  private armGripGeo = new THREE.BoxGeometry(0.24, 0.16, 0.16);
  private trapCageGeo = new THREE.BoxGeometry(0.72, 0.32, 0.72);
  private trapBuoyGeo = new THREE.SphereGeometry(0.14, 8, 8);
  private boulderRockGeo = new THREE.DodecahedronGeometry(0.46, 0);
  private boulderCrystalGeo = new THREE.OctahedronGeometry(0.19, 0);

  // InstancedMesh pools for wires & conveyors (massively cuts draw calls in factories)
  private wireHubBasePool: DynamicInstancedPool;
  private wireHubCorePools: Record<PowerTier, DynamicInstancedPool>;
  private wireSleeveXPool: DynamicInstancedPool;
  private wireSleeveZPool: DynamicInstancedPool;
  private wireArmXPools: Record<PowerTier, DynamicInstancedPool>;
  private wireArmZPools: Record<PowerTier, DynamicInstancedPool>;
  private conveyorBedPool: DynamicInstancedPool;
  private conveyorRailPool: DynamicInstancedPool;
  private conveyorCleatPool: DynamicInstancedPool;
  private allPools: DynamicInstancedPool[] = [];
  private wirePools: DynamicInstancedPool[] = [];
  private conveyorStaticPools: DynamicInstancedPool[] = [];
  private conveyorCleatPools: DynamicInstancedPool[] = [];
  private lastWireFingerprint = '';
  private lastConveyorFingerprint = '';
  private lastSyncedVisualVersion = -1;
  private cachedConveyors: { wx: number; wz: number; sinY: number; cosY: number; yaw: number }[] = [];
  private hasActivePools = false;

  private activeDevKeys = new Set<string>();
  private activeBoulderKeys = new Set<string>();
  private seenBoulderOreIds = new Set<string>();

  constructor(scene: THREE.Scene) {
    scene.add(this.root);

    this.wireHubBasePool = this.createInstancedPool(this.wireNodeGeo, this.steelDarkMat, 64);
    this.wireHubCorePools = {
      off: this.createInstancedPool(this.wireHubCoreGeo, this.wireOffMat, 64),
      weak: this.createInstancedPool(this.wireHubCoreGeo, this.wireWeakMat, 32),
      on: this.createInstancedPool(this.wireHubCoreGeo, this.wireStrongMat, 64),
    };
    this.wireSleeveXPool = this.createInstancedPool(this.wireSleeveGeoX, this.steelDarkMat, 128);
    this.wireSleeveZPool = this.createInstancedPool(this.wireSleeveGeoZ, this.steelDarkMat, 128);
    this.wireArmXPools = {
      off: this.createInstancedPool(this.wireHalfGeoX, this.wireOffMat, 64),
      weak: this.createInstancedPool(this.wireHalfGeoX, this.wireWeakMat, 32),
      on: this.createInstancedPool(this.wireHalfGeoX, this.wireStrongMat, 64),
    };
    this.wireArmZPools = {
      off: this.createInstancedPool(this.wireHalfGeoZ, this.wireOffMat, 64),
      weak: this.createInstancedPool(this.wireHalfGeoZ, this.wireWeakMat, 32),
      on: this.createInstancedPool(this.wireHalfGeoZ, this.wireStrongMat, 64),
    };
    this.conveyorBedPool = this.createInstancedPool(this.conveyorBedGeo, this.beltMat, 64);
    this.conveyorRailPool = this.createInstancedPool(this.conveyorRailGeo, this.steelDarkMat, 128);
    this.conveyorCleatPool = this.createInstancedPool(this.conveyorCleatGeo, this.chevronMat, 192);
  }

  private createInstancedPool(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    initialCapacity: number,
  ): DynamicInstancedPool {
    const mesh = new THREE.InstancedMesh(geometry, material, initialCapacity);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.root.add(mesh);
    const pool: DynamicInstancedPool = {
      mesh,
      capacity: initialCapacity,
      count: 0,
      geometry,
      material,
    };
    this.allPools.push(pool);
    return pool;
  }

  private pushInstance(pool: DynamicInstancedPool, matrix: THREE.Matrix4): void {
    if (pool.count >= pool.capacity) {
      const nextCap = pool.capacity * 2;
      const nextMesh = new THREE.InstancedMesh(pool.geometry, pool.material, nextCap);
      nextMesh.frustumCulled = false;
      nextMesh.instanceMatrix.array.set(pool.mesh.instanceMatrix.array);
      this.root.remove(pool.mesh);
      pool.mesh.dispose();
      this.root.add(nextMesh);
      pool.mesh = nextMesh;
      pool.capacity = nextCap;
    }
    pool.mesh.setMatrixAt(pool.count, matrix);
    pool.count++;
  }

  private flushPoolList(pools: DynamicInstancedPool[]): void {
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i];
      p.mesh.count = p.count;
      p.mesh.visible = p.count > 0;
      if (p.count > 0) {
        p.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private computeDeviceFingerprints(devices: Map<string, AutomationDevice>): {
    wireFingerprint: string;
    conveyorFingerprint: string;
  } {
    let wh = 2166136261 | 0;
    let ch = 2166136261 | 0;
    let wireCount = 0;
    let convCount = 0;
    wh = Math.imul(wh ^ (devices.size | 0), 16777619);
    for (const dev of devices.values()) {
      wh = Math.imul(wh ^ (dev.tx | 0), 16777619);
      wh = Math.imul(wh ^ (dev.ty | 0), 16777619);
      if (dev.kind === 'wire') {
        wireCount++;
        const tierCode = dev.power <= 0 ? 0 : getLampLightFactor(dev.power) >= 0.65 ? 2 : 1;
        wh = Math.imul(wh ^ (tierCode + 11), 16777619);
      } else {
        wh = Math.imul(wh ^ 1, 16777619);
        if (dev.kind === 'conveyor') {
          convCount++;
          ch = Math.imul(ch ^ (dev.tx | 0), 16777619);
          ch = Math.imul(ch ^ (dev.ty | 0), 16777619);
          ch = Math.imul(ch ^ (dev.dir | 0), 16777619);
        }
      }
    }
    return {
      wireFingerprint: `${wireCount}:${devices.size}:${wh >>> 0}`,
      conveyorFingerprint: `${convCount}:${ch >>> 0}`,
    };
  }

  private getPooledDeviceMat(kind: AutomationDeviceKind, tier: PowerTier): THREE.MeshStandardMaterial {
    const key = `${kind}:${tier}`;
    let mat = this.deviceMatPool.get(key);
    if (mat) return mat;

    if (kind === 'generator') {
      mat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 1.2,
        roughness: 0.2,
        metalness: 0.4,
      });
    } else if (kind === 'lever') {
      mat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xf59e0b,
        emissiveIntensity: tier === 'on' ? 1.3 : 0,
        roughness: 0.35,
      });
    } else if (kind === 'pressure_plate') {
      mat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: 0xf59e0b,
        emissiveIntensity: tier === 'on' ? 1.2 : 0,
        roughness: 0.5,
      });
    } else if (kind === 'kinetic_dynamo') {
      mat = new THREE.MeshStandardMaterial({
        color: 0xeab308,
        emissive: 0xfacc15,
        emissiveIntensity: tier === 'on' ? 1.8 : 0.15,
        roughness: 0.25,
        metalness: 0.6,
      });
    } else if (kind === 'logic_circuit' || kind === 'cross_circuit' || kind === 'delay_circuit') {
      const hex =
        kind === 'logic_circuit' ? 0xa855f7 : kind === 'cross_circuit' ? 0x06b6d4 : 0xf97316;
      mat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: tier === 'off' ? 0.12 : tier === 'weak' ? 0.75 : 1.45,
        roughness: 0.3,
      });
    } else if (kind === 'electric_lamp') {
      mat = new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xfde047,
        emissiveIntensity: tier === 'off' ? 0 : tier === 'weak' ? 1.05 : 2.2,
        roughness: 0.2,
      });
    } else if (kind === 'electric_door') {
      mat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: tier === 'off' ? 0.12 : 1.4,
      });
    } else if (kind === 'drill') {
      mat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: tier === 'off' ? 0 : 1.4,
      });
    } else if (kind === 'robot_arm') {
      mat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x10b981,
        emissiveIntensity: tier === 'off' ? 0.08 : tier === 'weak' ? 0.7 : 1.5,
      });
    } else {
      // fish_trap or fallback
      mat = new THREE.MeshStandardMaterial({
        color: 0x0891b2,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.2,
        roughness: 0.5,
      });
    }

    this.deviceMatPool.set(key, mat);
    return mat;
  }

  private getPooledBoulderMat(oreItemId: string): THREE.MeshStandardMaterial {
    let mat = this.boulderOreMatPool.get(oreItemId);
    if (!mat) {
      const oreColor = oreHexForId(oreItemId);
      mat = new THREE.MeshStandardMaterial({
        color: oreColor,
        emissive: oreColor,
        emissiveIntensity: 0.42,
        roughness: 0.24,
        metalness: 0.65,
      });
      this.boulderOreMatPool.set(oreItemId, mat);
    }
    return mat;
  }

  private buildDeviceVisual(dev: AutomationDevice): DeviceVisual {
    const root = new THREE.Group();
    root.position.set(dev.tx + 0.5, 0, dev.ty + 0.5);
    const primaryMeshes: THREE.Mesh[] = [];
    const initialTier: PowerTier = 'off';
    const primaryMat = this.getPooledDeviceMat(dev.kind, initialTier);
    let accentMesh: THREE.Object3D | undefined;
    let doorLeft: THREE.Mesh | undefined;
    let doorRight: THREE.Mesh | undefined;
    let armBoom: THREE.Group | undefined;
    let leverHandle: THREE.Group | undefined;

    if (dev.kind === 'generator') {
      const base = new THREE.Mesh(this.genBaseGeo, this.steelDarkMat);
      base.position.y = 0.18;
      const rotor = new THREE.Mesh(this.genRotorGeo, primaryMat);
      rotor.position.y = 0.54;
      primaryMeshes.push(rotor);
      const cap = new THREE.Mesh(this.genCapGeo, this.brassMat);
      cap.rotation.x = Math.PI / 2;
      cap.position.y = 0.48;
      root.add(base, rotor, cap);
      accentMesh = rotor;
    } else if (dev.kind === 'lever') {
      const base = new THREE.Mesh(this.pcbBaseGeo, this.steelDarkMat);
      base.position.y = 0.06;
      leverHandle = new THREE.Group();
      leverHandle.position.set(0, 0.12, 0);
      const stick = new THREE.Mesh(this.leverStickGeo, this.woodMat);
      stick.position.y = 0.22;
      const knob = new THREE.Mesh(this.leverKnobGeo, primaryMat);
      knob.position.y = 0.46;
      primaryMeshes.push(knob);
      leverHandle.add(stick, knob);
      root.add(base, leverHandle);
    } else if (dev.kind === 'pressure_plate') {
      const plate = new THREE.Mesh(this.pcbBaseGeo, primaryMat);
      plate.position.y = 0.06;
      primaryMeshes.push(plate);
      root.add(plate);
      accentMesh = plate;
    } else if (dev.kind === 'kinetic_dynamo') {
      const base = new THREE.Mesh(this.genBaseGeo, this.steelDarkMat);
      base.position.y = 0.18;
      const wheel = new THREE.Mesh(this.genRotorGeo, primaryMat);
      wheel.position.y = 0.48;
      primaryMeshes.push(wheel);
      root.add(base, wheel);
      accentMesh = wheel;
    } else if (
      dev.kind === 'logic_circuit' ||
      dev.kind === 'cross_circuit' ||
      dev.kind === 'delay_circuit'
    ) {
      const base = new THREE.Mesh(this.pcbBaseGeo, this.steelDarkMat);
      base.position.y = 0.06;
      const core = new THREE.Mesh(this.pcbCoreGeo, primaryMat);
      core.position.y = 0.14;
      primaryMeshes.push(core);
      root.add(base, core);
      if (dev.kind !== 'cross_circuit') {
        const arrow = new THREE.Mesh(this.arrowTipGeo, primaryMat);
        arrow.rotation.x = Math.PI / 2;
        arrow.position.set(0, 0.14, 0.28);
        primaryMeshes.push(arrow);
        root.add(arrow);
      } else {
        const barX = new THREE.Mesh(this.wireCrossGeo, this.brassMat);
        barX.position.y = 0.13;
        const barZ = new THREE.Mesh(this.wireCrossGeoZ, primaryMat);
        barZ.position.y = 0.15;
        primaryMeshes.push(barZ);
        root.add(barX, barZ);
      }
      accentMesh = core;
    } else if (dev.kind === 'electric_lamp') {
      const base = new THREE.Mesh(this.lampBaseGeo, this.brassMat);
      base.position.y = 0.08;
      const bulb = new THREE.Mesh(this.lampBulbGeo, primaryMat);
      bulb.position.y = 0.34;
      primaryMeshes.push(bulb);
      root.add(base, bulb);
      accentMesh = bulb;
    } else if (dev.kind === 'electric_door') {
      const frameL = new THREE.Mesh(this.doorFrameGeo, this.steelDarkMat);
      frameL.position.set(-0.44, 0.48, 0);
      const frameR = new THREE.Mesh(this.doorFrameGeo, this.steelDarkMat);
      frameR.position.set(0.44, 0.48, 0);
      doorLeft = new THREE.Mesh(this.doorLeafGeo, this.steelLightMat);
      doorLeft.position.set(-0.21, 0.45, 0);
      doorRight = new THREE.Mesh(this.doorLeafGeo, this.steelLightMat);
      doorRight.position.set(0.21, 0.45, 0);
      const strip = new THREE.Mesh(this.doorStripGeo, primaryMat);
      strip.position.y = 0.96;
      primaryMeshes.push(strip);
      root.add(frameL, frameR, doorLeft, doorRight, strip);
    } else if (dev.kind === 'drill') {
      const body = new THREE.Mesh(this.drillBodyGeo, this.brassMat);
      body.position.set(0, 0.28, -0.1);
      const indicator = new THREE.Mesh(this.drillIndicatorGeo, primaryMat);
      indicator.position.set(0, 0.55, -0.1);
      primaryMeshes.push(indicator);
      const bit = new THREE.Mesh(this.drillBitGeo, this.steelLightMat);
      bit.rotation.x = Math.PI / 2;
      bit.position.set(0, 0.28, 0.38);
      root.add(body, indicator, bit);
      accentMesh = bit;
    } else if (dev.kind === 'robot_arm') {
      const base = new THREE.Mesh(this.armBaseGeo, this.steelDarkMat);
      base.position.y = 0.11;
      const post = new THREE.Mesh(this.armPostGeo, this.brassMat);
      post.position.y = 0.36;
      armBoom = new THREE.Group();
      armBoom.position.y = 0.56;
      const bar = new THREE.Mesh(this.armBarGeo, this.brassMat);
      bar.position.z = 0.26;
      const grip = new THREE.Mesh(this.armGripGeo, primaryMat);
      grip.position.z = 0.62;
      primaryMeshes.push(grip);
      armBoom.add(bar, grip);
      root.add(base, post, armBoom);
    } else if (dev.kind === 'fish_trap') {
      const cage = new THREE.Mesh(this.trapCageGeo, this.woodMat);
      cage.position.y = 0.18;
      const buoy = new THREE.Mesh(this.trapBuoyGeo, primaryMat);
      buoy.position.y = 0.42;
      primaryMeshes.push(buoy);
      root.add(cage, buoy);
      accentMesh = buoy;
    }

    const dynamicSet = new Set<THREE.Object3D>([root]);
    if (accentMesh) dynamicSet.add(accentMesh);
    if (doorLeft) dynamicSet.add(doorLeft);
    if (doorRight) dynamicSet.add(doorRight);
    if (armBoom) dynamicSet.add(armBoom);
    if (leverHandle) dynamicSet.add(leverHandle);
    freezeStaticHierarchy(root, dynamicSet);

    this.root.add(root);
    return {
      kind: dev.kind,
      root,
      primaryMeshes,
      powerTier: initialTier,
      accentMesh,
      doorLeft,
      doorRight,
      armBoom,
      leverHandle,
    };
  }

  private setVisualTier(vis: DeviceVisual, nextTier: PowerTier): void {
    if (vis.powerTier === nextTier) return;
    vis.powerTier = nextTier;
    const mat = this.getPooledDeviceMat(vis.kind, nextTier);
    for (let i = 0; i < vis.primaryMeshes.length; i++) {
      vis.primaryMeshes[i].material = mat;
    }
  }

  private buildBoulderVisual(boulder: OreBoulderEntity): BoulderVisual {
    const root = new THREE.Group();
    root.position.set(boulder.tx + 0.5, 0, boulder.ty + 0.5);

    const oreMat = this.getPooledBoulderMat(boulder.oreItemId);

    const mainRock = new THREE.Mesh(this.boulderRockGeo, this.rockMat);
    mainRock.position.set(0, 0.36, 0);
    mainRock.scale.set(1.05, 0.85, 1.05);
    root.add(mainRock);

    const subRock = new THREE.Mesh(this.boulderRockGeo, this.rockMat);
    subRock.position.set(0.22, 0.22, 0.18);
    subRock.scale.set(0.62, 0.55, 0.62);
    root.add(subRock);

    const crystalOffsets: [number, number, number, number][] = [
      [-0.22, 0.56, 0.14, 1.15],
      [0.24, 0.52, -0.18, 1.0],
      [0.04, 0.72, -0.02, 1.25],
      [-0.18, 0.34, -0.26, 0.85],
      [0.26, 0.32, 0.24, 0.9],
    ];
    for (const [cx, cy, cz, s] of crystalOffsets) {
      const crystal = new THREE.Mesh(this.boulderCrystalGeo, oreMat);
      crystal.position.set(cx, cy, cz);
      crystal.scale.setScalar(s);
      crystal.rotation.set(cx * 2, cy * 3, cz * 2);
      root.add(crystal);
    }

    freezeStaticHierarchy(root, new Set<THREE.Object3D>([root]));
    this.root.add(root);
    return { root, oreItemId: boulder.oreItemId };
  }

  public sync(
    devices: Map<string, AutomationDevice>,
    boulders: Map<string, OreBoulderEntity>,
    elapsedSec: number,
    dt: number,
    visualVersion?: number,
    focusX?: number,
    focusZ?: number,
  ): void {
    // Zero-cost fast path when no automation or ore boulders exist
    if (
      devices.size === 0 &&
      boulders.size === 0 &&
      this.deviceVisuals.size === 0 &&
      this.boulderVisuals.size === 0 &&
      !this.hasActivePools
    ) {
      this.lastSyncedVisualVersion = visualVersion ?? -1;
      return;
    }

    if (this.wirePools.length === 0) {
      this.wirePools = [
        this.wireHubBasePool,
        this.wireHubCorePools.off,
        this.wireHubCorePools.weak,
        this.wireHubCorePools.on,
        this.wireSleeveXPool,
        this.wireSleeveZPool,
        this.wireArmXPools.off,
        this.wireArmXPools.weak,
        this.wireArmXPools.on,
        this.wireArmZPools.off,
        this.wireArmZPools.weak,
        this.wireArmZPools.on,
      ];
      this.conveyorStaticPools = [this.conveyorBedPool, this.conveyorRailPool];
      this.conveyorCleatPools = [this.conveyorCleatPool];
    }

    const skipFingerprints =
      visualVersion !== undefined &&
      visualVersion === this.lastSyncedVisualVersion &&
      this.lastWireFingerprint !== '';
    let rebuildWires = false;
    let rebuildConveyors = false;
    if (!skipFingerprints) {
      const { wireFingerprint, conveyorFingerprint } = this.computeDeviceFingerprints(devices);
      rebuildWires = wireFingerprint !== this.lastWireFingerprint;
      if (rebuildWires) {
        this.lastWireFingerprint = wireFingerprint;
        for (let i = 0; i < this.wirePools.length; i++) {
          this.wirePools[i].count = 0;
        }
      }

      rebuildConveyors = conveyorFingerprint !== this.lastConveyorFingerprint;
      if (rebuildConveyors) {
        this.lastConveyorFingerprint = conveyorFingerprint;
        this.cachedConveyors.length = 0;
        for (let i = 0; i < this.conveyorStaticPools.length; i++) {
          this.conveyorStaticPools[i].count = 0;
        }
      }
      if (visualVersion !== undefined) {
        this.lastSyncedVisualVersion = visualVersion;
      }
    }
    this.conveyorCleatPool.count = 0;
    const useCull = focusX !== undefined && focusZ !== undefined;

    // Pulse shared generator material once per frame
    const genMat = this.deviceMatPool.get('generator:on') ?? this.deviceMatPool.get('generator:off');
    if (genMat) {
      genMat.emissiveIntensity = 1.1 + Math.sin(elapsedSec * 6) * 0.25;
    }

    const cleatOffset = (elapsedSec * 2.0) % 1;
    this.activeDevKeys.clear();
    const m = _mat4.elements;
    const writeIdentityAt = (x: number, y: number, z: number): void => {
      m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
      m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
      m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
      m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
    };
    const writeYawAt = (x: number, y: number, z: number, cosY: number, sinY: number): void => {
      m[0] = cosY; m[1] = 0; m[2] = -sinY; m[3] = 0;
      m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
      m[8] = sinY; m[9] = 0; m[10] = cosY; m[11] = 0;
      m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
    };

    // 1. Sync automation devices (wires cached by fingerprint; conveyors animated in InstancedMesh pools)
    for (const dev of devices.values()) {
      const wx = dev.tx + 0.5;
      const wz = dev.ty + 0.5;
      const powered = dev.power > 0;
      const powerFactor = getLampLightFactor(dev.power);

      if (dev.kind === 'wire') {
        if (!rebuildWires) continue;
        const tier: PowerTier = !powered ? 'off' : powerFactor >= 0.65 ? 'on' : 'weak';
        writeIdentityAt(wx, 0.035, wz);
        this.pushInstance(this.wireHubBasePool, _mat4);

        writeIdentityAt(wx, 0.048, wz);
        this.pushInstance(this.wireHubCorePools[tier], _mat4);

        // North (-Z)
        if (devices.has(`${dev.tx},${dev.ty - 1}`)) {
          writeIdentityAt(wx, 0.02, wz - 0.25);
          this.pushInstance(this.wireSleeveZPool, _mat4);
          writeIdentityAt(wx, 0.042, wz - 0.25);
          this.pushInstance(this.wireArmZPools[tier], _mat4);
        }
        // East (+X)
        if (devices.has(`${dev.tx + 1},${dev.ty}`)) {
          writeIdentityAt(wx + 0.25, 0.02, wz);
          this.pushInstance(this.wireSleeveXPool, _mat4);
          writeIdentityAt(wx + 0.25, 0.042, wz);
          this.pushInstance(this.wireArmXPools[tier], _mat4);
        }
        // South (+Z)
        if (devices.has(`${dev.tx},${dev.ty + 1}`)) {
          writeIdentityAt(wx, 0.02, wz + 0.25);
          this.pushInstance(this.wireSleeveZPool, _mat4);
          writeIdentityAt(wx, 0.042, wz + 0.25);
          this.pushInstance(this.wireArmZPools[tier], _mat4);
        }
        // West (-X)
        if (devices.has(`${dev.tx - 1},${dev.ty}`)) {
          writeIdentityAt(wx - 0.25, 0.02, wz);
          this.pushInstance(this.wireSleeveXPool, _mat4);
          writeIdentityAt(wx - 0.25, 0.042, wz);
          this.pushInstance(this.wireArmXPools[tier], _mat4);
        }
        continue;
      }

      if (dev.kind === 'conveyor') {
        if (!rebuildConveyors) continue;
        const yaw = dirToYaw(dev.dir);
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);

        // Bed
        writeYawAt(wx, 0.04, wz, cosY, sinY);
        this.pushInstance(this.conveyorBedPool, _mat4);

        // Left & right rails (local x = +-0.44)
        writeYawAt(wx - 0.44 * cosY, 0.07, wz + 0.44 * sinY, cosY, sinY);
        this.pushInstance(this.conveyorRailPool, _mat4);

        writeYawAt(wx + 0.44 * cosY, 0.07, wz - 0.44 * sinY, cosY, sinY);
        this.pushInstance(this.conveyorRailPool, _mat4);

        this.cachedConveyors.push({ wx, wz, sinY, cosY, yaw });
        continue;
      }

      // Non-instanced machinery with pooled materials & view-radius culling
      this.activeDevKeys.add(dev.key);
      let vis = this.deviceVisuals.get(dev.key);
      if (vis && vis.kind !== dev.kind) {
        this.root.remove(vis.root);
        this.deviceVisuals.delete(dev.key);
        vis = undefined;
      }
      if (useCull && !isWithinRenderRadiusSq(wx, wz, focusX, focusZ, AUTO_RENDER_RADIUS_SQ)) {
        if (vis) vis.root.visible = false;
        continue;
      }
      if (!vis) {
        vis = this.buildDeviceVisual(dev);
        this.deviceVisuals.set(dev.key, vis);
      }
      vis.root.visible = true;

      vis.root.position.set(wx, 0, wz);
      if (
        dev.kind === 'logic_circuit' ||
        dev.kind === 'delay_circuit' ||
        dev.kind === 'drill' ||
        dev.kind === 'robot_arm'
      ) {
        vis.root.rotation.y = dirToYaw(dev.dir);
      }

      if (dev.kind === 'generator' && vis.accentMesh) {
        vis.accentMesh.rotation.y = elapsedSec * 3.8;
        this.setVisualTier(vis, 'on');
      } else if (dev.kind === 'lever' && vis.leverHandle) {
        const targetRot = dev.leverOn ? 0.55 : -0.55;
        vis.leverHandle.rotation.z += (targetRot - vis.leverHandle.rotation.z) * Math.min(1, dt * 14);
        this.setVisualTier(vis, dev.leverOn ? 'on' : 'off');
      } else if (dev.kind === 'pressure_plate' && vis.accentMesh) {
        vis.accentMesh.position.y = dev.platePressed ? 0.025 : 0.06;
        this.setVisualTier(vis, dev.platePressed ? 'on' : 'off');
      } else if (dev.kind === 'kinetic_dynamo' && vis.accentMesh) {
        const active = (dev.pulseTimer ?? 0) > 0;
        vis.accentMesh.rotation.y += dt * (active ? 14 : 0.6);
        this.setVisualTier(vis, active ? 'on' : 'off');
      } else if (
        dev.kind === 'logic_circuit' ||
        dev.kind === 'cross_circuit' ||
        dev.kind === 'delay_circuit'
      ) {
        this.setVisualTier(vis, powered ? 'on' : 'off');
      } else if (dev.kind === 'electric_lamp') {
        const tier: PowerTier = !powered ? 'off' : powerFactor >= 0.6 ? 'on' : 'weak';
        this.setVisualTier(vis, tier);
      } else if (dev.kind === 'electric_door' && vis.doorLeft && vis.doorRight) {
        const targetX = powered ? 0.39 : 0.21;
        const targetScale = powered ? 0.14 : 1.0;
        const step = Math.min(1, dt * 12);
        vis.doorLeft.position.x += (-targetX - vis.doorLeft.position.x) * step;
        vis.doorRight.position.x += (targetX - vis.doorRight.position.x) * step;
        vis.doorLeft.scale.x += (targetScale - vis.doorLeft.scale.x) * step;
        vis.doorRight.scale.x += (targetScale - vis.doorRight.scale.x) * step;
        this.setVisualTier(vis, powered ? 'on' : 'off');
      } else if (dev.kind === 'drill' && vis.accentMesh) {
        if (powered) {
          vis.accentMesh.rotation.z = elapsedSec * 18;
        }
        this.setVisualTier(vis, powered ? 'on' : 'off');
      } else if (dev.kind === 'robot_arm' && vis.armBoom) {
        const swing = dev.swingAnim ?? 0;
        const t = 1 - Math.max(0, Math.min(1, swing));
        vis.armBoom.rotation.y =
          swing > 0 ? Math.PI * (0.5 + 0.5 * Math.cos(t * Math.PI * 2)) : Math.PI;
        this.setVisualTier(vis, !powered ? 'off' : swing > 0 ? 'on' : 'weak');
      } else if (dev.kind === 'fish_trap' && vis.accentMesh) {
        vis.accentMesh.position.y = 0.42 + Math.sin(elapsedSec * 3.2 + dev.tx) * 0.04;
      }
    }

    // Animate conveyor cleats from cached conveyor transforms only (culled to camera radius)
    for (let c = 0; c < this.cachedConveyors.length; c++) {
      const conv = this.cachedConveyors[c];
      if (useCull && !isWithinRenderRadiusSq(conv.wx, conv.wz, focusX, focusZ, AUTO_RENDER_RADIUS_SQ)) {
        continue;
      }
      for (let i = 0; i < 3; i++) {
        const lz = -0.45 + (((i / 3 + cleatOffset) % 1) * 0.9);
        writeYawAt(conv.wx + lz * conv.sinY, 0.095, conv.wz + lz * conv.cosY, conv.cosY, conv.sinY);
        this.pushInstance(this.conveyorCleatPool, _mat4);
      }
    }

    if (rebuildWires) {
      this.flushPoolList(this.wirePools);
    }
    if (rebuildConveyors) {
      this.flushPoolList(this.conveyorStaticPools);
    }
    if (this.cachedConveyors.length > 0 || rebuildConveyors) {
      this.flushPoolList(this.conveyorCleatPools);
    }
    this.hasActivePools = this.allPools.some((p) => p.count > 0);

    for (const [key, vis] of this.deviceVisuals.entries()) {
      if (!this.activeDevKeys.has(key)) {
        this.root.remove(vis.root);
        this.deviceVisuals.delete(key);
      }
    }

    // 2. Sync giant ore boulders (shared ore material pool per oreItemId)
    this.activeBoulderKeys.clear();
    this.seenBoulderOreIds.clear();
    for (const b of boulders.values()) {
      this.activeBoulderKeys.add(b.key);
      this.seenBoulderOreIds.add(b.oreItemId);
      let vis = this.boulderVisuals.get(b.key);
      if (vis && vis.oreItemId !== b.oreItemId) {
        this.root.remove(vis.root);
        this.boulderVisuals.delete(b.key);
        vis = undefined;
      }
      if (useCull && !isWithinRenderRadiusSq(b.tx + 0.5, b.ty + 0.5, focusX, focusZ, AUTO_RENDER_RADIUS_SQ)) {
        if (vis) vis.root.visible = false;
        continue;
      }
      if (!vis) {
        vis = this.buildBoulderVisual(b);
        this.boulderVisuals.set(b.key, vis);
      }
      vis.root.visible = true;
      const ratio = Math.max(0.45, 0.55 + 0.45 * (b.remaining / Math.max(1, b.maxReserve)));
      vis.root.scale.setScalar(ratio);
    }

    for (const oreId of this.seenBoulderOreIds) {
      const mat = this.boulderOreMatPool.get(oreId);
      if (mat) {
        mat.emissiveIntensity = 0.35 + Math.sin(elapsedSec * 3.1) * 0.14;
      }
    }

    for (const [key, vis] of this.boulderVisuals.entries()) {
      if (!this.activeBoulderKeys.has(key)) {
        this.root.remove(vis.root);
        this.boulderVisuals.delete(key);
      }
    }
  }

  public dispose(): void {
    this.root.parent?.remove(this.root);
    for (const vis of this.deviceVisuals.values()) {
      this.root.remove(vis.root);
    }
    this.deviceVisuals.clear();
    for (const vis of this.boulderVisuals.values()) {
      this.root.remove(vis.root);
    }
    this.boulderVisuals.clear();

    for (const pool of this.allPools) {
      this.root.remove(pool.mesh);
      pool.mesh.dispose();
    }
    this.allPools = [];
    this.wirePools = [];
    this.conveyorStaticPools = [];
    this.conveyorCleatPools = [];
    this.cachedConveyors = [];
    this.lastWireFingerprint = '';
    this.lastConveyorFingerprint = '';
    this.lastSyncedVisualVersion = -1;
    this.hasActivePools = false;

    for (const mat of this.deviceMatPool.values()) {
      mat.dispose();
    }
    this.deviceMatPool.clear();

    for (const mat of this.boulderOreMatPool.values()) {
      mat.dispose();
    }
    this.boulderOreMatPool.clear();

    this.steelDarkMat.dispose();
    this.steelLightMat.dispose();
    this.brassMat.dispose();
    this.beltMat.dispose();
    this.chevronMat.dispose();
    this.rockMat.dispose();
    this.woodMat.dispose();
    this.wireOffMat.dispose();
    this.wireWeakMat.dispose();
    this.wireStrongMat.dispose();

    this.wireCrossGeo.dispose();
    this.wireCrossGeoZ.dispose();
    this.wireHalfGeoX.dispose();
    this.wireHalfGeoZ.dispose();
    this.wireSleeveGeoX.dispose();
    this.wireSleeveGeoZ.dispose();
    this.wireNodeGeo.dispose();
    this.wireHubCoreGeo.dispose();
    this.genBaseGeo.dispose();
    this.genRotorGeo.dispose();
    this.genCapGeo.dispose();
    this.leverStickGeo.dispose();
    this.leverKnobGeo.dispose();
    this.pcbBaseGeo.dispose();
    this.pcbCoreGeo.dispose();
    this.arrowTipGeo.dispose();
    this.lampBaseGeo.dispose();
    this.lampBulbGeo.dispose();
    this.doorFrameGeo.dispose();
    this.doorLeafGeo.dispose();
    this.doorStripGeo.dispose();
    this.conveyorBedGeo.dispose();
    this.conveyorRailGeo.dispose();
    this.conveyorCleatGeo.dispose();
    this.drillBodyGeo.dispose();
    this.drillIndicatorGeo.dispose();
    this.drillBitGeo.dispose();
    this.armBaseGeo.dispose();
    this.armPostGeo.dispose();
    this.armBarGeo.dispose();
    this.armGripGeo.dispose();
    this.trapCageGeo.dispose();
    this.trapBuoyGeo.dispose();
    this.boulderRockGeo.dispose();
    this.boulderCrystalGeo.dispose();
  }
}
