# secret-santa-pwa-app

## Moșul Secret
Aplicație de Moș Secret pentru grupuri: Cloudflare Worker + bază de date D1, fără alte dependențe la rulare.

- `npm install`, apoi `npm run dev`: pornește local la http://localhost:8787
- `npm test`: extragerea, criptarea notificărilor, mementourile
- `npm run test:api`: verifică serverul pornit local (creează grupuri de test; limita e de 15 grupuri noi pe zi)
- `node test/ui.cjs`: o rundă completă în browser, cu telefoane simulate (are nevoie de Playwright și de serverul local)

Publicare: `npx wrangler d1 create mosul-secret` (o singură dată; pune `database_id` în `wrangler.jsonc`), apoi `npm run deploy`. Fișierele din `public/` sunt împachetate automat în Worker de `scripts/embed.mjs`.

Cine administrează contul Cloudflare poate citi baza de date, deci și perechile. Aplicația nu le arată nimănui.
