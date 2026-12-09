# GeoAtlas — Location Discovery MVP

A map-first, worldwide place-discovery web app built with React, TypeScript, Vite and MapLibre GL JS.

## Features in this starter
- Worldwide interactive map, initially centred on India
- Search for cities, neighbourhoods and places (OpenStreetMap Nominatim)
- Category filters: nature, food, nightlife, heritage, adventure, shopping, services, worship and transport
- Fetches mapped places in the current visible map area from OpenStreetMap via Overpass
- Click a map point to view available place details
- Save/unsave places in the current browser session
- Responsive layout for desktop and mobile

## Run locally
Requirements: Node.js 20 or newer recommended.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite.

## Build
```bash
npm run build
npm run preview
```

## Deploy to Vercel
1. Push this project to a GitHub repository.
2. Import the repository in Vercel.
3. Framework preset: Vite.
4. Build command: `npm run build`
5. Output directory: `dist`
6. No environment variables are required for the starter.

`vercel.json` includes an SPA rewrite.

## Deploy to Cloudflare Pages
1. Push this project to GitHub.
2. In Cloudflare, create a Pages project and connect the repository.
3. Framework preset: Vite.
4. Build command: `npm run build`
5. Build output directory: `dist`
6. No environment variables are required for the starter.

`public/_redirects` provides SPA fallback routing.

## Data sources and operational notes
- Map style/tiles: OpenFreeMap Liberty style.
- Search: OpenStreetMap Nominatim.
- Place features: OpenStreetMap data queried through public Overpass API instances.
- The map credits OpenStreetMap contributors.

This is an MVP that relies on shared public services. They have usage policies, rate limits and variable availability. Do not run bulk/high-frequency queries against public Overpass or Nominatim services. For a production launch, use a managed geocoding/tiles provider or host your own services, cache imported regional data, debounce requests, and add a backend ingestion pipeline.

OpenStreetMap data is licensed under the Open Database License (ODbL). Review attribution and share-alike obligations before distributing a database derived from OSM. Provider terms may change; check current policies before launch.

## Current MVP limitations
- Place coverage depends on what OpenStreetMap contributors have mapped.
- Results load at zoom 10 or closer when the visible area is no larger than about 10,000 km²; zoom in further to search larger areas. Viewport and category changes trigger new searches.
- Overpass requests validate HTTP status and JSON content type, time out after 20 seconds, and fall back across public endpoints with short retry delays. Public services can still rate-limit or temporarily fail.
- Public Overpass services can be busy or temporarily unavailable.
- Satellite imagery is not enabled; it requires a separately licensed imagery source.
- Saved places are in-memory only and are cleared on refresh.
- No accounts, reviews, photo hosting, admin tools or production backend yet.
- Historical place data is not included in this first version.

## Suggested next steps
1. Add a Spring Boot API and PostGIS database for cached, indexed place data.
2. Add persistent user accounts and saved lists.
3. Add photo and review providers with appropriate licensing.
4. Add curated collections and editorial discovery pages.
5. Add monitoring, request throttling and a data refresh pipeline before public scale.
