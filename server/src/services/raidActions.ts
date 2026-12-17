/**
 * Raid endpoints (PHASE6.md §6.3): raids against NPC dungeons. A player's first
 * raids use the tutorial layouts in order (slice 6.2), then npc-1.
 *
 * Start pays a torch and snapshots the dungeon and the hero's health. Finish
 * replays the client's inputs in the shared simulation (before taking any
 * lock, since a replay is a pure function of the stored raid), then settles
 * under the player lock. The server's replay is the official result.
 */
import { randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { RAIDS, npcTrapLevel, tutorialProgress } from "../config/raids.js";
import { ApiError } from "../lib/errors.js";
import { heroStats } from "./combat.js";
import { incomePerSecond } from "./economy.js";
import {
  addResource,
  buildState,
  defenderOf,
  equippedOf,
  failedRaidResult,
  getState,
  lockAndSettle,
  type GameState,
} from "./game.js";
import { ensurePlayerRows } from "./players.js";
import {
  checksumMismatchTick,
  defenderName,
  fasterThanRealTime,
  npcStakes,
  raiderMaxHealth,
  rewardsFor,
  spendTorch,
  strictlyIncreasing,
  tierFor,
  tooSlow,
  type RaidRewards,
} from "./raids.js";
import {
  npcSnapshot,
  runReplay,
  type InputEvent,
  type RaidSnapshot,
  type Replayer,
  type ReplayRequest,
  type ReplayResult,
} from "./simCli.js";

export interface FinishBody {
  inputs: InputEvent[];
  checksums: number[];
}

const stakesJson = (r: RaidRewards) => ({
  gold: r.gold.toString(),
  glimmerite: r.glimmerite.toString(),
});
const stakesFromJson = (j: unknown): RaidRewards => {
  const s = j as { gold: string; glimmerite: string };
  return { gold: BigInt(s.gold), glimmerite: BigInt(s.glimmerite) };
};

export async function startRaid(prisma: PrismaClient, playerId: string, now = new Date()) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    // Settling also expires an overdue active raid.
    const snap = await lockAndSettle(tx, playerId, now);
    if (snap.activeRaidId !== null) {
      throw new ApiError(409, "RAID_ACTIVE", "Finish your current raid first");
    }
    const torches = { torches: snap.resources.torches, torchesAt: snap.torchesAt };
    if (torches.torches < 1n) {
      throw new ApiError(409, "NO_TORCHES", "You have no torches left; one returns soon");
    }

    const spent = spendTorch(torches, now);
    await addResource(tx, playerId, snap, "torches", -1n);
    if (spent.torchesAt.getTime() !== snap.torchesAt.getTime()) {
      snap.torchesAt = spent.torchesAt;
      await tx.player.update({ where: { id: playerId }, data: { torchesAt: snap.torchesAt } });
    }

    const tutorial = tutorialProgress(snap.tutorialsCleared);
    const layoutKey = tutorial
      ? RAIDS.npc.tutorialKeys[tutorial.step - 1]!
      : RAIDS.npc.layoutKeys[0];
    const trapLevel = tutorial ? RAIDS.npc.tutorialTrapLevel : npcTrapLevel(snap.dungeonNumber);
    const snapshot = npcSnapshot(layoutKey, trapLevel);
    const maxHealth = raiderMaxHealth(heroStats(equippedOf(snap)).health);
    const seed = randomInt(1, 2 ** 32);
    const stakes = npcStakes(incomePerSecond(snap.levels).gold);
    const expiresAt = new Date(now.getTime() + RAIDS.raidSeconds * 1000);

    const raid = await tx.raid.create({
      data: {
        attackerId: playerId,
        kind: "npc",
        layoutKey,
        snapshot: snapshot as object,
        raiderMaxHealth: maxHealth,
        seed: BigInt(seed),
        simVersion: RAIDS.simVersion,
        // Every dungeon has a rival owner; an NPC one gets a generated handle.
        defenderName: defenderName(seed),
        defenseLevel: trapLevel,
        stakes: stakesJson(stakes),
        startedAt: now,
        expiresAt,
        status: "active",
      },
    });
    snap.activeRaidId = raid.id;

    return {
      raid: {
        id: raid.id,
        kind: raid.kind,
        defender: defenderOf(raid),
        tutorial,
        snapshot,
        seed,
        maxHealth,
        expiresAt: expiresAt.toISOString(),
        stakes: stakesJson(stakes),
      },
      state: buildState(snap, now),
    };
  });
}

export interface FinishOptions {
  /** When the request arrived; decides expiry and the timing checks. */
  now?: Date;
  replay?: Replayer;
  log?: { warn: (obj: object, msg: string) => void };
}

/** Replays in flight, by raid id: concurrent finishes of one raid share a replay. */
const inFlight = new Map<string, Promise<{ body: FinishBody; replay: ReplayResult }>>();

function replayOnce(
  raidId: string,
  body: FinishBody,
  request: ReplayRequest,
  replay: Replayer,
): Promise<{ body: FinishBody; replay: ReplayResult }> {
  let shared = inFlight.get(raidId);
  if (!shared) {
    shared = replay(request).then((result) => ({ body, replay: result }));
    inFlight.set(raidId, shared);
    const forget = () => inFlight.delete(raidId);
    shared.then(forget, forget);
  }
  return shared;
}

export async function finishRaid(
  prisma: PrismaClient,
  playerId: string,
  raidId: string,
  requestBody: FinishBody,
  { now = new Date(), replay = runReplay, log }: FinishOptions = {},
): Promise<{ result: unknown; state: GameState }> {
  if (!strictlyIncreasing(requestBody.inputs.map((i) => i.tick))) {
    throw new ApiError(400, "INVALID_REQUEST", "Input ticks must be strictly increasing");
  }

  await ensurePlayerRows(prisma, playerId);
  const raid = await prisma.raid.findUnique({ where: { id: raidId } });
  if (!raid || raid.attackerId !== playerId) {
    throw new ApiError(404, "RAID_NOT_FOUND", "You have no raid with that id");
  }
  // Retrying is safe: a settled raid returns its stored result unchanged.
  if (raid.status !== "active") {
    return { result: raid.result, state: await getState(prisma, playerId, now) };
  }

  // Outside any lock: the replay only depends on the stored raid and the inputs.
  // An overdue raid, or one made for another sim version, isn't replayed; settling
  // below expires it. If the same raid
  // is already being replayed, this request shares that replay (and its inputs).
  const inputs = requestBody.inputs.map((i) => ({ tick: i.tick, action: i.action }));
  const run =
    now > raid.expiresAt || raid.simVersion < RAIDS.simVersion
      ? null
      : await replayOnce(
          raidId,
          { inputs, checksums: requestBody.checksums },
          {
            snapshot: raid.snapshot as unknown as RaidSnapshot,
            seed: Number(raid.seed),
            maxHealth: raid.raiderMaxHealth,
            inputs,
          },
          replay,
        );
  // A run that claims more play time than has passed can't be real; one that arrives
  // long after it would have ended wasn't played once in real time (a modified client
  // may have retried it locally). Both settle as failed, so the raid can't be tried again.
  const rejection: "rejected" | "late" | null = !run
    ? null
    : fasterThanRealTime(run.replay.endTick, raid.startedAt, now)
      ? "rejected"
      : tooSlow(run.replay.endTick, raid.startedAt, now)
        ? "late"
        : null;
  const mismatch = run ? checksumMismatchTick(run.body.checksums, run.replay.checksums) : null;
  if (rejection) {
    log?.warn(
      { raidId, playerId, rejection, endTick: run!.replay.endTick, startedAt: raid.startedAt, now },
      "raid finish rejected by timing",
    );
  }
  if (mismatch !== null) {
    log?.warn({ raidId, playerId, checksumMismatchTick: mismatch }, "raid checksums diverged");
  }

  return prisma.$transaction(async (tx) => {
    // The replay may have taken a while: settle idle progress at the current time,
    // but judge expiry by when the request arrived.
    const settledAt = new Date();
    const snap = await lockAndSettle(tx, playerId, settledAt, undefined, now);
    const current = await tx.raid.findUniqueOrThrow({ where: { id: raidId } });
    if (current.status !== "active" || !run) {
      return { result: current.result, state: buildState(snap, settledAt) };
    }

    const official = run.replay;
    if (rejection) {
      const result = failedRaidResult(
        current.raiderMaxHealth,
        defenderOf(current),
        rejection,
        official.endTick,
        mismatch,
      );
      await tx.raid.update({
        where: { id: raidId },
        data: {
          status: "lost",
          inputs: run.body.inputs.map((i) => ({ tick: i.tick, action: i.action })),
          checksums: run.body.checksums,
          endTick: official.endTick,
          rewardTier: "failed",
          checksumMismatchTick: mismatch,
          result,
        },
      });
      snap.activeRaidId = null;
      return { result, state: buildState(snap, settledAt) };
    }

    // Derive the tier ourselves rather than trusting the helper's label.
    const tier = tierFor(official.outcome, official.pct, official.remainingHealth);
    if (tier !== official.tier) {
      log?.warn(
        { raidId, simTier: official.tier, serverTier: tier, pct: official.pct },
        "sim-cli tier disagrees with the server's; using the server's",
      );
    }
    const rewards = rewardsFor(stakesFromJson(current.stakes), tier);
    await addResource(tx, playerId, snap, "gold", rewards.gold);
    await addResource(tx, playerId, snap, "glimmerite", rewards.glimmerite);

    // Clearing the current tutorial moves the player to the next one. `snap` was
    // read under the lock, and a settled raid never gets here, so this counts once.
    const tutorialIndex = (RAIDS.npc.tutorialKeys as readonly string[]).indexOf(current.layoutKey);
    if (tier !== "failed" && tutorialIndex >= 0 && tutorialIndex === snap.tutorialsCleared) {
      snap.tutorialsCleared += 1;
      await tx.player.update({
        where: { id: playerId },
        data: { tutorialsCleared: snap.tutorialsCleared },
      });
    }

    const result = {
      defender: defenderOf(current),
      outcome: official.outcome,
      reason: official.reason,
      tier,
      pct: official.pct,
      remainingHealth: official.remainingHealth,
      maxHealth: official.maxHealth,
      endTick: official.endTick,
      rewards: stakesJson(rewards),
      checksumMismatchTick: mismatch,
    };
    await tx.raid.update({
      where: { id: raidId },
      data: {
        status: tier === "failed" ? "lost" : "won",
        inputs: run.body.inputs.map((i) => ({ tick: i.tick, action: i.action })),
        checksums: run.body.checksums,
        endTick: official.endTick,
        remainingHealth: official.remainingHealth,
        rewardTier: tier,
        checksumMismatchTick: mismatch,
        result,
      },
    });
    snap.activeRaidId = null;
    return { result, state: buildState(snap, settledAt) };
  });
}
