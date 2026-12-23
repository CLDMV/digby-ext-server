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

## The zones (CLDMV/digby#13)

Three leaves, granted to `@cldmv/digby-ext-zones` alone (`callers` grants per leaf, and none of them is in `public`; every other caller is refused `PERMISSION_DENIED`). They are separate from `snapshot.set` so that views can't push zones and zones can't push a classifier.

```js
await self.server.snapshot.zones.set(Object.freeze({
	version: 12,                                 // zones' own push counter
	activation: "01JF…",                         // new for each activation of zones
	zones: Object.freeze({ "example.com.": snapshot }),
	failed: Object.freeze([]),                   // [{ zone, hidden }]: stored, enabled zones without a usable version
	disabled: Object.freeze([]),                 // [{ zone, hidden }]: stored, disabled zones without a snapshot
	older: Object.freeze([]),                    // [{ zone, since, code, message, lan }]: serving an older version. lan: true = to LAN clients only, SERVFAIL for the rest
	settled: Object.freeze([])                   // numbers of the holds that end with this push
}));
// → { ok: true, version: 12, zones: 1 }

await self.server.snapshot.zones.hold({ zone: "lan.example.com.", activation: "01JF…", number: 7, everyone: false }); // → { ok: true }
await self.server.snapshot.zones.release({ activation: "01JF…", number: 7 });                                          // → { ok: true }, also when it is gone already
```

- **`set`** validates the whole container and builds the index, and refuses with `BAD_SNAPSHOT` (field `snapshot`, the message naming the first problem) when a check fails. One bad zone refuses the whole push, and the previous index stays in use. A refused push ends no hold. A snapshot that passed once is not checked again: what was prepared for it is kept by the frozen snapshot object. Disabled zones are not served and are left out of the index's `zones` and `above`; their names are kept in `disabled`.
- **`hold`** stops the server using a zone's old version for clients outside the LAN (`everyone: false`), or for every client (`everyone: true`), before a change that affects privacy is written. It puts a new index in place with the zone held and raises the index's `strict` number, so a query that was waiting for the resolver starts again. A hold that changes nothing only adds its number. A hold on a zone the server doesn't have marks nothing and is applied to the first index that has it. It still raises `strict`, unless a hold at least as strict is open on that name already: a query from before the zone left may be waiting with its old data. `number` is new for every attempt and never used again within an activation.
- **`release`** ends a hold after a rollback. A release for a number the server doesn't know is remembered (the last 1,000, with their activation), because the undo of an action can arrive before its hold.
- **A hold ends** when an accepted push names its number in `settled`, or when a push of a newer activation is accepted. A hold is identified by its activation and number together.

| Refusal | When |
|---|---|
| `BAD_SNAPSHOT`, field `snapshot` | `set`: the container breaks a check |
| `BAD_HOLD`, field `zone`, `activation`, `number` or `everyone` | `hold` or `release`: that argument is malformed, or the number is in use already |
| `HOLD_ENDED`, field `number` | the release of this number came first |
| `HOLD_ENDED`, field `activation` | a push has been accepted, and it came from another activation, so no later push would name this hold |

The index and the holds live in `src/lib/engine/intake.mjs`, `src/lib/engine/holds.mjs` and `src/lib/holds.mjs`. Like the classifier pointer they are server-internal and cleared at `activate`; the `strict` counter is the one thing that is not.

## The answer cache and the misses (CLDMV/digby#13)

Answers the resolver fetches are kept in `src/lib/engine/cache.mjs` and fetched through `src/lib/engine/miss.mjs`. Both take everything from their caller and import only the name helpers.

**What a kept answer may be used for.** While a call runs, the resolver may ask our zones about a name server (`address(host, from)`). The call notes each different answer it got (up to 64 different lines), and the entry it leaves keeps that list. A later query uses the entry only if its own zones say exactly the same for every line, which is checked once per zones index and remembered. If one line differs the entry does not exist for that query: it isn't served fresh, it isn't served stale, it is not read as a failure, and it gives no retry time. A call that asked more than 64 different lines hands its answer to the queries waiting for it and keeps nothing.

**What can still go out after a hosted record is edited, and why.** Devices keep what they were given for the TTL of the record, and nothing here can take that back. A query that was already waiting on a call when the edit reached the server may still get the old version of a hosted record, for at most 4 s (the deadline of one query). Nothing learnt through the old data goes out once the edit has reached the server, which is 0.25 to 5 s after the save.

**Calls.** A query joins a running call only if it runs under the same `strict` counter; otherwise it starts its own call, which takes the place. A call that lost its place (replaced, flushed, or one that asked too much) still answers its waiters, and stores nothing: no answer, no failure, no retry time. `miss.flush` is called before `cache.flush` with the same argument. Calls a client started count as open from start to end, in total and per client address (`pending.total`, `pending.client`, `pending.internal`); a new call over the limit is answered stale or SERVFAIL and counted in `pending.refused`. Lookups are limited to 20 together.

**Waiting queries hold no copy.** A waiting query looks into the cache with its own zones and the policy of that moment when it needs a copy: at `stale.wait` and when its call fails or its deadline comes. At `stale.wait` with nothing usable it waits on to its deadline with a second timer. `stale.enabled` and `stale.window` apply to the copies already kept, in both directions, so an entry past its window is kept until it is evicted by size, because a longer window may bring it back.

**Memory.** An entry counts 900 + 2 x the key + what its records hold (a record 160 plus its parts: a string 40 + 2 per character, a byte array 256 + its length or 384 + its length over 64 octets, a list 200 + 16 per item, any other object 40 + 16 per field), plus its body once made. One entry counts at most 2 MiB before its body; an answer over it is a fault and a failure, and is never encoded.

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
