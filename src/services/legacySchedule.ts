// The answer of the old /schedule route, for the UI from before 3.0. Remove it
// together with that UI.
import { type AnichartMedia, GetTitle, type Season, type SeriesData, type ShowMatch } from "../models";

const STATUS: Record<string, string> = {
  FINISHED: "Ended",
  RELEASING: "Continuing",
  NOT_YET_RELEASED: "Upcoming",
  CANCELLED: "Cancelled",
  HIATUS: "On hiatus",
};

/**
 * The card describes the show on AniList. What it is on TheTVDB is only in
 * `tvdbId` and in the fields about the match.
 */
export function toSeriesData(
  { media, match }: { media: AnichartMedia; match: ShowMatch },
  year: number,
  season: Season
): SeriesData {
  const title = GetTitle(media) ?? `AniList ${media.id}`;
  const image = media.coverImage?.extraLarge ?? "";
  const target = match.target?.kind === "series" ? match.target : undefined;
  const candidate = match.status === "error" ? undefined : match.candidates.at(0);
  return {
    // No series has the id 0, and adding it is refused.
    tvdbId: target?.tvdbId ?? 0,
    title,
    queryYear: year,
    originalTitle: title,
    matchedQuery: candidate?.title ?? "",
    status: STATUS[media.status ?? ""] ?? "",
    season,
    description: toPlainText(media.description) || "No overview available.",
    imageUrl: image,
    airdate: toDay(media.startDate),
    posterUrl: image,
    aliases: otherTitles(media, title),
    tags: media.genres,
    data: media,
    matchStatus: match.status,
    matchTitle: "title" in match ? (match.title ?? "") : "",
    matchReasons: match.status === "error" ? [match.message] : match.reasons,
  };
}

function toDay(date: AnichartMedia["startDate"]): string | undefined {
  if (!date?.year || !date.month || !date.day) return undefined;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.year}-${pad(date.month)}-${pad(date.day)}`;
}

function otherTitles({ title, synonyms }: AnichartMedia, shown: string): string[] {
  const titles = [title.english, title.romaji, title.native, ...synonyms];
  return [...new Set(titles.flatMap((text) => (text && text !== shown ? [text] : [])))];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#039": "'", nbsp: " " };

/** AniList's descriptions have some HTML, but the UI shows them as text. */
function toPlainText(html: string | null): string {
  return (html ?? "")
    .replace(/<br\s*\/?>\s*/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#039|nbsp);/g, (_, name: string) => ENTITIES[name])
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
