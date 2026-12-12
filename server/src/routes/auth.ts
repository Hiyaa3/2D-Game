import type { FastifyInstance } from "fastify";
import { TOKEN_TTL } from "../config/env.js";
import { bigintToString } from "../lib/serialize.js";
import { ensureResourceRows, findOrCreateGuest, getProfile } from "../services/players.js";

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: { deviceId: string } }>(
    "/auth/guest",
    {
      schema: {
        body: {
          type: "object",
          required: ["deviceId"],
          additionalProperties: false,
          properties: {
            // Unity's SystemInfo.deviceUniqueIdentifier, or a GUID the client saves.
            deviceId: { type: "string", minLength: 8, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" },
          },
        },
      },
    },
    async (req, reply) => {
      const { player, created } = await findOrCreateGuest(app.prisma, req.body.deviceId);
      await ensureResourceRows(app.prisma, player.id);
      const token = app.jwt.sign({ sub: player.id }, { expiresIn: TOKEN_TTL });
      const profile = await getProfile(app.prisma, player.id);
      return reply
        .code(created ? 201 : 200)
        .send({ token, created, player: bigintToString(profile) });
    },
  );

  app.get("/me", { onRequest: [app.authenticate] }, async (req) => {
    return { player: bigintToString(await getProfile(app.prisma, req.user.sub)) };
  });
}
