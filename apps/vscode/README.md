**English** · [Русский](https://github.com/vladkutnyakov/openapi-parser/blob/master/apps/vscode/README-RU.md)

# Qapi — Quick API

Explore OpenAPI 3.x endpoints, inspect schemas and send requests in VS Code. Install the optional TypeScript plugin to generate types and compare contracts.

## Getting started

1. Open the panel:
   - select the capybara in the Activity Bar and click **Open panel**;
   - or run **Qapi: Open panel** (Ctrl+Shift+P).
2. In the top field, enter the spec source — a file path (`C:\specs\api.json`) or a URL (`http://backend-host/v3/api-docs`).
3. For TypeScript generation, select **Plugins → Import from file**, choose the trusted `openapi-types.js` bundle from `openapi-types-plugin`, and click **Create and apply**.
4. Pick an endpoint and open **TS types**. Copy a single type or everything at once.

## Features

- **Type comparison** — press "Compare" on a block, paste your type from the codebase, and see field by field where it drifted from the contract.
- **Generation rules** (⚙ button) — adapt the output to your project's conventions (`| null` instead of `?`, no semicolons, etc.) with JS hooks and a live preview. Rules can be saved to a `.js` file and shared with your team.
- **Search** — Ctrl+F searches the generated types.
- **Type map** — a panel beside the output lists sections and types; click a name to jump to it, or filter by name.
- **Specs behind a login** — if the source redirects to a sign-in page, the panel lets you sign in and paste a session cookie.
- **Russian and English** interface, switchable with the `RU`/`EN` button.

The panel follows your editor theme.

## Requirements

VSCode 1.90 or newer. Everything runs locally; nothing is sent anywhere.

## License

[MIT](https://github.com/vladkutnyakov/openapi-parser/blob/master/LICENSE)
