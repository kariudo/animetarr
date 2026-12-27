import { anichartQuery } from "./graphQLQuery";

/**
 * The fields of a show, as the season query asks for them. Taken from it so
 * that a show looked up by its id has the same fields as one in a season.
 */
function fieldsOf(query: string): string {
  const call = query.indexOf("media(");
  const start = call < 0 ? -1 : query.indexOf("{", query.indexOf(")", call));
  let depth = 0;
  for (let index = start; start >= 0 && index < query.length; index++) {
    if (query[index] === "{") depth++;
    if (query[index] === "}" && --depth === 0) return query.slice(start, index + 1);
  }
  throw new Error("The season query has no list of fields to reuse.");
}

/** One show by its id, in the shape of a page of the season query. */
export const mediaByIdQuery = `query ($id: Int) {
  Page(page: 1, perPage: 1) {
    pageInfo { hasNextPage }
    media(id: $id, type: ANIME, isAdult: false) ${fieldsOf(anichartQuery)}
  }
}`;
