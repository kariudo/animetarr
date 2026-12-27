import { z } from "zod";

import { lenientList } from "./list";

/** Text by language code. Only English is used. */
const translations = z.object({ eng: z.string().nullish() }).nullish().catch(undefined);

/** One result of a TheTVDB series search, limited to the fields used here. */
export const tvdbSeriesSchema = z.object({
  tvdb_id: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int().positive()),
  name: z.string().nullish(),
  aliases: lenientList(z.string()),
  first_air_time: z.string().nullish(),
  image_url: z.string().nullish(),
  overviews: translations,
  status: z.string().nullish(),
  translations,
});

export type TVDBSeries = z.infer<typeof tvdbSeriesSchema>;

export const tvdbSearchSchema = z.object({
  status: z.literal("success"),
  data: z.array(z.unknown()).nullable(),
});

export const tvdbLoginSchema = z.object({
  status: z.literal("success"),
  data: z.object({ token: z.string().trim().min(1) }),
});
