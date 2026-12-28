<div align="center">

# 😼Animetarr

[![Maintenance](https://img.shields.io/badge/Maintained%3F-yes-blu.svg)](https://GitHub.com/Naereen/StrapDown.js/graphs/commit-activity)
[![TypeScript](https://badgen.net/badge/icon/typescript?icon=typescript&label)](https://typescriptlang.org)
[![Buymeacoffee](https://badgen.net/badge/icon/buymeacoffee?icon=buymeacoffee&label)](https://www.buymeacoffee.com/kariudo)

---

Pronoucned [ˈanimādər] like "Animator", you can query scheduled or historical anime releases and add them to your Sonarr instance, and movies to Radarr. This project was created for my own needs to assure correct matched and mapping of media flowing into my Plex instance from Sonarr by prematching new series against TheTVDB database.

</div>

## Screenshot

![screenshot](./.assests/screenshot.png)

## Usage (Docker)

Animetarr is available as a docker image and published to Docker Hub: `kariudo/animetarr:latest`, you will need to provide the required environment variables though.

```shell
$ docker run --name animetarr\
    -p 3000:3000/tcp \
    -v animetarr-data:/data \
    -e API_PORT=3000 \
    -e SONARR_API_BASE_URL="https://sonarr.home.host.local/api/v3" \
    -e SONARR_API_KEY="YOURSONARRAPIKEY" \
    -e SONARR_QUALITY_PROFILE_ID=3 \
    -e SONARR_BASE_PATH="/downloads/anime/"\
    -e PASSWORD="aLittleS3curity"\
    -d kariudo/animetarr:latest
```

`TVDB_API_KEY` is optional; add `-e TVDB_API_KEY="YOURTVDBKEY"` only if you want to use your own key (see [TVDB API key](#tvdb-api-key)).

### Movies and Radarr

Radarr is optional. Without it, movies are only listed. To match more of them and to add them, set these:

| Setting | |
|---|---|
| `RADARR_API_BASE_URL` | The address of Radarr with `/api/v3` at the end, such as `https://radarr.home.host.local/api/v3` |
| `RADARR_API_KEY` | From Settings > General in Radarr |
| `RADARR_QUALITY_PROFILE_ID` | The number of the quality profile for new movies |
| `RADARR_BASE_PATH` | The root folder for new movies, exactly as Radarr has it |
| `RADARR_MINIMUM_AVAILABILITY` | Optional: when Radarr starts to look for a movie. `announced`, `inCinemas` or `released`, which is the default |

If only some of the first four are set, the server names the others and stops.

### With Docker Compose

You can also just make a copy of the `docker-compose.template.yml` as `docker-compose.yml` to your desired location, then after updating the file with your API keys etc. you can start the container with `docker compose up`.

### Keeping your data

Animetarr keeps a small database, `animetarr.db`, in `/data`. Mount a volume there, or its contents are lost whenever the container is recreated, for example by an update. Without one Animetarr still works, but logs a warning at startup.

The compose template and the `docker run` example above already do this. To add it to an existing compose file, including one with other services in it, add these lines to the `animetarr` service, at the same level as `image:`:

```yaml
        volumes:
            - animetarr-data:/data
```

and these at the very end of the file, not indented. If the file already has a top-level `volumes:`, add only the second line, below it:

```yaml
volumes:
    animetarr-data:
```

Then run `docker compose up -d animetarr`.

To use a directory on the host instead, create it first and give it to uid 1000, the user that Animetarr runs as. Docker would otherwise create it as root, and Animetarr stops with an error if it can't write to a mounted directory:

```shell
$ mkdir animetarr-data
$ sudo chown 1000:1000 animetarr-data
```

```yaml
        volumes:
            - ./animetarr-data:/data
```

If you set `user:`, give the directory to that user instead. Use a local disk rather than a network share, which SQLite can't rely on. A read-only container (`read_only: true`) works as long as `/data` is mounted.

With rootless Podman, uid 1000 in the container is another user on the host, so use `podman unshare chown 1000:1000 animetarr-data` instead of `sudo chown`. If SELinux applies to your containers, as it does with Podman on Fedora, also write `:/data:Z`.

`DATA_DIR` changes the directory. You only need it when running without Docker, where the default is `data` in the current directory.

#### Backing up

Don't copy `animetarr.db` by itself while Animetarr is running: recent changes may still be in `animetarr.db-wal`. This saves a complete copy as `/data/backup.db` at any time, then copies it out of the container. Keep that copy somewhere else, in case the volume is lost. These commands need something mounted at `/data`, as described above:

```shell
$ docker exec animetarr node dist/data.js backup
$ docker cp animetarr:/data/backup.db .
```

To restore it, stop Animetarr first. Leave out the `docker cp` line if you want to use the `backup.db` that is still in `/data`:

```shell
$ docker stop animetarr
$ docker cp backup.db animetarr:/data/backup.db
$ docker run --rm --user 0 --volumes-from animetarr kariudo/animetarr:latest node dist/data.js restore
$ docker start animetarr
```

The backup is checked before anything is replaced, and every replaced database is kept next to it as `before-restore-<time>.db`. Delete those by hand once you no longer need them. If the replaced database was damaged, its log (`….db-wal`) is kept too and belongs with it. A restore needs free space for about two more copies of the database. If a restore is interrupted, or can't put a damaged database aside, it leaves a `before-restore-<time>.db.tmp`, perhaps with a `….db.tmp-wal`. That is a copy of the database from before: once Animetarr works again and you miss nothing, delete it. Use the same image as your container. If you changed `DATA_DIR`, add `-e DATA_DIR=…` to `docker run`. If SELinux applies to your containers, add `--security-opt label=disable`.

If the volume or the container was lost, first create them again and let Animetarr start once, so that there is a database that belongs to the right user. Then restore as above.

An older version of Animetarr refuses to open a database that a newer one has changed, so make a backup before you upgrade if you may want to go back.

### Signing in

You sign in with the `PASSWORD` setting, or with a [passkey](#passkeys) once you have added one. The browser then gets a cookie with a random token, and Animetarr's database a hash of that token. So a session outlasts a restart if you [keep your data](#keeping-your-data). It ends:

- when you sign out in the main menu,
- after 12 hours without use, or a week at most; with "Stay signed in", after 30 days without use, or a year at most,
- when you remove the passkey that it was started with,
- when you change `PASSWORD`, which signs out every device and turns off all passkeys.

After 10 wrong passwords in 15 minutes, a visitor has to wait. After 100 from all visitors together, everyone who isn't signed in yet has to. A restart clears the counts. An IPv6 network (a /56) counts as one visitor.

#### Passkeys

With a passkey you sign in with your fingerprint, your face or the PIN of your device. Browsers only allow that over HTTPS and at a domain name, not at an address such as `http://192.168.1.10:3000`. The certificate must be one that your browser trusts without a warning. If you have both, for example with a [reverse proxy](#behind-a-reverse-proxy), set `PUBLIC_URL` to the address at which you open Animetarr, without a path:

```yaml
            - PUBLIC_URL=https://animetarr.home.example.com
```

Then sign in with the password, open "Settings" in the main menu and add a passkey. Animetarr asks for the password again, so that nobody can add one in a browser that you left signed in. From then on the sign-in page also offers "Sign in with a passkey". You can add one for every device; a password manager may sync one to all of them.

The password always keeps working, also at other addresses. There, and without `PUBLIC_URL`, passkeys are not offered, and the settings page says why. For trying things out, `PUBLIC_URL=http://localhost:3000` works without HTTPS.

- **If the address changes:** passkeys belong to the host name in `PUBLIC_URL`. With another host name they stop working, also if only `animetarr.` in front changes, so sign in with the password, remove them and add new ones. Another port, with the same host name, doesn't matter.
- **If you lose a device:** remove its passkey in the settings, which also signs out every browser that signed in with it. A browser on that device that signed in with the password stays signed in until you change `PASSWORD`.
- **If someone else knew the password:** change `PASSWORD` and restart Animetarr. That signs out everyone and turns off every passkey, also any that they added. Remove the passkeys that you don't recognise in the settings, and add your own again, since Animetarr can't tell them apart. Never go back to the old password: the old passkeys, and sessions that haven't expired, would work again.
- **If no passkey works:** use the password. It is in the settings of your container, so whoever runs the server can't be locked out.

Passkeys are stored in the database, so they are lost with the container unless you [keep your data](#keeping-your-data). The settings page warns you about that. Animetarr only stores the public half of a passkey, which can't be used to sign in.

Passkeys that aren't registered are limited in the same way as wrong passwords, but counted separately. Registered ones never have to wait, so nobody can keep you from signing in with one.

#### Behind a reverse proxy

Use HTTPS if Animetarr can be reached from outside your network. A proxy such as Caddy can do that and pass plain HTTP on to Animetarr. The cookie is `Secure` whenever the browser uses HTTPS, and plain HTTP at the server's own address keeps working too.

But do name the proxy in `TRUSTED_PROXIES`. Without it, all visitors seem to come from the proxy and share the 10 attempts, so **anyone who can reach Animetarr through the proxy can keep you from signing in**, by entering wrong passwords. With it, every visitor is counted separately, and that takes many addresses instead of one. Browsers that are signed in already are never affected.

`TRUSTED_PROXIES` is a list of host names, IP addresses or networks such as `172.18.0.5/32`, separated by commas. In a compose file with a service called `caddy`, it is:

```yaml
            - TRUSTED_PROXIES=caddy
```

Animetarr then believes that proxy, and only it, when it says who a visitor is in the header `X-Forwarded-For`. So name only the proxy itself. If you also publish Animetarr's port, don't list the whole Docker network, because other connections can seem to come from the network's gateway. Anyone who is trusted can get around the limit by making up addresses.

#### In Home Assistant or another dashboard

Other sites can't show Animetarr in a frame, because they could trick you into clicking on something. To embed it in a dashboard, name the address of the dashboard in `FRAME_ANCESTORS`. For several, separate them by commas. An address has `https://` or `http://`, the full host name and the port if there is one, but no path.

For example, with Home Assistant at `https://ha.home.example.com` and Animetarr at `https://animetarr.home.example.com`, set this for Animetarr:

```yaml
            - FRAME_ANCESTORS=https://ha.home.example.com
```

Then add a "Webpage" dashboard in Home Assistant, or a card:

```yaml
type: iframe
url: https://animetarr.home.example.com
aspect_ratio: 100%
```

Browsers only keep you signed in inside a frame if both addresses belong to the same site:

| Dashboard | Animetarr | Works? |
| --- | --- | --- |
| `https://ha.home.example.com` | `https://animetarr.home.example.com` | Yes |
| `http://192.168.1.5:8123` | `http://192.168.1.5:3000` | Yes |
| `https://ha.example.com` | `https://animetarr.example.net` | No, those are two sites. The sign-in page offers to open Animetarr in its own tab. |
| `http://ha.home.example.com` | `https://animetarr.home.example.com` | No, as above: HTTP and HTTPS count as two sites. |
| `https://ha.home.example.com` | `http://192.168.1.5:3000` | No, browsers don't show HTTP pages inside HTTPS ones. |

Two different IP addresses are two sites as well, and so are two names like `ha.local` and `nas.local`.

Browsers usually don't allow [passkeys](#passkeys) in a frame, because the dashboard would have to permit them and Home Assistant doesn't. The sign-in page then offers to open Animetarr in a new tab. Sign in there with the passkey and go back to the dashboard, where you are now signed in too. This needs addresses of the same site, as above. If an app such as the one for a phone opens the link in another browser, that doesn't share the sign-in, so use the password there. If your dashboard can set the permissions of a frame, `allow="publickey-credentials-get"` lets it use passkeys directly.

#### Scripts

A script can send the password in base64 with every request instead of signing in:

```shell
$ curl -H "Authorization: Basic $(printf %s "$PASSWORD" | base64)" http://localhost:3000/series/ids
```

This works as it did before 3.0, except that wrong passwords are limited in the same way, though counted separately. `POST /auth`, which only told whether a password was right, no longer exists.

### Upgrading from 2.x

- You have to sign in again. The new UI deletes the password that the old one stored in your browser.
- Dashboards at another address, such as Home Assistant, can no longer show Animetarr in a frame, unless you [allow it](#in-home-assistant-or-another-dashboard) with `FRAME_ANCESTORS`.
- If you use a reverse proxy, set [`TRUSTED_PROXIES`](#behind-a-reverse-proxy).
- The button that marked a show as mismatched is gone, because matches can now be [corrected](#correcting-a-match). In the browser in which you marked shows, they need review once more: decide what they are, and the mark is gone.
- `GET /schedule/<year>/<season>` no longer exists. Use [`GET /seasons/<year>/<season>`](#the-api-for-seasons), which lists the same shows and more, in another format.
- To sign in with [passkeys](#passkeys), set `PUBLIC_URL`. This is optional.

### Upgrading from 2.1.1 or earlier

- The container now runs as the `node` user (uid 1000) instead of root. If you mount a settings file at `/app/.env`, that user must be able to read it. Otherwise, set `user:` in your compose file (or `--user` with `docker run`) to a user that can.
- If you override the container's command with `node .`, remove the override. The server is now at `dist/app.js`, and the image starts it by default.
- Settings are checked at startup. If one is missing or invalid, the server names it and stops. The variable names and the way a `.env` file is read have not changed.
- If `SONARR_QUALITY_PROFILE_ID` is not a whole number, the server starts with a warning, but series can't be added until you correct it.
- `SONARR_API_BASE_URL` must be the final address of Sonarr. A redirect to another host name or IP address, or from `https` to `http`, is no longer followed, because that would send your API key there. A redirect from `http` to `https` on the same host still works.

## Usage (Development/shell)

There are two components: the Server (nodejs server) and the UI (Angular web client). To run the development assets and/or debug:

Node.js 26 or later is required for both.

### Build the client UI

The server only starts once the UI has been built into `dist/ui`:

```shell
$ npm --prefix animetarr-ui ci
$ npm run build:ui
```

While developing, `npm --prefix animetarr-ui start` serves the UI at `http://localhost:4200` and reloads it on changes. It passes the API's requests on to a server at port 3000.

### Start the server

You will need to make your `.env` file to reflect your settings. You can start by copying the `.env.example` file to `.env` and entering your approparite values.

```shell
$ npm ci
$ npm run build
$ npm start
```

While developing, `npm run dev` runs the server from source and restarts it on changes.

### Checks

```shell
$ npm run lint
$ npm run typecheck
$ npm test
```

The UI has the same three: add `--prefix animetarr-ui`. All of them, both builds and a Docker build also run in CI for every pull request.

The UI takes the types of the API from the server, in `src/models/api.ts`, so there is only one copy of them.

### Releasing

`npm version <patch|minor|major>` runs the checks, then commits and tags the new version. It no longer pushes or publishes anything, so do that yourself afterwards:

```shell
$ git push --follow-tags
$ docker build -t kariudo/animetarr .
$ for tag in latest v2 v2.1 v2.1.1; do
    docker tag kariudo/animetarr "kariudo/animetarr:$tag"
    docker push "kariudo/animetarr:$tag"
  done
```

Replace the example tags with the new version's major, minor and full version. Always push all four, so that people pinned to a tag such as `v2` keep getting updates.

## Now what?

After launching the client in your browser (most likely from `localhost:3000`), you should be shown the current airing season of programming. Choose another season at the top; it is part of the address, so you can bookmark it. Press **Add** on a card to add this season of the series to Sonarr, together with the ones that come after it. For a second or later season, "Also get later seasons" can be turned off first. The arrow next to the button has all choices: this season and later ones, only this season, or all of them. Movies are added to Radarr, if that is set up. Shows that are already there say "In Sonarr" or "In Radarr". If Sonarr has the series but not this season of it, or doesn't monitor the season, the card says so, and you can add it. The button with the play symbol plays the trailer. With a magnifying glass instead, AniList has no trailer, and it leads to a search on YouTube.

A card also shows the score on AniList and how many of its users have the show on a list. The description is that of the whole series, from TheTVDB (or TMDB for a movie), since what AniList says about a later season often gives away the ones before. On an uncertain card, it is about the suggested series, to help you tell whether that is right. It can take until the next visit to appear; until then, for shows without a match, and for a first season of which TheTVDB says next to nothing, the text is AniList's. **More** opens the whole description, with AniList's own text folded up below it if that says something else, every title, the genres, the studio, when the next episode airs, and links to other sites.

Trailers come from YouTube, which is contacted when you play one, and not before. It then learns your IP address and the address of your Animetarr, such as `https://animetarr.home.example.com`, without which it refuses to play. The player is the one at `youtube-nocookie.com`. In a frame of Home Assistant, press play in the player itself. YouTube itself may not open from there, because of how it restricts its frames; use "Copy link" then.

The page starts with Japanese shows, the most popular on AniList first. [Finding shows](#finding-shows) tells how to see something else. How many shows need review, and how many could not be looked up, is counted above them.

The cloud at the top tells whether Sonarr and the other services can be used. Open it for the details, or to check again. While Sonarr or Radarr can't be used, nothing can be added to it, and the page says why.

The main menu has the light and dark themes, which follow your system unless you choose one, the settings with your [passkeys](#passkeys) and the [blocked franchises](#blocking-a-franchise), and an About page with the sources of the data and the licenses.

### Finding shows

The tabs divide a season into shows, web series, movies, shorts, OVAs and specials, and music videos. Web has what AniList calls an ONA: series that are released online first, which includes many made for streaming services. If you miss a show, look there, or search: the page points to the other tabs that have something. If the current tab has nothing, that includes shows from countries that are hidden. Shorts are series, also on the web, with episodes of less than 15 minutes. AniList often doesn't know the length long before a season starts, so until then a short can be under Shows. A show without a known format yet is under Shows. Each tab tells how many it has with the current search and filters.

The search looks at every title that AniList has and at the title on TheTVDB or TMDB, in any language and without regard to accents or punctuation. You can sort by popularity, trending, score, start date or title; shows without a value come last. The title is the one that the card shows.

**Filters** has the rest:

- **Produced in** Japan, China, Korea, or Taiwan and other countries. Only Japan is chosen at first. The page always says how many shows this hides, and "Show" next to it includes them for now. A show without a country counts as Japanese.
- **Match**: those that need review, that were not found, that could not be looked up, or that you have hidden or [blocked](#blocking-a-franchise).
- Genres (any of those that you choose), new titles or sequels, and the least score and popularity on AniList. Shows that have not aired rarely have a score, so asking for one hides them.
- **Hide what is already added** leaves out what Sonarr or Radarr has.
- **Also show what still airs from earlier seasons** adds shows that started in one of the four seasons before. AniList has to be asked for them, so it can take a minute or two.

The tab, the order, the countries and "Hide what is already added" are remembered on the server, so they are the same on every device. The search and the other filters are not, but all of it is in the address, so you can bookmark or share it. An address with choices in it wins over what is remembered, and doesn't change that.

### Matching

Every show of the season is listed. Animetarr works out what it is on TheTVDB, how sure that is from 0 to 100, and why. It tries these in turn:

1. **The community mapping** of AniList to TheTVDB ids, [Fribb/anime-lists](https://github.com/Fribb/anime-lists). Each id is checked against TheTVDB, and its season against the dates there. If they disagree, or TheTVDB can't be reached, the match is uncertain.
2. **The series of the show before it.** A second season is usually part of the same series. Its number has to be confirmed by the dates on TheTVDB.
3. **A search on TheTVDB** for its titles. Every result is scored by its titles, dates, country and genres.

A card with a certain match has the title from TheTVDB or TMDB, and the season. The title from AniList is used instead if the other one is not in Latin letters, and is shown as well if the season is not known, if two cards would look the same, or if AniList counts differently: another season, a part, or a show that is among the specials on TheTVDB. The button with three dots has the titles on AniList, a link to check the match, how sure it is and why, and lets you change it, hide the show or [block its franchise](#blocking-a-franchise). For a later season, "About this season" is there too, if AniList says more than which season it is, and "About this movie" for a movie that continues a story.

A match below 85 is uncertain. Such a card keeps the title from AniList, and says what the show may be and how sure that is. Press "Why?" to see the reasons. When you add such a show, you first choose or confirm what it is. A series that is certain can be uncertain in another way: for example, a short that is one of its specials, or a sequel whose season TheTVDB doesn't have yet. Shows that were not found, or could not be looked up, can't be added.

`MATCH_THRESHOLD` changes the 85, to a whole number from 1 to 100. In tests with several past seasons, everything that the search found at 85 or more was the right series, and the wrong ones scored 79 or less. So a lower value means fewer questions, but also wrong matches.

Matches that can't be fully trusted are held at 80 or less, so that they are uncertain at the default of 85: those that could not be checked against TheTVDB, specials, and sequels whose season is not known. A `MATCH_THRESHOLD` of 80 or lower therefore counts them as certain too, and they are added without asking. Keep it above 80 unless you want that.

Matches are kept in the database: for a day while a show is unmatched or uncertain, and for up to 30 days once it is certain. The mapping is downloaded from GitHub (about 1 MB) when Animetarr starts, and checked for changes once a day. Without it, everything else still works, but more shows will be uncertain.

OVAs, specials and shorts that belong to another show are usually among its specials on TheTVDB, or not there at all. They are always uncertain, unless they have a series or a season of their own that starts on the same day.

Movies are not on Sonarr, so they get a TMDB id from the mapping. It counts as certain if TheTVDB has a movie with the same title, year and TMDB id. If [Radarr is set up](#movies-and-radarr), it is asked about ids that TheTVDB doesn't confirm, and movies that the mapping doesn't have are searched for on TMDB by way of Radarr. A result is only certain with the same title and also the same date, or the same year and more that fits. One with the same title from another year, such as a remake, is not. If Radarr can't be reached, these movies are shown as an error and are tried again the next time. Without Radarr, movies that the mapping doesn't have are not looked up.

Music videos are not looked up.

### Correcting a match

If the guess on an uncertain card is right, press "Accept". That saves the match as the card shows it, and adds nothing yet. If the card says that the season is not known, you are asked for it when you add the show. "Undo" in the notice, or "Back to automatic" later, takes it back. Among those that need review, the card stays in its place until you leave the list. With a keyboard, the next one to accept gets the focus.

Otherwise, press "Fix match" on a card, or "Change match" behind its three dots if the match is certain. You can choose:

- another series that Animetarr has found, with the reasons for and against it,
- a series that you search for by its title, its id or the address of its page on TheTVDB,
- the season that the show is, or that it is not known,
- "Not on TheTVDB yet", for a show that can't be found because it isn't there,
- "Hide this show", for one that you don't want to see. It is then only listed under "Hidden", which "1 hidden" above the shows opens, and where you can show it again,
- "Back to automatic", which forgets what you chose.

This also works for movies. Searching for one by its title, or by its address on TMDB, needs [Radarr](#adding-to-radarr).

The correction is kept in the database (so keep the `/data` volume), and takes precedence over everything above.

The API does the same, for signed-in users and [scripts](#scripts):

- `GET /matches/<anilist id>/candidates?q=<search>` returns:
  - `current`, the current match with its reasons, and `currentSeries`, the series it points to (title, year, poster, status, link, seasons, whether it is in your library). For a movie, `currentMovie` has the same (without seasons) and `currentSeries` is null;
  - `candidates`, the series or movies that the matcher itself found, best first. They are given also when you chose the match, or hid the show or marked it as not listed, so that the dialog is useful when it is opened again;
  - `restores`, for a hidden show, what showing it again brings back, with its `series` or `movie`;
  - `search`, only if `q` is given: what TheTVDB finds. `q` is a title, an id of TheTVDB, the address of a movie on themoviedb.org, or that of a page of thetvdb.com, such as `https://thetvdb.com/series/sousou-no-frieren/seasons/official/2` (the season is only used in the order that Sonarr uses). A number such as `86` can be an id or a title, so the series with that id comes first, followed by those with that title. In an address, `/series/<name>` is looked up as the name of a page first, and as an id only if there is no such page.
  - Every candidate has a `kind`, `series` or `movie`. A movie has a `tmdbId` instead of a `tvdbId`, and no seasons. Its `image` and `status` are null if Radarr is not set up. At most 8 results are returned and `q` can have 200 characters. For a movie, `q` searches TMDB by way of Radarr, and a number can also be a TMDB id. Without Radarr, a title or a themoviedb.org address is answered with status 501 and the code `radarr-not-configured`; an id or an address of TheTVDB still works.
- `PUT /matches/<anilist id>` saves a decision, and returns the show as `/seasons` lists it but without `isContinuing`, which stays as it was, so that one card can be updated. With `?unless-decided=true`, a decision that is there already stays, and the show is returned with that one. The body is one of:
  - `{"state": "matched", "kind": "series", "tvdbId": 424536, "season": 2}`, with `"season": null` if the season is not known, or `0` for the specials. TheTVDB is asked whether the series and the season exist; if it can't be reached, nothing is saved.
  - `{"state": "matched", "kind": "movie", "tmdbId": 1234}`. If Radarr is set up, it is asked whether TMDB has the movie; if it can't say so, nothing is saved. Without Radarr, the id is stored as it is.
  - `{"state": "not-listed"}` for a show that TheTVDB doesn't have (yet), and `{"state": "hidden"}` for one that you don't want to see.
  - `{"state": "unhide"}` shows a hidden show again.
  - `{"state": "undo", "kind": "series", "tvdbId": 424536, "season": 2}` takes exactly that match back, and the show is matched automatically again. If something else was decided since, that stays. For a movie, send its `kind` and `tmdbId`.
- `DELETE /matches/<anilist id>` goes back to matching automatically, and returns the show with its new match.

Hiding a show keeps what you had decided for it (a match, or that it is not listed), as `restores` in the answer, and `unhide` brings it back. Choosing another match forgets it.

```sh
AUTH="Authorization: Basic $(printf %s 'YOUR_PASSWORD' | base64)"
curl -H "$AUTH" 'http://localhost:3000/matches/154587/candidates?q=frieren'
curl -H "$AUTH" -X PUT -H 'Content-Type: application/json' \
  -d '{"state":"matched","kind":"series","tvdbId":424536,"season":1}' \
  http://localhost:3000/matches/154587
curl -H "$AUTH" -X DELETE http://localhost:3000/matches/154587
```

### Blocking a franchise

To never see a franchise again, in this season or any other, block it. That covers its seasons, movies, specials, recaps, spin-offs and remakes. Blocking only changes what is listed. Nothing is ever changed or removed in Sonarr or Radarr.

Press the button with three dots on the card of one of its shows, and choose "Never show this franchise". A dialog tells how many shows that covers and which of them are in the season. If the show is only a part of something larger, you can choose to block all of that. AniList can take a minute to say what belongs to a franchise. You need not wait: if there turns out to be more, the settings offer to block that as well.

The shows then leave every tab at once. "2 blocked" above the others lists those of the current tab, each with the reason. There you can show a single one all the same, or unblock the franchise. The settings have the whole list, how far each franchise is known, and the shows that you still want to see.

An entry starts from one show, and covers what AniList relates to it, over any number of steps:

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

```sh
curl -H "$AUTH" 'http://localhost:3000/blocks/preview?anilistId=21&year=2026&season=fall'
curl -H "$AUTH" -X POST -H 'Content-Type: application/json' -d '{"anilistId":21}' http://localhost:3000/blocks
curl -H "$AUTH" -X PUT http://localhost:3000/blocks/21/exceptions/141902
```

### The API for seasons

`GET /seasons/2026/fall` returns everything of a season in one list. The UI does its searching, filtering and sorting itself.

- `media.category` is `series`, `web-series`, `ova`, `movie`, `short`, `special`, `music`, or `unknown` for shows that were announced without a format. A short is anything but a movie with episodes of less than 15 minutes.
- `media.continuity` is `new`, `sequel` or `spin-off`. `media.countryOfOrigin` and `media.source` are AniList's.
- `?continuing=true` adds the shows that started in one of the four seasons before and still go on, with `isContinuing: true`. Shows that have been on for longer are left out.
- `blockedBy` tells which entry of the [block list](#blocking-a-franchise) covers the show, or is null.
- `inLibrary` tells whether a series is in Sonarr or a movie in Radarr. `librarySeason` tells whether Sonarr has the season that the show is: `monitored`, `not-monitored` (also if the whole series isn't monitored), `not-listed`, or `awaited` if it isn't listed yet but Sonarr will monitor it once it is, since it follows the series. `libraryMovie` tells whether Radarr has `downloaded` a movie, or else whether it is `monitored` or `not-monitored`. They are null if that is not known. A show whose season is not known is `monitored` if Sonarr monitors every season but the specials, and new ones.
- `library` (Sonarr), `movieLibrary` (Radarr), `music` and `continuing` have a `status` of `ok`, or `error` with a `message` if that part could not be read. The rest is returned all the same. Without `?continuing=true`, the status of `continuing` is `not-requested`. Without Radarr, that of `movieLibrary` is `not-configured`.

What the UI remembers is at `GET /preferences`. `PATCH /preferences` changes only what it is sent, such as `{"sort": "title", "countries": ["jp", "kr"]}`. `tab` is `shows`, `web`, `movies`, `shorts`, `extras` or `music`; `sort` is `popularity`, `trending`, `score`, `start` or `title`; `countries` has at least one of `jp`, `cn`, `kr` and `other`; and `hideAdded` is `true` or `false`.

### Adding to Sonarr

The "Add" button of the UI adds the season that the show is, has Sonarr search for it, and gets later seasons too. If it isn't known which season that is, or if it is one of the specials, you are asked what to add. The UI also offers later seasons that have already aired, and to wait for a season that TheTVDB doesn't have yet. Sonarr can only do that by getting every later season too, so the button says so if you chose otherwise. While it waits, the card says so, and "Look again" asks TheTVDB for the season.

For scripts, `POST /series` takes a `tvdbId` and one of these:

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

### Adding to Radarr

`POST /movies` with `{"tmdbId": 916224}` adds a movie to Radarr, monitored, and has Radarr search for it. The answer has a `message` and an `outcome`:

- `added`: Radarr is searching for it.
- `waiting`: it was added but is not available yet, as `RADARR_MINIMUM_AVAILABILITY` defines it. Radarr looks for it once it is.
- `unchanged`: it was in Radarr already. Nothing about it is changed and no search is started.

If it can't be added, the answer has a `code`: `radarr-not-configured` (501), `movie-not-found` (404), `movie-refused` (422, with Radarr's reason), or `movie-unmonitored` (409) for one that is in Radarr without being monitored or downloaded, which you can only change in Radarr. If Radarr's answer is lost, Animetarr looks whether the movie was added, and says so if it can't tell.

### Connection status

`GET /status` tells whether Sonarr, Radarr, TheTVDB and AniList can be used, and why not. For Sonarr it also checks that `SONARR_QUALITY_PROFILE_ID` and `SONARR_BASE_PATH` exist there, and the same for Radarr, which is `not-configured` without its settings. The result is kept for a minute; `GET /status?refresh=true` checks again, at most every 10 seconds. TheTVDB and AniList are not asked anything for this: their status is how the last request to them went, if that was within the last hour. If TheTVDB rejected your own key, the reason says so, although the built-in key still works. The UI shows it at the top.

### Wrong and missing matches

The names of series and movies are in English if TheTVDB has an English translation or alias, and otherwise in the original language. If a show has the wrong series or none, TheTVDB often lacks its English or romaji title. You can add it there as a translation or an alias, and matches tend to be right within a day. So help the community, and help yourself and add missing data.

## TVDB API key

Animetarr ships with its own public TheTVDB application key, so no setup is needed. If you have your own TheTVDB v4 key (for example a subscriber key), set `TVDB_API_KEY` to use it instead, and optionally `TVDB_PIN` for subscriber PINs. If TheTVDB rejects your configured key, Animetarr logs a warning and falls back to the built-in key. Other projects should request their own key from TheTVDB.

## Where does the data come from?

The shows of each season, with their titles, descriptions and images, come from the AniList GraphQL API. The descriptions of whole series come from TheTVDB, and those of movies from TMDB. Your browser loads the covers from AniList and, when you correct a match, the posters from TheTVDB. TheTVDB has the series, seasons and dates that they are matched to, since that is what Sonarr uses.

The mapping between the two contains information from [anime-lists](https://github.com/Fribb/anime-lists) by Fribb, which is made available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). The license covers the copy in Animetarr's database and the few entries in `src/testing/fixtures` too.

<img src="https://www.thetvdb.com/images/attribution/logo2.png" height="100px" alt="TheTVDB">

If Radarr is set up, the titles, dates and posters of movies come from [TMDB](https://www.themoviedb.org) by way of Radarr. This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.

If you have the time or find any issues, please help contribute to their database by correcting issues and [filling in any missing information](https://www.thetvdb.com/points) you find.
