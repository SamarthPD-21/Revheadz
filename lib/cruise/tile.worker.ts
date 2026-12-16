/** Worker entry: builds tiles on request and moves the result buffers back instead of copying them. */

import { TileBuilder, tileResponseTransferables, type TileRequest, type TileResponse } from "./tileWorker";

interface Scope {
  onmessage: ((e: MessageEvent<TileRequest>) => void) | null;
  postMessage(message: TileResponse | { id: number; stale: true }, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
const builder = new TileBuilder();

scope.onmessage = (e) => {
  const out = builder.build(e.data);
  if (out) scope.postMessage(out, tileResponseTransferables(out));
  else scope.postMessage({ id: e.data.id, stale: true }, []);
};
