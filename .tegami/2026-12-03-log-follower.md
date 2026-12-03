---
packages:
  drawzee: minor
---

### `LogFollower` keeps a drawing in step with an op log

`LogFollower` applies pushed and pulled `DrawSyncEnvelope`s to a controller and heals holes through a `pull` hook that answers at once, with a promise, or by a later `deliver`.
