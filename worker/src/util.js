// Shared helpers for the Cloudflare Worker port. Kept in sync with lib/util.js
// (the Node addon) but made ESM-safe: no Buffer, no node: imports.

export const ID_PREFIX = 'df1:'

export function safeDecode(value) {
    try {
        return decodeURIComponent(value)
    } catch {
        return String(value)
    }
}

export function pathnameOf(url) {
    try {
        return new URL(url).pathname
    } catch {
        return String(url)
    }
}

export function baseName(url) {
    const parts = pathnameOf(url).split('/').filter(Boolean)
    return safeDecode(parts[parts.length - 1] || '')
}

export function encodeId(value) {
    const bytes = new TextEncoder().encode(value)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return ID_PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Raw payload of a "df1:" id. Episode ids wrap a catalog id ("df1:...|3"),
// which is not a URL, so URL validation belongs in decodeId, not here.
export function decodeRaw(id) {
    if (typeof id !== 'string' || !id.startsWith(ID_PREFIX)) return null
    const body = id.slice(ID_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')
    const padded = body + '='.repeat((4 - (body.length % 4)) % 4)
    try {
        const binary = atob(padded)
        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
        return new TextDecoder().decode(bytes)
    } catch {
        return null
    }
}

export function decodeId(id) {
    const raw = decodeRaw(id)
    if (!raw) return null
    try {
        const parsed = new URL(raw)
        if (!/^https?:$/.test(parsed.protocol)) return null
        return raw
    } catch {
        return null
    }
}

export function formatBytes(bytes) {
    if (!bytes || bytes < 0) return ''
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
    let index = 0
    let value = Number(bytes)
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024
        index += 1
    }
    return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

export function normalizeTitle(name) {
    return String(name || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/^(the|a|an)\s+/, '')
        .replace(/\s+/g, ' ')
        .trim()
}

export function qualityOf(name) {
    const text = safeDecode(name)
    const match = text.match(/\b(2160p|1080p|720p|480p|4K)\b/i)
    return match ? match[1].toUpperCase() : 'BDIX'
}

export function qualityRank(value) {
    const text = String(value || '')
        .match(/\b(2160p|4k|1080p|720p|480p)\b/i)?.[0]
        ?.toLowerCase()
    return ({ '2160p': 4, '4k': 4, '1080p': 3, '720p': 2, '480p': 1 })[text] || 0
}

export function hostOf(url) {
    try {
        return new URL(url).hostname
    } catch {
        return 'BDIX'
    }
}

export function labelFor(name, url) {
    const quality = qualityOf(url)
    const base = name || quality
    const label = base.toLowerCase().includes(quality.toLowerCase())
        ? base
        : `${base} · ${quality}`
    return `${label} · ${hostOf(url)}`
}

export function streamFor(url, options = {}) {
    const filename = options.filename || baseName(url)
    const size = Number(options.size) || 0
    return {
        url,
        name: options.name || qualityOf(filename),
        description: [formatBytes(size), filename].filter(Boolean).join(' · '),
        behaviorHints: {
            notWebReady: String(new URL(url).protocol).startsWith('http:'),
            ...(size ? { videoSize: size } : {}),
            filename
        }
    }
}

export function finishStreams(streams) {
    const seen = new Set()
    return streams
        .filter((stream) => {
            if (!stream.url || seen.has(stream.url)) return false
            seen.add(stream.url)
            return true
        })
        .sort((a, b) =>
            qualityRank(`${b.name} ${b.description}`) - qualityRank(`${a.name} ${a.description}`) ||
            (b.behaviorHints.videoSize || 0) - (a.behaviorHints.videoSize || 0)
        )
        .slice(0, 100)
}

export function titleTokens(name) {
    return normalizeTitle(name).split(' ').filter((token) => token.length >= 4)
}

export function tokenSimilarity(a, b) {
    if (a === b) return 1
    if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 2) return 0
    const counts = new Map()
    for (let i = 0; i < a.length - 1; i += 1) {
        const gram = a.slice(i, i + 2)
        counts.set(gram, (counts.get(gram) || 0) + 1)
    }
    let shared = 0
    for (let i = 0; i < b.length - 1; i += 1) {
        const gram = b.slice(i, i + 2)
        const left = counts.get(gram) || 0
        if (left) {
            counts.set(gram, left - 1)
            shared += 1
        }
    }
    return (2 * shared) / (a.length + b.length - 2)
}

export function hasToken(tokens, wanted) {
    if (!wanted) return false
    return tokens.some((token) => tokenSimilarity(wanted, token) >= 0.78)
}
