# Stremio BDIX Addon

[**Install this addon in Stremio — one click**](https://stremio-bdix-addon.iknowshelikeitmore.workers.dev/public/install.html)

GitHub strips `stremio://` links from rendered READMEs, so the button above points to an HTTPS page that immediately opens `stremio://...manifest.json` and asks Stremio to add the addon. If your browser blocks the auto-open, tap **Open in Stremio** on that page.

That host is a Cloudflare Worker with the whole index in D1 (`worker/`, see below), so
the link stays up with this PC **off, asleep or offline** — free plan, no card. The
same addon also runs locally and is exposed through a Tailscale Funnel on `arch` at
`https://arch.tail3e66c6.ts.net` (systemd user service with lingering, `npm run url`
prints it), which is only reachable while that machine is awake.

Indexes BDIX h5ai media servers — both the LAN hosts and the public hosts linked by
`http://main.circleftp.net/` — and exposes them as Stremio catalogs with **direct HTTP
streams**. No FTP proxy is needed: the files already return `Accept-Ranges: bytes` and
`206` for range requests (verified on both the LAN and Circle hosts), so seeking works.

## What was checked

| Endpoint | Result |
| --- | --- |
| `http://172.16.50.7/` | nginx + h5ai media index |
| `http://172.16.50.7/DHAKA-FLIX-7/English Movies/(2024)/...` | per-title folders, `a_AL_.jpg` posters, direct `.mkv` files |
| Direct `.mkv` HEAD | `200`, `Content-Length`, `Accept-Ranges: bytes` |
| `http://main.circleftp.net/` | WordPress catalog; Play buttons call `vidSwap('http://...')` with direct `.mkv`/`.mp4` URLs |
| `ftp13 / ftp17 / index1 / index2 / index` `.circleftp.net` | Public h5ai v0.29.2 hosts, same `fb-i/fb-n/fb-d/fb-s` row format the crawler parses |
| Circle direct file | `HEAD 200`, `Accept-Ranges: bytes`, `Range: bytes=0-1023` → `206` |

The crawler reads h5ai directory listings recursively, builds one catalog item per
movie folder, and one `series` item per series folder with `Season N` subfolders.
**Every video in a movie folder is indexed**, not just one file, so the source picker
shows all available copies. The largest file remains the primary movie ID so existing
library links stay valid.

## Current index

**73,563 titles** (57,949 movies + 15,614 series) from about 76,013 directories across
38 roots: 17 LAN roots + 21 public roots from `main.circleftp.net`. 2 LAN directory
fetches timed out; all reachable Circle hosts crawled cleanly after fixing h5ai links
that contained `&amp;`. `ftp3`/`ftp4`/`ftp5` and the games/software hosts are excluded:
they either time out from this machine or contain no media.

Verified example: **The Odyssey (2026)** returns 4 direct streams — 1080p from
`index2.circleftp.net`, two 1080p copies from `172.16.50.14`, and 720p from
`172.16.50.7`. All 4 returned `206` for a 1 KiB range request.

## One-click install on phone

Stremio needs an HTTPS addon URL on a phone. Start a public tunnel from the machine
that can reach the BDIX servers:

```bash
npm run phone
```

It prints an HTTPS URL and a `stremio://...` link. Open the HTTPS URL on your phone,
tap **INSTALL**, and Stremio will ask whether to add the addon. Full details are in
[docs/PHONE.md](docs/PHONE.md).

Permanent one-click page (Tailscale Funnel, verified live):

```
https://arch.tail3e66c6.ts.net/public/install.html
```

Raw manifest URL for manual add:

```
https://arch.tail3e66c6.ts.net/manifest.json
```

Items from `172.16.50.x` need the phone on the same WiFi — the funnel exposes only the
small addon JSON, not those media files. Items from `*.circleftp.net` are on public
hostnames, so they also play over mobile data. The link only answers while `arch` is
powered on and awake (see the Funnel section below).

## Setup

```bash
cd ~/stremio-bdix-addon
npm install
npm run index          # crawl the library -> data/index.json
npm start              # serve the addon on http://127.0.0.1:7000
```

Then in Stremio: **Addons → Add addon URL** and paste:

```
http://127.0.0.1:7000/manifest.json
```

To add only the public Circle hosts and merge without re-crawling the LAN:

```bash
INDEX_FILE=/tmp/circle-index.json npm run index -- --only circleftp
node scripts/merge-index.js data/index.json /tmp/circle-index.json
```

`npm start -- --install` installs it into the desktop app directly, and
`npm start -- --launch` opens Stremio Web with the addon installed.

## Configuration

All config is via environment variables.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `7000` | Addon HTTP port |
| `ADDON_BASE_URL` | `http://127.0.0.1:$PORT` | Public base URL used for the fallback poster |
| `ROOTS` | built-in list | Override crawl roots: `host\|path\|category,host\|path\|category` |
| `CRAWL_CONCURRENCY` | `6` | Parallel directory requests |
| `CRAWL_MAX_DEPTH` | `10` | Max directory depth |
| `CRAWL_MAX_ITEMS` | `0` | Stop after N titles (0 = unlimited) |
| `FETCH_TIMEOUT_MS` | `20000` | Per-directory timeout |
| `INDEX_FILE` | `data/index.json` | Index path (useful for crawling extra roots separately) |

Quick smoke test with one root:

```bash
ROOTS='http://172.16.50.7|/DHAKA-FLIX-7/English Movies/|English Movies' \
CRAWL_MAX_ITEMS=40 npm run index
npm start
```

## Useful endpoints

```
GET /manifest.json
GET /catalog/movie/bdix_movies.json
GET /catalog/series/bdix_series.json
GET /catalog/movie/bdix_movies/search=abigail.json
GET /meta/movie/<id>.json
GET /stream/movie/<id>.json
```

## How the IDs work

Two ID paths are supported:

- `df1:` + base64url of the media URL — used by this addon's own catalog. Movie
  catalog/meta IDs are video URLs; series meta IDs are folder URLs and episode
  video IDs are file URLs.
- `tt...` — normal IMDb IDs used by Cinemeta, Torrentio and the rest of Stremio.
  The manifest declares the `stream` resource for both prefixes, so this addon
  is called when you open a title from **any** addon, not just from its own
  catalog. For a `ttID:season:episode` request, the addon resolves the IMDb ID
  through Cinemeta (`https://v3-cinemeta.strem.io/meta/...`), matches the title
  and year against the local index, and returns the matching episode's direct
  stream. Results are cached in memory.

Meta responses deliberately do **not** include `video.streams`. Per the SDK spec,
embedded streams are exclusive: Stremio would skip the `stream` resource entirely
and no source picker would appear. Episode `df1:` IDs are decoded back to file URLs
before the stream lookup, so series episodes work from this addon's own catalog too.

If Stremio still does not list this addon in a title's source picker, remove the
addon and re-add it from the install link so it picks up the updated manifest.
Matching is by normalized title + year; unusually named folders may not match.

Streams are returned with `notWebReady: true` for plain HTTP files (Stremio Web
cannot play them directly; desktop/mobile use their native player).

## Access from other devices

Stremio only accepts plain HTTP addons from `127.0.0.1`. If you want the addon on a
phone/TV on the same LAN, terminate HTTPS in front of it (Caddy/nginx + local CA,
or a tunnel) and set `ADDON_BASE_URL` to that HTTPS origin. Stream URLs themselves
point at the BDIX hosts and must also be HTTPS if Stremio Web is used in a strict
mixed-content context; the desktop app is unaffected.

## Services on this machine

Copies of the systemd user units live in `systemd/`. They log to the journal, so
nothing breaks when `/tmp` is cleaned:

```bash
install -m644 systemd/*.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now stremio-bdix-addon
journalctl --user -u stremio-bdix-addon -f   # addon requests + index loads
npm run url                                  # current install link
```

## Permanent public URL (Tailscale Funnel)

The addon is published with Tailscale Funnel, which gives a stable HTTPS hostname
without a domain:

```bash
sudo pacman -S tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up                    # one browser login
sudo tailscale funnel --bg 7000      # permanent URL: https://<host>.<tailnet>.ts.net
```

`--bg` stores the config in tailscaled's state, so the funnel comes back after a
reboot or suspend. The systemd unit `stremio-bdix-tunnel.service` (Cloudflare quick
tunnel, `npm run phone`) is kept only as a fallback and is disabled by default,
because its hostname changes on every restart.

Two things can still take the link offline:

- The machine must be **awake and online**. Suspend kills the addon along with the
  funnel; it recovers on wake.
- Tailscale node keys expire after 180 days unless key expiry is disabled for this
  machine in the Tailscale admin console (**Machines → arch → Disable key expiry**).

### Always on with no machine of ours (Cloudflare Workers, free)

Deployed instance: **[stremio-bdix-addon.iknowshelikeitmore.workers.dev](https://stremio-bdix-addon.iknowshelikeitmore.workers.dev/manifest.json)**,
D1 database `bdix` (APAC), 73,563 titles imported. `worker/wrangler.toml` pins the
`account_id`; deploys authenticate with `CLOUDFLARE_API_TOKEN` in the environment.

`worker/` is a port of the addon to a Cloudflare Worker + D1. Nothing runs on your
desktop, so the link works with the PC off, asleep, or gone. Free plan limits:
100k requests/day, 5 GB D1 storage, 100k rows written/day — the index is 73,563
title rows + 18,728 episode chunks (91,636 rows), so one import fits.

```bash
npm run worker:seed                    # data/index.json -> worker/.seed/*.sql
export CLOUDFLARE_API_TOKEN=...        # API token: Workers Scripts Edit + D1 Edit
cd worker && npx wrangler d1 create bdix   # copy database_id into wrangler.toml
cd .. && npm run worker:seed:apply -- --remote
npm run worker:deploy                  # -> https://stremio-bdix-addon.<you>.workers.dev
```

The addon answers the same paths as the Node build (`/manifest.json`,
`/catalog/...`, `/meta/...`, `/stream/...`) and serves the install page at
`/public/install.html`. Test it without any account first:

```bash
npm run worker:seed:apply              # --local is the default (miniflare + local D1)
npm run worker:dev                     # http://localhost:8787
curl -s localhost:8787/stream/movie/tt33764258.json | head -c 200
```

Refreshing the catalog re-imports all rows, so it burns the daily write budget;
do it on a day you can wait, or run Workers/D1 on the paid plan ($5/mo).

### Running it on an always-on host (PC can be off)

Serving only the addon JSON needs ~1.2 GB RAM (the whole index is parsed into
memory) and a few hundred MB of disk. Any small VPS does it; the BDIX media hosts
are public, so the server does not need to be on your network:

```bash
bash scripts/deploy.sh user@vps        # code + index + systemd service
bash scripts/deploy.sh user@vps --index-only   # later: push a rebuilt index
```

The script installs Node, rsyncs the repo and `data/index.json`, writes
`/etc/systemd/system/stremio-bdix-addon.service`, and starts it. Expose it with
Tailscale Funnel on the host (`sudo tailscale funnel --bg 7000`) to get
`https://<host>.<tailnet>.ts.net`, then point the install link above at that name.
The crawler still runs here, because only this machine can reach `172.16.50.x`:
refresh the index with `npm run index` and push it with `--index-only`, which the
addon picks up on the next request.

## Re-indexing

`npm run index` rebuilds `data/index.json` atomically. The running addon reloads
the index automatically within ~15 seconds.
