import { z } from "zod";

/** A list that may be null or hold bad entries, which are left out. */
export function lenientList<T>(item: z.ZodType<T>) {
  return z
    .array(z.unknown())
    .nullish()
    .transform((entries) =>
      (entries ?? []).flatMap((entry) => {
        const result = item.safeParse(entry);
        return result.success ? [result.data] : [];
      })
    );
}
