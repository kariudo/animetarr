# How suggestions work

Animetarr can tell how well each show of a season fits what you have in Sonarr and Radarr. It is off until you turn it on in the settings, or with the preference `suggestions` of [the API](api.md#suggestions).

It counts, and nothing more: there is no machine learning and no other service. Nothing about your library is sent anywhere, except that AniList is asked about shows by their ids. A library tells what you have added, and not what you liked. The scores and reasons mean no more than that.

## What is looked at

Your library is every series in Sonarr and every movie in Radarr that the [community mapping](matching.md) knows as an anime, or that you have matched yourself. Each counts once, by its first season. At most 2,000 of them are used, which are always about the same ones.

AniList is asked what those are like: their genres, tags, studio and source (such as manga). That takes one request for 50 shows, so about 20 for 1,000 series, once. It happens in the background, with at most one request every 8 seconds, so for 1,000 series it takes three to four minutes. Everything else that needs AniList goes first. The answers are kept in the database for half a year, or two weeks for shows that have not ended. The shows of a season that you open are looked up the same way.

## The score

**What it is like.** Each genre, tag, studio and source of a show is compared: how many in your library have it, and how many would be expected if your library were like the 1,200 most popular anime on AniList? Comedy is in nearly half of those, so having many comedies says little, but 40 shows with the tag "Iyashikei" say a lot.

- The comparison is a ratio, and its logarithm is above 0 for what is more common in your library than usual and below 0 for what is less. Four shows are added to both sides, so that two or three don't make a taste. A single trait counts as five times more or less common at most.
- The score is made from the weighted average of these. A trait counts more the rarer it usually is, and a tag also by how strongly AniList says it applies. A studio counts half, and the source less than a third. Tags below 50 % are left out, and so are those that AniList marks as spoilers for that show, and those about sexual content.
- 50 means that it is neither closer to your library nor further from it than most.

**What it belongs to.** A relation to something in your library raises the score by a part of what is missing to 100:

| The show is | Part |
|---|---|
| a sequel, or another season of a series that you have | 75 % |
| a prequel, or the main story of a side story | 60 % |
| another version, or the origin of a spin-off | 50 % |
| a side story | 40 % |
| related in another way | 35 % |

So a sequel has at least 75, and what it is like decides the order of several. Only direct relations count, as AniList has them. If a show continues something that was not found in your library, its score is lowered by 30 % instead.

An announced show often has only genres and no tags yet, so its score says less. It gets better as AniList learns more.

## What the UI shows

The score is a number to sort by, not a chance that you will like a show. So the UI only has three levels: "fits your library very well" from 75, "well" from 60, and "a bit" above 50. A show with 50 or less, or without a reason, is listed without a note and is not among those that you can go through.

While AniList is still asked, the UI looks every 30 seconds how far that is, and less often if nothing changes. The order of a list that you are looking at only changes when you press "Sort again".

## The reasons

There are up to three: what it belongs to, what it has in common with your library, and the studio. "Like 41 others in your library: Iyashikei, Slice of Life" means that 41 of them have both. The show's own series, and those that it is directly related to, are not counted among these. Only what is at least 25 % more common in your library than usual is named, and at least three of them must have it. A show can have a score without any reason.

Some tags count for the score, but are never named: those that AniList marks as spoilers for any show, such as "Tragedy" or "Time Skip" (but not "Reincarnation"), and a few such as "Nudity" or "Suicide".

"Whose series is in your library" means that Sonarr has the series, but not necessarily that season.

## When there are none

With fewer than 20 anime in the library, there isn't enough to go on, so nothing is rated. The same goes if Sonarr can't be reached.

## Not for me

You can say that a show is not for you, and take that back. It is only left out of the suggestions: the show is still listed, and it doesn't change how others are rated.
