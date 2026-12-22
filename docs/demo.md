# Browser demo

A static website that runs the real Vantis POS screens in the browser with sample data.
Address: https://vantis-demo.vercel.app

## Try it locally

```bash
npm run build:demo     # writes dist-demo/
npm run test:demo      # drives the built demo in a browser and checks it
npx vite --config vite.demo.config.ts   # live-reloading version while editing
```

## How it works

The demo is not a copy of the app. It bundles the app's own screens, preload API, IPC handlers and
business rules, so prices, tabs, refunds and reports behave exactly as they do in the installed app.
`vite.demo.config.ts` swaps out only what a browser cannot do:

| Part                                                                 | In the demo                                                                         |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `electron`                                                           | `src/demo/shims/electron.ts`: IPC calls go straight to the handler in the same page |
| `@prisma/client`                                                     | `src/demo/db/`: an in-memory database built from `prisma/schema.prisma`             |
| Node built-ins                                                       | `src/demo/shims/`: picked files stay in the tab, saved files become downloads       |
| Printer, drawer, card terminal, backups, updates, licensing, support | `src/demo/stubs/`: clear "Demo" messages                                            |
| Login, manager prompt, refund PIN                                    | `src/demo/ui/`: signed in automatically, with the login shown on screen             |

The full list of swapped files is the `replacements` map in `vite.demo.config.ts`. Nothing under
`src/demo/` is imported by the app, so the Electron build never contains it.

Sample data comes from `src/demo/seed/`. All people, brands, item numbers and barcodes are invented.
Past sales are rung up through the normal sale code with the clock set back. Nothing is saved:
refreshing the page or pressing **Reset demo** starts over.

Demo logins: `Demo Manager` or `Demo Cashier`, password or PIN `1234`. They exist only in the demo.

## When the app changes

- **New Prisma model or column:** picked up from the schema. Nothing to do.
- **New Prisma feature** (an operator not used before): the demo shows an error naming it. Add it to
  `src/demo/db/memoryClient.ts` and to `src/__tests__/demoDatabase.test.ts`.
- **New raw SQL:** add an equivalent in `rawQuery` or `rawExecute` in the same file.
- **New hardware or network call:** add a stub and list it in `replacements`.

## Deploying

`vercel.json` holds the settings, so a new Vercel project needs only the repository and its name:

| Setting               | Value                                    |
| --------------------- | ---------------------------------------- |
| Project name          | `vantis-demo`                            |
| Repository, branch    | `K4RM-P/Personal`, `main`                |
| Root directory        | the repository root                      |
| Framework preset      | Other                                    |
| Install command       | `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci` |
| Build command         | `npm run build:demo`                     |
| Output directory      | `dist-demo`                              |
| Node.js version       | 22.x                                     |
| Environment variables | none                                     |

Do not add environment variables. The demo reads no `.env` file and must never hold a key.

## Security check before sharing

```bash
grep -rlE "supabase|service_role|PRIVATE KEY|GOOGLE_DRIVE" dist-demo   # expect no output
```
