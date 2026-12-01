# OKLA BOX

Static site: HTML + CSS + vanilla JS + JSON.

## Run locally
`fetch()` does not work from `file://`, so use a local server:

    cd OKLA-BOX
    python3 -m http.server 8000
    # open http://localhost:8000

## Publish on GitHub Pages
1. Create a repo and push the contents of this folder to the `main` branch (index.html at the repo root).
2. Settings → Pages → Source: "Deploy from a branch" → `main` / `(root)` → Save.
3. After a minute the site is live at `https://<user>.github.io/<repo>/`.

## Adding messages
Append objects to `data/messages.json` with a unique `id`, then bump `dataVersion` in `script.js` (and `?v=` in index.html if you changed CSS/JS) to bust caches.
