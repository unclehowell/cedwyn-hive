import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "worker");
const outDir = path.join(root, ".worker-build", "ghf-watch");

function normalizeFinalLineEnding(text) {
  if (!text.endsWith("\n")) throw new Error("Text module must end with LF before packaging");
  return text.slice(0, -1) + "\r\n";
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const index = await readFile(path.join(sourceDir, "index.js"), "utf8");
const seed = await readFile(path.join(sourceDir, "seed.txt"), "utf8");
const pipeline = await readFile(path.join(sourceDir, "pipeline.js"), "utf8");
const hiveQueue = await readFile(path.join(sourceDir, "hive-public-queue.js"), "utf8");
const swarm = await readFile(path.join(sourceDir, "swarm.js"), "utf8");
const swarmEntry = await readFile(path.join(sourceDir, "swarm-entry.js"), "utf8");
const extraModules = [
  "agents-md.js",
  "watch-cors.js",
  "watch-json.js",
  "watch-auth.js",
  "watch-capacity.js",
  "watch-cas.js",
  "baton-core.js",
  "watch-baton-store.js",
  "watch-state.js",
  "candle-auction.js"
];
const extraSources = {};
for (const name of extraModules) extraSources[name] = await readFile(path.join(sourceDir, name), "utf8");

if (!index.includes('import SEEDTXT from "./seed.txt";') ||
    !index.includes('import PIPELINE_JS from "./pipeline.txt";') ||
    !index.includes('from "./hive-public-queue.js"') ||
    !index.includes('from "./watch-state.js"') ||
    !index.includes('from "./agents-md.js"')) {
  throw new Error("Worker module imports and packaging inputs do not agree");
}
if (!swarmEntry.includes('import base from "./index.js";') ||
    !swarmEntry.includes('from "./swarm.js"')) {
  throw new Error("Swarm entry imports and packaging inputs do not agree");
}

await writeFile(path.join(outDir, "index.js"), index);
await writeFile(path.join(outDir, "seed.txt"), normalizeFinalLineEnding(seed));
await writeFile(path.join(outDir, "pipeline.txt"), normalizeFinalLineEnding(pipeline));
await writeFile(path.join(outDir, "hive-public-queue.js"), hiveQueue);
await writeFile(path.join(outDir, "swarm.js"), swarm);
await writeFile(path.join(outDir, "swarm-entry.js"), swarmEntry);
for (const name of extraModules) await writeFile(path.join(outDir, name), extraSources[name]);

process.stdout.write("Packaged ghf-watch Worker modules to .worker-build/ghf-watch (monitor entry: index.js; swarm entry: swarm-entry.js)\n");
