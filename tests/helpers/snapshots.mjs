/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/snapshots.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Frozen zone snapshots written by hand to the shape in digby-ext-zones `docs/snapshot.md` (CLDMV/digby#13, section 3.5),
 * and a stand-in for the views classifier snapshot. Names use example.com and the like, addresses 10.0.10.x and the documentation ranges.
 */

import { fold } from "../../src/lib/engine/names.mjs";

/** Freeze a value and everything inside it. */
export function deepFreeze(value) {
	if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const inner of Object.values(value)) deepFreeze(inner);
	}
	return value;
}

/**
 * A frozen zone snapshot.
 * @param {object} args
 * @param {string} args.name - the zone name, as given
 * @param {"primary"|"secondary"|"forward"|"stub"} [args.kind]
 * @param {boolean} [args.disabled]
 * @param {boolean} [args.hidden] - `visibility.effective` is "private"
 * @param {number} [args.serial] - the snapshot's serial
 * @param {number} [args.rdataSerial] - the serial the SOA rdata was parsed with
 * @param {number} [args.ttl] - the SOA's ttl
 * @param {number} [args.minimum] - the SOA's minimum
 * @param {object|null} [args.stripped] - the stripped copies; `true` makes a minimal one
 * @param {"*"|string[]} [args.views] - a forward or stub zone's view list
 * @param {string[]} [args.to] - the forward addresses, or the stub's primaries
 * @param {object} [args.records] - records for `variants.all.nodes`: owner (folded) to its rrsets by type number, each `{ ttl, records }`
 * @param {object} [args.nodes] - whole nodes for `variants.all.nodes`, by folded name; they win over `records`
 * @param {string} [args.fingerprint]
 * @returns {object}
 */
export function zone({ name, kind = "primary", disabled = false, hidden = false, serial = 1, rdataSerial = 1, ttl = 3600, minimum = 300, stripped = null, views = "*", to = ["10.0.10.53"], records = {}, nodes = {}, fingerprint = "f".repeat(64) }) {
	const key = fold(name);
	const visibility = { setting: "auto", effective: hidden ? "private" : "all", reason: "TEST", detail: "test" };
	if (kind === "forward" || kind === "stub") {
		return deepFreeze({ zone: name, kind, disabled, fingerprint, [kind === "forward" ? "forward" : "stub"]: kind === "forward" ? { to } : { primaries: to }, views, visibility });
	}
	const rdata = { mname: `ns1.${key}`, rname: `host.${key}`, serial: rdataSerial, refresh: 7200, retry: 900, expire: 1209600, minimum };
	const soaEntry = { ttl, records: [rdata], source: "manual", comment: null };
	const apex = { ent: false, delegation: false, glue: false, rrsets: { 6: soaEntry } };
	const owned = Object.fromEntries(Object.entries(records).map(([owner, rrsets]) => [fold(owner), { ent: false, delegation: false, glue: false, rrsets }]));
	const copy = stripped === true ? { all: { nodes: { [key]: apex } } } : stripped;
	return deepFreeze({
		zone: name,
		kind,
		disabled,
		serial,
		fingerprint,
		defaultTtl: ttl,
		soa: disabled ? null : soaEntry,
		variants: disabled ? {} : { all: { nodes: { [key]: apex, ...owned, ...nodes } } },
		stripped: copy,
		privateAddresses: "local",
		visibility
	});
}

/**
 * A frozen zones container (section 4.1).
 * @param {object} [args]
 * @param {object[]|object} [args.zones] - snapshots, keyed here by their folded names; or an object keyed by the caller
 * @param {{ zone: string, hidden: boolean }[]} [args.failed]
 * @param {{ zone: string, hidden: boolean }[]} [args.disabled]
 * @param {object[]} [args.older]
 * @param {number[]} [args.settled]
 * @param {number} [args.version]
 * @param {string} [args.activation]
 * @returns {object}
 */
export function container({ zones = [], failed = [], disabled = [], older = [], settled = [], version = 1, activation = "A" } = {}) {
	const keyed = Array.isArray(zones) ? Object.fromEntries(zones.map((snapshot) => [fold(snapshot.zone), snapshot])) : zones;
	return Object.freeze({
		version,
		activation,
		zones: Object.freeze(keyed),
		failed: Object.freeze(failed.map((entry) => Object.freeze({ ...entry }))),
		disabled: Object.freeze(disabled.map((entry) => Object.freeze({ ...entry }))),
		older: Object.freeze(older.map((entry) => Object.freeze({ since: 0, code: "BAD", message: "older", ...entry }))),
		settled: Object.freeze([...settled])
	});
}

/**
 * A stand-in for the views classifier snapshot: `classify` answers one result for every client.
 * @param {object} [args]
 * @param {number} [args.version]
 * @param {object} [args.result]
 * @returns {object}
 */
export function classifier({ version = 1, result = { view: "lan", recursion: true, internal: false, isLan: true } } = {}) {
	return Object.freeze({ version, classify: () => result });
}
