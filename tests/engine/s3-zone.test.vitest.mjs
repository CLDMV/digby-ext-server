/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-zone.test.vitest.mjs
 *	@Date: 2026-12-23T10:24:05-08:00 (1798050245)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:24:05-08:00 (1798050245)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview Zone choice, `stops` and `address` (CLDMV/digby#13 slice S3, DESIGN 3.3, 6.2 and 21.3): findZone, rows 3.27, 3.35, 3.40,
 * 3.60, 3.61 and 3.69. Disabled zones are tested only as far as `findZone` returning them as a kind of their own: what such a zone
 * answers waits for decision 1.
 */

import { describe, expect, it } from "vitest";
import { address, findZone, kindOf, stops } from "../../src/lib/engine/zone.mjs";
import { zeroStats } from "../helpers/reply-fixtures.mjs";
import { T, client, cut, glue, heldIndex, host, hosted, indexOf, node, outside, routed, rr } from "../helpers/s3-zones.mjs";

const lan = client();
const out = outside();
const key = (found) => (found === null ? null : found.key);

describe("findZone: the closest zone a client may see", () => {
	const index = indexOf([hosted("example.com.", {}), hosted("lan.example.com.", {}, { hidden: true }), hosted("deep.lan.example.com.", {}), routed("example.org.", "forward")]);
	it("takes the longest suffix that is a zone", () => expect(key(findZone(index, "a.b.example.com.", { lan: true }))).toBe("example.com."));
	it("takes the name itself when it is a zone", () => expect(key(findZone(index, "example.com.", { lan: true }))).toBe("example.com."));
	it("takes a hidden zone for a client in the LAN", () => expect(key(findZone(index, "x.lan.example.com.", { lan: true }))).toBe("lan.example.com."));
	it("skips a hidden zone for a client outside, and goes on to the parent", () => expect(key(findZone(index, "x.lan.example.com.", { lan: false }))).toBe("example.com."));
	it("skips a hidden zone but finds a visible zone below it", () => expect(key(findZone(index, "x.deep.lan.example.com.", { lan: false }))).toBe("deep.lan.example.com."));
	it("finds nothing for a name in no zone", () => expect(findZone(index, "example.net.", { lan: true })).toBeNull());
	it("finds nothing above a zone", () => expect(findZone(index, "com.", { lan: true })).toBeNull());
	it("does not take a name that only ends with a zone's text", () => expect(findZone(index, "notexample.com.", { lan: true })).toBeNull());
	it("3.40 a forward zone for the root is used for a name in no other zone, and only then", () => {
		const withRoot = indexOf([hosted("example.com.", {}), routed(".", "forward")]);
		expect(key(findZone(withRoot, "example.net.", { lan: true }))).toBe(".");
		expect(key(findZone(withRoot, "www.example.com.", { lan: true }))).toBe("example.com.");
		expect(key(findZone(withRoot, ".", { lan: true }))).toBe(".");
	});
	it("tells the kinds apart", () => {
		const all = indexOf([hosted("example.com.", {}), routed("fwd.example.org.", "forward"), routed("stub.example.org.", "stub")], { failed: [{ zone: "bad.example.net.", hidden: false }] });
		expect(["example.com.", "fwd.example.org.", "stub.example.org.", "bad.example.net."].map((name) => kindOf(findZone(all, name, { lan: true })))).toEqual(["primary", "forward", "stub", "failed"]);
	});
	it("returns a disabled zone as its own kind to a client that may see it", () => {
		const all = indexOf([hosted("example.com.", {})], { disabled: [{ zone: "off.example.com.", hidden: false }, { zone: "private.example.com.", hidden: true }] });
		expect(kindOf(findZone(all, "x.off.example.com.", { lan: true }))).toBe("disabled");
		expect(kindOf(findZone(all, "x.off.example.com.", { lan: false }))).toBe("disabled");
		expect(kindOf(findZone(all, "x.private.example.com.", { lan: true }))).toBe("disabled");
		expect(key(findZone(all, "x.private.example.com.", { lan: false }))).toBe("example.com.");
	});
	it("looks at no more suffixes than the deepest zone has labels", () => {
		expect(index.depth).toBe(4);
		let reads = 0;
		const spy = new Proxy(index.zones, { get: (target, prop) => (prop === "get" ? (k) => (reads++, target.get(k)) : (typeof Reflect.get(target, prop) === "function" ? Reflect.get(target, prop).bind(target) : Reflect.get(target, prop))) });
		findZone({ ...index, zones: spy }, "a.b.c.d.e.f.g.h.i.j.k.l.example.net.", { lan: true });
		expect(reads).toBeLessThanOrEqual(index.depth + 1);
	});
});

describe("3.35 stops: the first line of its table that fits", () => {
	const index = indexOf(
		[hosted("example.com.", { "sub.example.com.": cut("ns.example.net.") }), hosted("deep.sub.example.com.", {}), routed("fwd.example.org.", "forward"), routed("other.example.org.", "forward"), routed("stub.example.org.", "stub"), hosted("held.example.net.", {}), hosted("hid.example.net.", {}, { hidden: true })],
		{ failed: [{ zone: "bad.example.net.", hidden: false }], disabled: [{ zone: "off.example.net.", hidden: false }] }
	);
	const held = heldIndex(index, [{ zone: "held.example.net.", everyone: true }], 1);
	const go = (idx, name, over = {}) => stops(idx, name, { lan: true, route: null, type: T.A, ...over });
	const delegation = { kind: "delegation", id: "x", zone: "sub.example.com." };
	it("1. DS at a cut's own name is true", () => expect(go(index, "sub.example.com.", { route: delegation, type: T.DS })).toBe(true));
	it("1. DS at the top of the forward zone in use is true", () => expect(go(index, "fwd.example.org.", { route: { kind: "forward", id: "x", zone: "fwd.example.org." }, type: T.DS })).toBe(true));
	it("3. no zone is false", () => expect(go(index, "x.example.net.")).toBe(false));
	it("3. only a hidden zone is false for a client outside", () => expect(go(index, "x.hid.example.net.", { lan: false })).toBe(false));
	it("3. a hidden zone is a zone for a client in the LAN", () => expect(go(index, "x.hid.example.net.")).toBe(true));
	it("4. the forward zone in use is false", () => expect(go(index, "a.fwd.example.org.", { route: { kind: "forward", id: "x", zone: "fwd.example.org." } })).toBe(false));
	it("4. the stub zone in use is false", () => expect(go(index, "a.stub.example.org.", { route: { kind: "stub", id: "x", zone: "stub.example.org." } })).toBe(false));
	it("5. a name below the delegation in use, with no closer zone, is false", () => expect(go(index, "x.sub.example.com.", { route: delegation })).toBe(false));
	it("5. the cut's own name is false for a type other than DS", () => expect(go(index, "sub.example.com.", { route: delegation })).toBe(false));
	it("6. a closer zone below the cut is true", () => expect(go(index, "x.deep.sub.example.com.", { route: delegation })).toBe(true));
	it("6. a hosted zone is true", () => expect(go(index, "www.example.com.")).toBe(true));
	it("6. another forward zone is true", () => expect(go(index, "a.other.example.org.", { route: { kind: "forward", id: "x", zone: "fwd.example.org." } })).toBe(true));
	it("6. a failed zone is true", () => expect(go(index, "a.bad.example.net.")).toBe(true));
	it("6. a held zone is true", () => expect(go(held, "a.held.example.net.")).toBe(true));
	it("6. a disabled zone is true", () => expect(go(index, "a.off.example.net.")).toBe(true));
	it("a route copied through JSON says the same", () => {
		for (const route of [delegation, { kind: "forward", id: "x", zone: "fwd.example.org." }, null]) {
			for (const name of ["x.sub.example.com.", "a.fwd.example.org.", "www.example.com."]) expect(go(index, name, { route: route && JSON.parse(JSON.stringify(route)) })).toBe(go(index, name, { route }));
		}
	});
	it("a zone search that throws is true, and counted as a fault", () => {
		const broken = Object.create(index, { zones: { get() { throw new Error("broken"); } } });
		const stats = zeroStats();
		expect(stops(broken, "www.example.com.", { lan: true, route: null, type: T.A, stats })).toBe(true);
		expect(stats.fault).toBe(1);
		expect(stops(broken, "www.example.com.", { lan: true, route: null, type: T.A })).toBe(true);
	});
});

describe("3.61 address: the first line of its table that fits", () => {
	const base = hosted("example.com.", {
		"www.example.com.": node(rr(T.A, 3600, { address: "10.0.10.20" }), rr(T.AAAA, 3600, { address: "2001:db8::20" })),
		"v4.example.com.": host("10.0.10.21"),
		"none.example.com.": node(rr(T.TXT, 3600, { text: "x" })),
		"alias.example.com.": node(rr(T.CNAME, 3600, { target: "www.example.com." }), rr(T.A, 3600, { address: "10.0.10.99" })),
		"sub.example.com.": cut("ns1.sub.example.com."),
		"ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" }))
	});
	const index = indexOf([base, hosted("deep.example.org.", {}), hosted("priv.example.net.", { "a.priv.example.net.": host("10.0.10.99") }, { hidden: true }), routed("fwd.example.org.", "forward"), routed("stub.example.org.", "stub"), routed("closed.example.org.", "forward", { views: [] })], {
		failed: [{ zone: "bad.example.net.", hidden: false }]
	});
	it("no zone: null", () => expect(address(index, lan, "x.example.edu.", null)).toBeNull());
	it("only a hidden zone: nothing, when a route gave the name", () => expect(address(index, out, "a.priv.example.net.", { kind: "stub", zone: "x" })).toEqual({ addresses: [] }));
	it("only a hidden zone: null, for public DNS", () => expect(address(index, out, "a.priv.example.net.", null)).toBeNull());
	it("a hidden zone is an ordinary zone for a client in the LAN", () => expect(address(index, lan, "a.priv.example.net.", null)).toEqual({ addresses: ["10.0.10.99"] }));
	it("a hidden disabled zone: nothing for a route's name, null for public DNS, whoever asks", () => {
		const off = indexOf([hosted("example.com.", {})], { disabled: [{ zone: "off.example.org.", hidden: true }] });
		const route = { kind: "stub", zone: "x" };
		expect(address(off, out, "ns.off.example.org.", route)).toEqual({ addresses: [] });
		expect(address(off, out, "ns.off.example.org.", null)).toBeNull();
		expect(address(off, lan, "ns.off.example.org.", route)).toEqual({ addresses: [] });
	});
	it("hosted: the A records, then the AAAA records", () => expect(address(index, lan, "www.example.com.", null)).toEqual({ addresses: ["10.0.10.20", "2001:db8::20"] }));
	it("hosted: a name with only A", () => expect(address(index, lan, "v4.example.com.", null)).toEqual({ addresses: ["10.0.10.21"] }));
	it("hosted: a name with neither is empty", () => expect(address(index, lan, "none.example.com.", null)).toEqual({ addresses: [] }));
	it("hosted: a name that doesn't exist is empty", () => expect(address(index, lan, "nope.example.com.", null)).toEqual({ addresses: [] }));
	it("hosted: an alias is empty, even if the node also holds an A record: a server name can't be a CNAME", () => expect(address(index, lan, "alias.example.com.", null)).toEqual({ addresses: [] }));
	it("a stub zone: its route", () => expect(address(index, lan, "ns.stub.example.org.", null)).toMatchObject({ route: { kind: "stub", zone: "stub.example.org." } }));
	it("a forward zone: its route", () => expect(address(index, lan, "ns.fwd.example.org.", null)).toMatchObject({ route: { kind: "forward", zone: "fwd.example.org." } }));
	it("a forward zone this view may not use: empty", () => expect(address(index, lan, "ns.closed.example.org.", null)).toEqual({ addresses: [] }));
	it("a failed zone: empty", () => expect(address(index, lan, "ns.bad.example.net.", null)).toEqual({ addresses: [] }));
	it("below a cut in a hosted zone: the delegation route", () => {
		expect(address(index, lan, "x.sub.example.com.", null)).toEqual({ route: { kind: "delegation", id: "cut#sub.example.com.#ns1.sub.example.com.=10.0.10.53", zone: "sub.example.com.", servers: [{ name: "ns1.sub.example.com.", addresses: ["10.0.10.53"] }] } });
	});
	it("in the delegated zone in use, with no closer zone: null", () => {
		expect(address(index, lan, "x.sub.example.com.", { kind: "delegation", zone: "sub.example.com." })).toBeNull();
		expect(address(index, lan, "ns1.sub.example.com.", { kind: "delegation", zone: "sub.example.com." })).toBeNull();
	});
	it("a closer zone than the delegated one is looked up as usual", () => {
		const closer = indexOf([base, hosted("deep.sub.example.com.", { "ns.deep.sub.example.com.": host("10.0.10.60") })]);
		expect(address(closer, lan, "ns.deep.sub.example.com.", { kind: "delegation", zone: "sub.example.com." })).toEqual({ addresses: ["10.0.10.60"] });
	});
	it("a host name that is only in a name a route gave is looked up by the route's kind alone", () => {
		expect(address(index, lan, "www.example.com.", { kind: "server", name: "x" })).toEqual({ addresses: ["10.0.10.20", "2001:db8::20"] });
		expect(address(index, lan, "x.example.edu.", { kind: "stub", zone: "stub.example.org." })).toBeNull();
	});
	it("is the same for the same index and from, and for a from copied through JSON", () => {
		for (const from of [null, { kind: "delegation", zone: "sub.example.com." }, { kind: "stub", zone: "stub.example.org." }, { kind: "server", name: "ns1.sub.example.com." }]) {
			for (const who of [lan, out]) {
				for (const host of ["www.example.com.", "x.sub.example.com.", "a.priv.example.net.", "ns.stub.example.org.", "x.example.edu."]) {
					const first = address(index, who, host, from);
					expect(address(index, who, host, from)).toEqual(first);
					expect(address(index, who, host, from && JSON.parse(JSON.stringify(from)))).toEqual(first);
				}
			}
		}
	});
	it("reads only from.kind and from.zone", () => {
		const plain = address(index, lan, "x.sub.example.com.", { kind: "delegation", zone: "sub.example.com." });
		expect(address(index, lan, "x.sub.example.com.", { kind: "delegation", zone: "sub.example.com.", id: "other", servers: [{ name: "q", addresses: ["10.0.10.1"] }], to: ["10.0.10.2"] })).toEqual(plain);
	});
	it("a zone search that throws is { addresses: [] }, and counted", () => {
		const broken = Object.create(index, { zones: { get() { throw new Error("broken"); } } });
		const stats = zeroStats();
		expect(address(broken, lan, "www.example.com.", null, stats)).toEqual({ addresses: [] });
		expect(stats.fault).toBe(1);
	});
});

describe("3.27 the route below a cut for a client in the LAN and one outside", () => {
	const plain = hosted("example.com.", { "sub.example.com.": cut("ns1.sub.example.com.") });
	const withStripped = hosted("example.com.", { "sub.example.com.": cut("ns1.sub.example.com."), "ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) }, { stripped: { all: { nodes: { ...plain.variants.all.nodes } } } });
	const index = indexOf([withStripped]);
	const route = (who) => address(index, who, "x.sub.example.com.", null).route;
	it("the LAN client's servers have the private glue", () => expect(route(lan).servers).toEqual([{ name: "ns1.sub.example.com.", addresses: ["10.0.10.53"] }]));
	it("the client outside gets the server without the private address", () => expect(route(out).servers).toEqual([{ name: "ns1.sub.example.com.", addresses: [] }]));
	it("the ids differ", () => expect(route(lan).id).not.toBe(route(out).id));
	it("a server name is folded", () => {
		const idx = indexOf([hosted("example.com.", { "sub.example.com.": cut("NS1.Sub.Example.COM.") })]);
		expect(address(idx, lan, "x.sub.example.com.", null).route.servers.map((s) => s.name)).toEqual(["ns1.sub.example.com."]);
	});
	it("the id lists the servers sorted by name", () => {
		const idx = indexOf([hosted("example.com.", { "sub.example.com.": cut("b.example.net.", "a.example.net.") })]);
		expect(address(idx, lan, "x.sub.example.com.", null).route.id).toBe("cut#sub.example.com.#a.example.net.=;b.example.net.=");
	});
});

describe("3.60 a server's address in another hosted zone", () => {
	const build = ({ private: priv, wildcard }) => {
		const nodes = wildcard ? { "*.lan.example.com.": host("10.0.10.7") } : { "ns1.lan.example.com.": host("10.0.10.7") };
		const lanZone = hosted("lan.example.com.", nodes, priv ? { stripped: { all: { nodes: { ...hosted("lan.example.com.", {}).variants.all.nodes } } } } : {});
		return indexOf([hosted("example.com.", { "k8s.example.com.": cut("ns1.lan.example.com.") }), lanZone]);
	};
	const servers = (index, who) => address(index, who, "x.k8s.example.com.", null).route.servers;
	it("visible: both clients get the address", () => {
		expect(servers(build({ private: false }), lan)).toEqual([{ name: "ns1.lan.example.com.", addresses: ["10.0.10.7"] }]);
		expect(servers(build({ private: false }), out)).toEqual([{ name: "ns1.lan.example.com.", addresses: ["10.0.10.7"] }]);
	});
	it("private: the LAN client gets it, the client outside doesn't", () => {
		expect(servers(build({ private: true }), lan)).toEqual([{ name: "ns1.lan.example.com.", addresses: ["10.0.10.7"] }]);
		expect(servers(build({ private: true }), out)).toEqual([{ name: "ns1.lan.example.com.", addresses: [] }]);
	});
	it("an address only from a wildcard in that zone counts", () => expect(servers(build({ private: false, wildcard: true }), lan)).toEqual([{ name: "ns1.lan.example.com.", addresses: ["10.0.10.7"] }]));
	it("a zone hidden from the client outside gives nothing", () => {
		const idx = indexOf([hosted("example.com.", { "k8s.example.com.": cut("ns1.lan.example.com.") }), hosted("lan.example.com.", { "ns1.lan.example.com.": host("10.0.10.7") }, { hidden: true })]);
		expect(servers(idx, out)).toEqual([{ name: "ns1.lan.example.com.", addresses: [] }]);
		expect(servers(idx, lan)).toEqual([{ name: "ns1.lan.example.com.", addresses: ["10.0.10.7"] }]);
	});
	it("two cuts that name each other's servers don't loop", () => {
		const idx = indexOf([hosted("example.com.", { "a.example.com.": cut("ns.b.example.com."), "b.example.com.": cut("ns.a.example.com.") })]);
		expect(address(idx, lan, "x.a.example.com.", null).route.servers).toEqual([{ name: "ns.b.example.com.", addresses: [] }]);
	});
});

describe("3.69 and 21.3 address and stops for a held zone", () => {
	const build = (zones) => indexOf(zones);
	const zonesOf = (kind, hidden) =>
		kind === "hosted" ? [hosted("example.com.", { "ns.example.com.": host("10.0.10.20") }, { hidden })] : [routed("example.com.", kind, { hidden })];
	const holds = (index, everyone) => heldIndex(index, [{ zone: "example.com.", everyone }], 1);
	for (const kind of ["hosted", "stub", "forward"]) {
		describe(kind, () => {
			it('"all": nothing for either client, whatever from is', () => {
				const index = holds(build(zonesOf(kind, false)), true);
				for (const who of [lan, out]) for (const from of [null, { kind: "stub", zone: "x" }]) expect(address(index, who, "ns.example.com.", from)).toEqual({ addresses: [] });
			});
			it('"outside": the LAN client as without a hold, the client outside nothing', () => {
				const plain = build(zonesOf(kind, false));
				const index = holds(plain, false);
				expect(address(index, lan, "ns.example.com.", null)).toEqual(address(plain, lan, "ns.example.com.", null));
				expect(address(index, out, "ns.example.com.", null)).toEqual({ addresses: [] });
			});
			it("hidden: the hidden lines come first, so a hold tells the client outside nothing more", () => {
				const index = holds(build(zonesOf(kind, true)), true);
				expect(address(index, out, "ns.example.com.", null)).toBeNull();
				expect(address(index, out, "ns.example.com.", { kind: "stub", zone: "x" })).toEqual({ addresses: [] });
				expect(address(index, lan, "ns.example.com.", null)).toEqual({ addresses: [] });
			});
		});
	}
	it("a cut whose server is in a held zone has no address for it", () => {
		const index = holds(indexOf([hosted("example.com.", { "ns.example.com.": host("10.0.10.20") }), hosted("zone.example.org.", { "sub.zone.example.org.": cut("ns.example.com.") })]), true);
		expect(address(index, lan, "x.sub.zone.example.org.", null).route.servers).toEqual([{ name: "ns.example.com.", addresses: [] }]);
	});
	it("stops is false for a held zone that is hidden from the client outside", () => {
		const index = holds(build(zonesOf("hosted", true)), true);
		expect(stops(index, "ns.example.com.", { lan: false, route: null, type: T.A })).toBe(false);
		expect(stops(index, "ns.example.com.", { lan: true, route: null, type: T.A })).toBe(true);
	});
	it("stops is true for a held zone, either client", () => {
		const index = holds(build(zonesOf("hosted", false)), false);
		expect(stops(index, "ns.example.com.", { lan: true, route: null, type: T.A })).toBe(true);
		expect(stops(index, "ns.example.com.", { lan: false, route: null, type: T.A })).toBe(true);
	});
});
