import fastifyJwt from "@fastify/jwt";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { env } from "../config/env.js";
import { ApiError } from "../lib/errors.js";

export interface TokenPayload {
  sub: string; // player id
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export async function registerAuth(app: FastifyInstance): Promise<void> {
  await app.register(fastifyJwt, { secret: env.jwtSecret });

  /** Use as `onRequest: [app.authenticate]` on any route that needs a logged-in player. */
  app.decorate("authenticate", async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw new ApiError(401, "UNAUTHORIZED", "Missing, invalid, or expired token");
    }
    const exists = await app.prisma.player.findUnique({
      where: { id: req.user.sub },
      select: { id: true },
    });
    if (!exists) throw new ApiError(401, "UNAUTHORIZED", "Player no longer exists");
  });
}
