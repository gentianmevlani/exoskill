import { parentPort, workerData } from 'node:worker_threads';
import { run } from './kernel.js';

try {
  const { query, text, maxOutput } = workerData;
  const result = run(query, text);
  if (Buffer.byteLength(JSON.stringify(result)) > maxOutput) throw new Error('result exceeds output limit');
  parentPort.postMessage(result);
} catch (error) {
  parentPort.postMessage({ error: error.message.slice(0, 200) });
}
