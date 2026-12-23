# Contributing to CogineWork Next

[简体中文](CONTRIBUTING.zh-CN.md) · [Run from source](README.md#run-from-source) · [Architecture](docs/architecture.en.md)

We welcome bug reports, examples, documentation and code in English or Chinese. If a problem could expose someone's data or device access, use [private reporting](SECURITY.md).

## Start with a task someone can reproduce

1. Describe the intended result. A small made-up input and an expected file, number or action are ideal.
2. Try it in a fresh workspace. Tell us the version, operating system, entry point and first unexpected step. Include a second input that catches an easy mistake, such as a changed column order or a valid zero.
3. For a reusable method, copy [the example directory](examples/dispatch/), replace the material and run both cases. A useful check should fail if the method reuses the first answer.
4. Remove private work, credentials, pairing codes, personal paths and raw logs. Include the source and license of new dependencies or assets.

## Change and verify

Work on a branch from `main`. Keep each pull request focused on one observable improvement. If it changes the wire protocol or stored data, please describe how existing clients or workspaces would recover. The [code map](docs/architecture.en.md#where-to-make-a-change) points to the main boundaries.

For interface changes, keep English and Simplified Chinese together. Add the text to the relevant catalog in [web/i18n](web/i18n/) and call its typed `tr` helper when rendering. Pass filenames and other dynamic values as arguments. Keep protocol identifiers, model output and user text intact. [Language tests](e2e/language.spec.ts) cover switching with work in progress.

Run these commands from the repository root with Node.js 24.24.0 and npm.

```sh
npm ci --ignore-scripts
npm run check
npm run test:source
npm run test:lifecycle
npm run sources
```

`npm run check` runs the type checker, Node tests and production build. The next two commands exercise a fresh workspace, restart, backup and recovery. The last command inventories installed packages and notices. It creates `artifacts/sources`. Choose a fresh target on a later run with `npm run sources -- artifacts/sources-2`.

For a UI change, install Playwright's browsers and run the relevant scenarios after building.

```sh
npx playwright install chromium webkit
npm run test:web -- e2e/method-directory.spec.ts --workers=1
```

Use `npm run test:web` and `npm run test:webkit` for full browser runs. Linux may need the system libraries installed by Playwright's `--with-deps` option. Check the file that was delivered, refresh the browser and verify what survives. State which steps used a real provider, which used test fixtures and what remains untested.

## Community and licensing

Keep discussion focused on evidence and trade-offs. Respect different languages and experience levels. Do not disclose another person's information or harass other contributors. Maintainers may remove abusive or private material.

Only submit work you have the right to contribute. Under section 5 of the [Apache License 2.0](LICENSE), contributions intentionally submitted for inclusion are licensed on those terms unless explicitly stated otherwise. Separate agreements with the licensor remain in effect.
