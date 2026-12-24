import { WorldConfig } from '../types/world';

export type WorkerRequest =
  | {
      type: 'INIT_WORLD';
      worldId: string;
      config: WorldConfig;
    }
  | {
      type: 'LOAD_OR_GENERATE_CHUNK';
      requestId: number;
      cx: number;
      cy: number;
      worldEpoch?: number;
    }
  | {
      type: 'SAVE_CHUNK';
      cx: number;
      cy: number;
      buffer: ArrayBuffer;
      saveSeq?: number;
      worldEpoch?: number;
    }
  | {
      type: 'EXPORT_ALL_CHUNKS';
      requestId: number;
    }
  | {
      type: 'IMPORT_CHUNKS';
      requestId: number;
      chunks: { cx: number; cy: number; buffer: ArrayBuffer }[];
    }
  | {
      type: 'CLEAR_WORLD';
      requestId: number;
    };

export type WorkerResponse =
  | {
      type: 'READY';
      opfsAvailable: boolean;
    }
  | {
      type: 'CHUNK_DATA';
      requestId: number;
      cx: number;
      cy: number;
      buffer: ArrayBuffer;
      fromStorage: boolean;
      elapsedMs: number;
      worldEpoch?: number;
    }
  | {
      type: 'CHUNK_SAVED';
      cx: number;
      cy: number;
      persistedToOpfs: boolean;
      saveSeq?: number;
      worldEpoch?: number;
    }
  | {
      type: 'ALL_CHUNKS_EXPORTED';
      requestId: number;
      chunks: { cx: number; cy: number; buffer: ArrayBuffer }[];
    }
  | {
      type: 'IMPORT_DONE';
      requestId: number;
    }
  | {
      type: 'CLEARED';
      requestId: number;
    }
  | {
      type: 'ERROR';
      requestId?: number;
      message: string;
    };
