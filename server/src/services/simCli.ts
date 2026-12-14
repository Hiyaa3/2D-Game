/**
 * The shared C# raid simulation, reached through the `sim-cli` helper
 * (shared/README.md is the contract), plus the shared room and NPC layout
 * files that dungeon snapshots are built from.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RAIDS, type Tier } from "../config/raids.js";
import { TRAPS, isTrapKey, trapDamage } from "../config/traps.js";
import { createLimiter } from "../lib/limiter.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const SHARED_DIR = path.resolve(process.env.SHARED_DIR ?? path.join(serverDir, "../shared"));
export const SIM_CLI_DLL = path.resolve(
  process.env.SIM_CLI_DLL ?? path.join(SHARED_DIR, "dotnet/SimCli/bin/Release/net10.0/SimCli.dll"),
);
const REPLAY_TIMEOUT_MS = 10_000;
/** More output than this from sim-cli is treated as a failure. */
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** sim-cli processes running at once, and replays allowed to wait for one. */
const replayLimiter = createLimiter(Math.max(2, availableParallelism()), 32);

export const simCliBuilt = () => existsSync(SIM_CLI_DLL);

export interface RoomData {
  key: string;
  rows: string[];
}
export interface StartData {
  room: number;
  x: number;
  y: number;
  facing: number;
}
export interface ExitData {
  room: number;
  x: number;
  y: number;
}
export interface TrapData {
  type: string;
  room: number;
  x: number;
  y: number;
  facing: number;
  offset: number;
  damage: number;
}
export interface RaidSnapshot {
  simVersion: number;
  rooms: RoomData[];
  start: StartData;
  exit: ExitData;
  traps: TrapData[];
}

export interface InputEvent {
  tick: number;
  action: number;
}

export interface ReplayRequest {
  snapshot: RaidSnapshot;
  seed: number;
  maxHealth: number;
  inputs: InputEvent[];
}

export interface ReplayResult {
  outcome: "cleared" | "failed";
  reason: "exit" | "health" | "time";
  remainingHealth: number;
  maxHealth: number;
  pct: number;
  tier: Tier;
  endTick: number;
  checksums: number[];
}

export type Replayer = (request: ReplayRequest) => Promise<ReplayResult>;

function isReplayResult(v: unknown): v is ReplayResult {
  const r = v as ReplayResult;
  return (
    typeof r === "object" &&
    r !== null &&
    (r.outcome === "cleared" || r.outcome === "failed") &&
    typeof r.reason === "string" &&
    Number.isInteger(r.remainingHealth) &&
    Number.isInteger(r.maxHealth) &&
    Number.isInteger(r.pct) &&
    Object.hasOwn(RAIDS.tierPercent, r.tier) &&
    Number.isInteger(r.endTick) &&
    Array.isArray(r.checksums) &&
    r.checksums.every((c) => Number.isInteger(c))
  );
}

/**
 * Runs `sim-cli replay` on one request, at most a few processes at once (503 BUSY
 * when too many are waiting). Throws on a timeout, a non-zero exit or bad output.
 */
export const runReplay: Replayer = (request) => replayLimiter.run(() => spawnReplay(request));

const spawnReplay: Replayer = (request) =>
  new Promise((resolve, reject) => {
    const child = spawn("dotnet", [SIM_CLI_DLL, "replay"], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (err: Error | null, result?: ReplayResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result!);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`sim-cli replay timed out after ${REPLAY_TIMEOUT_MS} ms`));
    }, REPLAY_TIMEOUT_MS);

    const collect = (d: string, into: "stdout" | "stderr") => {
      if (into === "stdout") stdout += d;
      else stderr += d;
      if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(new Error(`sim-cli replay printed more than ${MAX_OUTPUT_BYTES} bytes`));
      }
    };
    child.stdout.setEncoding("utf8").on("data", (d: string) => collect(d, "stdout"));
    child.stderr.setEncoding("utf8").on("data", (d: string) => collect(d, "stderr"));
    child.on("error", (err) => finish(new Error(`sim-cli could not start: ${err.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        return finish(new Error(`sim-cli replay exited with ${code}: ${stderr.trim()}`));
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        return finish(new Error(`sim-cli replay printed invalid JSON: ${stdout.slice(0, 200)}`));
      }
      if (!isReplayResult(parsed)) {
        return finish(
          new Error(`sim-cli replay printed an unexpected result: ${stdout.slice(0, 200)}`),
        );
      }
      finish(null, parsed);
    });
    child.stdin.on("error", () => {}); // reported through "close" instead
    child.stdin.end(JSON.stringify(request));
  });

// --- Shared rooms and NPC layouts -------------------------------------------------------------

interface NpcLayout {
  rooms: string[];
  start: StartData;
  exit: ExitData;
  traps: Omit<TrapData, "damage">[];
}

function readJsonDir<T>(dir: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    out.set(path.basename(file, ".json"), JSON.parse(readFileSync(path.join(dir, file), "utf8")));
  }
  return out;
}

let cache: { rooms: Map<string, RoomData>; npc: Map<string, NpcLayout> } | null = null;

function shared() {
  cache ??= {
    rooms: readJsonDir<RoomData>(path.join(SHARED_DIR, "rooms")),
    npc: readJsonDir<NpcLayout>(path.join(SHARED_DIR, "npc")),
  };
  return cache;
}

/** The snapshot of an NPC dungeon: rooms resolved and trap damage added at `trapLevel`. */
export function npcSnapshot(layoutKey: string, trapLevel: number): RaidSnapshot {
  const { rooms, npc } = shared();
  const layout = npc.get(layoutKey);
  if (!layout) throw new Error(`No NPC layout "${layoutKey}" in ${SHARED_DIR}/npc`);
  return {
    simVersion: RAIDS.simVersion,
    rooms: layout.rooms.map((key) => {
      const room = rooms.get(key);
      if (!room) throw new Error(`NPC layout "${layoutKey}" uses unknown room "${key}"`);
      return { key: room.key, rows: [...room.rows] };
    }),
    start: {
      room: layout.start.room,
      x: layout.start.x,
      y: layout.start.y,
      facing: layout.start.facing,
    },
    exit: { room: layout.exit.room, x: layout.exit.x, y: layout.exit.y },
    traps: layout.traps.map((t) => {
      if (!isTrapKey(t.type) || !TRAPS[t.type].enabled) {
        throw new Error(`NPC layout "${layoutKey}" uses unsupported trap "${t.type}"`);
      }
      return {
        type: t.type,
        room: t.room,
        x: t.x,
        y: t.y,
        facing: t.facing,
        offset: t.offset,
        damage: trapDamage(t.type, trapLevel),
      };
    }),
  };
}
