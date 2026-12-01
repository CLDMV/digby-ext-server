# `server` extension

> Server — built on @cldmv/rummage.

| | |
|---|---|
| **id** | `server` |
| **node half** | `src/api/server/` → `ext.<app>.server.*` |
| **renderer half** | `src/view/server/` (composed; folder presence opts in) |
| **required** | no |
| **activation** | `onStartup` |
| **soft deps** | — |

## What it does

The server half is where DNS answers are produced and where the views classifier is consulted (the query-time
order is the server design's, G1 — nothing of it is built in slice 1). What slice 1 lands is the door the
compiled views classifier arrives through: `server.snapshot.set`, granted to the views extension alone, and the
internal pointer it fills.

## The classifier snapshot (CLDMV/digby#63)

- **`snapshot.set(kind, snapshot)`** (`src/api/server/snapshot/set.mjs`) stores `snapshot` as the current pointer
  for `kind` and answers `{ ok: true, version }`; a second set replaces the pointer. `kind` is `"views"` — the
  only kind the design defines (`BAD_KIND`, field `kind`, otherwise). The snapshot must be frozen, carry a
  `classify` function and an integer `version` (`BAD_SNAPSHOT`, field `snapshot`, otherwise).
- **The grant:** the manifest opens the leaf to `@cldmv/digby-ext-views` only —
  `callers: { "snapshot.set": ["@cldmv/digby-ext-views"] }` — and the leaf is not in `public`. The entry is
  relative to the package's OWN mount, the slug: rummage resolves it as `mountPathOf(ext) + "." + entry`, so
  `"snapshot.set"` opens `server.snapshot.set` (rummage `docs/extension-host.md:330` — `"drive.scope"` sits on
  the registrant whose leaf is `project.drive.scope`). Every other caller, extension or client, is refused
  `PERMISSION_DENIED` by the host before the leaf runs. The allow path is proven in views' own composed suites;
  no suite composes a stand-in under either package.
- **The pointer** lives in `src/lib/state.mjs` (`setCurrent` / `current` / `clearPointers`), server-internal:
  no leaf publishes a getter, and the future query path reads `current(kind)` like the rest of the lib. The
  pointer is cleared at `activate`, so a fresh boot fails closed until views pushes a classifier.

## The sectional layout

Both halves are slothlet trees mounted at `ext.<app>.server` — the node tree on the
ext-host, the view tree on the renderer's composed instance. Sibling leaves reach each other
through `self`; other extensions reach you through `self.ext.<app>.<slug>.*` (permission-
gated); shared non-leaf code lives in `src/lib/` (directly importable, shared across
instances). Remember the EXTENT RULE: `self`/scoped bindings only dereference inside a call
that entered through the composed api — capture what a stored closure needs during
`activate()`/your render (`context.own` is your own composed node, handed to you).

## Public API

What `context.extensions.get("server")` returns. Document each method.

## Commands

`manifest.contributes.commands` — list each id + what it does.

## Contributes

Views (with target slots), settings, action types, source types.

## Settings

`manifest.settings` — id, type, default, what it controls.

## Notes / gotchas

Anything non-obvious.
