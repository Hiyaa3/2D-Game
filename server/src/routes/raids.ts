import type { FastifyInstance } from "fastify";
import { RAIDS } from "../config/raids.js";
import { finishRaid, startRaid, type FinishBody } from "../services/raidActions.js";
import type { Replayer } from "../services/simCli.js";

const finishSchema = {
  params: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  },
  body: {
    type: "object",
    required: ["inputs", "checksums"],
    additionalProperties: false,
    properties: {
      inputs: {
        type: "array",
        maxItems: RAIDS.maxInputs,
        items: {
          type: "object",
          required: ["tick", "action"],
          additionalProperties: false,
          properties: {
            tick: { type: "integer", minimum: 0, maximum: RAIDS.maxTicks - 1 },
            // 1 = jump, 2 = parry.
            action: { type: "integer", enum: [1, 2] },
          },
        },
      },
      checksums: {
        type: "array",
        maxItems: RAIDS.maxTicks / RAIDS.checksumEvery,
        items: { type: "integer", minimum: 0, maximum: 4294967295 },
      },
    },
  },
} as const;

export interface RaidRouteOptions {
  /** Replaces sim-cli (tests). */
  replay?: Replayer;
}

export async function raidRoutes(app: FastifyInstance, opts: RaidRouteOptions): Promise<void> {
  app.addHook("onRequest", app.authenticate);

  app.post("/raids/start", async (req) => startRaid(app.prisma, req.user.sub));

  app.post<{ Params: { id: string }; Body: FinishBody }>(
    "/raids/:id/finish",
    { schema: finishSchema },
    async (req) =>
      finishRaid(app.prisma, req.user.sub, req.params.id, req.body, {
        replay: opts.replay,
        log: req.log,
      }),
  );
}
