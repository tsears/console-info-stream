import test from 'node:test'
import assert from 'node:assert/strict'
import colors from 'colors/safe.js'
import {
  parseStandings,
  fetchStandings,
  fetchMatches,
  isRelevant,
  formatMatches,
  describeError,
  fetchNews,
  formatNews,
} from '../feeds/CounterStrikeFeed.mjs'

const table = Array.from({ length: 26 }, (_, i) =>
  `| ${i + 1} | 1500 | ${i === 0 ? 'Natus Vincere' : 'Team ' + i} | roster | details |`
).join('\n')
const ranks = parseStandings(table)
const now = Date.parse('2026-12-18T12:00:00Z')

function match(id, names, region, status = 'not_started', timestamp = now + 3600000) {
  return {
    id,
    opponents: names.map((name) => ({ opponent: { name } })),
    tournament: { region },
    league: { name: 'ESEA' },
    status,
    scheduled_at: new Date(timestamp).toISOString(),
    end_at: status === 'finished' ? new Date(timestamp).toISOString() : null,
  }
}

test('parses the top 25 only and rejects incomplete tables', () => {
  assert.equal(ranks.size, 25)
  assert.equal(ranks.get('natusvincere'), 1)
  assert.equal(ranks.has('team25'), false)
  assert.throws(() => parseStandings('broken'), /Incomplete/)
})

test('matches ranked teams or NA, not academy teams or partial names', () => {
  assert.equal(isRelevant(match(1, ['NAVI'], 'EU'), ranks), true)
  assert.equal(isRelevant(match(2, ['NAVI Junior'], 'EU'), ranks), false)
  assert.equal(isRelevant(match(3, ['Unknown'], 'NA'), ranks), true)
  assert.equal(isRelevant(match(4, [], 'EU'), ranks), false)
})

test('finds latest global VRS table, with previous-year fallback', async () => {
  const calls = []
  const get = async (url) => {
    calls.push(url)
    if (url.endsWith('/2027')) throw new Error('HTTP 404')
    if (url.endsWith('/2026')) {
      return {
        json: async () => [
          { name: 'standings_global_2026_11_02.md', download_url: 'old' },
          { name: 'standings_europe_2026_12_10.md', download_url: 'regional' },
          { name: 'standings_global_2026_12_07.md', download_url: 'latest' },
        ],
      }
    }
    assert.equal(url, 'latest')
    return { text: async () => table }
  }
  assert.deepEqual(await fetchStandings(get, new Date('2027-01-01')), ranks)
  assert.equal(calls.length, 3)
})

test('paginates match requests, attaches auth, and bounds schedule', async () => {
  const calls = []
  const get = async (url, headers) => {
    const params = new URL(url).searchParams
    calls.push(params)
    assert.equal(headers.Authorization, 'Bearer dummy')
    assert.ok(params.has('range[scheduled_at]'))
    return { json: async () => params.get('page') === '1'
      ? Array.from({ length: 100 }, (_, id) => ({ id }))
      : [{ id: 100 }] }
  }
  assert.equal((await fetchMatches('upcoming', 'dummy', get, now)).length, 101)
  assert.equal(calls.length, 2)
})

test('formats relevant fixtures, drops outdated fixtures and deduplicates snapshots', () => {
  const snapshots = {
    upcoming: [
      match(1, ['NAVI'], 'EU'),
      match(2, ['Unknown'], 'NA', 'not_started', now - 1),
      match(3, ['Unranked'], 'EU'),
      match(4, ['NAVI'], 'EU'),
    ],
    running: [match(4, ['NAVI'], 'EU', 'running')],
    past: [match(5, ['Local'], 'NA', 'finished', now - 1000)],
  }
  const output = formatMatches(snapshots, ranks, now)
  assert.equal(colors.stripColors(output), [
    'LIVE',
    '[VRS] #1 NAVI vs TBD | ESEA',
    '',
    'UPCOMING',
    'Fri 05:00 - [VRS] #1 NAVI vs TBD | ESEA',
  ].join('\n'))
  assert.doesNotMatch(output, /Unknown|Unranked|Local/)
})

test('includes all relevant matches and strips remote terminal control characters', () => {
  const upcoming = Array.from({ length: 6 }, (_, i) =>
    match(i, ['Local\x1b[31m'], 'NA')
  )
  const output = formatMatches({ upcoming, running: [], past: [] }, ranks, now)
  assert.equal(colors.stripColors(output).split('[NA]').length - 1, 6)
  assert.equal(colors.stripColors(output).includes('\x1b'), false)
})


test('reports useful network errors without exposing API keys', () => {
  const error = new Error('fetch failed: dummy-secret')
  error.cause = { code: 'ECONNRESET' }
  assert.equal(
    describeError(error, 'dummy-secret'),
    'fetch failed: [REDACTED] (ECONNRESET)'
  )
  assert.equal(describeError(new Error('HTTP 401')), 'HTTP 401')
})


test('styles headings and times and annotates NA tournaments', () => {
  const wasEnabled = colors.enabled
  colors.enable()
  try {
    const output = formatMatches({
      running: [match(1, ['Local'], 'NA', 'running')],
      upcoming: [match(2, ['NAVI'], 'EU')],
      past: [],
    }, ranks, now)
    assert.ok(output.includes(colors.yellow.underline('LIVE')))
    assert.ok(output.includes(colors.yellow.underline('UPCOMING')))
    assert.ok(output.includes(colors.brightCyan('Fri 05:00')))
    assert.ok(output.includes('[NA] Local vs TBD | ESEA'))
    assert.equal(output.split('[NA]').length - 1, 1)
  } finally {
    if (!wasEnabled) colors.disable()
  }
})

test('renders both headings for an empty schedule', () => {
  const output = formatMatches({ running: [], upcoming: [], past: [] }, ranks, now)
  assert.equal(colors.stripColors(output), 'LIVE\nNone\n\nUPCOMING\nNone')
})


test('VRS designation takes precedence and matches are grouped by priority', () => {
  const output = formatMatches({
    running: [
      match(1, ['Local'], 'NA', 'running'),
      match(2, ['NAVI'], 'NA', 'running'),
    ],
    upcoming: [
      match(3, ['Local'], 'NA', 'not_started', now + 1000 * 60 * 5),
      match(4, ['NAVI'], 'NA', 'not_started', now + 1000 * 60 * 60 * 2),
      match(5, ['NAVI'], 'EU', 'not_started', now + 1000 * 60 * 60),
    ],
    past: [],
  }, ranks, now)
  assert.equal(colors.stripColors(output), [
    'LIVE',
    '[VRS] #1 NAVI vs TBD | ESEA',
    '[NA] Local vs TBD | ESEA',
    '',
    'UPCOMING',
    'Fri 05:00 - [VRS] #1 NAVI vs TBD | ESEA',
    'Fri 06:00 - [VRS] #1 NAVI vs TBD | ESEA',
    'Fri 04:05 - [NA] Local vs TBD | ESEA',
  ].join('\n'))
})


test('fetches HLTV RSS headlines newest first, decodes XML and limits duplicates', async () => {
  const rss = `<?xml version="1.0"?>
    <rss version="2.0"><channel><title>HLTV</title>
      <item><title>Oldest</title><pubDate>Fri, 18 Dec 2026 00:00:00 GMT</pubDate></item>
      <item><title>A &amp; B</title><pubDate>Fri, 18 Dec 2026 06:00:00 GMT</pubDate></item>
      <item><title><![CDATA[Newest <fixture>]]></title><pubDate>Fri, 18 Dec 2026 07:00:00 GMT</pubDate></item>
      <item><title>A &amp; B</title><pubDate>Fri, 18 Dec 2026 05:00:00 GMT</pubDate></item>
      <item><title>Third</title><pubDate>Fri, 18 Dec 2026 04:00:00 GMT</pubDate></item>
      <item><title>Fourth</title><pubDate>Fri, 18 Dec 2026 03:00:00 GMT</pubDate></item>
      <item><title>Fifth</title><pubDate>Fri, 18 Dec 2026 02:00:00 GMT</pubDate></item>
    </channel></rss>`
  const get = async (url, headers) => {
    assert.equal(url, 'https://www.hltv.org/rss/news')
    assert.equal(headers, undefined)
    return { text: async () => rss }
  }
  assert.deepEqual(await fetchNews(get), [
    'Newest <fixture>', 'A & B', 'Third', 'Fourth', 'Fifth',
  ])
})

test('rejects malformed RSS and formats news consistently with match sections', async () => {
  await assert.rejects(fetchNews(async () => ({ text: async () => '<html>oops' })))
  assert.equal(colors.stripColors(formatNews(['Headline'])), 'HLTV NEWS\nHeadline')
  assert.equal(colors.stripColors(formatNews([])), 'HLTV NEWS\nNone')
})
