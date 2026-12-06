// Cloudflare Worker port of addon.js.
//
// Why this exists: the Node addon keeps the whole 431 MB index in memory
// (~1.2 GB RSS) and only runs while the desktop is awake. Here the same index
// lives in D1 (SQLite) and lookups are queries, so the addon is always on with
// no machine of ours involved.
//
// Endpoints match the Stremio addon protocol exactly:
//   /manifest.json
//   /catalog/{type}/{id}.json            (id may contain extra segments: search=...)
//   /meta/{type}/{id}.json
//   /stream/{type}/{id}.json

import {
    decodeId,
    decodeRaw,
    encodeId,
    finishStreams,
    formatBytes,
    hasToken,
    labelFor,
    normalizeTitle,
    safeDecode,
    streamFor,
    titleTokens
} from './util.js'

const FALLBACK_POSTER_PATH = '/public/poster.png'
const CINEMETA = 'https://v3-cinemeta.strem.io/meta'

const manifest = {
    id: 'org.sakib.bdix.v2',
    version: '1.3.0',
    name: 'Stremio BDIX Addon',
    description: 'BDIX media library (LAN h5ai + main.circleftp.net) with direct HTTP streams.',
    resources: [
        'catalog',
        { name: 'meta', types: ['movie', 'series'], idPrefixes: ['df1:'] },
        // "tt" makes the addon appear alongside Torrentio on IMDb-based pages.
        { name: 'stream', types: ['movie', 'series'], idPrefixes: ['df1:', 'tt'] }
    ],
    types: ['movie', 'series'],
    idPrefixes: ['df1:', 'tt'],
    catalogs: [
        {
            type: 'movie',
            id: 'bdix_movies',
            name: 'BDIX Movies',
            extra: [{ name: 'search', isRequired: false }]
        },
        {
            type: 'series',
            id: 'bdix_series',
            name: 'BDIX Series',
            extra: [{ name: 'search', isRequired: false }]
        }
    ],
    behaviorHints: { adult: false, p2p: false }
}

const corsHeaders = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,OPTIONS'
}

function json(body, maxAge = 300) {
    return new Response(JSON.stringify(body), {
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `public, max-age=${maxAge}`,
            ...corsHeaders
        }
    })
}

function logCall(resource, args) {
    console.error(`${new Date().toISOString()} ${resource} type=${args.type || '-'} id=${args.id || '-'}`)
}

function rowToItem(row) {
    if (!row) return null
    return {
        id: row.id,
        type: row.type,
        name: row.name,
        originalName: row.original_name || undefined,
        year: row.year || undefined,
        category: row.category || undefined,
        size: row.size || undefined,
        poster: row.poster || undefined,
        background: row.background || undefined,
        url: row.url || undefined,
        filename: row.filename || undefined,
        videoCount: row.video_count || 0,
        releaseInfo: row.year ? String(row.year) : undefined,
        videos: []
    }
}

// Seed rows store episodes compactly ({u,t,s,f,n,e,r}) in 200-item chunks.
function expandVideo(video) {
    return {
        url: video.u,
        title: video.t,
        size: video.s,
        filename: video.f,
        season: video.n,
        episode: video.e,
        released: video.r
    }
}

// Episode IDs are "df1:" + base64url(itemId + "|" + index), so a stream
// request resolves straight to one chunk row instead of scanning every video.
async function loadItem(env, row) {
    const item = rowToItem(row)
    if (!item || item.videoCount <= 1) return item
    const chunks = await env.DB.prepare(
        'SELECT data FROM videos WHERE item_id = ?1 ORDER BY chunk'
    ).bind(item.id).all()
    for (const chunk of chunks.results) {
        try {
            for (const video of JSON.parse(chunk.data)) item.videos.push(expandVideo(video))
        } catch {
            // a corrupt chunk must not break the whole title
        }
    }
    return item
}

// The crawler bakes ${ADDON_BASE_URL}/public/poster.png into titles that have no
// poster of their own, and that base was http://127.0.0.1:7000 — dead for any
// other client. Point those at the request's own origin instead.
function fixLocalUrl(value, base) {
    if (!value) return undefined
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(value)) {
        return `${base}${FALLBACK_POSTER_PATH}`
    }
    return value
}

function previewOf(item, base = '') {
    const preview = {
        id: item.id,
        type: item.type,
        name: item.name,
        poster: fixLocalUrl(item.poster, base) || `${base}${FALLBACK_POSTER_PATH}`,
        posterShape: 'poster',
        releaseInfo: item.releaseInfo || undefined,
        description: [item.category, item.year ? String(item.year) : '', formatBytes(item.size)]
            .filter(Boolean)
            .join(' · ')
    }
    const background = fixLocalUrl(item.background, base)
    if (background) preview.background = background
    return preview
}

function metaOf(item, base) {
    const meta = previewOf(item, base)
    meta.description = `${item.originalName || item.name} — ${item.category || ''}${
        item.size ? ` · ${formatBytes(item.size)}` : ''
    }`
    if (item.year) meta.released = `${item.year}-01-01`
    // Deliberately no video.streams: the SDK docs say Stremio then skips the
    // stream resource for that video (no source picker, no other addons).
    meta.videos = (item.videos || []).map((video, index) => ({
        id: encodeId(`${item.id}|${index}`),
        title: video.title,
        ...(video.season ? { season: video.season } : {}),
        ...(video.episode ? { episode: video.episode } : {}),
        ...(video.released ? { released: video.released } : {})
    }))
    if (item.type === 'movie' && !meta.videos.length) {
        meta.videos = [{ id: item.id, title: item.name }]
    }
    return meta
}

// ---- Cinemeta resolution -----------------------------------------------------

const imdbCache = new Map()

function matchByAlias(candidates, name, year) {
    const wanted = titleTokens(name)
    if (!wanted.length) return null

    let best = null
    let bestScore = 0
    for (const item of candidates) {
        if (year && Math.abs((item.year || 0) - year) > 1) continue
        const tokens = titleTokens(item.name)
        if (!tokens.length) continue
        const shared = wanted.filter((token) => hasToken(tokens, token)).length
        const leading = (hasToken(tokens, wanted[0]) || hasToken(wanted, tokens[0])) ? 2 : 0
        const score = shared + leading
        if (score > bestScore) {
            bestScore = score
            best = item
        }
    }
    return bestScore >= 3 ? best : null
}

async function resolveImdb(env, type, imdbId) {
    const key = `${type}:${imdbId}`
    const cached = imdbCache.get(key)
    if (cached && Date.now() - cached.at < 6 * 3600 * 1000) return cached.items

    let items = []
    try {
        const response = await fetch(`${CINEMETA}/${type}/${imdbId}.json`, {
            signal: AbortSignal.timeout(8000)
        })
        if (response.ok) {
            const meta = (await response.json()).meta
            if (meta && meta.name) {
                const year = Number.parseInt(String(meta.year || meta.releaseInfo || '').slice(0, 4), 10) || null
                const exact = await env.DB.prepare(
                    `SELECT * FROM titles WHERE type = ?1 AND norm = ?2
                     AND (?3 IS NULL OR (year IS NOT NULL AND abs(year - ?3) <= 1)) LIMIT 20`
                ).bind(type, normalizeTitle(meta.name), year).all()

                if (exact.results.length) {
                    items = exact.results.map(rowToItem)
                } else {
                    // Same year (or any year when Cinemeta has none), then fuzzy
                    // matching in JS — mirrors matchByAlias in addon.js.
                    const candidates = await env.DB.prepare(
                        `SELECT * FROM titles WHERE type = ?1
                         AND (?2 IS NULL OR (year IS NOT NULL AND abs(year - ?2) <= 1)) LIMIT 5000`
                    ).bind(type, year).all()
                    const alias = matchByAlias(candidates.results.map(rowToItem), meta.name, year)
                    if (alias) items = [alias]
                }
                if (items.length) {
                    console.error(`[imdb] ${type}/${imdbId} -> ${items.map((item) => `${item.name} (${item.year})`).join('; ')}`)
                }
            }
        }
    } catch (error) {
        console.error(`[imdb] ${type}/${imdbId}: ${error.message}`)
    }

    imdbCache.set(key, { items, at: Date.now() })
    if (imdbCache.size > 500) imdbCache.delete(imdbCache.keys().next().value)
    return items
}

// ---- Handlers ----------------------------------------------------------------

async function catalogHandler(env, { type, extra, base }) {
    const search = extra && (extra.search || extra.query)
    let rows
    if (search) {
        const needle = `%${String(search).toLowerCase()}%`
        rows = await env.DB.prepare(
            `SELECT * FROM titles WHERE type = ?1 AND (
                lower(name) LIKE ?2 OR lower(coalesce(original_name, '')) LIKE ?2
                OR lower(coalesce(category, '')) LIKE ?2)
             ORDER BY year DESC LIMIT 3000`
        ).bind(type, needle).all()
    } else {
        rows = await env.DB.prepare(
            'SELECT * FROM titles WHERE type = ?1 ORDER BY year DESC LIMIT 3000'
        ).bind(type).all()
    }
    return { metas: rows.results.map(rowToItem).map((item) => previewOf(item, base)) }
}

async function metaHandler(env, { type, id, base }) {
    const row = await env.DB.prepare('SELECT * FROM titles WHERE id = ?1').bind(id).first()
    const item = await loadItem(env, row)
    if (!item || item.type !== type) return { meta: {} }
    return { meta: metaOf(item, base) }
}

async function streamHandler(env, { type, id }) {
    if (typeof id !== 'string') return { streams: [], status: 'none' }

    // 1. Our own IDs ("df1:..."): either a title or one episode of it.
    const raw = decodeRaw(id)
    if (raw && raw.includes('|')) {
        const [itemId, index] = raw.split('|')
        const item = await loadItem(env, await env.DB.prepare('SELECT * FROM titles WHERE id = ?1').bind(itemId).first())
        const video = item && item.videos[Number(index)]
        if (!video) return { streams: [] }
        return {
            streams: [streamFor(video.url, {
                name: labelFor(video.title, video.url),
                size: video.size,
                filename: video.filename
            })],
            maxAge: 86400
        }
    }

    const row = await env.DB.prepare('SELECT * FROM titles WHERE id = ?1').bind(id).first()
    if (row) {
        const item = await loadItem(env, row)
        if (!item) return { streams: [] }
        if (item.type === 'series') return { streams: [] }
        const streams = item.videos.map((video) => streamFor(video.url, {
            name: labelFor(video.title, video.url),
            size: video.size,
            filename: video.filename
        }))
        if (!streams.length && item.url) {
            streams.push(streamFor(item.url, { name: labelFor(null, item.url), size: item.size }))
        }
        const resolved = finishStreams(streams)
        return { streams: resolved, maxAge: resolved.length ? 86400 : 3600 }
    }

    // 2. Older IDs encoded the file URL directly; resolve via the indexed url.
    const decoded = decodeId(id)
    if (decoded) {
        const byUrl = await env.DB.prepare('SELECT * FROM titles WHERE url = ?1 LIMIT 1').bind(decoded).first()
        if (byUrl) {
            const item = rowToItem(byUrl)
            return {
                streams: [streamFor(item.url, { name: labelFor(null, item.url), size: item.size })],
                maxAge: 86400
            }
        }
    }

    // 3. IMDb IDs from normal Stremio detail pages (tt1234567[:season:episode]).
    const imdb = id.match(/^(tt\d+)(?::(\d+):(\d+))?$/)
    if (!imdb) return { streams: [] }

    const items = (await resolveImdb(env, type, imdb[1])).map((item) => item)
    if (!items.length) return { streams: [] }
    for (let i = 0; i < items.length; i += 1) {
        if (items[i].videoCount > 1) {
            items[i] = await loadItem(env, await env.DB.prepare('SELECT * FROM titles WHERE id = ?1').bind(items[i].id).first())
        }
    }

    const season = imdb[2] ? Number(imdb[2]) : null
    const episode = imdb[3] ? Number(imdb[3]) : null
    const streams = []

    for (const item of items) {
        if (item.type === 'movie') {
            const videos = item.videos.length
                ? item.videos
                : [{ url: item.url, size: item.size, filename: item.filename || item.url }]
            for (const video of videos) {
                if (!video.url) continue
                streams.push(streamFor(video.url, {
                    name: labelFor(video.title, video.url),
                    size: video.size,
                    filename: video.filename
                }))
            }
            continue
        }
        for (const video of item.videos || []) {
            if (season !== null && (video.season !== season ||
                (episode !== null && video.episode !== episode))) continue
            streams.push(streamFor(video.url, {
                name: labelFor(video.title, video.url),
                size: video.size,
                filename: video.filename
            }))
        }
    }

    const resolved = finishStreams(streams)
    return { streams: resolved, maxAge: resolved.length ? 86400 : 3600 }
}

// ---- Routing -----------------------------------------------------------------

export default {
    async fetch(request, env) {
        const url = new URL(request.url)
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders })
        }

        const { pathname } = url
        try {
            if (pathname === '/manifest.json') return json(manifest, 3600)
            if (pathname === '/' || pathname === '/install.html') {
                return Response.redirect(new URL('/public/install.html', url).toString(), 302)
            }

            const route = pathname.match(/^\/(catalog|meta|stream)\/([^/]+)\/(.+)\.json$/)
            if (route) {
                const [, resource, type, rawId] = route
                // url.pathname keeps percent-encoding: episode ids arrive as
                // "df1%3A...%7C1" and must be decoded or every lookup misses.
                const [id, ...extraSegments] = rawId.split('/').map(safeDecode)
                const extra = {}
                for (const segment of extraSegments) {
                    const [key, value = ''] = segment.split('=')
                    if (key) extra[key] = decodeURIComponent(value)
                }
                if (url.searchParams.get('search')) extra.search = url.searchParams.get('search')
                const args = { type, id, extra, base: url.origin }
                logCall(resource, args)

                let body
                if (resource === 'catalog') body = await catalogHandler(env, args)
                else if (resource === 'meta') body = await metaHandler(env, args)
                else body = await streamHandler(env, args)

                return json(body, body.maxAge || 300)
            }

            // Assets live at the worker root (public/ is the assets directory),
            // so /public/poster.png has to be rewritten to /poster.png.
            if (pathname.startsWith('/public/') && env.ASSETS) {
                const assetUrl = new URL(url)
                assetUrl.pathname = pathname.replace(/^\/public/, '')
                return env.ASSETS.fetch(new Request(assetUrl.toString(), request))
            }

            return json({ error: 'not found' }, 0)
        } catch (error) {
            console.error(`[worker] ${pathname}: ${error.stack || error.message}`)
            return new Response(JSON.stringify({ error: 'internal error' }), {
                status: 500,
                headers: { 'content-type': 'application/json', ...corsHeaders }
            })
        }
    }
}
