// scripts/tegami.mts — Tegami versioning + changelog config.
//
// Run via the `tegami` package script (`bun run tegami …`).
//
// One version for everything (`groups.all` + `syncBump`): the npm package and the four crates
// it ships the sources of (`drawzee-canvas`, `drawzee`, `drawzee-pointer`, `drawzee-web`), so
// the page module an app builds from the npm package and the crates its native side links are
// always the same release. An entry for `drawzee` names both the npm package and the crate.

import { tegami } from 'tegami';
import { runCli } from 'tegami/cli';
import { cargo } from 'tegami/plugins/cargo';
import { github } from 'tegami/plugins/github';

const paper = tegami({
  groups: { all: { syncBump: true } },
  packages: () => ({ group: 'all' }),
  // The examples are apps, never published.
  ignore: [/^drawzee-example-/],

  npm: {
    client: 'bun',
  },

  plugins: [
    cargo(),
    github({
      repo: 'gkurt/drawzee',
      versionPr: {
        base: 'main',
        // Put the release version in the PR title ("chore: release v0.20.0") instead of
        // Tegami's default "Version Packages".
        //
        // `create` runs AFTER the draft is applied, so the graph already holds the bumped
        // versions — read the new version straight off it. Do NOT call `bumpVersion` here: the
        // graph is post-apply, so it would bump a second time (0.20.0 -> 0.21.0).
        create() {
          const version = this.graph.get('npm:drawzee')?.version;
          return { title: version ? `chore: release v${version}` : 'chore: release' };
        },
      },
    }),
  ],
});

await runCli(paper);
