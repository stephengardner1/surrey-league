# The instant homepage

**What it is.** When someone opens slarchive.org, the site normally has to assemble itself in their browser before
anything can be shown (a second or two on a good phone, longer on a slow one). The homepage now skips that wait:
a ready-made copy of it is drawn straight away, the full site assembles itself out of sight underneath, and then
quietly takes the copy's place. Nothing should visibly change at the hand-over; things just start responding.

**Where the pieces are.**

| Piece | Where | What it does |
|---|---|---|
| The copy | `files/home-snap/phone.json`, `desk.json` | The finished homepage, saved as HTML plus its styles: one for phones, one for anything from tablet width (768px) up. Never edit by hand. |
| The builder | `tools/home-snapshot/build.mjs` | Opens the real homepage in Chrome, waits for it to finish, and saves what it became. |
| The automatic rebuild | `.github/workflows/home-snapshot.yml` | Runs the builder on GitHub whenever results or the page change, and hourly. Saves only if the copy changed. |
| The page's side | `files/index.html`: search for `snap` | `snap-boot` (top of the file) decides whether to use the copy and fetches it; `snap-show` (top of the body) draws it; `snapTakeOver` (end of the app code) hands over to the real page. |

**When the copy is not used** (the site then loads exactly as before, with the blinking card):

- any page other than the homepage (`/`), including `/women`
- inside the iPhone and Android apps
- on a fixture's date and the three days after, until a copy that includes that fixture's results has been built
  (results arrive minute by minute then, and an hour-old table would be wrong)
- if the copy can't be fetched, or is from an older version of this set-up
- if the full site happens to be ready before the copy arrives

**Taps during the wait.** The copy looks live but isn't yet. A tap on it is remembered and passed to the real page the
moment it takes over, so the tap still does what was meant, just a beat late.

**Switching it off.** In `files/index.html`, in `snap-boot`, change `SNAP_ON=true` to `SNAP_ON=false`.

**Things to keep in step if the homepage code changes.**

- The season photo's crop and the "full club names or codes" rule are measured by the real page. `snap-show` repeats both
  sums for the copy (`photo()` and `fit()`), using the `data-fit` and `data-pos` marks in the homepage code.
- The builder marks charts as already seen using the `motion-charts` script's selectors (`svg[data-chart], .m-bar, .pred .bt i`).
- If the copy's format changes, raise `V` in both `snap-boot` and `build.mjs` so old copies are ignored.

**Running it by hand.** `npm i --no-save playwright-core`, then `node tools/home-snapshot/build.mjs`
(add `--check` to see whether the saved copy is up to date without writing anything).
