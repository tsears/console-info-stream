import { Feed } from './Feed.mjs'
import colors from 'colors/safe.js'
import Parser from 'rss-parser'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const VRS_URL =
  'https://api.github.com/repos/ValveSoftware/counter-strike_regional_standings/contents/live'
const PANDA_URL = 'https://api.pandascore.co/csgo/matches'
const PAGE_SIZE = 100
const HLTV_URL = 'https://www.hltv.org/rss/news'
const HEADLINE_LIMIT = 5

// Valve and PandaScore don't share organization IDs. Normalize exact names,
// with explicit aliases for known differences (never match a substring).
const aliases = {
  navi: 'natusvincere',
  nip: 'ninjasinpyjamas',
  mongolz: 'themongolz',
  teamliquid: 'liquid',
  teamspirit: 'spirit',
  teamvitality: 'vitality',
  teamfalcons: 'falcons',
  betboomteam: 'betboom',
  g2esports: 'g2',
  mousesports: 'mouz',
  madeinbrazil: 'mibr',
}

function teamKey(name) {
  const key = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  return Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key
}

export function parseStandings(markdown) {
  const ranks = new Map()
  for (const line of markdown.split('\n')) {
    const match = line.match(/^\|\s*(\d+)\s*\|\s*\d+\s*\|\s*([^|]+)\|/)
    if (match && Number(match[1]) <= 25) {
      ranks.set(teamKey(match[2].trim()), Number(match[1]))
    }
  }
  if (ranks.size !== 25) throw new Error('Incomplete VRS top 25')
  return ranks
}

async function request(url, headers = {}) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response
}

export async function fetchStandings(get = request, now = new Date()) {
  // In early January, the current year's directory may not exist yet.
  const year = now.getUTCFullYear()
  for (const y of [year, year - 1]) {
    let files
    try {
      files = await (await get(`${VRS_URL}/${y}`)).json()
    } catch (error) {
      if (error.message === 'HTTP 404') continue
      throw error
    }
    const latest = files
      .filter((file) =>
        /^standings_global_\d{4}_\d{2}_\d{2}\.md$/.test(file.name),
      )
      .sort((a, b) => b.name.localeCompare(a.name))[0]
    if (latest) {
      const markdown = await (await get(latest.download_url)).text()
      return parseStandings(markdown)
    }
  }
  throw new Error('No global VRS standings found')
}

export async function fetchMatches(
  kind,
  apiKey,
  get = request,
  now = Date.now(),
) {
  const params = new URLSearchParams({ per_page: String(PAGE_SIZE) })
  if (kind === 'upcoming') {
    params.set('sort', 'scheduled_at')
    params.set(
      'range[scheduled_at]',
      `${new Date(now).toISOString()},${new Date(now + 24 * HOUR).toISOString()}`,
    )
  } else if (kind === 'past') {
    params.set('sort', '-end_at')
    params.set(
      'range[end_at]',
      `${new Date(now - 6 * HOUR).toISOString()},${new Date(now).toISOString()}`,
    )
  }
  const matches = []
  for (let page = 1; ; page++) {
    params.set('page', String(page))
    const response = await get(`${PANDA_URL}/${kind}?${params}`, {
      Authorization: `Bearer ${apiKey}`,
    })
    const batch = await response.json()
    if (!Array.isArray(batch)) throw new Error('Invalid match response')
    matches.push(...batch)
    if (batch.length < PAGE_SIZE) return matches
    // Fail rather than silently publishing an incomplete snapshot.
    if (page >= 20) throw new Error('Match pagination limit exceeded')
  }
}

function opponents(match) {
  return (match.opponents || []).map((entry) => entry.opponent).filter(Boolean)
}

function matchDesignation(match, ranks) {
  if (opponents(match).some((team) => ranks.has(teamKey(team.name)))) {
    return 'VRS'
  }
  if (match.tournament && match.tournament.region === 'NA') return 'NA'
  return null
}

export function isRelevant(match, ranks) {
  return matchDesignation(match, ranks) !== null
}

function comparePriority(a, b, ranks) {
  return Number(matchDesignation(b, ranks) === 'VRS') -
    Number(matchDesignation(a, ranks) === 'VRS')
}

function clean(value) {
  // Remote strings are going straight to a terminal.
  // eslint-disable-next-line no-control-regex
  return String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
}

export async function fetchNews(get = request) {
  const response = await get(HLTV_URL)
  const parser = new Parser()
  const feed = await parser.parseString(await response.text())
  const titles = new Set()
  const articles = [...feed.items].sort(
    (a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0),
  )
  for (const article of articles) {
    const title = clean(article.title).trim()
    if (title) titles.add(title)
    if (titles.size === HEADLINE_LIMIT) break
  }
  return [...titles]
}

export function formatNews(headlines) {
  return [
    colors.yellow.underline('HLTV NEWS'),
    headlines.join('\n') || 'None',
  ].join('\n')
}

export function describeError(error, apiKey) {
  let reason = String(error.message || error)
  if (error.cause && error.cause.code) reason += ` (${error.cause.code})`
  if (apiKey) reason = reason.split(apiKey).join('[REDACTED]')
  return clean(reason)
}

function formatMatch(match, ranks) {
  const teams = opponents(match).map((team) => {
    const rank = ranks.get(teamKey(team.name))
    return `${rank ? '#' + rank + ' ' : ''}${clean(team.name)}`
  })
  while (teams.length < 2) teams.push('TBD')
  const event = clean(match.league && match.league.name)
  const designation = matchDesignation(match, ranks)
  return `[${designation}] ${teams.join(' vs ')}${event ? ' | ' + event : ''}`
}

export function formatMatches(snapshots, ranks, now = Date.now()) {
  const seen = new Set()
  const relevant = (matches, predicate) =>
    matches.filter((match) => {
      if (seen.has(match.id) || !predicate(match) || !isRelevant(match, ranks)) {
        return false
      }
      seen.add(match.id)
      return true
    })
  // A completed match takes precedence over an older running/upcoming snapshot.
  relevant(snapshots.past, (match) =>
    match.status === 'finished' && Date.parse(match.end_at) >= now - 6 * HOUR
  )
  const running = relevant(snapshots.running, (match) => match.status === 'running')
    .sort((a, b) => comparePriority(a, b, ranks))
  const upcoming = relevant(snapshots.upcoming, (match) =>
    match.status === 'not_started' &&
    Date.parse(match.scheduled_at) >= now &&
    Date.parse(match.scheduled_at) <= now + 24 * HOUR
  ).sort((a, b) => comparePriority(a, b, ranks) || Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at))

  const liveLines = running.map((match) => formatMatch(match, ranks))
  const upcomingLines = upcoming.map((match) => {
    const time = new Date(match.scheduled_at).toLocaleString('en-US', {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: false,
      timeZone: 'America/Los_Angeles',
    })
    return `${colors.brightCyan(time)} - ${formatMatch(match, ranks)}`
  })

  return [
    colors.yellow.underline('LIVE'),
    liveLines.join('\n') || 'None',
    '',
    colors.yellow.underline('UPCOMING'),
    upcomingLines.join('\n') || 'None',
  ].join('\n')
}

class CounterStrikeFeed extends Feed {
  constructor(apiKey) {
    super()
    this._name = 'Counter-Strike'
    this._apiKey = apiKey
    this._ranks = new Map()
    this._headlines = []
    this._matches = { upcoming: [], running: [], past: [] }
    this._lastUpdate = {}
    this._failed = new Set()
    this._intervals = {
      rankings: 24 * HOUR,
      upcoming: 15 * MINUTE,
      running: MINUTE,
      past: 5 * MINUTE,
      news: HOUR, // HLTV's RSS TTL is 60 minutes
    }

    // Each source has its own poll loop; never overlap requests for a source.
    this._poll('rankings', async () => {
      this._ranks = await fetchStandings()
    })
    this._poll('news', async () => {
      this._headlines = await fetchNews()
    })
    for (const kind of ['upcoming', 'running', 'past']) {
      this._poll(kind, async () => {
        this._matches[kind] = await fetchMatches(kind, apiKey)
      })
    }
    setInterval(this.publish.bind(this), 15 * 1000)
  }

  async _poll(source, update) {
    try {
      await update()
      this._lastUpdate[source] = Date.now()
      this._failed.delete(source)
    } catch (error) {
      // Retain last good data; don't log request configuration or credentials.
      this._failed.add(source)
      const reason = describeError(error, this._apiKey)
      console.error(`Counter-Strike: failed to refresh ${source}: ${reason}`)
    } finally {
      const retry = this._failed.has(source)
        ? Math.min(this._intervals[source], 5 * MINUTE)
        : this._intervals[source]
      setTimeout(() => this._poll(source, update), retry)
    }
  }

  get status() {
    if (this._failed.size) return 'ERROR'
    const ready = Object.keys(this._intervals).every((source) =>
      this._lastUpdate[source] &&
      Date.now() - this._lastUpdate[source] <= this._intervals[source] + MINUTE
    )
    return ready ? 'OK' : 'UNKNOWN'
  }

  get data() {
    const output = [
      formatMatches(this._matches, this._ranks),
      formatNews(this._headlines),
    ].join('\n\n')
    return this.status === 'OK' ? output : `[${this.status}: partial/stale data]\n${output}`
  }
}

export { CounterStrikeFeed }
