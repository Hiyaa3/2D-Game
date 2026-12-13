import type { FastifyInstance } from "fastify";
import {
  buyUpgrade,
  collect,
  equipItem,
  fightBoss,
  getState,
  sellItem,
  unequipItem,
  upgradeItem,
} from "../services/game.js";

const itemBody = {
  body: {
    type: "object",
    required: ["itemId"],
    additionalProperties: false,
    properties: { itemId: { type: "string", minLength: 1, maxLength: 64 } },
  },
} as const;

export async function gameRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", app.authenticate);

  app.get("/state", async (req) => getState(app.prisma, req.user.sub));

  app.post("/collect", async (req) => collect(app.prisma, req.user.sub));

  app.post<{ Body: { key: string } }>(
    "/upgrades/buy",
    {
      schema: {
        body: {
          type: "object",
          required: ["key"],
          additionalProperties: false,
          properties: { key: { type: "string", minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (req) => buyUpgrade(app.prisma, req.user.sub, req.body.key),
  );

  app.post("/combat/boss", async (req) => fightBoss(app.prisma, req.user.sub));

  app.post<{ Body: { itemId: string } }>("/items/equip", { schema: itemBody }, async (req) =>
    equipItem(app.prisma, req.user.sub, req.body.itemId),
  );
  app.post<{ Body: { itemId: string } }>("/items/unequip", { schema: itemBody }, async (req) =>
    unequipItem(app.prisma, req.user.sub, req.body.itemId),
  );
  app.post<{ Body: { itemId: string } }>("/items/upgrade", { schema: itemBody }, async (req) =>
    upgradeItem(app.prisma, req.user.sub, req.body.itemId),
  );
  app.post<{ Body: { itemId: string } }>("/items/sell", { schema: itemBody }, async (req) =>
    sellItem(app.prisma, req.user.sub, req.body.itemId),
  );
}
