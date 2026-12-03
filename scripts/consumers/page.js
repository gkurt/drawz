// What both apps run: drawzee/web's ink module, loaded with no setup, then one stroke painted
// by it. The page's title is the verdict the check reads.
import { inkLoaded, loadInk } from 'drawzee/web';

loadInk().then(
  () => {
    document.title = inkLoaded() ? 'ink: loaded' : 'ink: not loaded';
  },
  (err) => {
    document.title = `ink: failed: ${err instanceof Error ? err.message : String(err)}`;
  },
);
