import { ActiveFoodBuff, CookingCodexEntry, SavedAutomationData, SkillsState } from './entity';
import { ChestEntity, EquipmentLoadout, InventorySlot } from './item';
import { WorldConfig } from './world';

export interface SavedPlayerData {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  hunger: number;
  maxHunger: number;
  miningLevel: number;
  miningXp: number;
  miningXpNext: number;
  meleeLevel?: number;
  meleeXp?: number;
  skills?: SkillsState;
  permanentMaxHpBonus?: number;
  consumedPermanentHpIds?: string[];
  activeFoodBuff?: ActiveFoodBuff | null;
  cookingCodex?: CookingCodexEntry[];
  selectedHotbarIndex: number;
  activeLoadoutIndex?: number;
  loadouts?: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout];
  hotbar: (InventorySlot | null)[];
  inventory: (InventorySlot | null)[];
  tilesMined: number;
  blocksPlaced: number;
  enemiesDefeated?: number;
}

export interface SavedWorldMeta {
  version: number;
  worldId: string;
  config: WorldConfig;
  savedAt: number;
  playTimeSec: number;
  player: SavedPlayerData;
  chests?: ChestEntity[];
  defeatedBossIds?: string[];
  socketedCoreIds?: string[];
  greatBarrierUnlocked?: boolean;
  automation?: SavedAutomationData;
}

export interface ExportedChunkEntry {
  cx: number;
  cy: number;
  base64: string;
}

export interface ExportedSaveBundle {
  format: 'abyssal-core-save-v1';
  meta: SavedWorldMeta;
  chunks: ExportedChunkEntry[];
}
