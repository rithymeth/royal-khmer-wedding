# Royal Khmer Wedding — Version 17

**Royal Khmer Evening Blessings** is an animated, mobile-first Khmer wedding invitation with original generated artwork, personalized guest links, a gallery, and a ceremonial evening blessing. Version 17 strengthens the couple-name hierarchy, calms the cover and hero, and polishes the venue and closing.

## Run locally

Open `index.html`, or serve the folder with `python3 -m http.server 8080`. Open `guest-links.html` for the host-side link generator. The invitation uses generated Angkorian temple artwork from the art folder and original wedding photos from the photos folder. Keep both folders beside index.html. No dependencies or build step required.

## Customize

Edit `const WEDDING` in `index.html` with the confirmed names, date (ISO 8601 with +07:00), venue, map link and media. Update the program and family names when confirmed. Guest links contain guest names, so share them privately.

## Vercel

Import this repository on Vercel, select Other (static HTML), leave root at `.`, use no build or install command and output directory `.`. The included `vercel.json` discourages search indexing while allowing direct public links. No environment variables are required. Keep `main` as the production branch.

See `TEST-RESULTS.txt` for the local Chromium checks and limitations.
