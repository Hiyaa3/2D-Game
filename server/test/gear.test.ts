import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { COMBAT } from "../src/config/combat.js";

describe("stages, bosses and gear", () => {
  let app: FastifyInstance;
  const deviceIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp({ logger: false });
  });

  afterAll(async () => {
    if (!app) return;
    await app.prisma.player.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await app.close();
  });

  async function newPlayer() {
    const deviceId = `test-${randomUUID()}`;
    deviceIds.push(deviceId);
    const res = await app.inject({ method: "POST", url: "/auth/guest", payload: { deviceId } });
    const { token, player } = res.json();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { id: player.id as string, call };
  }

  const setPlayer = (id: string, data: { stage?: number; combatAt?: Date }) =>
    app.prisma.player.update({ where: { id }, data });
  const rewindCombat = (id: string, seconds: number) =>
    setPlayer(id, { combatAt: new Date(Date.now() - seconds * 1000) });
  const setGold = (playerId: string, amount: bigint) =>
    app.prisma.playerResource.update({
      where: { playerId_key: { playerId, key: "gold" } },
      data: { amount },
    });
  const addItem = (playerId: string, key: string, power: number, slot: string | null = null) =>
    app.prisma.playerItem.create({ data: { playerId, key, rarity: "common", power, slot } });

  it("requires a token", async () => {
    for (const url of [
      "/combat/boss",
      "/items/equip",
      "/items/unequip",
      "/items/upgrade",
      "/items/sell",
    ]) {
      expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
    }
  });

  it("starts at stage 0 with base stats, six empty slots and no items", async () => {
    const { call } = await newPlayer();
    const state = (await call("GET", "/state")).json();
    expect(state.hero).toEqual(COMBAT.hero);
    expect(state.combat).toMatchObject({ stage: 0, nextStage: 1, status: "advancing" });
    expect(state.combat.enemies).toHaveLength(COMBAT.wavesPerStage);
    expect(state.slots.map((s: { key: string }) => s.key)).toEqual([
      "weapon",
      "armor",
      "ring1",
      "ring2",
      "accessory1",
      "accessory2",
    ]);
    expect(state.slots.every((s: { itemId: string | null }) => s.itemId === null)).toBe(true);
    expect(state.items).toEqual([]);
  });

  it("auto-pushes normal stages over time and pays gold for each", async () => {
    const { id, call } = await newPlayer();
    await rewindCombat(id, COMBAT.secondsPerStage * 3 + 1);
    const state = (await call("GET", "/state")).json();
    expect(state.combat.stage).toBe(3);
    expect(BigInt(state.resources.gold)).toBeGreaterThan(0n);
    // Settled progress is saved: asking again changes nothing.
    const again = (await call("GET", "/state")).json();
    expect(again.combat.stage).toBe(3);
    expect(again.resources.gold).toBe(state.resources.gold);
  });

  it("stops at the boss checkpoint, and fighting it advances past it with a drop", async () => {
    const { id, call } = await newPlayer();
    await addItem(id, "minersPick", 1e6, "weapon");
    await addItem(id, "leatherApron", 1e6, "armor");
    await rewindCombat(id, 24 * 3600);

    const before = (await call("GET", "/state")).json();
    expect(before.combat).toMatchObject({ stage: COMBAT.bossEvery - 1, status: "boss" });
    expect(before.combat.nextClearAt).toBeNull();

    const res = await call("POST", "/combat/boss");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.fight).toMatchObject({ stage: COMBAT.bossEvery, won: true });
    expect(body.fight.attacks.length).toBeGreaterThan(0);
    expect(body.rewards.item).not.toBeNull();
    expect(body.state.combat.stage).toBe(COMBAT.bossEvery);
    expect(BigInt(body.state.resources.gold)).toBe(
      BigInt(before.resources.gold) + BigInt(body.rewards.gold),
    );

    const again = await call("POST", "/combat/boss");
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("NOT_AT_BOSS");
  });

  it("keeps the player at the boss after a loss", async () => {
    const { id, call } = await newPlayer();
    await setPlayer(id, { stage: COMBAT.bossEvery - 1 });
    const body = (await call("POST", "/combat/boss")).json();
    expect(body.fight.won).toBe(false);
    expect(body.rewards).toEqual({ gold: "0", item: null });
    expect(body.state.combat).toMatchObject({ stage: COMBAT.bossEvery - 1, status: "boss" });
  });

  it("equips into free slots, swaps out the weakest, and updates hero stats", async () => {
    const { id, call } = await newPlayer();
    const a = await addItem(id, "copperBand", 5);
    const b = await addItem(id, "quartzRing", 9);
    const c = await addItem(id, "copperBand", 7);

    await call("POST", "/items/equip", { itemId: a.id });
    await call("POST", "/items/equip", { itemId: b.id });
    let state = (await call("POST", "/items/equip", { itemId: c.id })).json().state;

    const slot = (key: string) => state.slots.find((s: { key: string }) => s.key === key).itemId;
    expect(slot("ring1")).toBe(c.id); // replaced a (5), the weaker ring
    expect(slot("ring2")).toBe(b.id);
    expect(state.hero.attack).toBe(COMBAT.hero.attack + 9 + 7);
    expect(state.items.find((i: { id: string }) => i.id === a.id).slot).toBeNull();

    // Equipping something already equipped changes nothing.
    state = (await call("POST", "/items/equip", { itemId: c.id })).json().state;
    expect(state.hero.attack).toBe(COMBAT.hero.attack + 9 + 7);
  });

  it("unequips into the bag, leaving the slot empty", async () => {
    const { id, call } = await newPlayer();
    const pick = await addItem(id, "minersPick", 7, "weapon");

    const state = (await call("POST", "/items/unequip", { itemId: pick.id })).json().state;
    expect(state.slots.find((s: { key: string }) => s.key === "weapon").itemId).toBeNull();
    expect(state.items.find((i: { id: string }) => i.id === pick.id).slot).toBeNull();
    expect(state.hero.attack).toBe(COMBAT.hero.attack);

    // Unequipping a bag item changes nothing; it can now be sold.
    expect((await call("POST", "/items/unequip", { itemId: pick.id })).statusCode).toBe(200);
    expect((await call("POST", "/items/sell", { itemId: pick.id })).statusCode).toBe(200);
  });

  it("upgrades items with collected gold only", async () => {
    const { id, call } = await newPlayer();
    const item = await addItem(id, "copperBand", 10);

    const poor = await call("POST", "/items/upgrade", { itemId: item.id });
    expect(poor.statusCode).toBe(409);
    expect(poor.json().error.code).toBe("INSUFFICIENT_FUNDS");

    await setGold(id, 1000n);
    const state = (await call("POST", "/items/upgrade", { itemId: item.id })).json().state;
    const upgraded = state.items.find((i: { id: string }) => i.id === item.id);
    expect(upgraded).toMatchObject({ level: 1, value: 11 });
    expect(state.resources.gold).toBe("950");
  });

  it("refuses an item at max level", async () => {
    const { id, call } = await newPlayer();
    const item = await app.prisma.playerItem.create({
      data: { playerId: id, key: "copperBand", rarity: "common", power: 1, level: 10 },
    });
    await setGold(id, 1000n);
    const res = await call("POST", "/items/upgrade", { itemId: item.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("MAX_LEVEL");
  });

  it("sells bag items for gold but not equipped ones", async () => {
    const { id, call } = await newPlayer();
    const worn = await addItem(id, "minersPick", 10, "weapon");
    const spare = await addItem(id, "oreHammer", 10);

    const refused = await call("POST", "/items/sell", { itemId: worn.id });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("ITEM_EQUIPPED");

    const state = (await call("POST", "/items/sell", { itemId: spare.id })).json().state;
    expect(state.items.map((i: { id: string }) => i.id)).toEqual([worn.id]);
    expect(state.resources.gold).toBe("20");
  });

  it("can't touch another player's items", async () => {
    const owner = await newPlayer();
    const other = await newPlayer();
    const item = await addItem(owner.id, "copperBand", 5);
    const res = await other.call("POST", "/items/sell", { itemId: item.id });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("ITEM_NOT_FOUND");
  });
});
