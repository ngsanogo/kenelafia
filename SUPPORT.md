# Support

Kéné Lafia is maintained by one person, without a support contract. This page says where to ask,
and what will not be answered.

## Where to ask

| You have | Go to |
| --- | --- |
| A bug, with steps on synthetic data | [An issue](https://github.com/ngsanogo/kenelafia/issues/new/choose) |
| An idea or a request | [An issue](https://github.com/ngsanogo/kenelafia/issues/new/choose) |
| A security weakness | [SECURITY.md](SECURITY.md), privately, never an issue |
| A question about the code | [CONTRIBUTING.md](CONTRIBUTING.md) and [ARCHITECTURE.md](ARCHITECTURE.md) first, then an issue |

Answers come when time allows. Nothing here is a commitment to a delay.

## What is not answered here

- **Clinical advice.** The product's medical logic is not validated by a clinician
  ([docs/medical-logic-registry.md](docs/medical-logic-registry.md)); nothing in this repository or
  its issues is medical advice.
- **Anything carrying real patient data.** Never paste a name, a record, a screenshot or a log
  line of a real person in an issue, a pull request or a discussion. Reproduce on the synthetic
  demo (`pnpm demo`).
- **Hosting.** Installing a host, TLS, backups off site and deployment are the operator's, outside
  this repository ([SECURITY.md](SECURITY.md) lists what the stack expects from its host).
- **Legal or regulatory questions.** Whether an installation may hold health data where you are is
  for your own counsel and data-protection officer.
