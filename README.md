# console-info-stream

Silly little project that will collect info from various sources and send it to
the console. Looks like movies/tvs where the elite hackers have a bunch of
random nonsense flying across their screens at all times. Neat, right?

## Counter-Strike feed

Set `PANDASCORE_API_KEY` in your environment or local `.env` file to enable
the optional feed. A PandaScore free/fixtures API token is sufficient for
the match schedule and status endpoints; no live-score subscription is needed.

Shows matches involving a global Valve Regional Standings (VRS) top-25 team
or a tournament with PandaScore region `NA` (all tiers). Displays running
matches and upcoming matches in the next 24 hours in separate sections.
Matches qualifying via VRS are marked `[VRS]` and shown first in each section.
Other North American tournaments are marked `[NA]`. Upcoming fixtures are
chronological within each designation. Times are Pacific, like the weather
feed. Recently finished matches are used to suppress stale fixtures.
The five newest HLTV headlines are included in a separate news section,
refreshed hourly in accordance with the source's RSS TTL.

The latest published global VRS table is refreshed daily. Team names are
normalized and matched using explicit aliases where necessary. There is no
shared team ID between providers, so new naming differences may need aliases.
Upcoming fixtures refresh every 15 minutes, running matches every minute, and
recent results every five minutes. Failed refreshes retain the last good
snapshot and are flagged in the feed.

Run `npm test` for the offline Counter-Strike feed tests (Node 18+).
