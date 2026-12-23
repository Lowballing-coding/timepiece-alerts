# TP Notify app (timepiece-alerts)

The TP Notify web app: a phone/computer PWA that sends push alerts when club-night tickets (FIXR) go on sale, sell out or come back.
Live at https://lowballing-coding.github.io/timepiece-alerts/ via GitHub Pages from `main`. Its marketing site, sign-up and legal pages live in the sibling repo `../tp-notify-site`.

## Layout

- Plain HTML/CSS/JS, no build step, no framework, no package manager. Edit the files directly.
- `index.html` holds the markup and the styles; `app.js` is all the app logic; `sw.js` is the service worker (offline cache and push); `events.js` is shared by both (when an event is over).
- Backend is Supabase project `ddeapflekaecxqetayil` (edge functions such as `calendar` and `billing-portal`). Payments are Stripe Payment Links; spam checks are Cloudflare Turnstile. None of the backend code is in this repo.
- Only public keys belong in the code (VAPID public key, Supabase publishable key, Turnstile site key). Never add a secret key.

## Releasing: bump the version every time

Every change that ships bumps the version in two places, kept equal:
- `sw.js` line 1: `const CACHE = "timepiece-vNN";`
- `app.js`: `const APP_VERSION = NN;`

The app compares these to tell people an update is ready, so a missed bump means users keep the old version. Put the version in the commit/PR title, e.g. `Delete My Account in Settings (v93)`.

## Conventions

- Commit and PR titles are short, plain-English descriptions of what the user sees, not code terms.
- British English in all user-facing text. Title Case for buttons and setting names ("Check for Updates", "Delete My Account").
- Design system is "Afterglow": dark night colours, gold only for on sale now / live / best value, violet for anything tappable. Colours must match `../tp-notify-site/tokens.css`.
- Must work as an installed app on iPhone (Safari and Chrome), Android and desktop browsers. Watch out for in-app browsers (Instagram, Snapchat) and iOS PWA quirks.
- Anything about payments, cancellation rights or personal data has UK consumer-law and privacy implications. Keep the app's wording in step with Terms and Privacy on the website.
- Contact email is tpnotifyupdates@gmail.com.
- On iPhone, a tapped alert must open the app first (`./?open=<FIXR link>`, or a message to an open app) and let `openFixr()` in app.js open FIXR. Opening FIXR straight from `notificationclick` in sw.js left a blank page when FIXR was closed.
- Alert types come from the watcher (not in this repo). `get_ready` ("Tickets Open Soon", 5 minutes before a listed opening time, carries `opens` like "12:00") is saved in the alert history as `on_sale_soon`, like `back_on_sale` is saved as `on_sale`, so app.js needs no new label.
- Lookouts (Admin tab, admin only): `lookouts.py` on the server (not in this repo; copy in project files tp-notify/lookouts/) checks FIXR Nightlife near Exeter, Fever & Boutique on Fatsoma, Skiddle's API and TickItUp, and pushes type `lookout` to admins. Settings live in Supabase `lookout_settings`, finds in `lookout_found` (step24). Keep it admin-only: Skiddle's key is non-commercial and Fatsoma allows personal use only.
- Look (v102): the on-sale ticket is the one loud thing. It is cut like the logo (two notches and a perforated tear line, made with masks in `.ticket` and `.tfoot`), so page titles, headings and other cards stay quieter. No all-caps labels: headings and tags are Title Case. On phones the tab bar floats and is nearly solid, so text scrolling under it doesn't show through.
- Only on-sale tickets sit side by side on computers. Other alerts are full-width rows, so nothing leaves a hole beside a taller ticket.
- Glass look (v101): Settings/Admin cards and the computer sidebar use the `--lg-*` tokens (frosted, night-tinted, one hairline edge), matching the website. Alert tickets stay solid so a swiped card never shows the red Delete through it. Keep it quiet: Peter called a glossy, rainbow version tacky.
- Nothing should jump. When a list is redrawn or an item is removed, wrap the change in `flip(box, change)` in app.js so the other items glide into place (items need `data-k`, `data-id` or `data-menu`). Every animation must respect prefers-reduced-motion (`still()` in app.js).
- The "Live: checked …" line reads `checked_secs_ago` from the `public_status` RPC: the age of the last successful FIXR check (`watcher_status.last_ok_at`, set by a trigger), worked out by the server so a wrong device clock or a failed check can't make it wrong. Don't compute it from `last_check_at`, which failed checks also write.

## Checking a change

There are no tests. Preview it locally (`.claude/launch.json` serves the folder on port 8000), check it at phone width and desktop width, and check the browser console for errors. Push notifications and service-worker updates can't be fully tested locally, so say so when that matters. On localhost the Cloudflare Turnstile box shows "Unable to connect to website". That's expected (the key only allows the live domain) and isn't a bug.

## Keeping this file current

When a session teaches you something lasting about this repo (a rule Peter stated or corrected, a gotcha, a needed check), add it here in the same PR as the work, and fix any line here that turned out to be wrong. Skip one-off details and anything secret.
