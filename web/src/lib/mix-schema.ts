import { z } from "zod";

export const MixSchema = z.strictObject({
  gainDb: z.number(),
  pan: z.number(),
  lowCutHz: z.number(),
  lowDb: z.number(),
  midDb: z.number(),
  midHz: z.number(),
  highDb: z.number(),
  comp: z.number(),
  reverb: z.number(),
  delay: z.number(),
});

export const MasterSchema = z.strictObject({ gainDb: z.number(), glue: z.number() });

export type Mix = z.infer<typeof MixSchema>;
export type Master = z.infer<typeof MasterSchema>;
