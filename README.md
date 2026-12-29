<div align="center">

# 😼Animetarr

[![TypeScript](https://badgen.net/badge/icon/typescript?icon=typescript&label)](https://typescriptlang.org)
[![Buymeacoffee](https://badgen.net/badge/icon/buymeacoffee?icon=buymeacoffee&label)](https://www.buymeacoffee.com/kariudo)

Pronounced [ˈanimādər], like "animator".

</div>

Animetarr lists the anime of every season, past, current or announced, and adds what you choose to Sonarr, and movies to Radarr. It finds out which series, and which season of it, a show is on TheTVDB. So Sonarr gets the right one, and your media server too.

![A season with its shows, tabs and filters](./.assests/season.webp)

- **[Quick start](#quick-start)** · [Settings](#settings) · [Upgrading](#upgrading-from-2x) · [Troubleshooting](#troubleshooting)
- **Using it:** [Adding shows](#adding-shows) · [Finding shows](#finding-shows) · [Suggestions](#suggestions) · [Movies and Radarr](#movies-and-radarr) · [Correcting a match](#correcting-a-match) · [Blocking a franchise](#blocking-a-franchise) · [Themes](#themes)
- **Running it:** [Keeping your data](#keeping-your-data) · [Backups](#backing-up-and-restoring) · [HTTPS](#https-and-reverse-proxies) · [Passkeys](#passkeys) · [Home Assistant](#home-assistant-and-other-dashboards)
- **More:** [API for scripts](docs/api.md) · [How matching works](docs/matching.md) · [Development](docs/development.md) · [Where the data comes from](#where-the-data-comes-from)

## Quick start

You need Docker with Compose, and Sonarr.

1. Save this as `docker-compose.yml`, or add the service to a file that you have. [`docker-compose.template.yml`](docker-compose.template.yml) is the same with every optional setting.

   ```yaml
   services:
       animetarr:
           container_name: animetarr
           image: 'kariudo/animetarr:latest'
           restart: unless-stopped
           ports:
               - '3000:3000/tcp'
           environment:
               - PASSWORD=aLittleS3curity
               - SONARR_API_BASE_URL=https://sonarr.home.example.com/api/v3
               - SONARR_API_KEY=YOURSONARRAPIKEY
               - SONARR_QUALITY_PROFILE_ID=3
               - SONARR_BASE_PATH=/downloads/anime/
           # Keeps your data when the container is recreated, e.g. by an update.
           volumes:
               - animetarr-data:/data

   volumes:
       animetarr-data:
   ```

2. Choose a `PASSWORD`, and enter the values of your Sonarr:
   - `SONARR_API_BASE_URL` is the address of Sonarr with `/api/v3` at the end. It is used from inside the container, so `localhost` doesn't work. If Sonarr is a service in the same Compose file, it is `http://sonarr:8989/api/v3`.
   - `SONARR_API_KEY` is in Sonarr under Settings > General.
   - `SONARR_QUALITY_PROFILE_ID` is a number that Sonarr doesn't show. Open `https://sonarr.home.example.com/api/v3/qualityprofile?apikey=YOURSONARRAPIKEY` in your browser, and take the `id` next to the `name` of the profile.
   - `SONARR_BASE_PATH` is a root folder, exactly as Sonarr has it under Settings > Media Management.
3. Run `docker compose up -d`.
4. Open `http://<your server>:3000` and sign in with the password. The cloud at the top tells whether Sonarr can be used, and what is wrong if not.

To update, run `docker compose pull` and then `docker compose up -d`.

To try changes before they are released, use `kariudo/animetarr:beta` instead of `latest`. It is updated with every change, and can break. [Make a backup](#backing-up-and-restoring) first: `latest` can't always open a database that a beta has changed. To go back, you then restore the backup, or wait for the next release.

<details>
<summary>Without Compose</summary>

```shell
$ docker run -d --name animetarr --restart unless-stopped \
    -p 3000:3000/tcp \
    -v animetarr-data:/data \
    -e PASSWORD="aLittleS3curity" \
    -e SONARR_API_BASE_URL="https://sonarr.home.example.com/api/v3" \
    -e SONARR_API_KEY="YOURSONARRAPIKEY" \
    -e SONARR_QUALITY_PROFILE_ID=3 \
    -e SONARR_BASE_PATH="/downloads/anime/" \
    kariudo/animetarr:latest
```

</details>

## Settings

They are environment variables. You can also mount a file with them at `/app/.env`; [`.env.example`](.env.example) shows its format. A variable of the container wins over the file. If a setting is missing or invalid, Animetarr names it in its log and stops.

| Setting | | What it is |
|---|---|---|
| `PASSWORD` | **Required** | What you sign in with |
| `SONARR_API_BASE_URL` | **Required** | The address of Sonarr, with `/api/v3` at the end |
| `SONARR_API_KEY` | **Required** | From Settings > General in Sonarr |
| `SONARR_QUALITY_PROFILE_ID` | **Required** | The number of the quality profile for new series |
| `SONARR_BASE_PATH` | **Required** | The root folder for new series |
| `RADARR_API_BASE_URL` | For movies | The address of Radarr, with `/api/v3` at the end |
| `RADARR_API_KEY` | For movies | From Settings > General in Radarr |
| `RADARR_QUALITY_PROFILE_ID` | For movies | The number of the quality profile for new movies |
| `RADARR_BASE_PATH` | For movies | The root folder for new movies |
| `RADARR_MINIMUM_AVAILABILITY` | `released` | When Radarr starts to look for a movie: `announced`, `inCinemas` or `released` |
| `TRUSTED_PROXIES` | None | Your [reverse proxy](#https-and-reverse-proxies). Set it if you have one |
| `PUBLIC_URL` | None | The address at which you open Animetarr, for [passkeys](#passkeys) |
| `FRAME_ANCESTORS` | None | Dashboards that may [show Animetarr in a frame](#home-assistant-and-other-dashboards) |
| `MATCH_THRESHOLD` | `85` | How sure a match must be, from 1 to 100, to need [no review](docs/matching.md) |
| `TVDB_API_KEY` | Built in | Your own TheTVDB v4 key, if you want to use it. If TheTVDB rejects it, the built-in one is used |
| `TVDB_PIN` | None | The PIN of a subscriber, together with `TVDB_API_KEY` |
| `API_PORT` | `3000` | The port in the container |
| `DATA_DIR` | `/data` | Where the database is. Without Docker, the default is `data` in the current directory |

## Using Animetarr

<img src="./.assests/phone.webp" width="260" align="right" alt="The same season on a phone">

### Adding shows

You start with the current season. Choose another one at the top. It is part of the address, so you can bookmark it. A season that you have opened before opens at once, also while AniList is down. Animetarr renews its list in the background now and then, more often for the current and coming seasons than for old ones.

**Add** gets the season on the card, has Sonarr search for it, and gets later seasons too once they are released. For a second or later season, you can turn off "Also get later seasons" first. The arrow next to the button has the other choices: only this season, or all of them. If it isn't known which season a show is, or it is one of the specials of a series, you are asked what to add.

- **What you have already** says "In Sonarr" or "In Radarr". If Sonarr has the series but not this season, or doesn't monitor it, the card says so and you can add it.
- **A season that TheTVDB doesn't have yet** can be waited for. Sonarr can only do that by getting every later season as well.
- **In a series that is there already**, nothing else changes: not its other seasons, tags, quality profile or folder. A search can replace files that you have, if the quality profile allows upgrades, as with the search button in Sonarr.

The description is that of the whole series, since what AniList says about a later season often gives away the ones before. **More** has the rest: AniList's own text, all titles, the genres, the studio, when the next episode airs, and links. Next to it, you can play the trailer. If AniList has none, there is a link to search YouTube.

### Finding shows

The tabs divide a season into **shows**, **web** series, **movies**, **shorts**, **OVAs & specials**, and **music** videos. If you miss a show, look under Web, which has all that is released online first, including many series made for streaming services. Shorts have episodes of less than 15 minutes. Long before a season starts, AniList often doesn't know the length or the format, so a short can be under Shows until then. In the settings you can turn off the tabs that you never look at.

The search looks at every title, in any language. You can sort by popularity, trending, score, start date or title. **Filters** has the rest:

- **Produced in** Japan, China, Korea, or Taiwan and other countries. **Only Japan is chosen at first.** With none chosen, all of them are shown.
- **Match**: those that need review, were not found, or could not be looked up.
- Genres, new titles or sequels, and the least score and popularity. Shows that have not aired rarely have a score, so asking for one hides them.
- **Show added** is on at first. Turn it off to leave out what Sonarr or Radarr has.
- **Show continuing series** adds shows that started in one of the four seasons before and still air. That can take a minute or two.
- **Show blocked** and **Show those you hid** list what you have [blocked](#blocking-a-franchise) or hidden among the others.

Above the shows is every filter in use, with a button to remove it, and how many shows of the tab they hide. The number on **Filters** counts the same ones, and "Clear filters" removes all of them, also the country.

The tab, the order, the countries, "Show added" and the tabs that you have turned off are remembered on the server, so they are the same on all your devices. Everything but the tabs that are off is also in the address, so you can bookmark or share a search.

### Suggestions

Animetarr can tell which shows of a season are like the anime in your Sonarr and Radarr. Turn on "Suggest shows" in the settings. The first time, it takes a few minutes until they are ready. What is in your library only says what was added, not what you liked, so take it as a hint. AniList is only sent the AniList ids of your anime. [How suggestions work](docs/suggestions.md) has the details.

- **Suggested** in "Sort by" lists the best first. A line on the card says why, such as "Sequel to …" or "Like 45 others in your library", and opens the other reasons.
- **Go through … suggestions** above the shows has one show at a time, from all tabs that are turned on and the countries that you chose. Add it, say **Not for me**, or skip it for now. "Back" returns to the last one and takes "Not for me" back. "New titles only" leaves out sequels and spin-offs, which are otherwise often at the top.
- A show that is not for you stays in the list, at the end when it is sorted by "Suggested". The button with three dots has "Suggest it again".

### Movies and Radarr

Without Radarr, movies are only listed. To add them, and to match more of them, set the four `RADARR_…` settings that the [table](#settings) marks with "For movies". You find the values in the same way as those of Sonarr. If only some of them are set, Animetarr names the others and stops.

Radarr looks for a movie once it is available, as `RADARR_MINIMUM_AVAILABILITY` defines it.

### Correcting a match

Animetarr uses a mapping made by the community, the show's predecessors and a search on TheTVDB, and works out how sure the result is. [How shows are matched](docs/matching.md) has the details.

A certain match shows the title and season from TheTVDB. The button with three dots has the title on AniList, a link to check the match, the reasons for it, and "Change match". An uncertain one has a footer that says what the show may be, with a link to check it. "73% sure" shows the reasons, and next to it is what you can do:

- **Accept**, if the guess is right. This adds nothing yet, and "Undo" takes it back. If the season is not known yet, you only confirm the series: the card says "Season not listed yet", and Animetarr keeps looking for the season in it. One that is certain is used by itself, and one that is only likely is shown for you to accept. Nothing is added by itself.
- **Fix match** lets you choose something else: another series that was found, one that you search for by its title, its id or its address on TheTVDB, the right season, or "Not on TheTVDB yet".
- **Hide this show** in the same place is for one that you don't want to see. "1 hidden by you" above the shows lists it again.
- **Back to automatic** forgets what you chose.

If a show was not found or could not be looked up, the footer says so, with "Fix match". Such cards are tinted, so that you find them quickly.

"To review" above the shows leads to all uncertain ones. Your choices are kept in the database, so [keep your data](#keeping-your-data).

If a show has no match, TheTVDB often lacks its English or romaji title. You can add it there as a translation or an alias, which helps everyone, and matches tend to be right within a day.

### Blocking a franchise

"Hide this show" is for a single show. To never see a franchise again, in this season or any other, block it: press the button with three dots on the card of one of its shows, and choose "Never show this franchise". That covers its seasons, movies, specials, spin-offs and remakes. A dialog first tells which shows those are, and whether they belong to something larger that you can block instead.

<img src="./.assests/block.webp" width="480" alt="The dialog that blocks a franchise, with its shows in the season">

"2 blocked" and "1 hidden by you" above the shows list what is left out of the current tab, among the other shows. On such a card you can show a single show all the same, or unblock the franchise. The settings have the whole list.

Hiding and blocking only change what is listed. They never change or remove anything in Sonarr or Radarr.

### Removing a series from Sonarr

If Sonarr has the series of a card, the button with three dots also has "Remove from Sonarr…". **That removes the whole series with all its seasons**, not only the one on the card, and its settings in Sonarr. A dialog first tells which series that is, and how many files it has.

The files stay on the disk, unless you tick "Delete the files too". Sonarr then deletes the folder of the series with everything in it. Whether that can be recovered depends on the recycle bin in Sonarr's settings.

You can add the series again at once. Movies can only be removed in Radarr.

### Themes

**Theme** in the main menu has Light, Dark, the four [Catppuccin](https://catppuccin.com) flavors (Latte, Frappé, Macchiato and Mocha) and Synthwave. By default, it is light or dark like your system. Each browser remembers its own choice.

## Running Animetarr

### Keeping your data

Animetarr keeps a small database in `/data`, with your corrections, blocked franchises, passkeys, choices, sessions and the login to TheTVDB. **Mount a volume there, or all of it is lost whenever the container is recreated, for example by an update.** Without one, Animetarr works, but warns you in the log and above the shows.

The [quick start](#quick-start) already does this. To add it to a Compose file that you have, add these lines to the `animetarr` service, at the same level as `image:`:

```yaml
        volumes:
            - animetarr-data:/data
```

and these at the very end of the file, not indented. If the file already has a top-level `volumes:`, add only the second line, below it:

```yaml
volumes:
    animetarr-data:
```

Then run `docker compose up -d animetarr`. That recreates the container, so what was saved until then is lost. To take it along, make a [backup](#backing-up-and-restoring) before you change the file, and restore it afterwards.

<details>
<summary>Using a directory on the host instead</summary>

Create it first and give it to uid 1000, the user that Animetarr runs as. Docker would otherwise create it as root, and Animetarr stops with an error if it can't write to a mounted directory:

```shell
$ mkdir animetarr-data
$ sudo chown 1000:1000 animetarr-data
```

```yaml
        volumes:
            - ./animetarr-data:/data
```

- If you set `user:`, give the directory to that user instead.
- Use a local disk rather than a network share, which SQLite can't rely on.
- With rootless Podman, use `podman unshare chown 1000:1000 animetarr-data` instead of `sudo chown`.
- If SELinux applies to your containers, as it does with Podman on Fedora, write `:/data:Z`.

</details>

A read-only container (`read_only: true`) works as long as `/data` is mounted.

### Backing up and restoring

This saves a complete copy at any time, and copies it out of the container. Don't copy `animetarr.db` by itself while Animetarr is running, since recent changes may not be in it yet.

```shell
$ docker exec animetarr node dist/data.js backup
$ docker cp animetarr:/data/backup.db .
```

To restore it, `/data` must be mounted, and Animetarr must have started once, so that there is a database that belongs to the right user:

```shell
$ docker stop animetarr
$ docker cp backup.db animetarr:/data/backup.db
$ docker run --rm --user 0 --volumes-from animetarr kariudo/animetarr:latest node dist/data.js restore
$ docker start animetarr
```

Use the same image as your container. If you changed `DATA_DIR`, add `-e DATA_DIR=…` to `docker run`. If SELinux applies to your containers, add `--security-opt label=disable`.

The backup is checked before anything is replaced. The replaced database is kept as `before-restore-<time>.db`, together with a `.db-wal` if it was damaged. If a restore is interrupted, it can leave a `before-restore-<time>.db.tmp`. Delete these by hand once Animetarr works and you miss nothing. A restore needs free space for about two more copies of the database.

An older version refuses to open a database that a newer one has changed, so make a backup before you upgrade if you may want to go back.

### Signing in

You sign in with `PASSWORD`, or with a [passkey](#passkeys) once you have added one. You stay signed in:

- until 12 hours without use, or a week at most; with "Stay signed in", until 30 days without use, or a year at most,
- until you sign out in the main menu, or remove the passkey that you signed in with,
- until `PASSWORD` changes, which signs out every device and turns off all passkeys.

After 10 wrong passwords in 15 minutes, a visitor has to wait. After 100 from all visitors together, everyone who isn't signed in has to. A restart clears the counts. Passkeys that you have added never have to wait, so nobody can keep you from signing in with one.

### HTTPS and reverse proxies

Use HTTPS if Animetarr can be reached from outside your network. A reverse proxy such as Caddy can do that and pass plain HTTP on to Animetarr. Plain HTTP at the server's own address keeps working too.

**Name the proxy in `TRUSTED_PROXIES`.** Otherwise all visitors seem to come from the proxy and share the 10 attempts, so anyone who can reach Animetarr through it can keep you from signing in. In a Compose file with a service called `caddy`, it is:

```yaml
            - TRUSTED_PROXIES=caddy
```

It is a list of host names, IP addresses or networks such as `172.18.0.5/32`, separated by commas. Name only the proxy itself. Animetarr believes it when it says who a visitor is (`X-Forwarded-For`), so whoever is trusted can get around the limit. If you also publish Animetarr's port, don't list the whole Docker network, because other connections can seem to come from its gateway.

### Passkeys

With a passkey you sign in with your fingerprint, your face or the PIN of your device. Browsers only allow that over HTTPS, at a domain name, and with a certificate that they trust, not at an address such as `http://192.168.1.10:3000`. If you have that, set the address at which you open Animetarr, without a path:

```yaml
            - PUBLIC_URL=https://animetarr.home.example.com
```

Then sign in with the password, open "Settings" in the main menu and add a passkey. You can add one for every device; a password manager may sync one to all of them. The password always keeps working, also at other addresses, where passkeys are not offered. To try it out, `PUBLIC_URL=http://localhost:3000` works without HTTPS.

- **If the address changes:** passkeys belong to the host name in `PUBLIC_URL`. With another one they stop working, so sign in with the password, remove them and add new ones. The port doesn't matter.
- **If you lose a device:** remove its passkey in the settings, which also signs out every browser that signed in with it. A browser that signed in with the password stays signed in until you change `PASSWORD`.
- **If someone else knew the password:** change `PASSWORD` and restart Animetarr. That signs out everyone and turns off every passkey, also any that they added. Remove those that you don't recognise in the settings, and add your own again. Never go back to the old password: the old passkeys, and sessions that haven't expired, would work again.

Animetarr only stores the public half of a passkey, which can't be used to sign in.

### Home Assistant and other dashboards

Other sites can't show Animetarr in a frame, unless you name them in `FRAME_ANCESTORS`. An address has `https://` or `http://`, the full host name and the port if there is one, but no path. Separate several by commas.

For example, with Home Assistant at `https://ha.home.example.com`, set this for Animetarr:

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

**Passkeys** usually don't work in a frame, because Home Assistant doesn't permit them. The sign-in page then offers to open Animetarr in a new tab. Sign in there and go back to the dashboard, where you are now signed in too. If an app opens the link in another browser, that doesn't share the sign-in, so use the password there. If your dashboard can set the permissions of a frame, `allow="publickey-credentials-get"` lets it use passkeys directly.

**Trailers:** press play in the player itself. YouTube may not open from a frame, because of how it restricts its own; use "Copy link" then.

## Upgrading from 2.x

Your settings and Compose file keep working. Do this:

1. **Add a volume** at `/data`, as in [Keeping your data](#keeping-your-data). 2.x had nothing to keep; now your corrections, passkeys and sessions would be lost with every update.
2. If you use a reverse proxy, set [`TRUSTED_PROXIES`](#https-and-reverse-proxies).
3. If a dashboard such as Home Assistant shows Animetarr, set [`FRAME_ANCESTORS`](#home-assistant-and-other-dashboards). Other sites can't show it in a frame any more, unless it has the same address and port.
4. Sign in again. The new UI deletes the password that the old one stored in your browser.

Also new:

- **Add** gets the season on the card and later ones. Before, it added every season of the series.
- The button that marked a show as mismatched is gone, because matches can be [corrected](#correcting-a-match). In the browser in which you marked shows, they need review once more.
- For scripts, `GET /schedule/<year>/<season>` is now [`GET /seasons/<year>/<season>`](docs/api.md#seasons), in another format, and `POST /auth` is gone.

You can go back to `kariudo/animetarr:v2.2.0` at any time. It ignores `/data`, which is still there when you return.

<details>
<summary>From 2.1.1 or earlier</summary>

- The container now runs as uid 1000 instead of root. If you mount a settings file at `/app/.env`, that user must be able to read it. Otherwise, set `user:` in your Compose file to a user that can.
- If you override the container's command with `node .`, remove the override.
- Settings are checked at startup. If one is missing or invalid, the server names it and stops.
- `SONARR_API_BASE_URL` must be the final address of Sonarr. A redirect to another host name or IP address, or from `https` to `http`, is no longer followed, because that would send your API key there.

</details>

## Troubleshooting

`docker logs animetarr` tells most of it. The cloud at the top of the page has the state of Sonarr, Radarr, TheTVDB and AniList.

| What happens | Why, and what to do |
|---|---|
| The container restarts again and again | The log names what is wrong: a missing or invalid setting, or a data directory that can't be written to. |
| "Animetarr can't write to /data" | The mounted directory belongs to another user. The message has the `chown` command. See [Keeping your data](#keeping-your-data). |
| After an update, corrections and passkeys are gone and you have to sign in again | Nothing is mounted at `/data`. See [Keeping your data](#keeping-your-data). |
| Nothing can be added | Open the cloud. Often the API key, the quality profile or the root folder is not the one in Sonarr, or its address can't be reached from the container (`localhost` is the container itself). |
| "Too many failed attempts" without having failed | Everyone behind your proxy counts as one visitor. Set [`TRUSTED_PROXIES`](#https-and-reverse-proxies), which also restarts Animetarr and clears the count. |
| Passkeys are not offered | `PUBLIC_URL` is not exactly the address that you opened, or it has no HTTPS or no domain name. The settings page says which. See [Passkeys](#passkeys). |
| A dashboard shows an empty frame, or asks you to sign in every time | See [Home Assistant and other dashboards](#home-assistant-and-other-dashboards). |
| A show is missing | Look under Web and Shorts, and remove the filters above the shows, such as "Japan". A tab may also be turned off in the settings. |
| A season takes a minute or more | AniList allows few requests, and a season that is opened for the first time has to be matched. Later it is faster. |
| "Written by a newer version of Animetarr" at startup | You went back to an older version. Use the newer one again, or [restore](#backing-up-and-restoring) the backup from before. |

If that doesn't help, [open an issue](https://github.com/kariudo/animetarr/issues).

## Privacy

Animetarr has no telemetry. The server asks AniList, TheTVDB, GitHub (for the mapping), and your Sonarr and Radarr. Your browser loads covers from AniList, and posters from TheTVDB or TMDB when you correct a match. YouTube is contacted when you play a trailer, and not before. It then learns your IP address and the address of your Animetarr, without which it refuses to play.

## Where the data comes from

- <a href="https://thetvdb.com"><img src="https://www.thetvdb.com/images/attribution/logo2.png" height="60" alt="TheTVDB"></a><br>
  Metadata provided by [TheTVDB](https://thetvdb.com). Please consider adding missing information or [subscribing](https://thetvdb.com/subscribe). It has the series, seasons, dates and descriptions that shows are matched to, since that is what Sonarr uses. Animetarr comes with its own key for it. Other projects should request their own.
- <a href="https://www.themoviedb.org"><img src="animetarr-ui/public/tmdb.svg" height="16" alt="The Movie Database (TMDB)"></a><br>
  This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. The details of movies come from it, by way of Radarr.
- **[AniList](https://anilist.co)** has the shows of each season, their descriptions and their artwork. Animetarr is not made or endorsed by AniList.
- **[anime-lists](https://github.com/Fribb/anime-lists)** by Fribb: Animetarr contains information from it, which is made available here under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). That covers the copy in Animetarr's database and the few entries in `src/testing/fixtures`.

Animetarr itself has the [ISC license](LICENSE.md). The licenses of the software, fonts and icons that it includes, and of the palette of its [Catppuccin](https://github.com/catppuccin/palette) themes (MIT), are at `/licenses.txt` of your installation, and in the About dialog.
