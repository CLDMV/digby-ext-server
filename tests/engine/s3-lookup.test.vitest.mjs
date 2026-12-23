/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-lookup.test.vitest.mjs
 *	@Date: 2026-12-23T10:22:24-08:00 (1798050144)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:22:24-08:00 (1798050144)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview One name in one zone, and the whole answer for it (CLDMV/digby#13 slice S3): rows 3.1 to 3.18, 3.23, 3.24, 3.29, 3.30,
 * 3.32 and 3.68. The expectations are written as zone-file lines, so they can be read against DESIGN 6.3 without the code.
 */

import { describe, expect, it } from "vitest";
import { answer } from "../../src/lib/engine/answer.mjs";
import { findZone } from "../../src/lib/engine/zone.mjs";
import { zeroStats } from "../helpers/reply-fixtures.mjs";
import { example } from "../helpers/s3-example.mjs";
import { T, alias, client, cut, ent, glue, host, hosted, indexOf, lines, node, options, outside, rr } from "../helpers/s3-zones.mjs";

/** One question to an index; the client is in the LAN without recursion, as 6.3's table says. */
const ask = (index, name, type = T.A, { who = client(), over = {} } = {}) => answer({ zones: index }, who, { name, type, class: 1 }, options({ recurse: false, ...over }));
const SOA = "example.com. 300 SOA ns1.example.com. serial 7 minimum 300";

describe("the table of DESIGN 6.3, recursion off (rows 3.1 to 3.17)", () => {
	const index = indexOf([example()]);
	const rows = [
		["3.1 www A", "www.example.com.", T.A, 0, true, ["www.example.com. 3600 A 10.0.10.20"], [], []],
		["3.2 www AAAA", "www.example.com.", T.AAAA, 0, true, [], [SOA], []],
		["3.3 nope A", "nope.example.com.", T.A, 3, true, [], [SOA], []],
		["3.4 alias A", "alias.example.com.", T.A, 0, true, ["alias.example.com. 3600 CNAME www.example.com.", "www.example.com. 3600 A 10.0.10.20"], [], []],
		["3.5 alias CNAME", "alias.example.com.", T.CNAME, 0, true, ["alias.example.com. 3600 CNAME www.example.com."], [], []],
		["3.6 gone A", "gone.example.com.", T.A, 3, true, ["gone.example.com. 3600 CNAME missing.example.com."], [SOA], []],
		["3.7 out A", "out.example.com.", T.A, 0, true, ["out.example.com. 3600 CNAME www.example.net."], [], []],
		["3.8 loop A", "loop.example.com.", T.A, 2, false, [], [], []],
		["3.9 a.apps A", "a.apps.example.com.", T.A, 0, true, ["a.apps.example.com. 3600 A 10.0.10.30"], [], []],
		["3.10 a.b.apps A", "a.b.apps.example.com.", T.A, 0, true, ["a.b.apps.example.com. 3600 A 10.0.10.30"], [], []],
		["3.11 apps A", "apps.example.com.", T.A, 0, true, [], [SOA], []],
		["3.12 y.apps A", "y.apps.example.com.", T.A, 0, true, [], [SOA], []],
		["3.13 z.y.apps A", "z.y.apps.example.com.", T.A, 3, true, [], [SOA], []],
		["3.14 host.sub A", "host.sub.example.com.", T.A, 0, false, [], ["sub.example.com. 3600 NS ns1.sub.example.com.", "sub.example.com. 3600 NS ns.example.net."], ["ns1.sub.example.com. 3600 A 10.0.10.53"]],
		["3.15 sub NS", "sub.example.com.", T.NS, 0, false, [], ["sub.example.com. 3600 NS ns1.sub.example.com.", "sub.example.com. 3600 NS ns.example.net."], ["ns1.sub.example.com. 3600 A 10.0.10.53"]],
		["3.16 sub DS", "sub.example.com.", T.DS, 0, true, [], [SOA], []],
		["3.17 example.com SOA", "example.com.", T.SOA, 0, true, ["example.com. 3600 SOA ns1.example.com. serial 7 minimum 300"], [], []]
	];
	it.each(rows)("%s", (_title, name, type, rcode, aa, answers, authorities, additionals) => {
		const result = ask(index, name, type);
		expect({ rcode: result.rcode, aa: result.aa, answers: lines(result.answers), authorities: lines(result.authorities), additionals: lines(result.additionals) }).toEqual({
			rcode,
			aa,
			answers,
			authorities,
			additionals
		});
		expect(result.pending).toBeNull();
	});
	it("3.9 the wildcard's own name is the limit of its answer, and the record is the query's", () => {
		const result = ask(index, "a.apps.example.com.", T.A);
		expect(result.limit).toEqual({ kind: "answer", name: "*.apps.example.com." });
		expect(result.steps).toEqual([{ name: "a.apps.example.com.", found: "data", zone: "example.com." }]);
	});
});

describe("3.18 the wildcard examples of RFC 4592 section 2.2.1", () => {
	const zoneOf = () =>
		hosted("example.", {
			"*.example.": node(rr(T.TXT, 3600, { text: "this is a wildcard" }), rr(T.MX, 3600, { preference: 10, exchange: "host1.example." })),
			"sub.*.example.": node(rr(T.TXT, 3600, { text: "this is not a wildcard" })),
			"host1.example.": host("10.0.10.1"),
			"_tcp.host1.example.": ent(),
			"_ssh._tcp.host1.example.": node(rr(33, 3600, { priority: 0 })),
			"host2.example.": ent(),
			"_tcp.host2.example.": ent(),
			"_ssh._tcp.host2.example.": node(rr(33, 3600, { priority: 0 })),
			"subdel.example.": cut("ns.example.com.")
		});
	const index = indexOf([zoneOf()]);
	const outcome = (name, type) => {
		const r = ask(index, name, type);
		return [r.rcode, r.answers.map((x) => `${x.name} ${x.type}`), r.authorities.map((x) => x.type), r.limit.kind];
	};
	it("host3.example. MX matches *.example.", () => expect(outcome("host3.example.", T.MX)).toEqual([0, ["host3.example. 15"], [], "answer"]));
	it("foo.bar.example. TXT matches *.example., bar not being a name", () => expect(outcome("foo.bar.example.", T.TXT)).toEqual([0, ["foo.bar.example. 16"], [], "answer"]));
	it("host1.example. MX is NODATA: the name exists, so the wildcard doesn't apply", () => expect(outcome("host1.example.", T.MX)).toEqual([0, [], [T.SOA], "nodata"]));
	it("sub.*.example. MX is NODATA: the name exists and is no wildcard", () => expect(outcome("sub.*.example.", T.MX)).toEqual([0, [], [T.SOA], "nodata"]));
	it("_telnet._tcp.host1.example. TXT is NXDOMAIN: the closest encloser _tcp.host1 has no wildcard", () => expect(outcome("_telnet._tcp.host1.example.", T.TXT)).toEqual([3, [], [T.SOA], "nxdomain"]));
	it("host2.example. MX is NODATA: an empty non-terminal exists", () => expect(outcome("host2.example.", T.MX)).toEqual([0, [], [T.SOA], "nodata"]));
	it("_telnet._tcp.host2.example. TXT is NXDOMAIN", () => expect(outcome("_telnet._tcp.host2.example.", T.TXT)).toEqual([3, [], [T.SOA], "nxdomain"]));
	it("ghost.*.example. MX is NXDOMAIN: only *.example. itself is looked for, never *.*.example.", () => expect(outcome("ghost.*.example.", T.MX)).toEqual([3, [], [T.SOA], "nxdomain"]));
	it("foo.subdel.example. TXT is a referral", () => expect(outcome("foo.subdel.example.", T.TXT)).toEqual([0, [], [T.NS], "referral"]));
});

describe("3.23 the variants of a zone", () => {
	const base = hosted("example.com.", { "www.example.com.": host("10.0.10.20") }, { variants: { lan: { nodes: { "www.example.com.": host("10.0.10.99") } } } });
	const index = indexOf([base]);
	const addr = (who) => lines(ask(index, "www.example.com.", T.A, { who }).answers);
	it("a client in lan gets the lan variant", () => expect(addr(client({ view: "lan" }))).toEqual(["www.example.com. 3600 A 10.0.10.99"]));
	it("a client in guest gets all", () => expect(addr(outside({ view: "guest" }))).toEqual(["www.example.com. 3600 A 10.0.10.20"]));
	it("a view named constructor gets all, not a property of Object", () => expect(addr(client({ view: "constructor" }))).toEqual(["www.example.com. 3600 A 10.0.10.20"]));
	it("a view named __proto__ gets all", () => expect(addr(client({ view: "__proto__" }))).toEqual(["www.example.com. 3600 A 10.0.10.20"]));
});

describe("3.24 stripped data for a client outside the LAN", () => {
	const plain = hosted("example.com.", { "www.example.com.": host("10.0.10.20") });
	const withStripped = hosted("example.com.", { "www.example.com.": host("10.0.10.20") }, { stripped: { all: { nodes: { ...plain.variants.all.nodes, "www.example.com.": host("203.0.113.5") } } } });
	it("a client outside gets the stripped copy", () => expect(lines(ask(indexOf([withStripped]), "www.example.com.", T.A, { who: outside() }).answers)).toEqual(["www.example.com. 3600 A 203.0.113.5"]));
	it("a client in the LAN gets the full data", () => expect(lines(ask(indexOf([withStripped]), "www.example.com.", T.A).answers)).toEqual(["www.example.com. 3600 A 10.0.10.20"]));
	it("a stripped copy that has nothing for the client's view gives the client outside no data, never the full data", () => {
		const onlyLan = hosted("example.com.", { "www.example.com.": host("10.0.10.20") }, { stripped: { lan: { nodes: { ...plain.variants.all.nodes } } } });
		const r = ask(indexOf([onlyLan]), "www.example.com.", T.A, { who: outside() });
		expect([r.answers, r.rcode]).toEqual([[], 3]);
	});
	it("stripped null: a client outside gets the full data", () => expect(lines(ask(indexOf([plain]), "www.example.com.", T.A, { who: outside() }).answers)).toEqual(["www.example.com. 3600 A 10.0.10.20"]));
});

describe("3.29 and 3.44 a wildcard with NS", () => {
	const index = indexOf([hosted("example.com.", { "*.example.com.": cut("ns.example.net.") })]);
	it("3.29 is SERVFAIL and is counted as a fault", () => {
		const stats = zeroStats();
		const result = ask(index, "x.example.com.", T.A, { over: { stats } });
		expect([result.rcode, result.answers, result.authorities, stats.fault]).toEqual([2, [], [], 1]);
	});
	it("3.44 with stats null it is SERVFAIL and nothing is thrown", () => {
		expect(ask(index, "x.example.com.", T.A, { over: { stats: null } }).rcode).toBe(2);
	});
});

describe("3.30 a 127-label name", () => {
	const name = "a.".repeat(127);
	it("is found in a zone with one label, by looking at one suffix", () => {
		const index = indexOf([hosted("a.", {})]);
		expect(index.depth).toBe(1);
		expect(findZone(index, name, { lan: true }).key).toBe("a.");
		expect(ask(index, name, T.A).rcode).toBe(3);
	});
	it("is in no zone when none is above it, and nothing throws", () => {
		const index = indexOf([hosted("example.com.", {})]);
		expect(findZone(index, name, { lan: true })).toBeNull();
		expect(ask(index, name, T.A).rcode).toBe(5);
	});
});

describe("3.32 names are folded to follow a CNAME, the record goes out as it was written", () => {
	it("alias CNAME WWW.Example.com. gives the A record, with the CNAME's capitals", () => {
		const index = indexOf([hosted("example.com.", { "alias.example.com.": alias("WWW.Example.com."), "www.example.com.": host("10.0.10.20") })]);
		expect(lines(ask(index, "alias.example.com.", T.A).answers)).toEqual(["alias.example.com. 3600 CNAME WWW.Example.com.", "www.example.com. 3600 A 10.0.10.20"]);
	});
	it("NS NS1.Sub.Example.com. finds its glue", () => {
		const index = indexOf([hosted("example.com.", { "sub.example.com.": cut("NS1.Sub.Example.com."), "ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) })]);
		expect(lines(ask(index, "x.sub.example.com.", T.A).additionals)).toEqual(["ns1.sub.example.com. 3600 A 10.0.10.53"]);
	});
	it("a CNAME to B and b CNAME to A is a loop: SERVFAIL", () => {
		const index = indexOf([hosted("example.com.", { "a.example.com.": alias("B.example.com."), "b.example.com.": alias("A.example.com.") })]);
		const result = ask(index, "a.example.com.", T.A);
		expect([result.rcode, result.chain.links]).toEqual([2, 1]);
	});
});

describe("3.68 keep", () => {
	const index = indexOf([hosted("example.com.", { "host.example.com.": host("10.0.10.20"), "www.example.com.": alias("host.example.com."), "wild.example.com.": alias("x.apps.example.com."), "*.apps.example.com.": host("10.0.10.30"), "apps.example.com.": ent() })]);
	const keep = (name, type) => ask(index, name, type).keep;
	it("host A for A is fixed", () => expect(keep("host.example.com.", T.A)).toBe("fixed"));
	it("host for type 65000 is volatile: NODATA is never fixed", () => expect(keep("host.example.com.", 65000)).toBe("volatile"));
	it("www CNAME host for A is fixed", () => expect(keep("www.example.com.", T.A)).toBe("fixed"));
	it("www for type 65000 is volatile", () => expect(keep("www.example.com.", 65000)).toBe("volatile"));
	it("www for CNAME is fixed", () => expect(keep("www.example.com.", T.CNAME)).toBe("fixed"));
	it("a CNAME to a name made from a wildcard is volatile", () => expect(keep("wild.example.com.", T.A)).toBe("volatile"));
	it("a REFUSED result has no keep", () => {
		expect(ask(indexOf([hosted("example.com.", {})]), "x.example.net.", T.A).keep).toBeNull();
	});
	it("a SERVFAIL result has no keep", () => expect(ask(indexOf([example()]), "loop.example.com.", T.A).keep).toBeNull());
});
