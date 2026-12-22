# vinext-starter

A clean full-stack starter running on [vinext](https://github.com/cloudflare/vinext), with optional Cloudflare D1 and Drizzle support.

## Prerequisites

- Node.js `>=22.13.0`
- Portable: Windows, macOS, or Linux; no Bash required
- Managed Linux: managed Linux runtime with Bash, `flock`, `curl`, `sha256sum`, and GNU `timeout`
- Git and `tar` (including Windows `tar.exe`) are required for publishing; portable publication does not require Bash

## Sites Lifecycle

The Sites initializer copies the shared starter and selects managed-linux only when `SITES_MANAGED_LINUX_CONTAINER=1`; otherwise it selects portable. It saves the selection only in ignored `.sites-runtime/execution-profile.json`. Both profiles copy/configure first, then use the plugin's separate `install-dependencies.mjs` step to measure installation independently. Edit source under `app/` and follow the Sites skill for installation, preview, builds, and publishing.

Run `node <plugin-root>/scripts/configure-execution-profile.mjs` only when the profile is unknown for the current checkout and environment. Profile changes do not alter tracked source or require reinstalling otherwise-valid dependencies; restart an existing preview to use the new selection. Do not commit or upload `.sites-runtime/`.

This starter does not use `wrangler.jsonc`.

Publish archives outside the source checkout or under its ignored `outputs/` directory. Local `.env*`, `.dev.vars*`, TypeScript build state, and tool runtime directories are ignored; keep the hosting manifest, migrations, and authored scripts in source control.

`install:ci` runs `npm ci` once against the shared lockfile, disables parent-workspace discovery, and includes required dev/optional dependencies despite production/omit settings. Sharp defaults to prebuilt binaries unless explicitly configured otherwise. Do not overlap installers.

- **Portable:** Preserve host HOME, npm cache, registry, proxy, temporary paths, retry/concurrency settings, and lifecycle-script policy. Use `--prefer-offline --no-audit --no-fund`.
- **Managed Linux:** Use the existing project-local HOME/cache/tmp setup and Linux install lock, tarball preflight, and timeout. Restore the image-seeded npm cache only when its lockfile hash matches; retain network fallback. Builds keep their existing timeout. These helpers are not invoked by the portable profile.

`scripts/sites-env.mjs` preserves the caller's HOME, npm cache, proxy, XDG, and temporary-directory configuration while defaulting Wrangler and Miniflare state to the checkout. If npm reports an unwritable cache, select a writable path with `npm_config_cache` for that install. The `dev` and `start` scripts also keep Wrangler logs inside the checkout. Generated `.sites-runtime/` and `.wrangler/` directories are disposable and ignored by Git.

On portable, `npm run dev` uses `vinext dev` with HMR, starting at port 5173. Vinext records the running server in ignored `.vinext/` state, rejects an ordinary duplicate launch, and recovers stale state after a stopped process; exactly simultaneous starts can race. Pass `--port <port>` or `--hostname <host>` after `npm run dev --` when needed; keep portable previews on loopback.

For managed Linux browser QA, follow the Sites skill's managed preview reference. The daemon runs the project's Vite dev script with `--host 0.0.0.0 --port 4173 --strictPort`; use the CLI's returned URL. The ignored local profile survives the daemon's cleared environment.

The portable profile simulates ChatGPT sign-in only for loopback development requests. Visit `/signin-with-chatgpt?return_to=/` to sign in as `local_seedy` (`seedy@sites.test`, display name `Seedy`) and `/signout-with-chatgpt?return_to=/` to sign out. The development cookie preserves that identity across server restarts. Mock auth is disabled in the managed-linux profile and is not included in production builds; hosted authentication remains dispatch-owned.

Set `STUDIO_OWNER_EMAIL` to the owner's ChatGPT account email before enabling a hosted Studio build. Editor access also requires `STUDIO_OWNER_USER_ID` and an entry in `STUDIO_EDITOR_EMAILS`. Personal workspaces are available in the development server and use their own connections.

The Worker uses `vinext/server/fetch-handler`, including Vinext's config-aware image handling. After building, `npm start` runs that Worker locally through Wrangler on `127.0.0.1`, sharing `.wrangler/state` with dev preview and local D1 migrations; it does not deploy the site or simulate sign-in. Use the URL printed by the server. Pass `npm start -- --port <port>` to select a different built-preview port.

Local previews use Miniflare's placeholder `Request.cf` metadata without a network lookup. Set `CLOUDFLARE_CF_FETCH_ENABLED=true` to opt into fetching preview metadata; this setting does not change hosted request metadata.

Local tool usage metrics are disabled by default. Set `WRANGLER_SEND_METRICS=true` to opt in.

## Included Shape

- edit site code under `app/`
- `app/chatgpt-auth.ts` provides optional dispatch-owned ChatGPT sign-in helpers
- `.openai/hosting.json` declares optional Sites D1 and R2 bindings
- `vite.config.ts` simulates declared bindings for local development
- `worker/index.ts` is the production Worker entrypoint and preserves request-scoped connector bindings
- `scripts/vite/` contains the maintained Vite integrations and the vendored Sites plugin license
- `scripts/connector-preview/` contains the local connector preview Worker and session helpers
- the remaining `scripts/` files select execution profiles and run installation, development, and builds; the plugin's helpers orchestrate the Sites lifecycle
- `dist/` contains generated deployment output; `.vinext/`, `.wrangler/`, and `.sites-runtime/` contain ignored local tool state
- `db/index.ts` reads the D1 binding from the Cloudflare Worker environment
- `db/schema.ts` starts intentionally empty
- `@cloudflare/workers-types` provides Worker types; `cloudflare-env.d.ts` declares optional `DB`/`BUCKET` bindings—update these declarations if binding names change
- `examples/d1/` contains an optional D1 example surface
- `drizzle.config.ts` supports local migration generation when needed

## Workspace Auth Headers

Signed-in visitors receive both `oai-authenticated-user-id` and `oai-authenticated-user-email`. Private Sites require every visitor to sign in; public Sites may also have anonymous visitors, for whom neither header is present.

The user ID is stable for the same user on the same Site and different across Sites. Use it as the durable user key; use email and name for display or contact purposes.

SIWC-authenticated workspace sites may also receive `oai-authenticated-user-full-name` when the user's SIWC profile has a non-empty `name` claim. The full-name value is percent-encoded UTF-8 and is accompanied by `oai-authenticated-user-full-name-encoding: percent-encoded-utf-8`.

Treat the full name as optional and fall back to email when it is absent:

```tsx
import { headers } from "next/headers";

export default async function Home() {
  const requestHeaders = await headers();
  const userId = requestHeaders.get("oai-authenticated-user-id");
  const email = requestHeaders.get("oai-authenticated-user-email");
  const encodedFullName = requestHeaders.get("oai-authenticated-user-full-name");
  const fullName =
    encodedFullName &&
    requestHeaders.get("oai-authenticated-user-full-name-encoding") ===
      "percent-encoded-utf-8"
      ? decodeURIComponent(encodedFullName)
      : null;

  const displayName = fullName ?? email;
  // ...
}
```

## Optional Dispatch-Owned ChatGPT Sign-In

Import the ready-to-use helpers from `app/chatgpt-auth.ts` when the site needs optional or required ChatGPT sign-in:

- Use `getChatGPTUser()` for optional signed-in UI.
- Use the returned `userId` as the stable user key for user-owned records; do not use email as a durable identifier.
- Use `requireChatGPTUser(returnTo)` for server-rendered pages that should send anonymous visitors through Sign in with ChatGPT.
- In a Server Component, start sign-in with `<a href={chatGPTSignInPath(returnTo)} target="_top">`. The auth helper module is server-only; do not import it into a Client Component.
- Do not use `fetch`, XHR, a client-side router, or a framework link that can prefetch the sign-in route. SIWC must start as a top-level navigation.
- Never request the AuthAPI authorization endpoint directly. The dispatch-owned `/signin-with-chatgpt` route must start the SIWC flow.
- Use `chatGPTSignOutPath(returnTo)` for browser sign-out links or actions.
- Pass a same-origin relative `returnTo` path for the destination after sign-in or sign-out. The helper validates and safely encodes it.
- Mark protected pages with `export const dynamic = "force-dynamic"` because they depend on per-request identity headers.

Dispatch owns `/signin-with-chatgpt`, `/signout-with-chatgpt`, `/callback`, the OAuth cookies, and identity header injection. Do not implement app routes for those reserved paths. Routes that do not import and call the helper remain anonymous-compatible.

SIWC establishes identity only; it does not prove workspace membership. Use the Sites hosting platform's access policy controls for workspace-wide restrictions, or enforce explicit server-side membership or allowlist checks.

Use SIWC for account pages, user-specific dashboards, saved records, and write actions tied to the current ChatGPT user. Leave public content anonymous.

## Shared Studio access and Jetpack Stats

`STUDIO_EDITOR_EMAILS` is the existing allowlist for shared Studio administrators. Use the email address verified by Sign in with ChatGPT for each member. Keep `STUDIO_OWNER_EMAIL` and `STUDIO_OWNER_USER_ID` set to the workspace owner so existing shared data stays associated with the same workspace.

To connect Jetpack Stats, use **Statistiques → Configurer la connexion à Jetpack Stats** with a WordPress.com OAuth token that can read the site’s stats. For hosting-managed credentials, set `WORDPRESS_STATS_ACCESS_TOKEN`. The app password used for WordPress publishing and event registration is stored separately.

## Local D1 migrations

For a D1-backed local preview, generate SQL with `npm run db:generate`. Build once through the Sites skill's build entrypoint (or `npm run build` for standalone use) to generate `dist/server/wrangler.json`, rebuilding if bindings change. From the project root, apply each pending migration in order:

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_example.sql
```

Replace the filename with the pending migration and `DB` with your D1 binding name if different. Use `.wrangler/state`, not `.wrangler/state/v3`; Wrangler adds the versioned directories. Do not replay migrations already applied locally. This updates only the preview database; publishing applies production migrations separately.

## Diagnostic Commands

- `npm run install:ci`: perform the one locked dependency install
- `npm run dev`: start the Vite/Vinext development server
- `npm run build`: build the deployable Sites artifact
- `npm run start`: preview the built Worker locally with D1/R2 support
- `npm run db:generate`: generate Drizzle migrations after schema changes

When using the Sites plugin, follow its skill instructions for installation, builds, and publishing. These npm commands remain available for standalone use.

The portable build runs Vinext directly without a host `timeout` command. The managed-linux build uses `scripts/build-verified.sh` and its existing `SITES_BUILD_TIMEOUT` setting.

## Learn More

- [vinext Documentation](https://github.com/cloudflare/vinext)
- [Drizzle D1 Guide](https://orm.drizzle.team/docs/get-started/d1-new)

### Slugs lisibles des publications WordPress

Pour les nouvelles publications avec un mot de passe d’application, activer
d’abord le contrat REST de réservation du module WordPress et le thème qui
reconnaît ces publications. Appliquer la migration D1 `0012_studio_public_slugs.sql`
dans l’ordre prévu. Les références internes historiques restent utilisables.
Le Studio conserve le slug et le permalien renvoyés par WordPress et réutilise
un média transféré lorsqu’il retrouve sa référence dans la médiathèque.
Une connexion OAuth continue d’utiliser les slugs historiques.

### Nettoyage des cartes Instagram

Appliquer la migration D1 `0013_instagram_asset_cleanup.sql` avant mise en
service. Le Studio nettoie les nouvelles pièces jointes temporaires du carrousel
après confirmation de sa publication par Meta. Une pièce jointe rattachée à un
article ou dont l’identifiant, le slug ou l’URL ont changé reste en place. Les
anciens transferts sont conservés. Une suppression non confirmée peut être
reprise depuis le résultat de la publication, sans renvoyer le carrousel.

Le Studio distingue les jetons signalés comme expirés et les droits refusés par
Meta. Les droits de publication et de nettoyage suivent le rôle d’administration
du Studio. La publication réelle et la validation des droits Meta demandent une
recette dédiée.
### Catalogue des publications

Le Studio utilise le catalogue WordPress `heritage-libanais/v1/catalogue` par
curseur. Activer la route côté WordPress avant la mise à jour du Studio pour
inclure les pages d’événements historiques. Le flux public paginé d’articles
reste disponible lorsqu’une installation WordPress ne fournit pas encore
la route dédiée.

### Quotas et listes Brevo

Le Studio utilise un forfait e-mail actif renvoyé par Brevo. Le forfait Free
conserve 50 crédits pour les autres envois et programme au plus 250
destinataires par jour dans le calendrier de l’espace, avec 400 destinataires
au plus par demande. Les forfaits payants peuvent dépasser 400 destinataires
dans la limite des crédits disponibles et de la capacité de vérification des
listes. Les quotas externes au Studio sont confirmés par Brevo au moment de
la transmission.

Depuis le calendrier, vérifier une campagne et nettoyer sa liste temporaire
après que Brevo a confirmé l’état `sent`. Les listes permanentes, les campagnes
en attente et les anciens lots dont la liste ne peut pas être vérifiée sont
conservés. L’action peut être reprise après une erreur du fournisseur.

## Signalement des bugs du Studio

Le bouton **Signaler un bug** ouvre un formulaire. L'échec d'une composition propose aussi **Signaler ce problème** avec le message et, si disponibles, le ticket n8n, le code et l'état HTTP. L'utilisateur relit et modifie le contexte avant l'envoi. Le registre est le dépôt GitHub privé de référence, avec le préfixe `[Bug Studio]` pour retrouver les issues.

Pour activer l'envoi direct, renseigner `STUDIO_BUG_REPORTS_TOKEN` comme secret d'hébergement côté serveur. Utiliser un jeton GitHub à permissions fines limité au dépôt privé et au droit **Issues: Read and write**. Le serveur vérifie la visibilité privée du dépôt avant toute création. Sans secret, le formulaire propose de copier son contenu et de créer une issue manuellement dans GitHub. Ne pas enregistrer le jeton dans le code ou les fichiers versionnés. Voir [GitHub REST API – Create an issue](https://docs.github.com/en/rest/issues/issues#create-an-issue).
