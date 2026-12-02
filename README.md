# VWI Stair Inspect (v2)

Offline-first stair tread inspection app for Vegas Weld-It!, hosted at stairinspect.vegasweldit.com (Netlify site `vwistair`, password protected).

- **Works with no signal.** A service worker caches the app; all records and photos are stored on the device in IndexedDB. Photos are compressed to about 1600px JPEGs.
- **Condition scale:** Immediate Risk → Replace → Monitor → Needs Review → Good → New/Replaced. Unrated treads stay "Not inspected" instead of defaulting to Pass.
- **Excel export** (works offline): Summary, Action List (Risk + Replace with photos), All Treads (with photos), Staircases. There's also an optional ZIP of full-size photos.
- **Cloud backup** (`netlify/functions/sync.mjs`, Netlify Blobs store `stair-inspect-v2`): syncs automatically whenever there's a connection, and other devices pull the records down.
- **Backup file:** Menu → Download / Restore, for moving data between devices with no internet.
- On first load, it imports old v1 data from this browser's localStorage and keeps the original copy.

Release: bump `VERSION` in `sw.js` so installed devices get the update prompt.
