# NYC Subway Live

A live, visual tracker for NYC subway trains. It combines the MTA's GTFS-Realtime vehicle feeds with its static subway stop data and plots every currently reported train on an interactive MapLibre map.

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:5173. The Express API runs on port 3001. The first startup downloads the current MTA static GTFS archive; no MTA API key is required.

## Production

```bash
npm run build
npm start
```

Then open http://localhost:3001.

Small white points mark physical subway stations and station complexes. Route geometry is lightly simplified to remove tiny GTFS shape fluctuations while preserving meaningful turns. Train markers use realtime vehicle latitude/longitude where supplied. When a feed reports only a stop ID, the marker is placed at that station. Direction labels combine the MTA platform/trip N or S code with the static trip headsign. Arrowheads are deterministic: they follow the ordered shape for the matched static trip, then its stop sequence, and finally the nearest route shape traveling in the train's MTA N/S service direction. They do not depend on observing the train move between refreshes, so they remain stable while trains are stopped. Data loads immediately, refreshes again after 2 seconds, and then refreshes every 5 seconds.
