// Current legacy index and sibling modules stay byte-identical.
import legacy from './index.js';
import queue from './agent-queue/src/worker.mjs';
import {withPrivateQueue} from './agent-queue/select-handler.mjs';
export * from './index.js';
export {EstateQueueState} from './agent-queue/src/worker.mjs';
export default withPrivateQueue(legacy,queue);
