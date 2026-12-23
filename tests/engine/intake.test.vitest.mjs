/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/intake.test.vitest.mjs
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
 * @fileoverview Snapshot intake (CLDMV/digby#13 slice S1): `buildIndex` and the index it makes (rows 1.5 to 1.7 and 1.10 to 1.18).
 */

import { describe, expect, it } from "vitest";
import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { container, zone } from "../helpers/snapshots.mjs";

/** The refusal of `buildIndex` for `value`, or null. */
const refusalOf = (value) => {
	try {
		buildIndex(value);
		return null;
	} catch (err) {
		return err;
	}
};

/** A container made of `base` with `changes` laid over it, still frozen. */
const raw = (changes, base = container({ zones: [zone({ name: "example.com." })] })) => Object.freeze({ ...base, ...changes });

describe("buildIndex refuses a bad container with BAD_SNAPSHOT (rows 1.5, 1.12)", () => {
	const good = zone({ name: "example.com." });
	const fwd = zone({ name: "example.net.", kind: "forward" });
	const stub = zone({ name: "example.org.", kind: "stub" });
	const f = (value) => Object.freeze(value);
	const cycle = { zone: "a.example.com.", hidden: false };
	cycle.self = cycle;
	/** A container whose `zones` is exactly `map`. */
	const withZones = (map) => raw({ zones: f(map) });
	/** Each case: the problem the message must name, and the container. */
	const cases = {
		"a container that isn't frozen": [/container is not a frozen object/, () => ({ ...container({ zones: [good] }) })],
		"a version that isn't an integer": [/version/, () => raw({ version: "1" })],
		"an empty activation": [/activation/, () => raw({ activation: "" })],
		"an activation that isn't a string": [/activation/, () => raw({ activation: 7 })],
		"zones that isn't frozen": [/zones is not a frozen plain object/, () => raw({ zones: { "example.com.": good } })],
		"zones that is an array": [/zones is not a frozen plain object/, () => raw({ zones: f([good]) })],
		"failed missing": [/failed is not a frozen array/, () => raw({ failed: undefined })],
		"disabled missing": [/disabled is not a frozen array/, () => raw({ disabled: undefined })],
		"older missing": [/older is not a frozen array/, () => raw({ older: undefined })],
		"settled missing": [/settled is not a frozen array/, () => raw({ settled: undefined })],
		"failed that isn't frozen": [/failed is not a frozen array/, () => raw({ failed: [] })],
		"older that isn't frozen": [/older is not a frozen array/, () => raw({ older: [] })],
		"settled that isn't frozen": [/settled is not a frozen array/, () => raw({ settled: [] })],
		"a key that isn't the folded zone": [/"other.com." is not the folded name/, () => withZones({ "other.com.": good })],
		"a key with capitals": [/"Example.com." is not the folded name/, () => withZones({ "Example.com.": zone({ name: "Example.com." }) })],
		"a key that isn't absolute": [/not a folded absolute name/, () => withZones({ "example.com": zone({ name: "example.com" }) })],
		"a snapshot that isn't an object": [/not a frozen object/, () => withZones({ "example.com.": "example.com." })],
		"a snapshot that isn't frozen": [/not a frozen object/, () => withZones({ "example.com.": { ...good } })],
		"a kind that isn't known": [/the kind "alias"/, () => withZones({ "example.com.": f({ ...good, kind: "alias" }) })],
		"a visibility.effective that isn't all or private": [/visibility\.effective/, () => withZones({ "example.com.": f({ ...good, visibility: f({ effective: "some" }) }) })],
		"a disabled snapshot with a kind that isn't known": [/the kind "alias"/, () => withZones({ "example.com.": f({ ...zone({ name: "example.com.", disabled: true }), kind: "alias" }) })],
		"a disabled snapshot without visibility.effective": [/visibility\.effective/, () => withZones({ "example.com.": f({ ...zone({ name: "example.com.", disabled: true }), visibility: f({}) }) })],
		"an enabled primary without soa": [/no soa\.records\[0\]/, () => withZones({ "example.com.": f({ ...good, soa: undefined }) })],
		"an enabled primary without soa.records[0]": [/no soa\.records\[0\]/, () => withZones({ "example.com.": f({ ...good, soa: f({ ttl: 1, records: f([]) }) }) })],
		"an enabled primary with a serial that isn't an integer": [/serial/, () => withZones({ "example.com.": f({ ...good, serial: "7" }) })],
		"an enabled primary without variants": [/variants\.all\.nodes/, () => withZones({ "example.com.": f({ ...good, variants: undefined }) })],
		"an enabled primary without its apex node": [/variants\.all\.nodes/, () => withZones({ "example.com.": f({ ...good, variants: f({ all: f({ nodes: f({}) }) }) }) })],
		"an enabled primary whose soa ttl isn't an integer": [/soa ttl or minimum/, () => withZones({ "example.com.": f({ ...good, soa: f({ ...good.soa, ttl: undefined }) }) })],
		"an enabled primary whose soa minimum isn't an integer": [/soa ttl or minimum/, () => withZones({ "example.com.": f({ ...good, soa: f({ ...good.soa, records: f([f({ ...good.soa.records[0], minimum: "300" })]) }) }) })],
		"an enabled forward without forward.to": [/forward\.to/, () => withZones({ "example.net.": f({ ...fwd, forward: f({}) }) })],
		"a forward without a fingerprint": [/no fingerprint/, () => withZones({ "example.net.": f({ ...fwd, fingerprint: "" }) })],
		"an enabled stub without stub.primaries": [/stub\.primaries/, () => withZones({ "example.org.": f({ ...stub, stub: f({}) }) })],
		"a forward with views that is neither * nor an array": [/views/, () => withZones({ "example.net.": f({ ...fwd, views: "lan" }) })],
		"a stub with views that is neither * nor an array": [/views/, () => withZones({ "example.org.": f({ ...stub, views: undefined }) })],
		"a failed zone that is also in zones": [/also in zones/, () => raw({ failed: f([f({ zone: "example.com.", hidden: false })]) })],
		"a disabled zone that is also in zones": [/also in zones/, () => raw({ disabled: f([f({ zone: "example.com.", hidden: false })]) })],
		"a zone in both failed and disabled": [/also in the other list/, () => raw({ failed: f([f({ zone: "b.example.com.", hidden: false })]), disabled: f([f({ zone: "b.example.com.", hidden: false })]) })],
		"a failed zone named twice": [/twice/, () => raw({ failed: f([f({ zone: "b.example.com.", hidden: false }), f({ zone: "b.example.com.", hidden: true })]) })],
		"a disabled zone named twice": [/twice/, () => raw({ disabled: f([f({ zone: "b.example.com.", hidden: false }), f({ zone: "b.example.com.", hidden: true })]) })],
		"a failed name with capitals": [/"LAN.example.com." is not a folded absolute name/, () => raw({ failed: f([f({ zone: "LAN.example.com.", hidden: false })]) })],
		"a disabled name with capitals": [/"LAN.example.com." is not a folded absolute name/, () => raw({ disabled: f([f({ zone: "LAN.example.com.", hidden: false })]) })],
		"a failed name with an empty label": [/not a folded absolute name/, () => raw({ failed: f([f({ zone: "a..example.com.", hidden: false })]) })],
		"a failed name with a non-ASCII character": [/not a folded absolute name/, () => raw({ failed: f([f({ zone: "\u00e9.example.com.", hidden: false })]) })],
		"a failed entry whose zone is a symbol": [/not a folded absolute name/, () => raw({ failed: f([f({ zone: Symbol("z"), hidden: false })]) })],
		"a failed entry that holds a cycle": [/not a frozen \{ zone, hidden \}/, () => raw({ failed: f([cycle]) })],
		"a key with an empty label": [/not a folded absolute name/, () => withZones({ "a..example.com.": zone({ name: "a..example.com." }) })],
		"a kind that is a BigInt": [/the kind 1/, () => withZones({ "example.com.": f({ ...good, kind: 1n }) })],
		"a disabled name that isn't absolute": [/not a folded absolute name/, () => raw({ disabled: f([f({ zone: "lan.example.com", hidden: false })]) })],
		"a failed entry that isn't frozen": [/not a frozen \{ zone, hidden \}/, () => raw({ failed: f([{ zone: "b.example.com.", hidden: false }]) })],
		"a failed entry without hidden": [/hidden that is not a boolean/, () => raw({ failed: f([f({ zone: "b.example.com." })]) })],
		"a failed entry whose hidden isn't a boolean": [/hidden that is not a boolean/, () => raw({ failed: f([f({ zone: "b.example.com.", hidden: 1 })]) })],
		"a disabled entry without hidden": [/hidden that is not a boolean/, () => raw({ disabled: f([f({ zone: "b.example.com." })]) })],
		"a plain string as a failed entry": [/not a frozen \{ zone, hidden \}/, () => raw({ failed: f(["b.example.com."]) })],
		"a plain string as a disabled entry": [/not a frozen \{ zone, hidden \}/, () => raw({ disabled: f(["b.example.com."]) })],
		"an older entry that isn't frozen": [/entry that is not frozen/, () => raw({ older: f([{ zone: "example.com.", lan: true }]) })],
		"an older entry without lan": [/lan that is not a boolean/, () => raw({ older: f([f({ zone: "example.com." })]) })],
		"an older entry with lan: \"yes\"": [/lan that is not a boolean/, () => raw({ older: f([f({ zone: "example.com.", lan: "yes" })]) })],
		"an older zone named twice": [/twice/, () => raw({ older: f([f({ zone: "example.com.", lan: true }), f({ zone: "example.com.", lan: false })]) })],
		"an older zone that isn't in zones": [/not in zones/, () => raw({ older: f([f({ zone: "other.com.", lan: true })]) })],
		"settled with something that isn't an integer": [/settled holds something/, () => raw({ settled: f([1, "2"]) })]
	};
	for (const [name, [fragment, make]] of Object.entries(cases)) {
		it(`refuses ${name}`, () => {
			const err = refusalOf(make());
			expect(err, "an error").toBeInstanceOf(Error);
			expect(err.code).toBe("BAD_SNAPSHOT");
			expect(err.field).toBe("snapshot");
			expect(err.message).toMatch(fragment);
		});
	}

	it("names the zone in the message", () => {
		const err = refusalOf(withZones({ "example.com.": f({ ...good, kind: "alias" }) }));
		expect(err.message).toContain("example.com.");
		expect(refusalOf(raw({ failed: f([f({ zone: "LAN.example.com.", hidden: false })]) })).message).toContain("LAN.example.com.");
	});

	it("accepts a container of a primary, a forward and a stub", () => {
		expect(refusalOf(container({ zones: [good, fwd, stub] }))).toBeNull();
	});
});

describe("the prepared zone (row 1.6)", () => {
	it("writes the snapshot's serial into the SOA and caps the negative ttl at the minimum", () => {
		const snapshot = zone({ name: "Example.com.", serial: 7, rdataSerial: 1, ttl: 3600, minimum: 300 });
		const prepared = buildIndex(container({ zones: [snapshot] })).zones.get("example.com.");
		expect(prepared.soa).toMatchObject({ name: "example.com.", type: 6, class: 1, ttl: 3600 });
		expect(prepared.soa.data.serial).toBe(7);
		expect(prepared.negative.ttl).toBe(300);
		expect(prepared.negative.data.serial).toBe(7);
		expect(prepared.closed).toBeNull();
		expect(prepared.held).toBeNull();
		expect(prepared.route).toBeNull();
		expect(prepared.snapshot).toBe(snapshot);
		expect(snapshot.soa.records[0].serial).toBe(1);
	});

	it("keeps the soa ttl when it is the smaller", () => {
		const prepared = buildIndex(container({ zones: [zone({ name: "example.com.", ttl: 60, minimum: 300 })] })).zones.get("example.com.");
		expect(prepared.negative.ttl).toBe(60);
	});

	it("gives a forward or stub zone its route and no SOA", () => {
		const index = buildIndex(container({ zones: [zone({ name: "example.net.", kind: "forward", to: ["10.0.10.53"], fingerprint: "abc" }), zone({ name: "example.org.", kind: "stub", to: ["10.0.10.54"], fingerprint: "def" })] }));
		expect(index.zones.get("example.net.")).toMatchObject({ soa: null, negative: null, route: { kind: "forward", id: "example.net.#abc", zone: "example.net.", to: ["10.0.10.53"] } });
		expect(index.zones.get("example.org.").route).toMatchObject({ kind: "stub", id: "example.org.#def", to: ["10.0.10.54"] });
	});
});

describe("a snapshot that passed once isn't read again (rows 1.7, 1.16)", () => {
	/** A proxy over a snapshot that logs every property it is asked for, and every other trap. */
	const watched = (snapshot, log) =>
		new Proxy(snapshot, {
			get(target, property, receiver) {
				log.push(String(property));
				return Reflect.get(target, property, receiver);
			},
			has(target, property) {
				log.push(`has:${String(property)}`);
				return Reflect.has(target, property);
			},
			ownKeys(target) {
				log.push("ownKeys");
				return Reflect.ownKeys(target);
			},
			getOwnPropertyDescriptor(target, property) {
				log.push(`descriptor:${String(property)}`);
				return Reflect.getOwnPropertyDescriptor(target, property);
			}
		});

	const many = (log) => Array.from({ length: 1000 }, (_, i) => watched(zone({ name: `z${i}.example.com.` }), log));

	it("reads only `zone` of an unchanged snapshot and prepares the new one (row 1.7)", () => {
		const log = [];
		const snapshots = many(log);
		// Keyed here, so that the container helper's own read of `zone` doesn't count.
		const keyed = Object.fromEntries(snapshots.map((snapshot, i) => [`z${i}.example.com.`, snapshot]));
		const first = buildIndex(container({ zones: keyed }));
		expect(first.count.zones).toBe(1000);
		expect(log.length).toBeGreaterThan(1000);
		log.length = 0;
		const added = new Proxy(zone({ name: "new.example.com." }), {
			get(target, property, receiver) {
				log.push(`new:${String(property)}`);
				return Reflect.get(target, property, receiver);
			}
		});
		const second = buildIndex(container({ zones: { ...keyed, "new.example.com.": added }, version: 2 }));
		expect(second.count.zones).toBe(1001);
		const old = log.filter((entry) => !entry.startsWith("new:"));
		expect(new Set(old)).toEqual(new Set(["zone"]));
		expect(old).toHaveLength(1000);
		expect(log.some((entry) => entry === "new:kind")).toBe(true);
		for (const snapshot of snapshots.slice(0, 3)) expect(second.zones.get(`${snapshot.zone}`).snapshot).toBe(snapshot);
	});

	it("keeps `above` right when a new zone appears below an unchanged one, still reading only `zone` (row 1.16)", () => {
		const log = [];
		const snapshots = many(log);
		const parent = watched(zone({ name: "lan.example.com.", hidden: true }), log);
		const before = buildIndex(container({ zones: [...snapshots, parent] }));
		expect(before.above.get("lan.example.com.")).toBe("lan");
		log.length = 0;
		const index = buildIndex(container({ zones: [...snapshots, parent, zone({ name: "nas.lan.example.com." })], version: 2 }));
		expect(new Set(log)).toEqual(new Set(["zone"]));
		expect(index.above.get("nas.lan.example.com.")).toBe("all");
		expect(index.above.get("lan.example.com.")).toBe("all");
		expect(index.above.get("example.com.")).toBe("all");
		expect(index.above.get("com.")).toBe("all");
		expect(index.above.get(".")).toBe("all");
	});

	it("still checks the key of an unchanged snapshot against its zone", () => {
		const snapshot = zone({ name: "example.com." });
		buildIndex(container({ zones: [snapshot] }));
		const err = refusalOf(raw({ zones: Object.freeze({ "other.com.": snapshot }) }));
		expect(err?.code).toBe("BAD_SNAPSHOT");
	});

	it("remembers a snapshot that passed even when the push was refused for another zone", () => {
		const log = [];
		const good = watched(zone({ name: "example.com." }), log);
		expect(refusalOf(raw({ zones: Object.freeze({ "example.com.": good, "bad.com.": Object.freeze({ ...zone({ name: "bad.com." }), kind: "alias" }) }) }))).not.toBeNull();
		log.length = 0;
		buildIndex(container({ zones: [good] }));
		expect(new Set(log)).toEqual(new Set(["zone"]));
	});
});

describe("disabled and failed zones (rows 1.10, 1.11, 1.17, 1.18)", () => {
	it("keeps disabled zones out of zones and above, and names them in disabled (rows 1.10, 1.17)", () => {
		const index = buildIndex(
			container({
				zones: [zone({ name: "example.com." }), zone({ name: "open.example.com.", disabled: true }), zone({ name: "lan.example.com.", disabled: true, hidden: true })],
				disabled: [{ zone: "a.b.example.org.", hidden: true }]
			})
		);
		expect([...index.zones.keys()]).toEqual(["example.com."]);
		expect([...index.above.keys()].sort()).toEqual([".", "com.", "example.com."]);
		expect(Object.fromEntries(index.disabled.at)).toEqual({ "open.example.com.": "all", "lan.example.com.": "lan", "a.b.example.org.": "lan" });
		expect(Object.fromEntries(index.disabled.above)).toEqual({ "example.com.": "all", "com.": "all", ".": "all", "b.example.org.": "lan", "example.org.": "lan", "org.": "lan" });
		expect(index.count).toEqual({ zones: 1, disabled: 3, failed: 0 });
	});

	it("gives a failed zone a closed entry that counts in depth, and keeps its hidden (rows 1.11, 1.18)", () => {
		const index = buildIndex(container({ zones: [zone({ name: "example.com." })], failed: [{ zone: "lan.example.com.", hidden: false }, { zone: "a.b.example.org.", hidden: true }] }));
		expect(index.zones.get("lan.example.com.")).toMatchObject({ closed: "failed", hidden: false, snapshot: null, soa: null, negative: null, route: null, held: null });
		expect(index.zones.get("a.b.example.org.")).toMatchObject({ closed: "failed", hidden: true });
		expect(index.count).toEqual({ zones: 1, disabled: 0, failed: 2 });
		expect(index.depth).toBe(4);
		expect(index.above.get("lan.example.com.")).toBe("all");
		expect(index.above.get("b.example.org.")).toBe("lan");
		expect(index.above.get("org.")).toBe("lan");
	});
});

describe("hidden, forward zone for the root, depth (rows 1.13, 1.14)", () => {
	it("marks a private zone hidden and a visible one not (row 1.13)", () => {
		const index = buildIndex(container({ zones: [zone({ name: "lan.example.com.", hidden: true }), zone({ name: "example.com." })] }));
		expect(index.zones.get("lan.example.com.").hidden).toBe(true);
		expect(index.zones.get("example.com.").hidden).toBe(false);
	});

	it("keeps a forward zone for the root under \".\" with depth 0 (row 1.14)", () => {
		const index = buildIndex(container({ zones: [zone({ name: ".", kind: "forward" })] }));
		expect(index.zones.has(".")).toBe(true);
		expect(index.depth).toBe(0);
		expect([...index.above]).toEqual([[".", "all"]]);
	});

	it("is the most labels any zone name has", () => {
		expect(buildIndex(container({ zones: [zone({ name: "example.com." }), zone({ name: "a.b.c.example.net." })] })).depth).toBe(5);
	});

	it("starts with strict 0 and the version of the container", () => {
		const index = buildIndex(container({ zones: [zone({ name: "example.com." })], version: 12 }));
		expect(index.strict).toBe(0);
		expect(index.version).toBe(12);
		expect(Object.isFrozen(index)).toBe(true);
	});
});

describe("above (row 1.15)", () => {
	const hiddenLan = () => zone({ name: "lan.home.example.com.", hidden: true });
	const corp = () => zone({ name: "corp.internal." });
	const entries = (index) => Object.fromEntries(index.above);

	it("is the example of section 4.3", () => {
		expect(entries(buildIndex(container({ zones: [hiddenLan(), corp()] })))).toEqual({
			"lan.home.example.com.": "lan",
			"home.example.com.": "lan",
			"example.com.": "lan",
			"com.": "lan",
			"corp.internal.": "all",
			"internal.": "all",
			".": "all"
		});
	});

	it("turns the names above a visible zone \"all\" (row 1.15)", () => {
		const index = buildIndex(container({ zones: [hiddenLan(), corp(), zone({ name: "nas.home.example.com." })] }));
		expect(entries(index)).toMatchObject({ "nas.home.example.com.": "all", "home.example.com.": "all", "example.com.": "all", "com.": "all", "lan.home.example.com.": "lan" });
	});

	it("counts a failed zone that isn't hidden as visible", () => {
		const index = buildIndex(container({ zones: [hiddenLan()], failed: [{ zone: "x.example.com.", hidden: false }] }));
		expect(entries(index)).toMatchObject({ "x.example.com.": "all", "example.com.": "all", "com.": "all", "lan.home.example.com.": "lan", "home.example.com.": "lan" });
	});

	it("holds only the root for a zone \".\", and nothing for no zones", () => {
		expect(entries(buildIndex(container({ zones: [zone({ name: ".", kind: "forward" })] })))).toEqual({ ".": "all" });
		expect(entries(buildIndex(container({ zones: [zone({ name: ".", kind: "forward", hidden: true })] })))).toEqual({ ".": "lan" });
		expect(entries(buildIndex(container()))).toEqual({});
		expect(buildIndex(container()).depth).toBe(0);
	});

	it("is all-lan only when every zone at or below the name is hidden", () => {
		const index = buildIndex(container({ zones: [hiddenLan(), zone({ name: "other.home.example.com.", hidden: true })] }));
		expect(entries(index)).toMatchObject({ "home.example.com.": "lan", ".": "lan" });
	});

	it("is not changed by older with lan: true (a held zone keeps its place)", () => {
		const index = buildIndex(container({ zones: [zone({ name: "example.com." })], older: [{ zone: "example.com.", lan: true }] }));
		expect(entries(index)).toEqual({ "example.com.": "all", "com.": "all", ".": "all" });
	});
});
