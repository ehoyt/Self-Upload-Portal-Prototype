# OMLT Map Data Upload

This package is the source for the Online Maps for Land Trusts self-service data upload portal. It includes the React interface, server-side file validation and staging, admin review, integration code, database migrations, and six Excel templates.

## Build

Use Node.js 22.12 or newer and npm. From the extracted project folder, run:

```sh
npm ci
npm run build
```

The build writes browser assets to `dist/` and the Worker entry point to `dist/server/index.js`.

## Push To GitHub

Create an empty repository on GitHub. Extract the ZIP and run these commands from the folder containing this README. Replace the example URL with your repository URL.

```sh
git init -b main
git add .
git commit -m "Add OMLT map data upload portal"
git remote add origin https://github.com/YOUR-ACCOUNT/YOUR-REPOSITORY.git
git push -u origin main
```

This archive includes the existing Site project identifier and the configured Adirondack Research destination defaults. Review those values before publishing the source in a public repository.

## Run The Full Portal

The current deployment uses ChatGPT Sites for sign-in and Worker hosting. The Worker expects a D1 database binding named `DB`, an R2 bucket binding named `BUCKET`, and trusted identity headers supplied by the hosting platform. Apply the SQL migrations in `drizzle/` in numeric order when setting up a new database. On a different host, provide equivalent bindings and trusted authentication before exposing the Worker.

Set `OMLT_INITIAL_ADMIN_EMAIL` in the deployment environment. Configure OAuth credentials and `OMLT_INTEGRATION_MASTER_KEY` as deployment secrets using `.env.example` as a reference. Administrator email delivery also uses `RESEND_API_KEY` and `OMLT_MAIL_FROM`, with `OMLT_ADMIN_ALERT_EMAIL` as an optional recipient override.

GitHub stores the source. The full portal needs a Worker backend and authentication. ArcGIS Online publishing is currently simulated by the portal. The Dropbox integration can archive files when configured.
