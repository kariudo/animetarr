# How shows are matched

The short version is in the [README](../README.md#correcting-a-match). This page is for when you wonder why something was matched, or want to change `MATCH_THRESHOLD`.

Every show of the season is listed. Animetarr works out what it is on TheTVDB, how sure that is from 0 to 100, and why. It tries these in turn:

1. **The community mapping** of AniList to TheTVDB ids, [Fribb/anime-lists](https://github.com/Fribb/anime-lists). Each id is checked against TheTVDB, and its season against the dates there. If they disagree, or TheTVDB can't be reached, the match is uncertain.
2. **The series of the show before it.** A second season is usually part of the same series. Its number has to be confirmed by the dates on TheTVDB.
3. **A search on TheTVDB** for its titles. Every result is scored by its titles, dates, country and genres.

A match below 85 is uncertain. The card says how sure it is, and pressing that shows the reasons. A series that is certain can be uncertain in another way: for example, a short that is one of its specials, or a sequel whose season TheTVDB doesn't have yet. Shows that were not found, or could not be looked up, can't be added.

`MATCH_THRESHOLD` changes the 85, to a whole number from 1 to 100. In tests with several past seasons, everything that the search found at 85 or more was the right series, and the wrong ones scored 79 or less. So a lower value means fewer questions, but also wrong matches.

Matches that can't be fully trusted are held at 80 or less, so that they are uncertain at the default of 85: those that could not be checked against TheTVDB, specials, and sequels whose season is not known. A `MATCH_THRESHOLD` of 80 or lower therefore counts them as certain too, and they are added without asking. Keep it above 80 unless you want that.

Matches are kept in the database: for a day while a show is unmatched or uncertain, and for up to 30 days once it is certain. The mapping is downloaded from GitHub (about 1 MB) when Animetarr starts, and checked for changes once a day. Without it, everything else still works, but more shows will be uncertain.

If you accept or choose a series without a season, the series is settled and only the season stays open. Animetarr looks for it in that series alone, by the same rules: the dates, the number in the title, the show before it and the mapping. It does so about once a day, or once a week for a show that is over a year old. A season that is certain is used by itself, and the menu of the card says why. For that, the mapping, the title or a related show has to link the show to the series, and a date or the number in the title has to confirm the season. One that is only likely, and every special, is shown for you to accept. If TheTVDB can't be reached, the series stays, with the season that was found before. Series that you chose earlier are treated the same. If you choose "Season not known" for a match that has a season, that season is wrong: it is not used or suggested for this show again, while the others still are. "Back to automatic", or choosing that season after all, forgets this.

OVAs, specials and shorts that belong to another show are usually among its specials on TheTVDB, or not there at all. They are always uncertain, unless they have a series or a season of their own that starts on the same day.

Movies are not on Sonarr, so they get a TMDB id from the mapping. It counts as certain if TheTVDB has a movie with the same title, year and TMDB id. If [Radarr is set up](../README.md#movies-and-radarr), it is asked about ids that TheTVDB doesn't confirm, and movies that the mapping doesn't have are searched for on TMDB by way of Radarr. A result is only certain with the same title and also the same date, or the same year and more that fits. One with the same title from another year, such as a remake, is not. If Radarr can't be reached, these movies are shown as an error and are tried again the next time. Without Radarr, movies that the mapping doesn't have are not looked up.

Music videos are not looked up.
