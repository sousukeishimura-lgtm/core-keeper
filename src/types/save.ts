import {
  ActiveFoodBuff,
  CookingCodexEntry,
  CookingPotState,
  SavedAutomationData,
  SavedCattleData,
  SkillsState,
  WorldMapMarker,
} from './entity';
import { ChestEntity, EquipmentLoadout, InventorySlot, PlayerPouchesState } from './item';
import { WorldConfig } from './world';

export interface SavedExploredMapChunk {
  cx: number;
  cy: number;
  base64: string;
}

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
  pouches?: PlayerPouchesState;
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
  unlockedSoulIds?: string[];
  activeSoulIds?: string[];
  greatBarrierUnlocked?: boolean;
  cookingPot?: CookingPotState;
  automation?: SavedAutomationData;
  cattle?: SavedCattleData;
  exploredMapChunks?: SavedExploredMapChunk[];
  mapMarkers?: WorldMapMarker[];
  depletedBoulderTiles?: string[];
  cattleSpawnedChunks?: string[];
  ruinSpawnedChunks?: string[];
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
