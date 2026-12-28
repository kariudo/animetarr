import { mediaFields, PER_PAGE, relations } from "./graphQLQuery";

/** One show by its id, in the shape of a page of a season. */
export const mediaByIdQuery = `query ($id: Int) {
  Page(page: 1, perPage: 1) {
    pageInfo { hasNextPage }
    media(id: $id, type: ANIME, isAdult: false) ${mediaFields}
  }
}`;

/** What shows are like, for a page of ids. See traits.ts. */
export const traitsQuery = `query ($ids: [Int]) {
  Page(page: 1, perPage: ${PER_PAGE}) {
    pageInfo { hasNextPage }
    media(id_in: $ids, type: ANIME, isAdult: false) {
      id
      status
      source(version: 2)
      genres
      tags { name rank category isMediaSpoiler }
      studios(isMain: true) { nodes { id } }
    }
  }
}`;

/** Only what is needed to tell which shows belong together, for a page of ids. */
export const relationsQuery = `query ($ids: [Int]) {
  Page(page: 1, perPage: ${PER_PAGE}) {
    pageInfo { hasNextPage }
    media(id_in: $ids, type: ANIME, isAdult: false) {
      id
      title { romaji native english }
      format
      ${relations}
    }
  }
}`;
