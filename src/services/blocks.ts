// The franchises that the user never wants to see. It only decides what is
// listed: nothing is ever changed in Sonarr or Radarr.
import { HttpError } from "../errors";
import type {
  AddBlockRequest,
  AnichartMedia,
  BlockedBy,
  BlockEntry,
  BlockList,
  BlockPreview,
  CoveredShow,
  MatchOverride,
  MatchTarget,
  Season,
  ShowMatch,
  WiderFranchise,
} from "../models";
import type { AniList } from "./anichart";
import type { BlockStore, StoredBlock } from "./blockStore";
import type { Families } from "./families";
import { type FamilyMember, growFamily, nameOf } from "./family";
import type { IdMap } from "./idMap";
import type { KeyValueStore, MatchOverrides } from "./repositories";
import { getListed } from "./schedule";
import type { SeasonLists } from "./seasonLists";
import { ShowLookup } from "./showLookup";

/** How long a preview waits for AniList before it answers with what is known. */
const PREVIEW_WAIT_MS = 8_000;
/** Each one is looked up at AniList again every week. */
const MAX_ENTRIES = 200;

export interface BlockServices {
  anilist: AniList;
  lists: SeasonLists;
  /** Where the stored seasons are, which have the shows. */
  kv: KeyValueStore;
  store: BlockStore;
  families: Families;
  idMap: IdMap;
  overrides: MatchOverrides;
  previewWaitMs?: number;
}

/** What tells which series shows are, by AniList id. */
interface Known {
  /** What the user chose. Read once, because a franchise can have a hundred shows. */
  decisions: ReadonlyMap<number, MatchOverride>;
  matches?: ReadonlyMap<number, ShowMatch>;
}

export class Blocks {
  private readonly shows: ShowLookup;

  constructor(private readonly services: BlockServices) {
    this.shows = new ShowLookup(services.anilist, services.kv);
  }

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.services.families.stop();
  }

  list(): BlockList {
    const entries = this.services.store.getAll();
    this.services.families.keepFresh(entries.map(({ id }) => id));
    this.keepWider(entries);
    return { entries: entries.map((entry) => this.describe(entry, entries)) };
  }

  /** The newest first, because the user has just blocked it. */
  private keepWider(entries: StoredBlock[]): void {
    const open = entries.filter((entry) => !entry.hasDeclinedWider);
    this.services.families.keepWider(open.map(({ id }) => id).reverse());
  }

  /**
   * Block the franchise of a show. What belongs to it is looked up afterwards.
   * If an entry covers the show already, that one is kept instead, and the show
   * is no longer an exception of it.
   *
   * With `replaces`, that entry is removed in the same step, and its exceptions
   * go to the one that is returned.
   *
   * @throws HttpError 404 if AniList has no such show or there is no entry to
   * replace, 409 if the list is full, and an UpstreamError if the show is not known
   * and AniList can't be asked.
   */
  async add(
    { anilistId, name, replaces }: AddBlockRequest,
    signal: AbortSignal
  ): Promise<{ entry: BlockEntry; isNew: boolean }> {
    const { store, families, idMap } = this.services;
    if (replaces === anilistId) throw new HttpError(400, "An entry can't replace itself.");
    const media = await this.getMedia(anilistId, signal);
    await idMap.ready();
    const known = this.known();
    const entries = store.getAll();
    const others = entries.filter((entry) => entry.id !== replaces);
    if (replaces !== undefined && others.length === entries.length) throw noSuchEntry();
    const existing = others.find((entry) => this.cover(entry.id, [media], known).has(anilistId));
    if (!existing && others.length >= MAX_ENTRIES) {
      throw new HttpError(409, `The block list is full: it can have ${MAX_ENTRIES} entries. Remove one first.`);
    }
    const id = existing?.id ?? anilistId;
    const title = titleOf(media);
    store.atOnce(() => {
      const hasOwnName = name !== undefined && name !== title && name !== families.nameOf(anilistId);
      if (!existing) store.add(anilistId, hasOwnName ? name : title, hasOwnName);
      if (replaces !== undefined) {
        store.copyExceptions(replaces, id);
        store.delete(replaces);
      }
      store.deleteException(id, anilistId);
    });
    if (replaces !== undefined) families.forget(replaces);
    families.keepFresh([id]);
    this.keepWider(store.getAll());
    return { entry: this.describe(this.getEntry(id)), isNew: !existing };
  }

  /** @throws HttpError 404 if there is no such entry. */
  remove(id: number): void {
    if (!this.services.store.delete(id)) throw noSuchEntry();
    this.services.families.forget(id);
  }

  /** Don't offer the larger franchise any more. @throws HttpError 404 if there is no such entry. */
  declineWider(id: number): BlockEntry {
    this.getEntry(id);
    this.services.store.declineWider(id);
    return this.describe(this.getEntry(id));
  }

  /** List a show although it belongs to a blocked franchise. */
  async addException(id: number, anilistId: number, signal: AbortSignal): Promise<BlockEntry> {
    this.getEntry(id);
    const member = this.services.families.get(id).members.find((one) => one.id === anilistId);
    const title = member?.title ?? titleOf(await this.getMedia(anilistId, signal));
    this.services.store.addException(id, anilistId, title);
    return this.describe(this.getEntry(id));
  }

  removeException(id: number, anilistId: number): BlockEntry {
    this.getEntry(id);
    this.services.store.deleteException(id, anilistId);
    return this.describe(this.getEntry(id));
  }

  /**
   * What an entry that starts from a show covers, or would cover.
   *
   * @throws HttpError 404 if AniList has no such show, and an UpstreamError if
   * AniList does not give the show or the season.
   */
  async preview(
    anilistId: number,
    when: { year: number; season: Season } | undefined,
    signal: AbortSignal
  ): Promise<BlockPreview> {
    const { families, store, previewWaitMs = PREVIEW_WAIT_MS } = this.services;
    const media = await this.getMedia(anilistId, signal);
    // Before the season is loaded, so that both are under way.
    families.hurry(anilistId);
    const isNew = families.get(anilistId).lookup.status !== "complete";
    const listed = when && (await getListed(this.services, when.year, when.season, signal)).shows;
    const enough = AbortSignal.any([signal, AbortSignal.timeout(previewWaitMs)]);
    await families.settled(anilistId, enough);
    // What is asked for is not held up by what else there may be.
    const wider = await families.findWider(anilistId, isNew ? AbortSignal.abort() : enough);
    signal.throwIfAborted();
    const entry = store.getAll().find(({ id }) => id === anilistId);
    const describe = ({ id, title, format }: FamilyMember, reason: string): CoveredShow => ({
      anilistId: id,
      title,
      format,
      reason,
      isException: entry?.exceptions.some((one) => one.anilistId === id) ?? false,
    });
    // First, because the season can tell about new members.
    const covered = listed && this.cover(anilistId, listed, this.known());
    const { members, lookup } = families.get(anilistId);
    return {
      anilistId,
      name: (entry && this.nameOf(entry)) ?? families.nameOf(anilistId) ?? titleOf(media),
      lookup,
      blockedBy: (await this.check([media])).get(anilistId) ?? null,
      shows: members.map((member) => describe(member, reasonOf(member, members))),
      inSeason: when
        ? {
            ...when,
            shows: (listed ?? []).flatMap((show) => {
              const reason = covered?.get(show.id);
              const { id, format } = show;
              const member = { id, title: titleOf(show), format, via: null, climbs: false };
              return reason === undefined ? [] : [describe(member, reason)];
            }),
          }
        : null,
      wider,
    };
  }

  /**
   * Which of these shows are blocked. It asks AniList nothing, but it can start
   * a lookup in the background, and it remembers new members of a franchise.
   *
   * @param matches What they are matched to, by AniList id, as far as it is known.
   * @throws StorageError if the block list can't be read.
   */
  async check(shows: AnichartMedia[], matches?: Known["matches"]): Promise<Map<number, BlockedBy>> {
    const { store, families, idMap } = this.services;
    const entries = store.getAll();
    const blocked = new Map<number, BlockedBy>();
    if (entries.length === 0) return blocked;
    await idMap.ready();
    families.keepFresh(entries.map(({ id }) => id));
    const known = this.known(matches);
    for (const entry of entries) {
      const { id, exceptions } = entry;
      const name = this.nameOf(entry);
      for (const [anilistId, reason] of this.cover(id, shows, known)) {
        const isException = exceptions.some((one) => one.anilistId === anilistId);
        if (!isException && !blocked.has(anilistId)) blocked.set(anilistId, { id, name, reason });
      }
    }
    return blocked;
  }

  /** The shows that belong to a franchise, each with the reason. */
  private cover(id: number, shows: AnichartMedia[], from: Known): Map<number, string> {
    const { families } = this.services;
    const { members: known, words } = families.get(id);
    const members = growFamily(known, shows, words);
    const all = [...members.values()];
    const knownIds = new Set(known.map((member) => member.id));
    families.learn(id, all.filter((member) => !knownIds.has(member.id)));

    const series = new Set(all.flatMap((member) => this.seriesOf(member.id, from.decisions) ?? []));
    return new Map(
      shows.flatMap((show) => {
        const member = members.get(show.id);
        if (member) return [[show.id, reasonOf(member, all)] as const];
        const own = this.seriesOf(show.id, from.decisions, from.matches?.get(show.id));
        return own !== undefined && series.has(own)
          ? [[show.id, "It is a season of the same series on TheTVDB."] as const]
          : [];
      })
    );
  }

  private known(matches?: Known["matches"]): Known {
    return { decisions: this.services.overrides.getAll(), matches };
  }

  /**
   * The series that a show is a season of, by what the user chose, the mapping, or
   * a certain match, since a new season often isn't related to the others yet.
   * Being one of its specials doesn't count: "Lupin vs Conan" is a special of
   * Conan's series, and would block all of that with Lupin.
   */
  private seriesOf(
    anilistId: number,
    decisions: Known["decisions"],
    match?: ShowMatch
  ): number | undefined {
    const chosen = decisions.get(anilistId);
    if (chosen) return chosen.state === "matched" ? regularSeries(chosen.target) : undefined;
    const mapped = this.services.idMap.get(anilistId);
    if (mapped?.tvdbId !== undefined) return mapped.season === 0 ? undefined : mapped.tvdbId;
    return match?.status === "matched" ? regularSeries(match.target) : undefined;
  }

  private getEntry(id: number): StoredBlock {
    const entry = this.services.store.getAll().find((one) => one.id === id);
    if (!entry) throw noSuchEntry();
    return entry;
  }

  /** The lookup finds a better name than the title of the show, unless the user has. */
  private nameOf({ id, name, hasOwnName }: StoredBlock): string {
    return (hasOwnName ? undefined : this.services.families.nameOf(id)) ?? name;
  }

  private widerThan({ id, hasDeclinedWider }: StoredBlock, entries: StoredBlock[]): WiderFranchise {
    const { families } = this.services;
    const none = { status: "complete" as const, franchise: null };
    if (hasDeclinedWider) return none;
    const wider = families.getWider(id);
    if (wider.status !== "complete" || !wider.franchise) return wider;
    const { anilistId } = wider.franchise;
    const isCovered = entries.some(
      (one) => one.id !== id && families.get(one.id).members.some((member) => member.id === anilistId)
    );
    return isCovered ? none : wider;
  }

  private describe(entry: StoredBlock, entries = this.services.store.getAll()): BlockEntry {
    const { id, createdAt, hasOwnName, exceptions } = entry;
    const { members, lookup } = this.services.families.get(id);
    const isException = (member: FamilyMember) =>
      exceptions.some(({ anilistId }) => anilistId === member.id);
    return {
      id,
      name: this.nameOf(entry),
      hasOwnName,
      createdAt: new Date(createdAt).toISOString(),
      lookup,
      showCount: members.filter((member) => !isException(member)).length,
      exceptions,
      wider: this.widerThan(entry, entries),
    };
  }

  private async getMedia(anilistId: number, signal: AbortSignal): Promise<AnichartMedia> {
    const media = await this.shows.get(anilistId, signal);
    if (!media) throw new HttpError(404, `AniList has no show with the id ${anilistId}.`);
    return media;
  }
}

const regularSeries = (target: MatchTarget) =>
  target.kind === "series" && target.season !== 0 ? target.tvdbId : undefined;

const noSuchEntry = () => new HttpError(404, "The block list has no such entry.");

const titleOf = ({ id, title }: Pick<AnichartMedia, "id" | "title">) => nameOf(title) ?? `AniList ${id}`;

/** What a show is to the one through which it got in. */
const REASONS: Partial<Record<string, string>> = {
  PREQUEL: "It is a prequel of",
  SEQUEL: "It is a sequel of",
  ALTERNATIVE: "It is another version of",
  SIDE_STORY: "It is a side story of",
  SPIN_OFF: "It is a spin-off of",
  SUMMARY: "It is a recap of",
  PARENT: "It is the main show of",
  PART: "It belongs to",
};

function reasonOf({ via }: FamilyMember, members: FamilyMember[]): string {
  if (!via) return "The franchise starts from this show.";
  const from = members.find(({ id }) => id === via.id)?.title ?? `AniList ${via.id}`;
  return `${REASONS[via.relation] ?? "It has the name of the franchise and is related to"} "${from}".`;
}
