import { z } from "zod";

import { type ReceivedRequest, type StubReply, stubService } from "./stubServer";

/** A movie as a lookup in Radarr returns it. */
export const radarrMovie = (tmdbId: number, title: string, rest: object = {}) => ({
  tmdbId,
  title,
  originalTitle: title,
  originalLanguage: { id: 8, name: "Japanese" },
  alternateTitles: [],
  year: 2023,
  inCinemas: "2023-09-29T00:00:00Z",
  runtime: 100,
  genres: ["Animation"],
  status: "released",
  titleSlug: String(tmdbId),
  images: [{ coverType: "poster", remoteUrl: "https://image.tmdb.org/t/p/original/a.jpg" }],
  remotePoster: "https://image.tmdb.org/t/p/original/a.jpg",
  ...rest,
});

const posted = z.looseObject({ tmdbId: z.number() });
const failure = (errorCode: string, errorMessage: string): StubReply => ({
  status: 400,
  json: [{ propertyName: "TmdbId", errorCode, errorMessage, severity: "error" }],
});

export interface FakeLibraryMovie {
  tmdbId: number;
  title: string;
  monitored?: boolean;
  hasFile?: boolean;
  isAvailable?: boolean;
}

/** Behaves like Radarr 7 as far as Animetarr uses it, which was compared with a real one. */
export async function fakeRadarr({
  library = [],
  onTmdb = [],
  override = () => undefined,
}: {
  library?: FakeLibraryMovie[];
  onTmdb?: ReturnType<typeof radarrMovie>[];
  /** Replies to use instead. */
  override?: (request: ReceivedRequest) => StubReply | Promise<StubReply> | undefined;
} = {}) {
  const complete = (one: FakeLibraryMovie) => ({
    monitored: true,
    hasFile: false,
    isAvailable: true,
    ...one,
  });
  const reply = ({ method, url, body }: ReceivedRequest): StubReply => {
    const route = `${method} ${url.split("?")[0]}`;
    const query = new URLSearchParams(url.split("?")[1]);
    if (route === "GET /movie") {
      const tmdbId = query.get("tmdbId");
      return {
        json: library
          .filter((one) => tmdbId === null || one.tmdbId === Number(tmdbId))
          .map(complete),
      };
    }
    if (route === "GET /movie/lookup") {
      const term = query.get("term") ?? "";
      const id = /^tmdb:(\d+)$/.exec(term)?.[1];
      return {
        json: onTmdb.filter((one) =>
          id ? one.tmdbId === Number(id) : one.title.toLowerCase().includes(term.toLowerCase())
        ),
      };
    }
    if (route === "POST /movie") {
      const { tmdbId } = posted.parse(body);
      const known = onTmdb.find((one) => one.tmdbId === tmdbId);
      if (!known) return failure("", "A movie with this ID was not found.");
      if (library.some((one) => one.tmdbId === tmdbId)) {
        return failure("MovieExistsValidator", "This movie has already been added");
      }
      const isAvailable = known.status === "released";
      const added = { tmdbId, title: known.title, monitored: true, hasFile: false, isAvailable };
      library.push(added);
      return { status: 201, json: added };
    }
    return { status: 404, json: { message: "NotFound" } };
  };
  const stub = await stubService((request) => override(request) ?? reply(request));
  return {
    ...stub,
    library,
    added: () => stub.requests.filter(({ method }) => method === "POST").map(({ body }) => body),
  };
}
