import { z } from "zod";

import { lenientList } from "./list";

/** A movie on TheTVDB, limited to the fields used here. */
const tvdbMovieSchema = z.object({
  name: z.string().nullish(),
  aliases: lenientList(z.object({ language: z.string(), name: z.string() })),
  year: z.string().nullish(),
});

export type TVDBMovie = z.infer<typeof tvdbMovieSchema>;

/**
 * What has an id of another service. That can also be a series or an episode,
 * because the reply doesn't say which service the id is from.
 */
export const tvdbRemoteIdReplySchema = z.object({
  status: z.literal("success"),
  data: lenientList(z.object({ movie: tvdbMovieSchema })),
});
