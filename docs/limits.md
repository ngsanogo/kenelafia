# Known limits

What the product does not claim today. The short warning on the [README](../README.md) still applies:
not a medical device, not for real patients, no clinical or regulatory sign-off.

## Clinical and regulatory

- **Medical logic is not validated.** Doses, interactions, alerts and thresholds are implemented and
  listed in [medical-logic-registry.md](medical-logic-registry.md); none is signed off by a
  clinician. The interaction list is home-grown and incomplete: silence does not mean safe.
- **No ICD-10 codes ship.** Diagnoses use the project's own codes. An operator who holds the right
  to use ICD-10 adds codes through the coding pack
  ([clinical-content-ceremony](runbooks/clinical-content-ceremony.md)). Without one, SNIS morbidity
  is not counted.
- **Growth z-scores are empty** until WHO growth-standard tables are shipped (operator decision).
- **Default catalogs are in French**, with the CFA franc as the default currency.

## Product surface

- **Seated use.** Desktop, laptop and tablet with a keyboard; phones are not a target for the
  clinical app.
- **Directory map tiles.** OpenStreetMap tiles appear only when the operator sets
  `MAP_TILE_USER_AGENT` (OpenStreetMap tile policy). Otherwise markers sit on an empty background.
- **One API process.** Rate limits are counted in-process; a second replica is refused at boot.

## Platforms and hosting

- Development has been tried on **macOS**; CI runs on **Linux**. Windows has not been tried.
- Images are built for `linux/amd64` and `linux/arm64`.
- **Hosting is the operator's.** TLS, the edge, disk encryption, off-site backups and deployment
  are outside this repository ([SECURITY.md](../SECURITY.md)).

## Content licences

Clinical and terminology corpora keep their own terms ([NOTICE](../NOTICE)).
