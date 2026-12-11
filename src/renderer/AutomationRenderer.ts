import * as THREE from 'three';
import { getLampLightFactor } from '../simulation/AutomationSystem';
import { AutomationDevice, AutomationDeviceKind, OreBoulderEntity } from '../types/entity';
import { Direction } from '../types/world';

interface DeviceVisual {
  kind: AutomationDeviceKind;
  root: THREE.Group;
  primaryMat?: THREE.MeshStandardMaterial;
  accentMesh?: THREE.Object3D;
  doorLeft?: THREE.Mesh;
  doorRight?: THREE.Mesh;
  chevrons?: THREE.Mesh[];
  armBoom?: THREE.Group;
  leverHandle?: THREE.Group;
  wireArms?: [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D];
}

interface BoulderVisual {
  root: THREE.Group;
  oreItemId: string;
  oreMat: THREE.MeshStandardMaterial;
}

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
 */
export class AutomationRenderer {
  public readonly root = new THREE.Group();

  private deviceVisuals = new Map<string, DeviceVisual>();
  private boulderVisuals = new Map<string, BoulderVisual>();

  // Shared geometries & static materials (disposed cleanly on teardown)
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

  constructor(scene: THREE.Scene) {
    scene.add(this.root);
  }

  private buildDeviceVisual(dev: AutomationDevice): DeviceVisual {
    const root = new THREE.Group();
    root.position.set(dev.tx + 0.5, 0, dev.ty + 0.5);
    let primaryMat: THREE.MeshStandardMaterial | undefined;
    let accentMesh: THREE.Object3D | undefined;
    let doorLeft: THREE.Mesh | undefined;
    let doorRight: THREE.Mesh | undefined;
    let chevrons: THREE.Mesh[] | undefined;
    let armBoom: THREE.Group | undefined;
    let leverHandle: THREE.Group | undefined;
    let wireArms: [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D] | undefined;

    if (dev.kind === 'wire') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0xb45309,
        emissive: 0x06b6d4,
        emissiveIntensity: 0,
        roughness: 0.35,
        metalness: 0.55,
      });
      const makeArm = (geoCore: THREE.BoxGeometry, geoSleeve: THREE.BoxGeometry, ox: number, oz: number) => {
        const g = new THREE.Group();
        const sleeve = new THREE.Mesh(geoSleeve, this.steelDarkMat);
        sleeve.position.set(ox, 0.02, oz);
        const core = new THREE.Mesh(geoCore, primaryMat!);
        core.position.set(ox, 0.042, oz);
        g.add(sleeve, core);
        root.add(g);
        return g;
      };
      // 0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X)
      const armN = makeArm(this.wireHalfGeoZ, this.wireSleeveGeoZ, 0, -0.25);
      const armE = makeArm(this.wireHalfGeoX, this.wireSleeveGeoX, 0.25, 0);
      const armS = makeArm(this.wireHalfGeoZ, this.wireSleeveGeoZ, 0, 0.25);
      const armW = makeArm(this.wireHalfGeoX, this.wireSleeveGeoX, -0.25, 0);
      wireArms = [armN, armE, armS, armW];
      const hubBase = new THREE.Mesh(this.wireNodeGeo, this.steelDarkMat);
      hubBase.position.y = 0.035;
      const hubCore = new THREE.Mesh(this.wireHubCoreGeo, primaryMat);
      hubCore.position.y = 0.048;
      root.add(hubBase, hubCore);
    } else if (dev.kind === 'generator') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 1.2,
        roughness: 0.2,
        metalness: 0.4,
      });
      const base = new THREE.Mesh(this.genBaseGeo, this.steelDarkMat);
      base.position.y = 0.18;
      const rotor = new THREE.Mesh(this.genRotorGeo, primaryMat);
      rotor.position.y = 0.54;
      const cap = new THREE.Mesh(this.genCapGeo, this.brassMat);
      cap.rotation.x = Math.PI / 2;
      cap.position.y = 0.48;
      root.add(base, rotor, cap);
      accentMesh = rotor;
    } else if (dev.kind === 'lever') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xf59e0b,
        emissiveIntensity: 0,
        roughness: 0.35,
      });
      const base = new THREE.Mesh(this.pcbBaseGeo, this.steelDarkMat);
      base.position.y = 0.06;
      leverHandle = new THREE.Group();
      leverHandle.position.set(0, 0.12, 0);
      const stick = new THREE.Mesh(this.leverStickGeo, this.woodMat);
      stick.position.y = 0.22;
      const knob = new THREE.Mesh(this.leverKnobGeo, primaryMat);
      knob.position.y = 0.46;
      leverHandle.add(stick, knob);
      root.add(base, leverHandle);
    } else if (dev.kind === 'pressure_plate') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: 0xf59e0b,
        emissiveIntensity: 0,
        roughness: 0.5,
      });
      const plate = new THREE.Mesh(this.pcbBaseGeo, primaryMat);
      plate.position.y = 0.06;
      root.add(plate);
      accentMesh = plate;
    } else if (dev.kind === 'kinetic_dynamo') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0xeab308,
        emissive: 0xfacc15,
        emissiveIntensity: 0.15,
        roughness: 0.25,
        metalness: 0.6,
      });
      const base = new THREE.Mesh(this.genBaseGeo, this.steelDarkMat);
      base.position.y = 0.18;
      const wheel = new THREE.Mesh(this.genRotorGeo, primaryMat);
      wheel.position.y = 0.48;
      root.add(base, wheel);
      accentMesh = wheel;
    } else if (
      dev.kind === 'logic_circuit' ||
      dev.kind === 'cross_circuit' ||
      dev.kind === 'delay_circuit'
    ) {
      const hex =
        dev.kind === 'logic_circuit'
          ? 0xa855f7
          : dev.kind === 'cross_circuit'
            ? 0x06b6d4
            : 0xf97316;
      primaryMat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: 0.15,
        roughness: 0.3,
      });
      const base = new THREE.Mesh(this.pcbBaseGeo, this.steelDarkMat);
      base.position.y = 0.06;
      const core = new THREE.Mesh(this.pcbCoreGeo, primaryMat);
      core.position.y = 0.14;
      root.add(base, core);
      if (dev.kind !== 'cross_circuit') {
        const arrow = new THREE.Mesh(this.arrowTipGeo, primaryMat);
        arrow.rotation.x = Math.PI / 2;
        arrow.position.set(0, 0.14, 0.28);
        root.add(arrow);
      } else {
        const barX = new THREE.Mesh(this.wireCrossGeo, this.brassMat);
        barX.position.y = 0.13;
        const barZ = new THREE.Mesh(this.wireCrossGeoZ, primaryMat);
        barZ.position.y = 0.15;
        root.add(barX, barZ);
      }
      accentMesh = core;
    } else if (dev.kind === 'electric_lamp') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xfde047,
        emissiveIntensity: 0,
        roughness: 0.2,
      });
      const base = new THREE.Mesh(this.lampBaseGeo, this.brassMat);
      base.position.y = 0.08;
      const bulb = new THREE.Mesh(this.lampBulbGeo, primaryMat);
      bulb.position.y = 0.34;
      root.add(base, bulb);
      accentMesh = bulb;
    } else if (dev.kind === 'electric_door') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.1,
      });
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
      root.add(frameL, frameR, doorLeft, doorRight, strip);
    } else if (dev.kind === 'conveyor') {
      const bed = new THREE.Mesh(this.conveyorBedGeo, this.beltMat);
      bed.position.y = 0.04;
      const railL = new THREE.Mesh(this.conveyorRailGeo, this.steelDarkMat);
      railL.position.set(-0.44, 0.07, 0);
      const railR = new THREE.Mesh(this.conveyorRailGeo, this.steelDarkMat);
      railR.position.set(0.44, 0.07, 0);
      root.add(bed, railL, railR);
      chevrons = [];
      for (let i = 0; i < 3; i++) {
        const c = new THREE.Mesh(this.conveyorCleatGeo, this.chevronMat);
        c.position.set(0, 0.095, -0.32 + i * 0.32);
        root.add(c);
        chevrons.push(c);
      }
    } else if (dev.kind === 'drill') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0,
      });
      const body = new THREE.Mesh(this.drillBodyGeo, this.brassMat);
      body.position.set(0, 0.28, -0.1);
      const indicator = new THREE.Mesh(this.drillIndicatorGeo, primaryMat);
      indicator.position.set(0, 0.55, -0.1);
      const bit = new THREE.Mesh(this.drillBitGeo, this.steelLightMat);
      bit.rotation.x = Math.PI / 2;
      bit.position.set(0, 0.28, 0.38);
      root.add(body, indicator, bit);
      accentMesh = bit;
    } else if (dev.kind === 'robot_arm') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x10b981,
        emissiveIntensity: 0.1,
      });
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
      armBoom.add(bar, grip);
      root.add(base, post, armBoom);
    } else if (dev.kind === 'fish_trap') {
      primaryMat = new THREE.MeshStandardMaterial({
        color: 0x0891b2,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.2,
        roughness: 0.5,
      });
      const cage = new THREE.Mesh(this.trapCageGeo, this.woodMat);
      cage.position.y = 0.18;
      const buoy = new THREE.Mesh(this.trapBuoyGeo, primaryMat);
      buoy.position.y = 0.42;
      root.add(cage, buoy);
      accentMesh = buoy;
    }

    this.root.add(root);
    return {
      kind: dev.kind,
      root,
      primaryMat,
      accentMesh,
      doorLeft,
      doorRight,
      chevrons,
      armBoom,
      leverHandle,
      wireArms,
    };
  }

  private buildBoulderVisual(boulder: OreBoulderEntity): BoulderVisual {
    const root = new THREE.Group();
    root.position.set(boulder.tx + 0.5, 0, boulder.ty + 0.5);

    const oreColor = oreHexForId(boulder.oreItemId);
    const oreMat = new THREE.MeshStandardMaterial({
      color: oreColor,
      emissive: oreColor,
      emissiveIntensity: 0.42,
      roughness: 0.24,
      metalness: 0.65,
    });

    // Multi-rock cluster + glowing ore crystal spires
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

    this.root.add(root);
    return { root, oreItemId: boulder.oreItemId, oreMat };
  }

  public sync(
    devices: Map<string, AutomationDevice>,
    boulders: Map<string, OreBoulderEntity>,
    elapsedSec: number,
    dt: number,
  ): void {
    // 1. Sync automation devices
    const activeDevKeys = new Set<string>();
    for (const dev of devices.values()) {
      activeDevKeys.add(dev.key);
      let vis = this.deviceVisuals.get(dev.key);
      if (vis && vis.kind !== dev.kind) {
        this.disposeDeviceVisual(vis);
        vis = undefined;
      }
      if (!vis) {
        vis = this.buildDeviceVisual(dev);
        this.deviceVisuals.set(dev.key, vis);
      }

      vis.root.position.set(dev.tx + 0.5, 0, dev.ty + 0.5);
      if (
        dev.kind === 'logic_circuit' ||
        dev.kind === 'delay_circuit' ||
        dev.kind === 'conveyor' ||
        dev.kind === 'drill' ||
        dev.kind === 'robot_arm'
      ) {
        vis.root.rotation.y = dirToYaw(dev.dir);
      }

      // Dynamic state & animation per machine
      const powered = dev.power > 0;
      const powerFactor = getLampLightFactor(dev.power);

      if (dev.kind === 'wire' && vis.primaryMat) {
        vis.primaryMat.emissiveIntensity = powered ? 0.25 + powerFactor * 0.85 : 0;
        vis.primaryMat.color.setHex(powered ? 0x0ea5e9 : 0x92400e);
        if (vis.wireArms) {
          vis.wireArms[0].visible = devices.has(`${dev.tx},${dev.ty - 1}`);
          vis.wireArms[1].visible = devices.has(`${dev.tx + 1},${dev.ty}`);
          vis.wireArms[2].visible = devices.has(`${dev.tx},${dev.ty + 1}`);
          vis.wireArms[3].visible = devices.has(`${dev.tx - 1},${dev.ty}`);
        }
      } else if (dev.kind === 'generator' && vis.accentMesh && vis.primaryMat) {
        vis.accentMesh.rotation.y = elapsedSec * 3.8;
        vis.primaryMat.emissiveIntensity = 1.1 + Math.sin(elapsedSec * 6) * 0.25;
      } else if (dev.kind === 'lever' && vis.leverHandle && vis.primaryMat) {
        const targetRot = dev.leverOn ? 0.55 : -0.55;
        vis.leverHandle.rotation.z += (targetRot - vis.leverHandle.rotation.z) * Math.min(1, dt * 14);
        vis.primaryMat.emissiveIntensity = dev.leverOn ? 1.3 : 0;
      } else if (dev.kind === 'pressure_plate' && vis.accentMesh && vis.primaryMat) {
        vis.accentMesh.position.y = dev.platePressed ? 0.025 : 0.06;
        vis.primaryMat.emissiveIntensity = dev.platePressed ? 1.2 : 0;
      } else if (dev.kind === 'kinetic_dynamo' && vis.accentMesh && vis.primaryMat) {
        const active = (dev.pulseTimer ?? 0) > 0;
        vis.accentMesh.rotation.y += dt * (active ? 14 : 0.6);
        vis.primaryMat.emissiveIntensity = active ? 1.8 : 0.15;
      } else if (
        (dev.kind === 'logic_circuit' || dev.kind === 'cross_circuit' || dev.kind === 'delay_circuit') &&
        vis.primaryMat
      ) {
        vis.primaryMat.emissiveIntensity = powered ? 1.45 : 0.12;
      } else if (dev.kind === 'electric_lamp' && vis.primaryMat) {
        vis.primaryMat.emissiveIntensity = powerFactor * 2.2;
      } else if (dev.kind === 'electric_door' && vis.doorLeft && vis.doorRight && vis.primaryMat) {
        const targetX = powered ? 0.39 : 0.21;
        const targetScale = powered ? 0.14 : 1.0;
        vis.doorLeft.position.x += (-targetX - vis.doorLeft.position.x) * Math.min(1, dt * 12);
        vis.doorRight.position.x += (targetX - vis.doorRight.position.x) * Math.min(1, dt * 12);
        vis.doorLeft.scale.x += (targetScale - vis.doorLeft.scale.x) * Math.min(1, dt * 12);
        vis.doorRight.scale.x += (targetScale - vis.doorRight.scale.x) * Math.min(1, dt * 12);
        vis.primaryMat.emissiveIntensity = powered ? 1.4 : 0.12;
      } else if (dev.kind === 'conveyor' && vis.chevrons) {
        const offset = (elapsedSec * 2.0) % 1;
        for (let i = 0; i < vis.chevrons.length; i++) {
          const z = -0.45 + (((i / vis.chevrons.length + offset) % 1) * 0.9);
          vis.chevrons[i].position.z = z;
        }
      } else if (dev.kind === 'drill' && vis.accentMesh && vis.primaryMat) {
        if (powered) {
          vis.accentMesh.rotation.z = elapsedSec * 18;
        }
        vis.primaryMat.emissiveIntensity = powered ? 1.4 : 0;
      } else if (dev.kind === 'robot_arm' && vis.armBoom && vis.primaryMat) {
        const swing = dev.swingAnim ?? 0;
        // Rest facing rear pickup (-Z = PI), sweep smoothly to front drop-off (+Z = 0) and back
        const t = 1 - Math.max(0, Math.min(1, swing));
        vis.armBoom.rotation.y =
          swing > 0 ? Math.PI * (0.5 + 0.5 * Math.cos(t * Math.PI * 2)) : Math.PI;
        vis.primaryMat.emissiveIntensity = powered ? (swing > 0 ? 1.5 : 0.7) : 0.08;
      } else if (dev.kind === 'fish_trap' && vis.accentMesh) {
        vis.accentMesh.position.y = 0.42 + Math.sin(elapsedSec * 3.2 + dev.tx) * 0.04;
      }
    }

    for (const [key, vis] of this.deviceVisuals.entries()) {
      if (!activeDevKeys.has(key)) {
        this.disposeDeviceVisual(vis);
        this.deviceVisuals.delete(key);
      }
    }

    // 2. Sync giant ore boulders
    const activeBoulderKeys = new Set<string>();
    for (const b of boulders.values()) {
      activeBoulderKeys.add(b.key);
      let vis = this.boulderVisuals.get(b.key);
      if (vis && vis.oreItemId !== b.oreItemId) {
        this.root.remove(vis.root);
        vis.oreMat.dispose();
        this.boulderVisuals.delete(b.key);
        vis = undefined;
      }
      if (!vis) {
        vis = this.buildBoulderVisual(b);
        this.boulderVisuals.set(b.key, vis);
      }
      const ratio = Math.max(0.45, 0.55 + 0.45 * (b.remaining / Math.max(1, b.maxReserve)));
      vis.root.scale.setScalar(ratio);
      vis.oreMat.emissiveIntensity = 0.35 + Math.sin(elapsedSec * 3.1 + b.tx) * 0.14;
    }

    for (const [key, vis] of this.boulderVisuals.entries()) {
      if (!activeBoulderKeys.has(key)) {
        this.root.remove(vis.root);
        vis.oreMat.dispose();
        this.boulderVisuals.delete(key);
      }
    }
  }

  private disposeDeviceVisual(vis: DeviceVisual): void {
    this.root.remove(vis.root);
    vis.primaryMat?.dispose();
  }

  public dispose(): void {
    for (const vis of this.deviceVisuals.values()) {
      this.disposeDeviceVisual(vis);
    }
    this.deviceVisuals.clear();
    for (const vis of this.boulderVisuals.values()) {
      this.root.remove(vis.root);
      vis.oreMat.dispose();
    }
    this.boulderVisuals.clear();

    this.steelDarkMat.dispose();
    this.steelLightMat.dispose();
    this.brassMat.dispose();
    this.beltMat.dispose();
    this.chevronMat.dispose();
    this.rockMat.dispose();
    this.woodMat.dispose();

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
