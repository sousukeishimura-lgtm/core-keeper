import { WorkerRequest, WorkerResponse } from './workerProtocol';
import { OpfsDirectoryHandleLike, WorldWorkerRuntime } from './worldWorkerCore';

function postWorkerResponse(res: WorkerResponse, transfer?: Transferable[]): void {
  const scope = self as unknown as {
    postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) {
    scope.postMessage(res, transfer);
  } else {
    scope.postMessage(res);
  }
}

const runtime = new WorldWorkerRuntime({
  getRootDirectory: async () => {
    if (!self.navigator?.storage?.getDirectory) return null;
    const root = await self.navigator.storage.getDirectory();
    return root as unknown as OpfsDirectoryHandleLike;
  },
  postResponse: postWorkerResponse,
});

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void runtime.enqueue(event.data);
};
