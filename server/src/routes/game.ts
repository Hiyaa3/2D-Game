import type { FastifyInstance } from "fastify";
import { buyUpgrade, collect, getState } from "../services/game.js";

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
}
