/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/server.mjs
 *	@Date: 2026-10-31T21:58:48-07:00 (1793509128)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:24-08:00 (1797808104)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/*
 * @cldmv/digby-ext-server — the NODE half's root leaf. The ext-host mounts this package's
 * src/api tree at ext.<app>.server (filename-matches-folder flatten:
 * this file's exports land on the mount root). Sibling leaves reach each other
 * through slothlet's `self` — never by raw import (a raw import is a SECOND
 * module instance outside composition).
 *
 * Storage: this scaffold wires the storage tiers. If you don't need
 * persistence, delete sql/ and the setupSettings call below — the
 * extension still works without them.
 */

import { self } from "@cldmv/rummage/runtime";
import { setupSettings } from "@cldmv/rummage/storage";
import { settings as _settingsSchema } from "../../../sql/settings.mjs";
import { machineNetworks, startAskers } from "../../lib/askers-now.mjs";
import { createAskers } from "../../lib/engine/askers.mjs";
import { createNear } from "../../lib/engine/near.mjs";
import { createFirst, holdFirst } from "../../lib/first.mjs";
import { clear as clearHolds } from "../../lib/holds.mjs";
import { createPolicyReader, holdPolicyReader, policyReader } from "../../lib/policy-record.mjs";
import { clock, running, start, stop } from "../../lib/running.mjs";
import { clearPointers, current } from "../../lib/state.mjs";
import { createUpstream, hold as holdUpstream, peek as upstreamOf } from "../../lib/upstream.mjs";
// Uncomment when you have tables to query:
// import { eq } from "@cldmv/rummage/storage";
// import { someTable } from "../../../sql/schema.mjs";

/** How often the record reader looks at its mark, in milliseconds. */
const EVERY = 250;

/** What this activation has to take down. */
const offs = [];

export function activate(context) {
	// A fresh boot starts with no snapshot: drop every pointer the last instance left (CLDMV/digby#63 §12.1 —
	// the pointer is cleared at activate), so the query path fails closed until views pushes a classifier.
	clearPointers();
	// The holds, the remembered releases and the last accepted push belong to the instance that is gone too (the strict counter doesn't).
	clearHolds();

	// Wire this extension's settings declaration to its storage scope so the
	// sibling leaves at src/api/server/settings/*.mjs can resolve what they
	// validate against + which scope to read/write. Must run before any
	// cross-extension call into our settings leaves.
	setupSettings({ settings: _settingsSchema, scope: context.storage, extId: context.extId });

	// The DNS wire codec lives in @cldmv/digby-ext-wire (CLDMV/digby#42) and the manifest requires it, so
	// the loader mounts and activates wire BEFORE this leaf runs. `self` is in-call-only — activate is a
	// call, so this is where the surface must resolve; reading it at module top level would be undefined
	// even when the host composed wire. Fail fast, loudly, with the surface named: a missing or
	// unpublished wire extension is a mount-time error, not a decode-time one.
	let wire;
	try {
		wire = self.wire;
	} catch (err) {
		throw new Error(
			`digby-ext-server requires the @cldmv/digby-ext-wire extension — reading its surface (self.wire.decode) failed (${err?.message ?? err}). Is wire in the app, and does this package declare it in its package.json dependencies?`
		);
	}
	if (typeof wire?.decode !== "function") {
		throw new Error(
			`digby-ext-server requires the @cldmv/digby-ext-wire extension — self.wire.decode is ${wire === undefined ? "undefined" : typeof wire.decode}, not a function: the wire surface is not mounted or does not publish decode`
		);
	}

	// Who asks, for the devices in no internal view (CLDMV/digby#113): a new list, before the engine that counts into it is made. The
	// wire surface is asked at the call: each address that isn't in the list yet needs `address.standard`.
	const near = createNear({ standard: (octets) => wire.address.standard(octets), own: machineNetworks, clock });
	startAskers(createAskers({ near, views: () => current("views"), clock }));

	// Reading own settings (fast — the storage tier directly, no access check for self):
	// const theme = await context.storage.settings.get("theme");
	// Reading own custom tables:
	// const rows = await context.storage.db.select().from(someTable).all();

	try {
		begin(context, wire);
	} catch (err) {
		// rummage deactivates nothing whose activate failed: what was made until then is taken down here
		deactivate();
		throw err;
	}
}

/**
 * Make the engine and give it the policy record (CLDMV/digby#13, slice S10). `self` is in-call-only and `activate` is a call, so every
 * surface used later is captured here.
 */
function begin(context, wire) {
	// The resolver is optional and may start later than the server, so nothing is asked of it here. Without a host (a test's
	// stand-in) there is none.
	const apart = self.host?.principal?.hold((fn) => fn());
	const upstream =
		apart === undefined
			? null
			: createUpstream({ reach: () => self.resolver, apart, now: () => performance.now(), changed: (names, all) => running()?.forget(names, all) });
	holdUpstream(upstream);
	start({ wire, resolve: upstream?.resolve, own: upstream?.own });
	const query = self.host.records.query;
	const reader = createPolicyReader({
		query: () => query("server-policy"),
		// a read that ends after its activation has gone gives its policy to nobody, not to the engine of the next one
		apply: (policy) => {
			if (policyReader() === reader) running()?.configure(policy);
		},
		warn: (line) => console.warn(line)
	});
	holdPolicyReader(reader);
	// since when each finding has been there (CLDMV/digby#18)
	holdFirst(createFirst({ now: Date.now }));

	// A listener only marks: a job made in it would belong to whoever's save set it off, for as long as it runs.
	offs.push(
		context.events.on("data:changed", (frame) => {
			if (frame?.type === "server-policy") reader.mark();
		})
	);
	// Both jobs are made here, so they are this package's own work.
	const { once, every } = self.host.scheduler;
	// The same turn looks for the resolver: one that was started anew has to be followed also when no question goes to it.
	const look = () => {
		upstream?.look();
		return reader.run();
	};
	const jobs = [once(0, reader.run, { name: "digby-ext-server.policy.boot" }), every(EVERY, look, { name: "digby-ext-server.policy.changed" })];
	offs.push(...jobs.map((job) => () => job.cancel()));

	context.commands.register("server.stats", self.server.status);
	context.commands.register("server.lookup", self.server.lookup);
	context.commands.register("server.cache.flush", self.server.cache.flush);
	context.commands.register("server.cache.dump", self.server.cache.dump);
}

export function deactivate() {
	// The listener and the jobs first, so that nothing uses what is stopped after them (the host scheduler doesn't cancel an
	// extension's jobs at its deactivate).
	while (offs.length) offs.shift()?.();
	holdPolicyReader(null);
	holdFirst(null);
	// The engine first: closing it ends its calls to the resolver over their signal. Then the way to the resolver.
	stop();
	startAskers();
	upstreamOf()?.stop();
	holdUpstream(null);
}
