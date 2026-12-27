# `server` extension

> Server — built on @cldmv/rummage.

| | |
|---|---|
| **id** | `server` |
| **node half** | `src/api/server/` → `ext.<app>.server.*` |
| **renderer half** | `src/view/server/` (composed; folder presence opts in) |
| **required** | no |
| **activation** | `onStartup` |
| **soft deps** | `@cldmv/digby-ext-resolver` ([The resolver](#the-resolver)) |

## What it does

The server half is where DNS answers are produced and where the views classifier is consulted. It makes its engine at the start; views and zones push what it answers from (below), and its policy is the `server-policy` record ([The policy](#the-policy)). Nothing listens on the network yet.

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
- **`snapshot.served()`** (`src/api/server/snapshot/served.mjs`) answers `{ views: version | null }` from the same
  pointer: the version of the classifier the server answers with, `null` while it has none. It needs no running
  engine and names no address. It is granted to `@cldmv/digby-ext-views` only (CLDMV/digby#159): views asks
  while it has a failed or stuck run to report.
- **The pointer** lives in `src/lib/state.mjs` (`setCurrent` / `current` / `clearPointers`): no leaf hands the
  snapshot out, and the query path reads `current(kind)` like the rest of the lib. The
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

- **`set`** validates the whole container and builds the index, and refuses with `BAD_SNAPSHOT` (field `snapshot`, the message naming the first problem) when a check fails. One bad zone refuses the whole push, and the previous index stays in use. A refused push ends no hold. A snapshot that passed once is not checked again: what was prepared for it is kept by the frozen snapshot object. Disabled zones are not served and are left out of the index's `zones` and `above`; their names are kept in `disabled` (see [a zone that is switched off](#a-zone-that-is-switched-off)).
- **Records set aside** (CLDMV/digby#77): zones leaves a record that breaks a rule out of a snapshot and puts a mark on its name. A node may carry `aside: { types: [16], rest: false, below: false }`; a node without one is served as ever.

  | Field | What is closed |
  |---|---|
  | `types` | these types. A closed type has no rrset in the node |
  | `rest` | every type the node has no rrset for |
  | `below` | every question at or below the name. Never on the zone's own name |

  A client that asks for something closed gets SERVFAIL with extended error 14 (Not Ready) and empty sections: never "doesn't exist", never another record's answer, also at the end of a CNAME chain. It names no reason. A question for ANY gets the types that are there, and the error only when there are none. The same goes for a DS question at a zone of ours whose parent zone has closed the NS or DS at that name. `address` gives a name server with a closed address the addresses that are left, or an empty list, also below the delegation in use, where it otherwise says nothing about a name.

  The server uses the marks of the copy a client is served from and checks nothing about them. A mark that would tell a client outside the LAN that a private name exists has to be left out of `stripped` by zones.
- **`held: "outside"`** on a primary or secondary snapshot serves the zone to the LAN only and answers clients outside with SERVFAIL, as `older` with `lan: true` does. No other value is accepted. A hold for every client still wins, and when it ends the zone goes back to `"outside"`.
- **`hold`** stops the server using a zone's old version for clients outside the LAN (`everyone: false`), or for every client (`everyone: true`), before a change that affects privacy is written. It puts a new index in place with the zone held and raises the index's `strict` number, so a query that was waiting for the resolver sees the hold when it runs again, and no query made after the hold joins a call from before it. A hold that changes nothing only adds its number. A hold on a zone the server doesn't have marks nothing and is applied to the first index that has it. It still raises `strict`, unless a hold at least as strict is open on that name already: a query from before the zone left may be waiting with its old data. `number` is new for every attempt and never used again within an activation.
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

**How a kept answer is sent.** An answer from outside is encoded once and then sent from those octets with its TTLs lowered by its age, as long as nothing of ours is in it: no alias of ours in front, no name in its chain that a zone of ours answers for, and no denial of a name a zone of ours is under. Otherwise the reply is put together from the kept records each time, which also happens to every answer from outside while a switched-off zone the client may see exists. The reply is the same either way, except that an answer too large to send is then SERVFAIL made once for the entry.

**What an edit reaches.** An edit reaches every answer Digby sends for your own records from the moment the zone is updated on the server (0.25 to 5 s after the save), also for questions that were already waiting for an outside server. Devices keep what they were told before until its TTL ends, and nothing here can take that back. An answer from a server that public DNS named stays until its TTL ends too, when a zone of ours later comes to cover that server's name.

**Calls.** A query joins a running call only if it runs under the same `strict` counter; otherwise it starts its own call, which takes the place. A call that lost its place (replaced, flushed, or one that asked too much) still answers its waiters, and stores nothing: no answer, no failure, no retry time. `miss.flush` is called before `cache.flush` with the same argument. Calls a client started count as open from start to end, in total and per client address (`pending.total`, `pending.client`, `pending.internal`); a new call over the limit is answered stale or SERVFAIL and counted in `pending.refused`. An early refresh (below) is counted apart, under limits of its own. Lookups are limited to 20 together.

**Waiting queries hold no copy.** A waiting query looks into the cache with its own zones and the policy of that moment when it needs a copy: at `stale.wait` and when its call fails or its deadline comes. At `stale.wait` with nothing usable it waits on to its deadline with a second timer. `stale.enabled` and `stale.window` apply to the copies already kept, in both directions, so an entry past its window is kept until it is evicted by size, because a longer window may bring it back.

**An answer that must not outlive its TTL (CLDMV/digby#165).** The resolver may mark an answer with `extend: false`, beside its `rcode`, `answers`, `authorities`, `authenticated` and `next`; the field is there only then. Such an answer is kept until the first of its TTLs has run out, lowered by `cache.ttl.max` and `cache.negative.max` but never raised by `cache.ttl.min`. Then it is gone: it is never served stale, whatever `stale.*` says now or later, so a question that then gets no answer is SERVFAIL. It is never asked again early. It replaces no good answer that can still be used; that one stays until it ends by itself. One that no longer fits your zones is replaced, although its TTL has not run out. One exception: a question that already holds such an answer, while it waits for the rest of its chain from outside, still sends it if it runs out during that wait, at most `pending.deadline` later; its records that have run out have TTL 0. The mark is not sent to clients. A client, or a resolver behind Digby, may still keep the answer longer on its own, which no DNS reply can forbid.

**Memory.** An entry counts 900 + 2 x the key + what its records hold (a record 160 plus its parts: a string 40 + 2 per character, a byte array 256 + its length or 384 + its length over 64 octets, a list 200 + 16 per item, any other object 40 + 16 per field), plus its body once made. One entry counts at most 2 MiB before its body; an answer over it is a fault and a failure, and is never encoded.

## A question that waits for an outside server

After every wait the question is worked out again from the top: the client is classified, and the walk through our zones starts from the name asked, with the views and zones of that moment. A waiting question keeps only answers from outside, each checked against the zones of now before it is used, and asks again only for what it has no answer for. It also keeps the client's address and the question, not the packet it came in.

**The deadline.** A question waits at most `pending.deadline` (4 s) from its first call, however often the zones change. After that nothing more is asked, and it gets what there is, else SERVFAIL.

**The one case that fails.** A name fails after 4 s only when every change gives a new value to exactly the name server, forward server or alias target that the question needs, faster than the outside answer arrives. Each answer then belongs to a question that no longer exists. Editing anything else, however often, fails nothing.

**One edit can also cost the rest of the 4 s** when the old server is dead: a question with no expired answer to fall back on waits out the call it started before it looks at the zones again, so it only then learns of the new server. So can a question asked after an edit that holds nothing back and leaves the route as it was: it joins that call, and may share its end, the time-out included.

**Outside answers are limited.** The answers one question holds may count 64 KiB together. A question that would need another call beyond that is SERVFAIL, and counted in `parts.large`, which appears in the counters with the first one.

**Memory.** At the default `pending.total` of 2,000 the outside answers held by waiting questions come to at most 125 MiB, and at the highest value the policy allows (20,000) to 1.25 GiB.

**Without a resolver** (not installed, or switched off: `status().resolver` is false) every question that has to leave the zones and isn't cached is SERVFAIL with extended error 14, Not Ready. A resolver that is there but not ready gives the same reply.

**What the resolver is told** with each question, beside the route, the client's view and the DNSSEC flags:

- `lan`: whether the client is on the LAN.
- `deadline`: when the call ends, on the engine's clock.
- `asker`: the client's address. For a call that others joined, the address of the one who started it.
- `fresh`: true for an early refresh, which must not be answered from an older proof.
- `route.above`, for a forward or stub zone: `"signed"` when no zone of ours lies above it, else `"none"`.

**Failures that aren't kept.** When the resolver says it is busy or not ready, or that the question went round in a circle, the reply says nothing about the name: the next question asks again. An expired answer is still sent instead. Every other failure is remembered for `cache.failure` seconds.

**Digby's own packets.** `own(bytes, from)` looks at every query first. `false`: an ordinary query. `true`: one of ours, dropped without a reply. `"back"`: one of ours that another server passed back, answered SERVFAIL, whatever it asks.

**Private zones and clients outside.** A client outside the LAN gets the same reply for a name in a private zone whether that zone is switched on, switched off or failed, so switching a zone off shows nobody that it exists. Where nothing of ours that this client may see covers the name, no outside server is asked about it: a client that may use recursion and asks for it gets SERVFAIL (HINFO for ANY), and any other gets what it would get for any outside name, normally REFUSED. (The reserved names themselves, such as `home.arpa`, are the exception: their public proof is asked for every client that asks for it.) A private zone for the root, `.`, hides nothing: every name lies below it. A forward zone `.` to a server at home is such a zone, and clients outside that may use recursion get public names from the public DNS.

## Popular names are asked again before they run out (CLDMV/digby#112)

When a question is answered from the cache with an answer that is popular (the third time or more) and has little of its life left (the last tenth, at least 5 seconds), Digby asks for it again in the background, after the reply has gone out. Nobody waits for such a name any more. It costs a few extra questions to the outside. If that fails, the answer stays as it is and runs out as before; no answer is ever used longer than its records allow.

Answers that live less than 10 seconds and answers that say a name doesn't exist are left alone. At most 50 names are asked again at once, 10 for one client outside your internal networks, and none while Digby is busy.

Behind a router that keeps answers itself this rarely does anything: the router asks again only when its own copy has run out, which is when Digby's has too.

To switch it off, set `prefetch.enabled` to `false` in the engine's settings.

## Transports (CLDMV/digby#115)

The engine answers over four transports. What differs between them is one table, `src/lib/engine/transport.mjs`:

| | `udp` | `tcp` | `tls` | `https` |
|---|---|---|---|---|
| `limited`: replies pass the rate limiter | yes | no | no | no |
| `whole`: up to 65,535 octets, never cut | no | yes | yes | yes |
| `minimal`: ANY may get one type only | yes | no | no | no |
| `keepalive`: the answer names the idle time when asked | no | yes | yes | no |
| `padded`: padding when asked | no | no | yes | yes |

The engine takes all four; nothing listens for `tls` or `https` yet.

**Padding.** A question over `tls` or `https` that carries the padding option (RFC 7830) gets a reply padded to the next multiple of 468 octets (RFC 8467 section 4.1), at most 65,535. The UDP size in the question's OPT record doesn't cap it: RFC 7830 section 4 says it does, but that size is about UDP. Over UDP and plain TCP the option is ignored. These replies stay unpadded: those to a question without the option, those without an OPT record (the message couldn't be read, it wasn't a query, or the engine failed on it), and those of 65,532 octets and more.

## When you change a zone

**Deleting a zone, creating one, or making a private zone public again** can take a while to be seen: a device that was told a name doesn't exist may believe it for up to 3 hours.

## A zone that is switched off

A zone that is switched off is answered as if it weren't there (CLDMV/digby#13). Its names get what the next zone of yours above them says, a forward or stub zone included, and where none covers them they are **looked up on public DNS servers, so private names can leave your network**. That is so for a question that was already waiting at the zone's own servers too. A hosted zone above it that delegates the name still sends the question to the delegated servers, and one without a delegation there answers from its own records.

**60 seconds.** While a zone is off, what Digby says about its names may be kept for at most 60 seconds, so that devices find the zone again soon after it is switched on: every TTL of a reply about a name in it, of a DS answer for a zone just below it, and of an answer that says a name above it doesn't exist, and the proofs and redirections from a zone above that could be used to answer for it later. This applies only to devices that could see the zone while it was on. For a device outside the network a private zone that is off looks exactly like one that is on.

**A device keeps what it already has** until that TTL ends: the addresses it got while the zone was on, or a "doesn't exist" from it. Nothing can take that back.

**The names that never leave your network stay inside,** also when a zone of yours for them is switched off (see [below](#names-that-never-leave-your-network)). Where the next zone would send such a name away (a forward or stub zone, or a delegation in a hosted zone), Digby answers it itself, as if there were no zone. A hosted zone above that doesn't delegate the name answers it from its own records.

**What stays visible.** A switched-off zone that is **not** private shows itself to devices outside the network by the 60 seconds, also one that was never switched on. A zone that is still being prepared and has no address yet counts as not private under "auto". So somebody outside who guesses its name can tell that it is stored. It holds nothing private, and switching it on would show more. If even the name of a zone is a secret, set the zone to "Private".

## Names that never leave your network

Some names mean something only inside a network. Digby answers them itself and never asks an outside server about them (CLDMV/digby#72):

| Names | The answer |
|---|---|
| reverse lookups of private addresses (10/8, 172.16/12, 192.168/16), of 100.64/10, 169.254/16, 0/8, 127/8, the documentation ranges and 255.255.255.255, of the IPv6 addresses `::`, `::1`, fd00::/8, fe80::/10 and 2001:db8::/32; `home.arpa.`, `service.arpa.`, `test.` | the name itself exists and has a SOA and an NS; every name below it doesn't exist |
| `localhost.` and every name below it | 127.0.0.1 and `::1` |
| `invalid.`, `onion.`, `local.` and every name below them | doesn't exist |
| `resolver.arpa.` | it and every name below it exist; only the name itself has records (SOA and NS) |

A name below `*.localhost.` or `*.resolver.arpa.` itself, such as `a.*.localhost.`, follows the wildcard rules and does not exist.

The list is in `src/lib/engine/reserved.mjs`. Records of a built-in zone have a TTL of 60 seconds. SOA at `localhost.` gets an answer where RFC 6761 wants a negative one, which does no harm. A device that may not use recursion is refused these names, as it is every name that isn't yours.

**Your own zones win.** A stored zone at, above or below one of these names answers for the names in it, whether it is hosted, forward or stub; one that failed or is being changed gives SERVFAIL, and the name still stays inside. A zone that is switched off doesn't count, and never lets one of these names out (see [a zone that is switched off](#a-zone-that-is-switched-off)). A forward zone `in-addr.arpa.` takes every private IPv4 reverse lookup to its servers; the IPv6 ones are under `ip6.arpa.`. **A zone `.` never wins**, a hosted root included: somebody whose own root delegates one of these names needs a zone for that name too. Nor does Digby take from your root the address of a name server named under one of them, so such a server needs a stored zone for its name. DS records are the exception: where your own root delegates exactly such a name, a device that may use recursion gets its DS record answered from your root (not for `local.`, `onion.` or `invalid.`), and see the last paragraph of this section. A private zone does not exist for devices outside the network: they get what they would get without it. An alias that leads to one of these names, from a zone of yours or from an outside server, is answered by Digby too, unless a zone of yours other than `.` covers the target.

**If your router knows your devices,** and you forward everything to it, add a forward zone for each of these that you use. Without it the names are answered "doesn't exist", as if the device weren't there:

| What you use | Forward zone, to the router (here 10.0.10.1) |
|---|---|
| reverse lookups of your IPv4 addresses | `10.in-addr.arpa.` (the one for your range) |
| reverse lookups of your IPv6 addresses | `d.f.ip6.arpa.` for fd00::/8; `8.e.f.ip6.arpa.` to `b.e.f.ip6.arpa.` for link-local |
| device names under `home.arpa.` | `home.arpa.` |
| your own domain ending in `.local` or `.test` | that domain, such as `corp.local.` |

**Counted.** Replies that a built-in zone made are counted in `builtin`, which appears in the counters with the first one; while it is missing it means 0. The number includes `localhost.`, failed DS proofs and names that no router is expected to answer, so it is only a hint: on a home that expects its router to answer some of these names, a number that keeps rising is a reason to look for a missing forward zone.

**The one question that does go out.** A device that checks DNSSEC itself asks for the DS record of one of these names, to learn that it is not signed. For the reverse names, `home.arpa.` and `service.arpa.` Digby asks for the public answer, and asks for nothing else about them. Where no public proof is published (see the next section), that answer proves nothing and such a device may refuse the local one. A fetched answer keeps its own TTL; when it cannot be fetched, Digby answers that there is no DS record, for `cache.failure` seconds (5 by default, at most the negative TTL of the zone that answers, which is 60 for a built-in one). With your own `.` zone the question goes where that zone sends it: to its forward servers, or to the servers of a delegation above the name, such as one for `arpa.`. Where it sends it nowhere (a hosted `.` without such a delegation, a hosted zone of yours at the name itself under a hosted `.`, or a `.` that failed, is being changed or is closed to the device), Digby answers that there is no DS record, without a proof, and such a device may refuse the local answer. A `.` zone that is switched off counts as no zone: the public answer is asked for.

## Clients that validate DNSSEC themselves

Most devices leave validation to Digby and need nothing. A client that validates itself (a validating forwarder such as Unbound, BIND or Knot behind Digby, or `systemd-resolved` with DNSSEC on) needs to be told to trust a zone that is hosted here, or that is a forward or stub zone for an unsigned zone, when the zone's public parent is signed. That goes for private names like `lan.example.com.` and just as much for a registered domain you host here as a private copy.

- **Unbound:** `domain-insecure` for the zone.
- **BIND:** a negative trust anchor (`validate-except`) and a `forward only` zone pointing at Digby. Without the second, BIND may use a public proof to answer that your zone doesn't exist.
- **Knot Resolver:** a negative trust anchor and a `STUB` policy pointing at Digby, for the same reason.

These work without any of that, as long as Digby can fetch the public proof (see [the one question that does go out](#names-that-never-leave-your-network)): `home.arpa.`, `service.arpa.` and the reverse zones of 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 and fd00::/8. The reverse zones of 0/8, 127/8, the documentation ranges, `::1` and fe80::/10 need it, because no proof is published. A stub or forward zone that is signed needs nothing either: Digby fetches its DS from the parent, unless the zone is below one of the [names that never leave your network](#names-that-never-leave-your-network) and no stub or forward zone of yours above it, other than `.`, gives Digby somewhere to ask.

**What can leave your network.** Digby answers for your own zones itself and asks nobody. There are two exceptions. The name of a stub or forward zone that is **signed** is sent to its public parent when a device checks its signature, also when the zone is private, for example `corp.example.com.` Names inside the zone aren't sent. And if you delegate part of a zone to another name server whose own name is in no zone in Digby, that server's name is looked up in public DNS, unless it is one of the names above. To keep it inside, host the zone it belongs to. A signed zone of yours below one of the names above, or exactly at `test.`, `local.` or another one without a public proof, is not asked about in public either, unless a forward or stub zone of yours above it, other than `.`, sends the question there.

**With `dig`.** `dig DS` for a signed stub zone shows "no DS" unless you add `+dnssec`.

## The resolver

Names outside your zones are looked up by `@cldmv/digby-ext-resolver`. It is optional: the server doesn't require it, it may be switched off while the server runs, and an app names both extensions itself. `src/lib/upstream.mjs` is the one way there.

- **Without it** (not installed, switched off, or not ready) your own zones are answered as ever. A question that has to leave them is SERVFAIL with extended error 14, or gets an expired answer that is still kept. A private zone looks the same from outside as with the resolver running.
- **The listeners** are handed to `upstream.listeners(list)`, the whole list after every bind. A resolver that isn't there, or that was started anew, is given them again with the first question that comes back `unready`, at most once a second. So the first question after a restart fails, and the resolver's status says it has no listeners until somebody asks.
- **Its own packets.** A question of the resolver can come back to the server, over a router that asks Digby. The resolver alone knows its packets: it gives the server a function, which is asked for each query. The server takes that function again whenever it looks for the resolver, always before it hands over the listeners.
- **A check switched off or on again** for one domain (CLDMV/digby#16). The server follows the resolver's entries (`resolver.trust.follow`) and, for each domain it is told of, drops everything it has kept at or below the name, and every answer for which the check of that domain was left out, under whatever name it is kept: a kept answer has the list `unchecked`. Kept failures go too, since an alias elsewhere may have failed at that domain. A question that is waiting meanwhile doesn't use such an answer either, one that was asked for before included, and asks again.
- **Checking on again, and own keys** (CLDMV/digby#166). An answer from a time with `validation` at `off` or `permissive` has no list, and an alias elsewhere may have been answered with or without a domain's own keys. So when checking is `on` again, and when own keys come, change or go, the resolver says so and the server drops everything it has kept, whoever is waiting for it included.
- **When nobody followed** (the resolver was switched off or started anew), nobody can say what changed, so as soon as the server follows again every answer with a list is dropped, and the kept failures. The rest stays, the expired answers for an outage included, unless the resolver says that it may not be used: the server gives it back what it was told last about the checking its answers rest on, and the resolver compares that with its own policy and own keys as soon as it has read them. If a resolver answered that the server didn't follow, or that said nothing of this, everything goes. It looks for the resolver a few times a second, with no question needed. An `unready` alone drops nothing: during an outage every question may end so. A change is in force, and heard of, about a quarter of a second after it was saved: the resolver ends its calls under the old rule itself and waits for no server.
- **The clock.** The deadline of a question is on `performance.now()`, so the engine's clock has to be that one. With another, every question ends at once with extended error 22.
- **Stopping.** Close the engine first, which ends its calls to the resolver over their signal, then the upstream, which hands the resolver an empty list of listeners.

## The sectional layout

Both halves are slothlet trees mounted at `ext.<app>.server` — the node tree on the
ext-host, the view tree on the renderer's composed instance. Sibling leaves reach each other
through `self`; other extensions reach you through `self.ext.<app>.<slug>.*` (permission-
gated); shared non-leaf code lives in `src/lib/` (directly importable, shared across
instances). Remember the EXTENT RULE: `self`/scoped bindings only dereference inside a call
that entered through the composed api — capture what a stored closure needs during
`activate()`/your render (`context.own` is your own composed node, handed to you).

## Public API

The commands below. Zones and views push their snapshots through the leaves above.

`server.askers.leaving(classify)`, for the views extension only: of the busy addresses that are inside now (more than 50 questions in ten minutes), those that wouldn't be under `classify`, a function `(address, listener)` of the views as they would be. Each is `{ address, listener, asked, before, after }`, at most 64, public addresses of an internal view included. It changes nothing, and it throws what `classify` throws.

## Commands

The server makes its engine when it starts. Without a resolver every question that has to leave your zones is SERVFAIL, as described above.

| Command | Answers | Who may run it |
|---|---|---|
| `server.stats` | the state of the engine, and `policy: { source, error, current }`; for administrators `askers` too, see [private addresses that count as strangers](#private-addresses-that-count-as-strangers) | signed-in people; `askers` for administrators only |
| `server.lookup` | what a device, or a view, would be answered for a name now; see [Looking a name up](#looking-a-name-up) | signed-in people for what your own zones answer; everything else, `source` and `elapsed` for administrators only |
| `server.cache.flush` | `{ removed, displaced }`; takes `{ name, view, below }`, and empties everything without them. A name may be written with or without the last dot; one that isn't a domain name is `BAD_NAME`, and an argument that isn't such an object, or has another key, is `BAD_ARGUMENT` | administrators whose key may write. A read-only one is refused `read-only` |
| `server.cache.dump` | one page of what is kept, `{ entries, next }`; takes `{ after, limit }` | administrators, read-only ones included. It shows what clients looked up. A record that can't be written out is shown as `; a record that can't be written out` |

`server.names.kept({ name })` is a leaf without a command: true when the name is one of those that [never leave your network](#names-that-never-leave-your-network), whether or not a zone of yours covers it. A name that isn't a domain name is `BAD_NAME`. Every leaf is refused to other extensions.

In what `server.stats` answers, `ready` means that both snapshots have arrived. `failed` names the zones that answer SERVFAIL because they have no usable version, `held` those refused to clients outside or to everyone, in the middle of a privacy change or because only the LAN may still get their older version, and `older` those that still serve the version from before an edit that didn't take.

## The policy

The policy is one record, `server-policy`, written by administrators. No record means the defaults. The sections and their ranges are in `src/lib/engine/policy.mjs`.

- **What is stored is what was written.** The defaults are never filled into the record.
- **An update replaces a section whole.** Writing `{ rrl: { rate: 5 } }` over `{ rrl: { rate: 10, slip: 3 } }` leaves `slip` at its default. The other sections stay.
- **A write is refused** with `BAD_POLICY` and the field, such as `rrl.rate`, when a value is out of range or a key isn't part of the policy, and also when a section already stored no longer passes. Replace that section to repair it; `{}` takes a section back to its defaults.
- **It takes effect** within a quarter of a second, from the next query. Deleting the record brings back the defaults.
- **A stored record that no longer passes,** or one that can't be read, changes nothing: the policy in force stays, `status().policy.error` names the field, one warning is logged, and it is read again every 5 seconds. After a restart there is no policy in force to keep: **the defaults run until the record can be used**, which may be looser than what you chose, and `policy.source` is `default` beside the error.
- **`policy.current`** is true when the engine runs what the record said at the last look. It is false until the first read has ended, while a change is being read, and as long as there is an error.

## Looking a name up

`server.lookup` answers what Digby would tell a device that asked now, and why.

```js
await self.server.lookup({ name: "www.example.com", type: "A", client: "10.0.10.50", listener: "lan" })
{
	question: { name: "www.example.com.", type: "A" },
	view: "lan", lan: true, recursion: true,
	rcode: "NOERROR", flags: ["qr", "aa", "rd", "ra"],
	answers: ["www.example.com. 3600 IN A 10.0.10.20"], authorities: [], additionals: [],
	source: "zone", zone: "example.com.", steps: [{ name: "www.example.com.", found: "data", zone: "example.com." }],
	error: null, size: 60, truncated: false, elapsed: 0.2
}
```

| Input | Meaning |
|---|---|
| `name`, `type` | what is asked. A type that isn't asked of a server (a zone transfer, `OPT`, `TSIG`) is `BAD_TYPE` |
| `client`, `listener` | whose eyes: the address is classified the way a packet's is |
| `view` | that view instead. Whether it counts as your own network then comes from `client`, or from the view's `internal` without one |
| `recurse` | the RD bit, `true` unless said |
| `dnssec` | the DO bit, `false` unless said |
| `transport` | `"udp"` (the default) or `"tcp"`, which decides `truncated` |

One of `client` and `view` is needed. The device played sends EDNS with the server's own size, so `size` counts the 11 octets of that record. A truncated answer is shown whole, with `truncated: true`.

**It leaves no trace.** A lookup counts in no statistic and no rate limit, doesn't mark a kept answer as used or bring on an early refresh, and keeps nothing: a server it asks for itself gets a call that no device's question joins and whose answer is not stored. It does use what is already kept, and waits for a call that a device's question has under way. Where an expired answer is kept, a device may be given it at once, or before a slow server answers, while a lookup asks and can show the newer one. At most 20 lookups are with servers at once, those that wait for a device's call among them; the next one is `BUSY`.

**What only administrators may look up.** Anybody signed in may look up what your own zones answer by themselves, for any client or view, private names included: they can read those records anyway. Everything else is for administrators, one with a read-only key included, and is refused with `PERMISSION_DENIED`: names on the internet, names in a forward or stub zone, names below a delegation, and a name of yours whose CNAME leads out of your zones. The TTLs of such an answer, or with `recurse: false` that there is one at all, show what somebody at home looked up lately. The refusal comes before the memory is looked at and is always the same, so it says nothing about that. Where an answer came from (`source`) and how long it took (`elapsed`) are told to administrators only.

| Refusal | When |
|---|---|
| `BAD_REQUEST` | neither `client` nor `view`, an address that isn't one, or a field it doesn't take |
| `BAD_NAME`, `BAD_TYPE`, `UNKNOWN_VIEW` | that field is wrong |
| `NOT_READY` | the server isn't running, or has no views and zones yet |
| `PERMISSION_DENIED` | the caller isn't an administrator, and your own zones don't answer this by themselves |
| `BUSY` | 20 lookups are already asking servers or waiting for a device's call. This is about the lookups: a device would still be answered |
| `READ_ONLY` | the installation may send nothing. An expired answer is not given; the refusal says that there is one. Where a device gets your zone's own answer without the call (a DS question at the name of a zone), a lookup shows that answer. Where a device asked for the same name moments before and nothing could be sent, the failure is still kept, and a lookup answers `SERVFAIL` as that device was answered |

Don't call it from inside an action that holds the write gate: rummage sends nothing from there.

## Private addresses that count as strangers

A device with a private address that no internal view covers gets no names from the internet, and if it is the router, neither does anything behind it. Digby counts the questions of each address on each listener over the last ten minutes. Such an address is listed once a question of it was refused or limited, or after more than 50 questions in the window. The reason is `outside` (no internal view) or `recursion` (an internal view that may not use recursion). "Private" means the private ranges and this machine's own networks: a device with a public address, or one that comes through a tunnel, isn't noticed.

`server.stats` gives administrators `askers: { strangers, kept, missed }`: at most 64 strangers, the busiest first, each with `address`, `listener`, `asked`, `refused`, `reason` and `since` (seconds). A change of the views shows at once, before the address asks again. An address leaves the list when it is inside again, or after a day without a question; a full table can push it off sooner. When the table is full, 512 addresses stay: first the 64 that have been strangers the longest, then those that have asked over the longest time, so a burst of new addresses pushes off none that has been here for hours. The list is in memory only, holds at most 1,024 addresses (`missed` counts the questions it had no room for), and is empty after a restart.

## What the health page is told

`server.findings` (CLDMV/digby#18) gives the health extension what is wrong with the DNS server, from memory. It names addresses of devices, so it is for that extension alone: it isn't in `public` and isn't a command. While the server isn't running it fails with `NOT_READY`, never with an empty list, which would say that all is well.

| Finding | Weight | Begins | Ends | `reason` |
|---|---|---|---|---|
| `server.policy`, subject `policy` | risk | the policy record can't be used, see [The policy](#the-policy) | it is read and passes | `damaged` with the field, or `unread` |
| `server.stranger`, subject the address | outage | the address is a [stranger](#private-addresses-that-count-as-strangers) | it is inside, or silent for a day | `outside`, or `recursion` when that holds on every listener |

`since` of a stranger is the earliest on any listener. `since` of the policy's finding is when the health page first asked and found it, and begins anew after a restart. The texts are in `i18n/`; a message, which leaves the house, names no address and no setting.

## Checking by hand

The commands to check a running server with are in [Commands](#commands), and `server.lookup` above shows what a device would get.

## Contributes

Views (with target slots), settings, action types, source types.

## Settings

`manifest.settings` — id, type, default, what it controls.

## Notes / gotchas

Anything non-obvious.
