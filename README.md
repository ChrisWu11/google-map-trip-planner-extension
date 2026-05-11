# Map Trip Planner Chrome Extension

A small Manifest V3 extension that runs on Google Maps and helps collect places for trip planning.

## Use

- Open a place detail page and click **Add selected**.
- Open a saved list or search results and click **Scan visible**.
- Use **Copy JSON** to paste the collected places into ChatGPT/Codex for itinerary planning.

## Notes

Google Maps changes its page structure often, so this extension reads best-effort visible page data rather than private Google account data. It can see what is rendered on the page, not your full saved-place database in the background.
