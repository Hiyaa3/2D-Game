import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";

const newDeviceId = () => `test-${randomUUID()}`;

describe("guest auth", () => {
  let app: FastifyInstance;
  const deviceIds: string[] = [];

  const login = (deviceId: string) =>
    app.inject({ method: "POST", url: "/auth/guest", payload: { deviceId } });

  beforeAll(async () => {
    app = await buildApp({ logger: false });
  });

  afterAll(async () => {
    if (!app) return;
    await app.prisma.player.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await app.close();
  });

  it("creates a new player with starting resources", async () => {
    const deviceId = newDeviceId();
    deviceIds.push(deviceId);
    const res = await login(deviceId);

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.created).toBe(true);
    expect(typeof body.token).toBe("string");
    expect(body.player.resources).toEqual({ gems: "10", gold: "0", glimmerite: "0", torches: "5" });
  });

  it("returns the same player for the same device", async () => {
    const deviceId = newDeviceId();
    deviceIds.push(deviceId);
    const first = (await login(deviceId)).json();
    const second = await login(deviceId);

    expect(second.statusCode).toBe(200);
    expect(second.json().created).toBe(false);
    expect(second.json().player.id).toBe(first.player.id);
  });

  it("creates only one player when the same device logs in twice at once", async () => {
    const deviceId = newDeviceId();
    deviceIds.push(deviceId);
    const results = await Promise.all([login(deviceId), login(deviceId), login(deviceId)]);

    const ids = new Set(results.map((r) => r.json().player.id));
    expect(ids.size).toBe(1);
    expect(await app.prisma.player.count({ where: { deviceId } })).toBe(1);
  });

  it("rejects a bad device id", async () => {
    for (const deviceId of ["short", "has spaces in it", "x".repeat(200)]) {
      const res = await login(deviceId);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("INVALID_REQUEST");
    }
    const missing = await app.inject({ method: "POST", url: "/auth/guest", payload: {} });
    expect(missing.statusCode).toBe(400);
  });

  it("lets a logged-in player read /me", async () => {
    const deviceId = newDeviceId();
    deviceIds.push(deviceId);
    const { token, player } = (await login(deviceId)).json();

    const res = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().player.id).toBe(player.id);
  });

  it("rejects /me without a valid token", async () => {
    const noToken = await app.inject({ method: "GET", url: "/me" });
    expect(noToken.statusCode).toBe(401);
    expect(noToken.json().error.code).toBe("UNAUTHORIZED");

    const badToken = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: "Bearer not-a-real-token" },
    });
    expect(badToken.statusCode).toBe(401);

    const forged = app.jwt.sign({ sub: randomUUID() });
    const unknownPlayer = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${forged}` },
    });
    expect(unknownPlayer.statusCode).toBe(401);
  });

  it("rejects an expired token", async () => {
    const deviceId = newDeviceId();
    deviceIds.push(deviceId);
    const { player } = (await login(deviceId)).json();
    const expired = app.jwt.sign({ sub: player.id }, { expiresIn: -10 });

    const res = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns errors in the standard shape for unknown routes", async () => {
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });
});
