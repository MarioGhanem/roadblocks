# Lebanon roadblocks

A phone-friendly map site showing reported road blockages in Lebanon (protests, accidents, snow, security incidents, roadworks), the reason for each, and alternative routes. Arabic, English and French.

**It costs nothing to run.** No paid account, no bank card, no key to buy: a free GitHub account is all it needs. See "What it costs" below for the fine print.

The site fills itself: every few minutes a small program reads news feeds and public social media channels, picks out reports of roads being blocked or reopened, cross-checks them, and updates the map.

## What visitors get

- Confirmed blockages on the map, with the reason, direction, time of first and last report, and links to the reports.
- Recently reopened roads in green, so people can see what has cleared.
- **Find a route**: routes checked against the blockages, clear ones first, with a way around when the direct routes are blocked.
- **My route**: a visitor saves a usual route once; every later visit says at a glance whether it is clear.
- **Near me**: nearest blockages first, with distances.
- Share a blockage (WhatsApp or the phone's share sheet) with a link that opens on that blockage.
- Add to the home screen like an app. The last loaded reports stay available when the connection drops.

## What is in this folder

| File | What it does |
|---|---|
| `index.html` | The website |
| `config.js` | Settings. Nothing to fill in |
| `vendor/leaflet/` | The free map software (Leaflet), included so the site depends on no outside script |
| `data/roadblocks.json` | The current blockages. Written by the collector, read by the site |
| `data/places.json` | 118 Lebanese junctions, bridges and towns with coordinates and their Arabic, English and French spellings |
| `data/manual.json` | Optional: add a blockage by hand, or hide a wrong one |
| `data/demo.json` | Example data, shown only at `…/index.html#demo` |
| `collector/collect.mjs` | The program that reads the sources |
| `collector/sources.json` | The list of sources and how long a report stays on the map |
| `manifest.webmanifest`, `icons/` | Lets visitors add the site to their home screen |
| `.github/workflows/collect.yml` | Runs the collector every 5 minutes on GitHub, free |

## Put it online (about 10 minutes, no domain needed)

The steps use GitHub because it gives both things the site needs for free: an address (`https://YOUR-NAME.github.io/roadblocks/`) and a place to run the collector on a schedule.

### 1. Upload the files
1. Create a free account at github.com, then **New repository**. Name it `roadblocks`, set it to **Public**, create it.
2. Click **uploading an existing file** and drag in everything inside this folder.
   The `.github` folder is hidden on a Mac. In Finder press **Cmd + Shift + .** to show it before dragging.
3. If `.github/workflows/collect.yml` did not arrive: **Add file → Create new file**, type `.github/workflows/collect.yml` as the name, and paste the contents of `SETUP/collect.yml.txt`.

### 2. Turn on the site and the collector
1. **Settings → Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`. Save. After a minute or two the site is live at `https://YOUR-NAME.github.io/roadblocks/`.
2. **Actions** tab → *Collect roadblocks* → **Run workflow**. From then on it runs by itself every 5 minutes (GitHub sometimes starts a run a few minutes late). Open a run's log to see which sources were read and which failed.

If a run fails at "Publish new data" with a permission error: **Settings → Actions → General → Workflow permissions** → *Read and write permissions* → Save, then run it again.

On a `github.io` address the site reads `data/roadblocks.json` straight from the repository, so new results appear within about five minutes without the site being republished.

That is all. The map appears straight away; there is no key to add.

## What it costs

Nothing, as delivered:

| Part | Provided by | Cost |
|---|---|---|
| Website address and hosting | GitHub Pages (public repository) | Free |
| Running the collector every 5 minutes | GitHub Actions (public repository) | Free |
| The map | OpenStreetMap, shown with Leaflet | Free, no account |
| Route search | Valhalla on the FOSSGIS community server | Free, no account |
| Handing a route to the phone's navigation | An ordinary Google Maps link | Free |

The map and the route search are community services paid for by donations. They are free on a fair-use basis and come with no guarantee:
- **Map tiles.** OpenStreetMap allows normal website use and forbids heavy use. If the site becomes very busy, move to another tile provider by changing `tileUrl` in `config.js`; nothing else changes.
- **Route search.** The FOSSGIS server is a single machine meant for light use (at most one request per second) and can be slow or down at times. When it is, the map, the list and the "Open in Google Maps" links keep working; only the in-site route search waits. `routingUrl` in `config.js` can point to another Valhalla server.
- **No address search.** Start and destination are chosen from the 118 listed places, the visitor's own position, or a point tapped on the map. Free public address search services do not allow being built into a site like this without their operator's agreement, so none is included.

### Optional: Google Maps instead
If you later prefer Google's map and routes, put a Google Maps key in `googleMapsKey` in `config.js` and the site switches by itself. This needs a Google Cloud billing account (a card), with **Maps JavaScript API** and **Routes API** enabled and the key restricted to `https://YOUR-NAME.github.io/*`. Google gives a free monthly allowance and charges beyond it. Typed addresses and the live traffic layer work only in this mode.

## What the collector reads, and what it cannot

Reads, out of the box (`collector/sources.json`):
- **Google News** searches in Arabic, English and French. This covers Lebanese outlets (Annahar, LBCI, NNA, MTV, L'Orient and others), including their reprints of Traffic Management Center announcements.
- **Bing News** searches (Arabic and English).
- **Public Telegram channels**: `LebUpdate` and `LebanonOSINT`. Add any public channel by its name.

Cannot read:
- **X (Twitter), Facebook, Instagram, WhatsApp, TikTok.** These do not allow automatic reading without a paid or approved API. Reports posted there reach the map when a news site or Telegram channel repeats them, which for the Traffic Management Center is usually within minutes.

To add a source, edit `sources.json`:
- another news site: add `{ "name": "Site name", "url": "https://…/rss" }` under `rss`
- another Telegram channel: add its name to `telegram`

## How a report becomes a pin

1. The text must speak about a road being blocked, closed or reopened (Arabic, English or French wording).
2. It must name a place found in `data/places.json`.
3. **Cross-check.** The blockage goes on the map only when one of these is true:
   - a trusted publisher relays the Traffic Management Center or the Internal Security Forces, or
   - at least two different publishers report it and at least one of them is trusted.

   Until then it sits in the "Awaiting confirmation" list, off the map, for up to 3 hours.
4. A report that denies the news or calls it a rumour removes the entry and never creates one.
5. A road comes off the map only when a trusted publisher reports it open, or when no new report arrives for a set time (protest 6 h, accident 3 h, security 8 h, snow 24 h, roadworks 48 h).

"Trusted" means the publisher's website is in `trustedDomains` in `collector/sources.json`: the state news agency, established Lebanese outlets and the main international agencies. Telegram channels are not trusted by default, so on their own they can never put a pin on the map. **Review that list**; it is yours to edit. The rule itself (`minSources`, `pendingHours`) is in the same file.

Add a missing place by copying a line in `data/places.json` and changing the names and coordinates (right-click a spot in Google Maps to copy its coordinates).

## Alternative routes

- **Find a route**: the visitor chooses start and destination. The site asks for several routes, checks each against the confirmed blockages, puts the clear ones first and marks the ones that pass a blockage. If every route is blocked, it asks again for a route that goes around those blockages. "Open in Google Maps" hands the chosen route to the phone's navigation.
- **My route**: the chosen route can be saved on the visitor's phone; it is then re-checked against new blockages on every visit, without any new route request.
- A few major chokepoints (Metn coast highway, Jounieh, Dahr el Baidar, the southern coast highway) also carry a short written note with the usual alternative road. These notes are general guidance written once, not live information. Edit or remove them in `data/places.json` (`detour`).

## Limits to know about

- The cross-check is a rule applied by a program, not a person's judgement. It filters out single-source claims and denied rumours; it cannot catch a false story that several outlets repeat. The site says on every screen that reports can be wrong.
- The cross-check costs some speed: a real blockage that only one outlet has reported waits off the map until a second source or the Traffic Management Center confirms it.
- Expect roughly 5 to 20 minutes between a confirming report being published and the pin appearing.
- Coordinates in `places.json` mark the named junction or town centre, not the exact spot of the blockage. Towns are shown with a dashed pin as "approximate".

## Try it on your own computer

```
cd roadblocks-lb
python3 -m http.server 8000
```
Open `http://localhost:8000/#demo` for the example data. Run the collector by hand with `node collector/collect.mjs` (Node 20 or newer).
