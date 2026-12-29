# Development

There are two parts: the server (Node.js, in `src`) and the UI (Angular, in `animetarr-ui`). Both need Node.js 26 or later.

## Build the client UI

The server only starts once the UI has been built into `dist/ui`:

```shell
$ npm --prefix animetarr-ui ci
$ npm run build:ui
```

While developing, `npm --prefix animetarr-ui start` serves the UI at `http://localhost:4200` and reloads it on changes. It passes the API's requests on to a server at port 3000.

## Start the server

Copy `.env.example` to `.env` and enter your [settings](../README.md#settings). Without Docker, the database is kept in `data` in the current directory, unless you set `DATA_DIR`.

```shell
$ npm ci
$ npm run build
$ npm start
```

While developing, `npm run dev` runs the server from source and restarts it on changes.

## Checks

```shell
$ npm run lint
$ npm run typecheck
$ npm test
```

The UI has the same three: add `--prefix animetarr-ui`. All of them, both builds and a Docker build also run in CI for every pull request.

The UI takes the types of the API from the server, in `src/models/api.ts`, so there is only one copy of them.

## Colors

Components only use the variables of `animetarr-ui/src/styles.scss` and Material's `--mat-sys-…`, never a color of their own, so that every theme applies to them. Light and Dark are in that file, the other themes in `src/schemes/_schemes.scss`. A new variable needs a value in each of them, unless it only follows from others.

To add a theme, also add its name and background to `src/app/core/theme.ts` and `public/theme.js`. The tests check that all of these agree, that no color is missing, and that texts have a contrast of at least 4.5:1, and the edges of controls and the focus 3:1. If you use a color for a text or on a surface where it wasn't before, add that pair to `schemes.spec.ts`.

## Releasing

Before a release, set the same version in `animetarr-ui/package.json`. `npm version <patch|minor|major>` runs the checks, then commits and tags the new version. It does not push or publish anything, so do that yourself afterwards:

```shell
$ git push --follow-tags
$ docker build -t kariudo/animetarr .
$ for tag in latest v3 v3.0 v3.0.0; do
    docker tag kariudo/animetarr "kariudo/animetarr:$tag"
    docker push "kariudo/animetarr:$tag"
  done
```

Replace the example tags with the new version's major, minor and full version. Always push all four, so that people pinned to a tag such as `v3` keep getting updates. Push it as `beta` too, so that nobody there is left behind.

### Betas

`kariudo/animetarr:beta` is `master` between releases. It is built from a clean copy, with the next version and the number of merges since the last release as its version. Nothing is committed or tagged:

```shell
$ version="3.2.0-beta.$(git rev-list --first-parent --count v3.1.0..master)"
$ copy=$(mktemp -d) && git archive master | tar -x -C "$copy"
$ npm --prefix "$copy" version "$version" --no-git-tag-version --ignore-scripts
$ docker build -t kariudo/animetarr:beta "$copy"
$ docker push kariudo/animetarr:beta
```
