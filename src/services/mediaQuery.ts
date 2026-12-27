import { mediaFields } from "./graphQLQuery";

/** One show by its id, in the shape of a page of a season. */
export const mediaByIdQuery = `query ($id: Int) {
  Page(page: 1, perPage: 1) {
    pageInfo { hasNextPage }
    media(id: $id, type: ANIME, isAdult: false) ${mediaFields}
  }
}`;
