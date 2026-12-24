/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/aside.test.vitest.mjs
 *	@Date: 2026-12-23T22:00:00-08:00 (1798092000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T22:00:00-08:00 (1798092000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Records set aside (CLDMV/digby#77): what the server does with the mark `aside` on a node and with `held: "outside"` on
 * a snapshot. Rows 1 to 21 and 24; rows 22 and 23, through the engine, are in `aside-engine.test.vitest.mjs`. Each row compares one object,
 * and its message names the row.
 */

import { beforeEach, describe, expect, it } from "vitest";
import set from "../../src/api/server/snapshot/zones/set.mjs";
import { answer } from "../../src/lib/engine/answer.mjs";
import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { address, delegationRoute } from "../../src/lib/engine/zone.mjs";
import { clear, place, release, settle } from "../../src/lib/holds.mjs";
import { clearPointers, current } from "../../src/lib/state.mjs";
import { hosted } from "../helpers/s7b-env.mjs";
import { T, alias, client, cut, glue, host, indexOf, lines, node, options, outside, rr } from "../helpers/s3-zones.mjs";
import { container, deepFreeze } from "../helpers/snapshots.mjs";

const Z = "example.com.";
const WWW = "www.example.com.";

/** A node with a mark. */
const marked = (from, { types = [], rest = false, below = false } = {}) => ({ ...from, aside: { types, rest, below } });
const a = (address) => rr(T.A, 3600, { address });
const aaaa = (address) => rr(T.AAAA, 3600, { address });
const txt = (text) => rr(T.TXT, 3600, { data: [text] });

/** An example.com zone with these nodes, indexed. */
const zoneOf = (nodes) => indexOf([hosted(Z, nodes)]);

const run = (index, name, type = T.A, { who = client(), over = {} } = {}) => answer({ zones: index }, who, { name, type, class: 1 }, options({ recurse: false, ...over }));
const seen = (r) => ({ rcode: r.rcode, ede: r.error?.code ?? null, aa: r.aa, answers: lines(r.answers), authorities: lines(r.authorities), additionals: lines(r.additionals) });
const ask = (index, name, type, more) => seen(run(index, name, type, more));

const ERROR = { rcode: 2, ede: 14, aa: false, answers: [], authorities: [], additionals: [] };
const soa = (zone) => `${zone} 300 SOA ns1.${zone} serial 7 minimum 300`;
const data = (...answers) => ({ rcode: 0, ede: null, aa: true, answers, authorities: [], additionals: [] });
const nodata = (zone = Z) => ({ rcode: 0, ede: null, aa: true, answers: [], authorities: [soa(zone)], additionals: [] });
const nxdomain = (zone = Z) => ({ ...nodata(zone), rcode: 3 });

describe("a closed type and the types beside it", () => {
	it("row 1: a good A beside a closed TXT", () => {
		const index = zoneOf({ [WWW]: marked(node(a("10.0.10.20")), { types: [T.TXT] }) });
		expect({ txt: ask(index, WWW, T.TXT), a: ask(index, WWW, T.A), mx: ask(index, WWW, T.MX) }, "row 1").toEqual({
			txt: ERROR,
			a: data(`${WWW} 3600 A 10.0.10.20`),
			mx: nodata()
		});
	});

	it("row 2: a closed TXT is not the wildcard's", () => {
		const index = zoneOf({ [WWW]: marked(node(), { types: [T.TXT] }), "*.example.com.": node(txt("wild")) });
		expect({ www: ask(index, WWW, T.TXT), other: ask(index, "foo.example.com.", T.TXT) }, "row 2").toEqual({
			www: ERROR,
			other: data('foo.example.com. 3600 TXT {"data":["wild"]}')
		});
	});

	it("row 3: rest closes every type the node has no rrset for", () => {
		const index = zoneOf({ [WWW]: marked(node(a("10.0.10.20")), { types: [T.CNAME], rest: true }) });
		expect({ a: ask(index, WWW, T.A), aaaa: ask(index, WWW, T.AAAA), txt: ask(index, WWW, T.TXT), cname: ask(index, WWW, T.CNAME) }, "row 3").toEqual({
			a: data(`${WWW} 3600 A 10.0.10.20`),
			aaaa: ERROR,
			txt: ERROR,
			cname: ERROR
		});
	});

	it("row 4: a closed type says nothing about the names below", () => {
		const index = zoneOf({ "db.example.com.": marked(node(), { types: [T.A] }) });
		expect(ask(index, "x.db.example.com.", T.A), "row 4").toEqual(nxdomain());
	});

	it("row 5: a mark on a wildcard", () => {
		const index = zoneOf({ "*.example.com.": marked(node(a("10.0.10.20")), { types: [T.TXT] }) });
		expect({ txt: ask(index, "foo.example.com.", T.TXT), a: ask(index, "foo.example.com.", T.A) }, "row 5").toEqual({
			txt: ERROR,
			a: data("foo.example.com. 3600 A 10.0.10.20")
		});
	});
});

describe("below", () => {
	it("row 6: nothing at or below the name is answered, its DS and the glue included", () => {
		const index = zoneOf({
			"sub.example.com.": marked(node(), { types: [T.NS], below: true }),
			"ns1.sub.example.com.": glue(a("10.0.10.53")),
			"cut.sub.example.com.": cut("ns1.example.net.")
		});
		expect(
			{
				ns: ask(index, "sub.example.com.", T.NS),
				ds: ask(index, "sub.example.com.", T.DS),
				glue: ask(index, "ns1.sub.example.com.", T.A),
				deeper: ask(index, "x.y.sub.example.com.", T.A),
				delegated: ask(index, "x.cut.sub.example.com.", T.A)
			},
			"row 6"
		).toEqual({ ns: ERROR, ds: ERROR, glue: ERROR, deeper: ERROR, delegated: ERROR });
	});

	it("row 7: below on a wildcard is an error and no fault", () => {
		const index = zoneOf({ "*.example.com.": marked(node(), { types: [T.NS], below: true }) });
		const asked = options({ recurse: false });
		const result = answer({ zones: index }, client(), { name: "foo.example.com.", type: T.A, class: 1 }, asked);
		expect({ reply: seen(result), fault: asked.stats.fault }, "row 7").toEqual({ reply: ERROR, fault: 0 });
	});
});

describe("the zone's own name, ANY and a chain", () => {
	it("row 8: a closed NS of the zone itself leaves the SOA and the names", () => {
		const record = { mname: `ns1.${Z}`, rname: `host.${Z}`, serial: 1, refresh: 7200, retry: 900, expire: 1209600, minimum: 300 };
		const index = zoneOf({ [Z]: marked(node(rr(T.SOA, 3600, record)), { types: [T.NS] }), [WWW]: host("10.0.10.20") });
		expect({ ns: ask(index, Z, T.NS), soa: ask(index, Z, T.SOA), www: ask(index, WWW, T.A) }, "row 8").toEqual({
			ns: ERROR,
			soa: data(`${Z} 3600 SOA ns1.${Z} serial 7 minimum 300`),
			www: data(`${WWW} 3600 A 10.0.10.20`)
		});
	});

	it("row 9: ANY gives the types that are there, and is an error when only closed ones are", () => {
		const index = zoneOf({ [WWW]: marked(node(a("10.0.10.20"), txt("here")), { types: [T.AAAA] }), "gone.example.com.": marked(node(), { types: [T.A] }) });
		const any = (name, transport) => ask(index, name, T.ANY, { over: { transport } });
		expect({ udp: any(WWW, "udp"), tcp: any(WWW, "tcp"), goneUdp: any("gone.example.com.", "udp"), goneTcp: any("gone.example.com.", "tcp") }, "row 9").toEqual({
			udp: data(`${WWW} 3600 A 10.0.10.20`),
			tcp: data(`${WWW} 3600 A 10.0.10.20`, `${WWW} 3600 TXT {"data":["here"]}`),
			goneUdp: ERROR,
			goneTcp: ERROR
		});
	});

	it("row 10: a CNAME to a closed name is an error without the CNAME", () => {
		const index = zoneOf({ [WWW]: alias("gone.example.com."), "gone.example.com.": marked(node(), { types: [T.A] }) });
		expect(ask(index, WWW, T.A), "row 10").toEqual(ERROR);
	});
});

describe("DS at a zone of ours whose parent zone is ours", () => {
	const PARENT_DS = (index, name) => {
		const r = run(index, name, T.DS);
		return { ...seen(r), zone: r.zone, found: r.steps.at(-1).found };
	};

	it("row 11: the parent has closed the NS or the DS at that name", () => {
		const child = () => hosted("lab.example.com.", {});
		const below = indexOf([hosted(Z, { "lab.example.com.": marked(node(), { types: [T.NS], below: true }) }), child()]);
		const ds = indexOf([hosted(Z, { "lab.example.com.": marked(cut("ns1.example.net."), { types: [T.DS] }) }), child()]);
		const error = { ...ERROR, zone: Z, found: "aside" };
		expect({ below: PARENT_DS(below, "lab.example.com."), ds: PARENT_DS(ds, "lab.example.com.") }, "row 11").toEqual({ below: error, ds: error });
	});

	it("row 12: a parent with no say leaves the child's NODATA", () => {
		const name = "lab.dept.example.com.";
		const child = () => hosted(name, {});
		const above = indexOf([
			hosted(Z, { "dept.example.com.": marked(node(), { types: [T.NS], below: true }), [name]: marked(node(), { types: [T.NS], below: true }) }),
			child()
		]);
		const rest = indexOf([hosted(Z, { [name]: marked(node(), { types: [T.CNAME], rest: true }) }), child()]);
		expect({ above: ask(above, name, T.DS), rest: ask(rest, name, T.DS) }, "row 12").toEqual({ above: nodata(name), rest: nodata(name) });
	});
});

describe("where a name server is", () => {
	const at = (index, name, from = null, who = client()) => address(index, who, name, from);

	it("row 13: a host with its A closed has the addresses that are left, or none", () => {
		const index = zoneOf({ "h.example.com.": marked(node(), { types: [T.A] }), "g.example.com.": marked(node(aaaa("2001:db8::5")), { types: [T.A] }) });
		expect({ none: at(index, "h.example.com."), left: at(index, "g.example.com.") }, "row 13").toEqual({ none: { addresses: [] }, left: { addresses: ["2001:db8::5"] } });
	});

	it("row 14: a closed AAAA leaves the A", () => {
		const index = zoneOf({ "h.example.com.": marked(node(a("10.0.10.20")), { types: [T.AAAA] }) });
		expect(at(index, "h.example.com."), "row 14").toEqual({ addresses: ["10.0.10.20"] });
	});

	it("row 15: below a closed NS no address is taken from the node of the NS", () => {
		const nodes = {
			"sub.example.com.": marked(node(a("10.0.10.53")), { types: [T.NS], below: true }),
			"other.example.com.": cut("x.sub.example.com.")
		};
		const index = zoneOf(nodes);
		const route = delegationRoute(index, client(), "other.example.com.", nodes["other.example.com."]);
		expect({ address: at(index, "x.sub.example.com."), servers: route.servers }, "row 15").toEqual({
			address: { addresses: [] },
			servers: [{ name: "x.sub.example.com.", addresses: [] }]
		});
	});

	it("row 16: a host of a wildcard with its A closed has the AAAA", () => {
		const index = zoneOf({ "*.example.com.": marked(node(aaaa("2001:db8::6")), { types: [T.A] }) });
		expect(at(index, "h.example.com."), "row 16").toEqual({ addresses: ["2001:db8::6"] });
	});

	const FROM = { kind: "delegation", zone: "sub.example.com." };
	const NS1 = "ns1.sub.example.com.";
	const delegated = (server) => zoneOf({ "sub.example.com.": cut(NS1), [NS1]: server });

	it("row 17: a closed address below the delegation in use", () => {
		const none = delegated(marked(glue(), { types: [T.A] }));
		const six = delegated(marked(glue(aaaa("2001:db8::53")), { types: [T.A] }));
		const rest = delegated(marked(glue(a("10.0.10.53")), { types: [T.CNAME], rest: true }));
		expect({ none: at(none, NS1, FROM), six: at(six, NS1, FROM), rest: at(rest, NS1, FROM) }, "row 17").toEqual({
			none: { addresses: [] },
			six: { addresses: ["2001:db8::53"] },
			rest: { addresses: ["10.0.10.53"] }
		});
	});

	it("row 18: below the delegation in use nothing else gets an answer from us", () => {
		const both = marked(glue(a("10.0.10.55"), aaaa("2001:db8::55")), { types: [T.CNAME], rest: true });
		const index = zoneOf({ "sub.example.com.": cut(NS1), "ns2.sub.example.com.": glue(a("10.0.10.54")), "ns3.sub.example.com.": both });
		const nodes = { "sub.example.com.": cut(NS1) };
		const full = { ...nodes, [NS1]: marked(glue(), { types: [T.A] }) };
		// the copy for clients outside doesn't have the node
		const apex = hosted(Z).variants.all.nodes[Z];
		const stripped = indexOf([hosted(Z, full, { stripped: { all: { nodes: { [Z]: apex, ...nodes } } } })]);
		expect(
			{ noNode: at(index, NS1, FROM), noMark: at(index, "ns2.sub.example.com.", FROM), noneClosed: at(index, "ns3.sub.example.com.", FROM), outside: at(stripped, NS1, FROM, outside()) },
			"row 18"
		).toEqual({ noNode: null, noMark: null, noneClosed: null, outside: null });
	});
});

describe("the copy for clients outside", () => {
	it("row 24: a client outside gets the marks of its own copy and no other", () => {
		const closed = marked(node(), { types: [T.A] });
		const apex = hosted(Z).variants.all.nodes[Z];
		// zones leaves the mark of a private address out of the copy: the name doesn't exist outside
		const nodes = { "db.example.com.": closed, "shop.example.com.": closed };
		const index = indexOf([hosted(Z, nodes, { stripped: { all: { nodes: { [Z]: apex, "shop.example.com.": closed } } } })]);
		const both = (name) => ({ lan: ask(index, name, T.A), outside: ask(index, name, T.A, { who: outside() }) });
		expect({ db: both("db.example.com."), shop: both("shop.example.com.") }, "row 24").toEqual({
			db: { lan: ERROR, outside: nxdomain() },
			shop: { lan: ERROR, outside: ERROR }
		});
	});
});

describe("held: \"outside\"", () => {
	const good = () => hosted(Z, { [WWW]: host("10.0.10.20") });
	const heldOutside = () => deepFreeze({ ...good(), held: "outside" });
	const heldNow = () => current("zones").zones.get(Z).held;
	const push = (snapshot) => {
		const made = container({ zones: [snapshot] });
		settle({ activation: "A", settled: [], index: buildIndex(made) });
	};

	beforeEach(() => {
		clear();
		clearPointers();
	});

	it("row 19: the LAN is answered and a client outside gets an error", () => {
		const snapshot = heldOutside();
		const first = indexOf([snapshot]);
		const again = indexOf([snapshot]);
		expect(
			{ lan: ask(first, WWW, T.A), outside: ask(first, WWW, T.A, { who: outside() }), first: first.zones.get(Z).held, again: again.zones.get(Z).held },
			"row 19"
		).toEqual({ lan: data(`${WWW} 3600 A 10.0.10.20`), outside: ERROR, first: "outside", again: "outside" });
	});

	it("row 20: a push that brings it raises strict, and a hold for everyone wins until it ends", () => {
		push(good());
		const before = current("zones").strict;
		push(heldOutside());
		expect(current("zones").strict - before, "row 20 strict").toBe(1);
		const pushed = heldNow();
		place({ zone: Z, activation: "A", number: 1, everyone: true });
		const all = heldNow();
		release({ activation: "A", number: 1 });
		expect({ pushed, all, released: heldNow() }, "row 20").toEqual({ pushed: "outside", all: "all", released: "outside" });
	});

	it("row 21: any other value is refused and the index before stays", () => {
		set(container({ zones: [good()] }));
		const before = current("zones");
		const refused = (snapshot) => {
			try {
				set(container({ zones: [snapshot], version: 2 }));
				return "accepted";
			} catch (error) {
				return { code: error.code, names: error.message.includes(`"${Z}"`) };
			}
		};
		const all = refused(deepFreeze({ ...good(), held: "all" }));
		const yes = refused(deepFreeze({ ...good(), kind: "secondary", held: true }));
		const no = { code: "BAD_SNAPSHOT", names: true };
		expect({ all, yes, kept: current("zones") === before }, "row 21").toEqual({ all: no, yes: no, kept: true });
	});
});
