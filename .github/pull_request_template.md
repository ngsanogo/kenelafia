## What changes, and why

-

## Checks CI cannot make

- [ ] New behaviour has a test that fails without the change, with an accepted and a refused case
      ([docs/testing.md](https://github.com/ngsanogo/kenelafia/blob/main/docs/testing.md)), or this is docs or tooling only
- [ ] A changed journey is covered under `apps/web/e2e/`
- [ ] Every new user-visible string goes through `packages/i18n`, French (`fr.ts`) complete
- [ ] Medical logic touched (dose, interaction, alert, threshold): its row in
      [docs/medical-logic-registry.md](https://github.com/ngsanogo/kenelafia/blob/main/docs/medical-logic-registry.md) and the sign-off forms,
      never presented as validated
- [ ] Schema: a new migration file, never an edited one; an existing database upgrades without loss
- [ ] A structural decision has its record in [docs/adr/](https://github.com/ngsanogo/kenelafia/tree/main/docs/adr)
- [ ] No real patient data, no patient data in a log line, no secret, in the diff or the fixtures

## How to try it on screen

1.
