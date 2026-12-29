# The API

Everything that the UI does goes through this API, and scripts can use it too. It isn't versioned separately: what changes is in the release notes.

| Request | |
|---|---|
| `GET /version` | The version, without signing in |
| `GET /seasons/<year>/<season>` | [The shows of a season](#seasons), with their matches |
| `GET /matches/<anilist id>/candidates`, `PUT` and `DELETE /matches/<anilist id>` | [Correcting a match](#matches) |
| `GET /series`, `/series/ids`, `/series/library`, `POST /series`, `GET` and `DELETE /series/<tvdb id>` | [Series in Sonarr](#series) |
| `POST /movies` | [Movies in Radarr](#movies) |
| `GET /blocks`, `/blocks/preview`, `POST /blocks`, … | [The block list](#block-list) |
| `GET` and `PATCH /preferences` | [What the UI remembers](#preferences) |
| `PUT` and `DELETE /suggestions/dismissed/<anilist id>` | [Not for me](#suggestions) |
| `GET /status` | [Whether the services can be used](#status) |

The rest (`/auth/…`, `/passkeys` and `/support/…`) is only for the UI.

## Signing in

Send the password in base64 with every request:

```shell
$ AUTH="Authorization: Basic $(printf %s 'YOUR_PASSWORD' | base64)"
$ curl -H "$AUTH" http://localhost:3000/series/ids
```

There is no user name: it is only the password that is encoded. After 10 wrong ones in 15 minutes, requests from that address are answered with 429 until the time is over. They are counted separately from those on the sign-in page.

An error is answered with a `message`, and with a `code` where a script may want to tell cases apart. The examples below use `$AUTH` from above.

## Seasons

`GET /seasons/2026/fall` returns everything of a season in one list. The UI does its searching, filtering and sorting itself.

- `media.category` is `series`, `web-series`, `ova`, `movie`, `short`, `special`, `music`, or `unknown` for shows that were announced without a format. A short is anything but a movie with episodes of less than 15 minutes.
- `media.continuity` is `new`, `sequel` or `spin-off`. `media.countryOfOrigin` and `media.source` are AniList's.
- `?continuing=true` adds the shows that started in one of the four seasons before and still go on, with `isContinuing: true`. Shows that have been on for longer are left out.
- `blockedBy` tells which entry of the [block list](#block-list) covers the show, or is null.
- `inLibrary` tells whether a series is in Sonarr or a movie in Radarr. `librarySeason` tells whether Sonarr has the season that the show is: `monitored`, `not-monitored` (also if the whole series isn't monitored), `not-listed`, or `awaited` if it isn't listed yet but Sonarr will monitor it once it is, since it follows the series. `libraryMovie` tells whether Radarr has `downloaded` a movie, or else whether it is `monitored` or `not-monitored`. They are null if that is not known. A show whose season is not known is `monitored` if Sonarr monitors every season but the specials, and new ones.
- `listing` tells how old AniList's list of the season is: `fetchedAt`, and `refreshError` if it could not be renewed since. A stored list is returned at once. If it is old, a new one is fetched in the background, and returned the next time: after 12 hours for this season and the next, a day for those further ahead, a week for those that ended within a year, and 30 days for older ones.
- `library` (Sonarr), `movieLibrary` (Radarr), `music` and `continuing` have a `status` of `ok`, or `error` with a `message` if that part could not be read. The rest is returned all the same. Without `?continuing=true`, the status of `continuing` is `not-requested`. Without Radarr, that of `movieLibrary` is `not-configured`.

### Suggestions

With the preference `suggestions`, `GET /seasons` also tells how well each show fits what is in Sonarr and Radarr. [How suggestions work](suggestions.md) has the method. It is off at first, and then neither field is there.

- `suggestion` of a show has a `score` from 0 to 100, up to three `reasons`, and `isDismissed`. It is missing for shows that the library has already or will get, for hidden and blocked ones, and for music videos. A show whose series is in Sonarr without this season has one.
- `suggestions` of the season has a `status`:
  - `ready`, with the `libraryCount`: how many anime of the library this is based on.
  - `preparing`, with `known` of `total` shows looked up, `libraryCount`, and the `problem` if AniList could not be asked. The shows have a `suggestion` once half of the library is known, which can still change. Load the season again later for the rest.
  - `not-enough`, with the `libraryCount` and how many are `needed`. No show has a `suggestion` then.
  - `unavailable`, with a `message`, if Sonarr can't be read, or it is not known which anime it has. No show has one either. If only Radarr can't be read, its movies are left out.

`PUT /suggestions/dismissed/<anilist id>` remembers that a show is not for you, and `DELETE` takes that back. Both answer 204, also if nothing changes. The show stays listed with its `suggestion`, with `isDismissed: true`, so leave it out of what you suggest. Other shows are rated as before.

```shell
curl -H "$AUTH" -X PATCH -H 'Content-Type: application/json' -d '{"suggestions":true}' http://localhost:3000/preferences
curl -H "$AUTH" -X PUT http://localhost:3000/suggestions/dismissed/154587
```

## Preferences

What the UI remembers is at `GET /preferences`. `PATCH /preferences` changes only what it is sent, such as `{"sort": "title", "countries": ["jp", "kr"]}`. `tab` is `shows`, `web`, `movies`, `shorts`, `extras` or `music`; `sort` is `popularity`, `trending`, `score`, `start`, `title` or `suggested`; `countries` has at least one of `jp`, `cn`, `kr` and `other`; `hideAdded` and `suggestions` are `true` or `false`; and `hiddenTabs` has the tabs that are not shown, which can't be all of them. The server only remembers `sort`: it doesn't sort anything, and `suggested` needs `suggestions`.

## Matches

[Correcting a match](../README.md#correcting-a-match) in the UI does the same.

- `GET /matches/<anilist id>/candidates?q=<search>` returns:
  - `current`, the current match with its reasons, and `currentSeries`, the series it points to (title, year, poster, status, link, seasons, whether it is in your library). For a movie, `currentMovie` has the same (without seasons) and `currentSeries` is null;
  - `candidates`, the series or movies that the matcher itself found, best first. They are given also when you chose the match, or hid the show or marked it as not listed, so that the dialog is useful when it is opened again;
  - `restores`, for a hidden show, what showing it again brings back, with its `series` or `movie`;
  - `search`, only if `q` is given: what TheTVDB finds. `q` is a title, an id of TheTVDB, the address of a movie on themoviedb.org, or that of a page of thetvdb.com, such as `https://thetvdb.com/series/sousou-no-frieren/seasons/official/2` (the season is only used in the order that Sonarr uses). A number such as `86` can be an id or a title, so the series with that id comes first, followed by those with that title. In an address, `/series/<name>` is looked up as the name of a page first, and as an id only if there is no such page.
  - Every candidate has a `kind`, `series` or `movie`. A movie has a `tmdbId` instead of a `tvdbId`, and no seasons. Its `image` and `status` are null if Radarr is not set up. At most 8 results are returned and `q` can have 200 characters. For a movie, `q` searches TMDB by way of Radarr, and a number can also be a TMDB id. Without Radarr, a title or a themoviedb.org address is answered with status 501 and the code `radarr-not-configured`; an id or an address of TheTVDB still works.
- `PUT /matches/<anilist id>` saves a decision, and returns the show as `/seasons` lists it but without `isContinuing`, which stays as it was, so that one card can be updated. With `?unless-decided=true`, a decision that is there already stays (except that a season can be added to a series that was chosen without one), and the show is returned with that one. The body is one of:
  - `{"state": "matched", "kind": "series", "tvdbId": 424536, "season": 2}`, or `0` for the specials. `"season": null` only settles the series: Animetarr keeps looking for the season in it, and the match has that season once it is found, with `needs-review` if it is only likely. If the show had a season of that series, or one was suggested, that one is not used or offered again, unless you go back to matching automatically or choose it. With `?unless-decided=true`, which accepts a match as it is, no season is ruled out. What Animetarr has found itself, as the match or one of its `candidates` with the same season, is saved at once. For anything else, TheTVDB is asked whether the series and the season exist; if it can't be reached, nothing is saved.
  - `{"state": "matched", "kind": "movie", "tmdbId": 1234}`. A movie that Animetarr has found is saved at once too. For any other, Radarr is asked whether TMDB has it, if it is set up; if it can't say so, nothing is saved. Without Radarr, the id is stored as it is.
  - `{"state": "not-listed"}` for a show that TheTVDB doesn't have (yet), and `{"state": "hidden"}` for one that you don't want to see.
  - `{"state": "unhide"}` shows a hidden show again.
  - `{"state": "undo", "kind": "series", "tvdbId": 424536, "season": 2}` takes exactly that match back, and the show is matched automatically again. If something else was decided since, that stays. With `"keepSeries": true`, only the season is taken back, and it is looked for again in that series. For a movie, send its `kind` and `tmdbId`.
- `DELETE /matches/<anilist id>` goes back to matching automatically, and returns the show with its new match.

Hiding a show keeps what you had decided for it (a match, or that it is not listed), as `restores` in the answer, and `unhide` brings it back. Choosing another match forgets it.

```shell
curl -H "$AUTH" 'http://localhost:3000/matches/154587/candidates?q=frieren'
curl -H "$AUTH" -X PUT -H 'Content-Type: application/json' \
  -d '{"state":"matched","kind":"series","tvdbId":424536,"season":1}' \
  http://localhost:3000/matches/154587
curl -H "$AUTH" -X DELETE http://localhost:3000/matches/154587
```

## Block list

[Blocking a franchise](../README.md#blocking-a-franchise) only changes what is listed. An entry starts from one show, and covers what AniList relates to it, over any number of steps:

- prequels, sequels, alternative versions, side stories, spin-offs and summaries, and the main show if you start from one of its parts;
- a show related as "other" or "character", but only if it names a show of the franchise as its parent, or has the words in its title that most titles of the franchise share. So a crossover movie of Precure is covered, but Toriko is not covered by One Piece because of an episode with both;
- another season of the same series on TheTVDB, for new seasons that AniList does not relate yet.

A crossover such as "Lupin vs Conan" is covered by either of the two, but does not join them. If you start from a crossover, only that is covered, so look at the preview first.

Some shows are only loosely related to the rest of their franchise, often the current season: starting from Pokémon Horizons covers 33 shows, and from the older series 134. The preview then has the whole franchise as `wider`, but nothing more is blocked unless you ask for that.

AniList is asked in the background, with up to 50 shows per request: 1 to 17 requests in tests with 26 franchises. Seasons and the franchise of a preview go first: the lookups for the list only start while fewer than 12 of the 25 requests that AniList gets a minute are used, and those for the larger franchise of a preview while fewer than 17 are, but at least one a minute does. Removing an entry ends its lookup. New shows are recognised by what their season says about them, and each franchise is looked up again after a week. Blocked shows are not looked up on TheTVDB. The list can have 200 entries.

- `GET /blocks` lists the `entries`. Each has an `id` (the AniList id of the show that it starts from), a `name`, `hasOwnName`, `showCount`, its `exceptions`, `wider`, and `lookup`, whose `status` is `looking-up`, `complete`, or `error` with a `message`. Until it is `complete`, only a part may be covered. A lookup that failed is tried again after 5 minutes. If a complete one can't be renewed after a week, it stays `complete`, with the reason as `refreshError` and the date of the last success as `checkedAt`.
- `GET /blocks/preview?anilistId=21` returns the `shows` that an entry would cover, each with the `reason`. With `&year=2026&season=fall`, `inSeason` has those of that season. It loads the show and the season first, and then waits up to 8 seconds for the lookup; if `lookup` still says `looking-up`, ask again.
  - `wider` is the franchise that the show is only a part of: `{"status": "complete", "franchise": {"anilistId": 481, "name": "Yu-Gi-Oh!", "showCount": 22, "moreCount": 21}}`. `moreCount` tells how many of them the show's own franchise lacks. To block that, `POST` its `anilistId`. `franchise` is null if there is none, or if the show is a crossover of several. This is looked up after the show's own franchise, and can take a minute if AniList is busy, so ask again while its `status` is `looking-up`. It can also be `error`, with a `message`.
- `POST /blocks` with `{"anilistId": 21}` adds an entry, and answers at once. Without a `"name"`, the entry is called like the oldest series of the franchise, once that is known, or only what its titles share: "Dragon Ball" for "Dragon Ball Super: Beerus". `"replaces": <id>` removes that entry in the same step, and the new one keeps its exceptions. If an entry covers the show already, that one is returned instead, with status 200 instead of 201.
- `DELETE /blocks/<id>` removes an entry.
- `DELETE /blocks/<id>/wider` declines the larger franchise for good. An entry has the same `wider` as the preview, looked up in the background after everything else. Its `franchise` is null if another entry covers it, or if it was declined.
- `PUT /blocks/<id>/exceptions/<anilist id>` lists one show of the franchise all the same, and `DELETE` takes that back. Both return the entry.

`GET /seasons` still has the blocked shows, with `blockedBy`: the `id` and `name` of the entry, and the `reason`. It is null for all others. Their `match` and `inLibrary` are what is known without asking TheTVDB: your own choice, a match from before, or the mapping. Otherwise `inLibrary` is null.

```shell
curl -H "$AUTH" 'http://localhost:3000/blocks/preview?anilistId=21&year=2026&season=fall'
curl -H "$AUTH" -X POST -H 'Content-Type: application/json' -d '{"anilistId":21}' http://localhost:3000/blocks
curl -H "$AUTH" -X PUT http://localhost:3000/blocks/21/exceptions/141902
```

## Series

`GET /series/ids` lists the TheTVDB ids of the series in Sonarr, and `GET /series` all that Sonarr says about them.

`POST /series` takes a `tvdbId` and one of these:

| Request | A series that is new in Sonarr | A series that is there already |
|---|---|---|
| `"season": 2` | Added with season 2 monitored and searched, and the later seasons monitored. | Season 2 is monitored and searched too. |
| `"allSeasons": true` | Added with every season monitored and searched, and later ones monitored as they appear. | Every season that isn't monitored yet is monitored and searched. |
| neither | As `allSeasons`. | Refused. |

**Later seasons.** Whoever adds a season usually wants the next ones too, so Sonarr also monitors the seasons after it that have not aired yet, and every season that TheTVDB lists from then on. Seasons that have aired are not added, since that could download a lot. They are in the reply as `releasedLaterSeasons`, so that you can add them one by one. `knownSeasons` has every season that Sonarr has now, and whether it monitors them. A season without dates counts as not aired if it comes after all that have, unless it has several episodes in a series that has ended.

- `"laterSeasons": false` adds only the season itself. That is also the default for the specials.
- A series that is there already keeps its own setting, Monitor New Seasons, unless you send `"laterSeasons": true`. If it follows later seasons already, but one that has not aired is unmonitored, that stays so, since it may be on purpose. The reply says so, and has `"offerLaterSeasons": true`.
- If Sonarr is too busy to look at a new series after adding it, the reply also has `"offerLaterSeasons": true`. Send the request again with `"laterSeasons": true` to finish.
- When Sonarr finds new episodes that aired within the last 14 days in a monitored season, it searches for them by itself. So for a series that is followed, a season that TheTVDB lists late may be downloaded right away.
- Sonarr's setting has no lower limit: if TheTVDB lists an earlier season for the first time, that is monitored too. Specials never are. Sonarr 3 doesn't have the setting, and always monitors new seasons.

In a series that is there already, nothing else changes: not its other seasons, tags, quality profile or folder. All episodes of the seasons that are added become monitored. As with the search button in Sonarr, a search can also replace files that you already have, if the quality profile allows upgrades.

Some cases need more:

- **Specials** (`"season": 0`) also need `"confirmSpecials": true`, since season 0 holds every special of the series. `allSeasons` leaves them out.
- **A season that Sonarr doesn't have yet** is refused, and nothing is added. With `"waitForSeason": true`, Sonarr monitors it once TheTVDB lists it. Sonarr can't wait for just one season, so this monitors every new one. For a series that is there already, also send `"laterSeasons": true`.
- **A series that isn't monitored in Sonarr** is refused, because Sonarr would download nothing. Monitoring it could start downloads for its other seasons, so that is up to you.
- **A series that may have been deleted in Sonarr** is added again, unless you send `"onlyExisting": true`. Then the answer is 409 with the code `series-not-in-library`. That is also the answer to any request if the series is deleted while Animetarr is changing it.
- **Searching again:** a season that is monitored already is not searched, unless you send `"searchAgain": true`.

Animetarr waits for Sonarr to finish what it is doing with the series, and often has it update the series from TheTVDB first, because Sonarr rarely looks for new seasons of a series that has ended. So a request can take half a minute or more. If it takes too long, you are asked to try again. For a series that is there already, that can happen for as long as Sonarr updates its whole library.

`GET /series/library` lists the seasons of every series in Sonarr, which of them are monitored, and whether new ones will be (`monitorNewItems`).

### Removing a series

`GET /series/<tvdb id>` tells what one series in Sonarr has: `title`, `seasonCount` (without the specials), `fileCount` and `sizeOnDisk` in bytes. The numbers are null if Sonarr doesn't say. If the series is not in Sonarr, the answer is 404 with the code `series-not-in-library`.

`DELETE /series/<tvdb id>` removes the whole series, with all its seasons and its settings in Sonarr. It is not put on Sonarr's list of exclusions, so it can be added again.

- **The files are kept**, unless you send `?deleteFiles=true`. Sonarr then deletes the folder of the series with everything in it, or moves it to its recycle bin if one is set up. Anything but `true` or `false`, and any other parameter, is answered with 400, and nothing is removed.
- The answer has a `message` and an `outcome`: `removed`, or `already-gone` if the series was not in Sonarr any more. An earlier attempt, whose answer was lost, may have removed it.
- `files` is `kept`, or `deleting` if Sonarr was told to delete them. Sonarr does that by itself and doesn't tell whether it worked. It is `unknown` if they were to be deleted, but Sonarr's answer was lost, and always for `already-gone`.

Animetarr looks the series up right before it removes it, and looks again afterwards. It never sends the request to Sonarr twice. If Sonarr's answer is lost and the series is still there, or that can't be checked, the error has the code `outcome-unknown`: look in Sonarr before you try again. Any other error means that the series was not removed.

```shell
curl -H "$AUTH" http://localhost:3000/series/424536
curl -H "$AUTH" -X DELETE 'http://localhost:3000/series/424536?deleteFiles=false'
```

## Movies

`POST /movies` with `{"tmdbId": 916224}` adds a movie to Radarr, monitored, and has Radarr search for it. The answer has a `message` and an `outcome`:

- `added`: Radarr is searching for it.
- `waiting`: it was added but is not available yet, as `RADARR_MINIMUM_AVAILABILITY` defines it. Radarr looks for it once it is.
- `unchanged`: it was in Radarr already. Nothing about it is changed and no search is started.

If it can't be added, the answer has a `code`: `radarr-not-configured` (501), `movie-not-found` (404), `movie-refused` (422, with Radarr's reason), or `movie-unmonitored` (409) for one that is in Radarr without being monitored or downloaded, which you can only change in Radarr. If Radarr's answer is lost, Animetarr looks whether the movie was added, and says so if it can't tell.

## Status

`GET /status` tells whether Sonarr, Radarr, TheTVDB and AniList can be used, and why not. For Sonarr it also checks that `SONARR_QUALITY_PROFILE_ID` and `SONARR_BASE_PATH` exist there, and the same for Radarr, which is `not-configured` without its settings. The result is kept for a minute; `GET /status?refresh=true` checks again, at most every 10 seconds. TheTVDB and AniList are not asked anything for this: their status is how the last request to them went, if that was within the last hour. If TheTVDB rejected your own key, the reason says so, although the built-in key still works. `dataLifetime` tells how long saved data lasts: `lasting` with a volume, `container` until the container is recreated, or `process` until the server stops.
