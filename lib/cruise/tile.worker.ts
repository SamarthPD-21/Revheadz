/** Worker entry: builds tiles and far ground on request and moves the result buffers back instead of copying them. */

import { TileBuilder, type WorkerRequest, type WorkerResponse } from "./tileWorker";

interface Scope {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
const builder = new TileBuilder();

scope.onmessage = (e) => {
  const [out, transfer] = builder.handle(e.data);
  scope.postMessage(out, transfer);
};
