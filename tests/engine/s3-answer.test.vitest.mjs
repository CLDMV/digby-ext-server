/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-answer.test.vitest.mjs
 *	@Date: 2026-12-23T10:26:09-08:00 (1798050369)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:26:09-08:00 (1798050369)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview The whole authoritative answer (CLDMV/digby#13 slice S3): rows 3.19 to 3.22, 3.25, 3.26, 3.28, 3.33, 3.34, 3.41, 3.42,
 * 3.55, 3.56, 3.59, 3.62 and 3.65. What a disabled zone answers waits for decision 1, so no row here has one.
 */

import { describe, expect, it } from "vitest";
import { answer, resume } from "../../src/lib/engine/answer.mjs";
import { T, alias, client, cut, ent, glue, heldIndex, host, hosted, indexOf, lines, node, options, outside, part, recSoa, rr, routed } from "../helpers/s3-zones.mjs";

const ask = (index, name, type = T.A, { who = client(), over = {} } = {}) => answer({ zones: index }, who, { name, type, class: 1 }, options({ recurse: false, ...over }));
const asking = { who: client({ recursion: true }), over: { recurse: true } };
const SOA = (zone, minimum = 300) => `${zone} ${minimum} SOA ns1.${zone} serial 7 minimum ${minimum}`;
const brief = (r) => ({ rcode: r.rcode, aa: r.aa, answers: lines(r.answers), authorities: lines(r.authorities), pending: r.pending === null ? null : r.pending.question.name });

describe("3.19 two nested cuts", () => {
	it("a name below the inner one is a referral from the outer", () => {
		const index = indexOf([hosted("example.com.", { "a.example.com.": cut("ns.example.net."), "b.a.example.com.": cut("ns.example.org.") })]);
		const result = ask(index, "x.b.a.example.com.", T.A);
		expect(brief(result)).toEqual({ rcode: 0, aa: false, answers: [], authorities: ["a.example.com. 3600 NS ns.example.net."], pending: null });
		expect(result.limit).toEqual({ kind: "referral", name: "example.com." });
	});
});

describe("3.20 a hosted child and its hosted parent with the cut", () => {
	const dsData = { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array([1, 2]) };
	const make = (withDs) => indexOf([hosted("example.com.", { "sub.example.com.": withDs ? { ...cut("ns.sub.example.com."), rrsets: { 2: cut("ns.sub.example.com.").rrsets[2], 43: { ttl: 3600, records: [dsData] } } } : cut("ns.sub.example.com.") }), hosted("sub.example.com.", { "www.sub.example.com.": host("10.0.10.20") })]);
	it("a name in the child is answered by the child", () => expect(brief(ask(make(false), "www.sub.example.com.", T.A))).toMatchObject({ rcode: 0, aa: true, answers: ["www.sub.example.com. 3600 A 10.0.10.20"] }));
	it("its apex DS is the parent's NODATA, with the parent's SOA", () => expect(brief(ask(make(false), "sub.example.com.", T.DS))).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("example.com.")], pending: null }));
	it("its apex DS is the parent's DS when it has one", () => {
		const result = ask(make(true), "sub.example.com.", T.DS);
		expect([result.rcode, result.answers.map((r) => `${r.name} ${r.type}`), result.authorities]).toEqual([0, ["sub.example.com. 43"], []]);
	});
});

describe("3.41 DS at the apex of a hosted zone whose parent doesn't delegate it", () => {
	const child = () => hosted("sub.example.com.", {});
	const parents = {
		"parent hosted without a cut": [hosted("example.com.", {})],
		"the same with *.example.com.": [hosted("example.com.", { "*.example.com.": host("10.0.10.30") })],
		"parent a forward zone": [routed("example.com.", "forward")],
		"parent a stub zone": [routed("example.com.", "stub")],
		"no parent": []
	};
	for (const [what, zones] of Object.entries(parents)) {
		for (const [who, over] of [["with recursion", asking], ["without recursion", {}]]) {
			it(`${what}, ${who}: NOERROR, AA=1, the child's SOA, nobody asked`, () => {
				const result = ask(indexOf([...zones, child()]), "sub.example.com.", T.DS, over);
				expect(brief(result)).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("sub.example.com.")], pending: null });
			});
		}
	}
	it("a failed parent, with and without recursion", () => {
		for (const over of [asking, {}]) {
			const index = indexOf([child()], { failed: [{ zone: "example.com.", hidden: false }] });
			expect(brief(ask(index, "sub.example.com.", T.DS, over))).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("sub.example.com.")], pending: null });
		}
	});
});

describe("3.42 DS at the apex of a forward or stub zone, and of a failed zone", () => {
	for (const kind of ["forward", "stub"]) {
		it(`${kind} zone, no hosted parent: pending with that zone's route`, () => {
			const r = ask(indexOf([routed("sub.example.org.", kind)]), "sub.example.org.", T.DS, asking);
			expect(r.pending).toMatchObject({ question: { name: "sub.example.org.", type: T.DS }, route: { kind, zone: "sub.example.org." }, proof: false, reply: null });
		});
		it(`${kind} zone, a parent that delegates it: the parent's answer`, () => {
			const index = indexOf([hosted("example.org.", { "sub.example.org.": cut("ns.example.net.") }), routed("sub.example.org.", kind)]);
			expect(brief(ask(index, "sub.example.org.", T.DS, asking))).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("example.org.")], pending: null });
		});
	}
	it("a failed zone: SERVFAIL", () => {
		const r = ask(indexOf([], { failed: [{ zone: "bad.example.org.", hidden: false }] }), "bad.example.org.", T.DS, asking);
		expect([r.rcode, r.error?.code]).toEqual([2, 14]);
	});
	it("a failed zone with a parent that delegates it: the parent's answer", () => {
		const r = ask(indexOf([hosted("example.org.", { "bad.example.org.": cut("ns.example.net.") })], { failed: [{ zone: "bad.example.org.", hidden: false }] }), "bad.example.org.", T.DS, asking);
		expect(brief(r)).toMatchObject({ rcode: 0, authorities: [SOA("example.org.")] });
	});
});

describe("3.21 chains", () => {
	const chain = (n, zoneOf = (i) => (i % 2 === 0 ? "example.com." : "example.org.")) => {
		const names = Array.from({ length: n + 1 }, (_, i) => `n${i}.${zoneOf(i)}`);
		const com = {};
		const org = {};
		names.forEach((name, i) => (name.endsWith("example.com.") ? com : org)[name] = i < n ? alias(names[i + 1]) : host("10.0.10.20"));
		return { index: indexOf([hosted("example.com.", com), hosted("example.org.", org)]), first: names[0] };
	};
	it("goes from one hosted zone into another", () => {
		const { index, first } = chain(1);
		expect(lines(ask(index, first, T.A).answers)).toEqual([`${first} 3600 CNAME n1.example.org.`, "n1.example.org. 3600 A 10.0.10.20"]);
	});
	it("16 links are answered", () => {
		const { index, first } = chain(16);
		const r = ask(index, first, T.A);
		expect([r.rcode, r.answers.length, r.chain.links]).toEqual([0, 17, 16]);
	});
	it("17 links are SERVFAIL", () => expect(ask(chain(17).index, chain(17).first, T.A).rcode).toBe(2));
	it("a loop of two names is SERVFAIL", () => {
		const index = indexOf([hosted("example.com.", { "a.example.com.": alias("b.example.org."), "x.example.com.": host("10.0.10.1") }), hosted("example.org.", { "b.example.org.": alias("a.example.com.") })]);
		const r = ask(index, "a.example.com.", T.A);
		expect([r.rcode, r.answers, r.chain.links]).toEqual([2, [], 1]);
	});
	it("steps and seen name every name visited", () => {
		const { index, first } = chain(2);
		const r = ask(index, first, T.A);
		expect(r.steps.map((s) => s.name)).toEqual(["n0.example.com.", "n1.example.org.", "n2.example.com."]);
		expect([...r.chain.seen]).toEqual(["n0.example.com.", "n1.example.org.", "n2.example.com."]);
	});
});

describe("3.22 a chain that leaves the zones", () => {
	const index = indexOf([hosted("example.com.", { "out.example.com.": alias("www.example.net.") })]);
	it("recursion and RD: pending for the target", () => {
		const r = ask(index, "out.example.com.", T.A, asking);
		expect(r.pending).toEqual({ question: { name: "www.example.net.", type: T.A, class: 1 }, route: null, proof: false, reply: null });
		expect(lines(r.answers)).toEqual(["out.example.com. 3600 CNAME www.example.net."]);
		expect(r.aa).toBe(true);
	});
	it("recursion, RD=0: the chain", () => expect(brief(ask(index, "out.example.com.", T.A, { who: client({ recursion: true }), over: { recurse: false } }))).toMatchObject({ rcode: 0, answers: ["out.example.com. 3600 CNAME www.example.net."], pending: null }));
	it("no recursion: the chain", () => expect(brief(ask(index, "out.example.com.", T.A, { who: client({ recursion: false }), over: { recurse: true } }))).toMatchObject({ rcode: 0, answers: ["out.example.com. 3600 CNAME www.example.net."], pending: null }));
});

describe("3.25 a hidden private zone, asked directly and through a hosted CNAME", () => {
	const lanZone = () => hosted("lan.example.com.", { "x.lan.example.com.": host("10.0.10.20") }, { hidden: true });
	it("visible parent: the parent's NXDOMAIN and SOA, directly and through the CNAME", () => {
		const index = indexOf([hosted("example.com.", { "a.example.com.": alias("x.lan.example.com.") }), lanZone()]);
		expect(brief(ask(index, "x.lan.example.com.", T.A, { who: outside() }))).toEqual({ rcode: 3, aa: true, answers: [], authorities: [SOA("example.com.")], pending: null });
		expect(brief(ask(index, "a.example.com.", T.A, { who: outside() }))).toEqual({ rcode: 3, aa: true, answers: ["a.example.com. 3600 CNAME x.lan.example.com."], authorities: [SOA("example.com.")], pending: null });
	});
	it("no parent, no recursion: REFUSED, and the bare CNAME", () => {
		const index = indexOf([hosted("example.org.", { "a.example.org.": alias("x.lan.example.com.") }), hosted("lan.example.com.", { "x.lan.example.com.": host("10.0.10.20") }, { hidden: true })]);
		expect(brief(ask(index, "x.lan.example.com.", T.A, { who: outside() })).rcode).toBe(5);
		expect(brief(ask(index, "a.example.org.", T.A, { who: outside() }))).toMatchObject({ rcode: 0, answers: ["a.example.org. 3600 CNAME x.lan.example.com."], pending: null });
	});
	it("no parent, recursion: pending with route null, both times", () => {
		const index = indexOf([hosted("example.org.", { "a.example.org.": alias("x.lan.example.com.") }), hosted("lan.example.com.", { "x.lan.example.com.": host("10.0.10.20") }, { hidden: true })]);
		const who = outside({ recursion: true });
		for (const name of ["x.lan.example.com.", "a.example.org."]) {
			const r = ask(index, name, T.A, { who, over: { recurse: true } });
			expect([r.pending.question.name, r.pending.route]).toEqual(["x.lan.example.com.", null]);
		}
	});
	it("the client in the LAN sees the zone", () => {
		const index = indexOf([hosted("example.com.", {}), lanZone()]);
		expect(lines(ask(index, "x.lan.example.com.", T.A).answers)).toEqual(["x.lan.example.com. 3600 A 10.0.10.20"]);
	});
});

describe("3.26 a forward zone", () => {
	const with_ = (views) => indexOf([routed("fwd.example.org.", "forward", { views })]);
	const go = (index, who) => ask(index, "www.fwd.example.org.", T.A, { who, over: { recurse: true } });
	it("recursion off: REFUSED", () => expect(go(with_("*"), client({ recursion: false })).rcode).toBe(5));
	it("a view that isn't listed: REFUSED", () => expect(go(with_(["guest"]), client({ recursion: true })).rcode).toBe(5));
	it("a view that is listed: pending with the route", () => expect(go(with_(["lan"]), client({ recursion: true })).pending).toMatchObject({ route: { kind: "forward", zone: "fwd.example.org." }, proof: false }));
	it('"*": pending', () => expect(go(with_("*"), client({ recursion: true })).pending).not.toBeNull());
	it("[]: REFUSED", () => expect(go(with_([]), client({ recursion: true })).rcode).toBe(5));
	it("RD=0: pending, so the engine can answer from its cache and never starts a call", () => {
		const r = ask(with_("*"), "www.fwd.example.org.", T.A, { who: client({ recursion: true }), over: { recurse: false } });
		expect(r.pending).not.toBeNull();
	});
});

describe("3.28 ANY", () => {
	const zoneOf = () =>
		hosted(
			"example.com.",
			{
				"multi.example.com.": node(rr(T.AAAA, 3600, { address: "2001:db8::1" }), rr(T.A, 3600, { address: "10.0.10.20" })),
				"alias.example.com.": alias("multi.example.com."),
				"*.wild.example.com.": host("10.0.10.30"),
				"wild.example.com.": ent(),
				"sub.example.com.": cut("ns.example.net."),
				"example.com.": node(rr(T.SOA, 3600, { mname: "ns1.example.com.", rname: "host.example.com.", serial: 1, refresh: 1, retry: 1, expire: 1, minimum: 300 }), rr(T.NS, 3600, { target: "ns1.example.com." }))
			},
			{ serial: 7 }
		);
	const index = indexOf([zoneOf(), routed("fwd.example.org.", "forward")]);
	const types = (r) => r.answers.map((x) => x.type);
	it("UDP, minimal: one rrset, the lowest type", () => expect(types(ask(index, "multi.example.com.", T.ANY, { over: { transport: "udp", minimal: true } }))).toEqual([T.A]));
	it("TCP: every rrset", () => expect(types(ask(index, "multi.example.com.", T.ANY, { over: { transport: "tcp" } })).sort()).toEqual([T.A, T.AAAA]));
	it("UDP, minimal false: every rrset", () => expect(types(ask(index, "multi.example.com.", T.ANY, { over: { transport: "udp", minimal: false } })).sort()).toEqual([T.A, T.AAAA]));
	it("a CNAME is answered alone and not followed", () => expect(lines(ask(index, "alias.example.com.", T.ANY, { over: { transport: "tcp" } }).answers)).toEqual(["alias.example.com. 3600 CNAME multi.example.com."]));
	it("a wildcard answers with the owner replaced", () => expect(lines(ask(index, "x.wild.example.com.", T.ANY).answers)).toEqual(["x.wild.example.com. 3600 A 10.0.10.30"]));
	it("an empty non-terminal is NODATA with the SOA", () => expect(brief(ask(index, "wild.example.com.", T.ANY))).toMatchObject({ rcode: 0, answers: [], authorities: [SOA("example.com.")] }));
	it("a name that doesn't exist is NXDOMAIN", () => expect(ask(index, "nope.example.com.", T.ANY).rcode).toBe(3));
	it("the apex over TCP has the snapshot's serial", () => {
		const r = ask(index, "example.com.", T.ANY, { over: { transport: "tcp" } });
		expect(lines(r.answers).filter((l) => l.includes(" SOA "))).toEqual(["example.com. 3600 SOA ns1.example.com. serial 7 minimum 300"]);
	});
	it("below a cut, without recursion: the referral", () => expect(ask(index, "x.sub.example.com.", T.ANY).limit.kind).toBe("referral"));
	it("below a cut, with recursion: HINFO, nobody asked", () => {
		const r = ask(index, "x.sub.example.com.", T.ANY, asking);
		expect([r.pending, lines(r.answers)]).toEqual([null, ["x.sub.example.com. 3600 HINFO |RFC8482|"]]);
	});
	it("a name in a forward zone: HINFO with recursion, REFUSED without", () => {
		expect(lines(ask(index, "www.fwd.example.org.", T.ANY, asking).answers)).toEqual(["www.fwd.example.org. 3600 HINFO |RFC8482|"]);
		expect(ask(index, "www.fwd.example.org.", T.ANY, { who: client({ recursion: false }) }).rcode).toBe(5);
	});
	it("ANY is never stored", () => expect(ask(index, "multi.example.com.", T.ANY).keep).toBeNull());
});

describe("3.33 a failed zone", () => {
	const index = indexOf([hosted("example.com.", { "a.example.com.": alias("x.bad.example.com.") })], { failed: [{ zone: "bad.example.com.", hidden: false }] });
	for (const name of ["bad.example.com.", "x.bad.example.com.", "a.example.com."]) {
		it(`${name} is SERVFAIL, error 14, and never the parent's NXDOMAIN`, () => {
			const r = ask(index, name, T.A);
			expect([r.rcode, r.error, r.answers, r.authorities]).toEqual([2, { code: 14, text: "Not Ready" }, [], []]);
		});
	}
});

describe("3.34 a chain to a name under a cut, no recursion", () => {
	it("the CNAME, the cut's NS, the glue, NOERROR, AA=1", () => {
		const index = indexOf([hosted("example.com.", { "alias.example.com.": alias("host.sub.example.com."), "sub.example.com.": cut("ns1.sub.example.com."), "ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) })]);
		const r = ask(index, "alias.example.com.", T.A);
		expect([r.rcode, r.aa, lines(r.answers), lines(r.authorities), lines(r.additionals)]).toEqual([0, true, ["alias.example.com. 3600 CNAME host.sub.example.com."], ["sub.example.com. 3600 NS ns1.sub.example.com."], ["ns1.sub.example.com. 3600 A 10.0.10.53"]]);
	});
	it("with recursion and RD it is pending, with a delegation route", () => {
		const index = indexOf([hosted("example.com.", { "alias.example.com.": alias("host.sub.example.com."), "sub.example.com.": cut("ns.example.net.") })]);
		const r = ask(index, "alias.example.com.", T.A, asking);
		expect(r.pending.route).toMatchObject({ kind: "delegation", zone: "sub.example.com." });
		expect(r.pending.question.name).toBe("host.sub.example.com.");
	});
});

describe("3.55 NXDOMAIN never comes back for a name at or above a zone of ours", () => {
	const nx = () => part({ rcode: 3, authorities: [recSoa("example.com.")] });
	const settled = (index, name, over = asking) => {
		const first = ask(index, name, T.A, over);
		return first.pending === null ? first : resume({ zones: index }, over.who, first, nx(), options({ recurse: true }));
	};
	const lanZone = () => hosted("lan.home.example.com.", {});
	it("P hosted: home.example.com. is NODATA, other.example.com. is NXDOMAIN", () => {
		const index = indexOf([hosted("example.com.", {}), lanZone()]);
		expect(brief(settled(index, "home.example.com.")).rcode).toBe(0);
		expect(settled(index, "home.example.com.").limit.kind).toBe("nodata");
		expect(settled(index, "other.example.com.").rcode).toBe(3);
	});
	for (const kind of ["forward", "stub"]) {
		it(`P a ${kind} zone: the NXDOMAIN of its servers becomes NODATA at home, and stays elsewhere`, () => {
			const index = indexOf([routed("example.com.", kind), lanZone()]);
			expect(settled(index, "home.example.com.").rcode).toBe(0);
			expect(settled(index, "other.example.com.").rcode).toBe(3);
		});
	}
	it("P hosted with a cut at home: the delegated servers' NXDOMAIN becomes NODATA", () => {
		const index = indexOf([hosted("example.com.", { "home.example.com.": cut("ns.example.net.") }), lanZone()]);
		const first = ask(index, "home.example.com.", T.A, asking);
		expect(first.pending.route.kind).toBe("delegation");
		expect(settled(index, "home.example.com.").rcode).toBe(0);
	});
	it("a name inside a forward zone Z that is above a further zone", () => {
		const index = indexOf([routed("corp.example.org.", "forward"), hosted("deep.corp.example.org.", {})]);
		const r = settled(index, "corp.example.org.");
		expect([r.rcode, r.limit.kind]).toEqual([0, "nodata"]);
		expect(settled(index, "other.corp.example.org.").rcode).toBe(3);
	});
});

describe("3.56 Z hidden, failed, and failed and hidden, for a client in the LAN and one outside", () => {
	const Z = "lan.home.example.com.";
	const make = (state) =>
		indexOf([hosted("example.com.", {}), ...(state === "hidden" ? [hosted(Z, { "www.lan.home.example.com.": host("10.0.10.20") }, { hidden: true })] : [])], {
			failed: state === "failed" ? [{ zone: Z, hidden: false }] : state === "failed and hidden" ? [{ zone: Z, hidden: true }] : []
		});
	const cell = (index, name, who) => {
		const r = ask(index, name, T.A, { who });
		return `${r.rcode}${r.error === null ? "" : `/${r.error.code}`}`;
	};
	const names = { at: Z, below: "www.lan.home.example.com.", "below, absent": "nope.lan.home.example.com.", above: "home.example.com.", beside: "other.example.com." };
	const expected = {
		hidden: { lan: { at: "0", below: "0", "below, absent": "3", above: "0", beside: "3" }, out: { at: "3", below: "3", "below, absent": "3", above: "3", beside: "3" } },
		failed: { lan: { at: "2/14", below: "2/14", "below, absent": "2/14", above: "0", beside: "3" }, out: { at: "2/14", below: "2/14", "below, absent": "2/14", above: "0", beside: "3" } },
		"failed and hidden": { lan: { at: "2/14", below: "2/14", "below, absent": "2/14", above: "0", beside: "3" }, out: { at: "3", below: "3", "below, absent": "3", above: "3", beside: "3" } }
	};
	for (const state of Object.keys(expected)) {
		for (const [who, c] of [["lan", client()], ["out", outside()]]) {
			it(`Z ${state}, client ${who}`, () => {
				const index = make(state);
				expect(Object.fromEntries(Object.keys(names).map((k) => [k, cell(index, names[k], c)]))).toEqual(expected[state][who]);
			});
		}
	}
	it("P forwarded: a hidden Z is P's forwarder for a client outside, and its NXDOMAIN stands", () => {
		const index = indexOf([routed("example.com.", "forward"), hosted(Z, {}, { hidden: true })]);
		const first = ask(index, "home.example.com.", T.A, { who: outside({ recursion: true }), over: { recurse: true } });
		const done = resume({ zones: index }, outside({ recursion: true }), first, part({ rcode: 3, authorities: [recSoa("example.com.")] }), options());
		expect(done.rcode).toBe(3);
	});
	it("P forwarded: a failed Z is SERVFAIL at and below it, NODATA above it", () => {
		const index = indexOf([routed("example.com.", "forward")], { failed: [{ zone: Z, hidden: false }] });
		const who = client({ recursion: true });
		expect(ask(index, Z, T.A, { who, over: { recurse: true } }).rcode).toBe(2);
		const first = ask(index, "home.example.com.", T.A, { who, over: { recurse: true } });
		expect(resume({ zones: index }, who, first, part({ rcode: 3, authorities: [recSoa("example.com.")] }), options()).rcode).toBe(0);
	});
});

describe("3.59 a chain into a forward zone that this view may not use", () => {
	const index = indexOf([hosted("example.com.", { "a.example.com.": alias("x.fwd.example.org.") }), routed("fwd.example.org.", "forward", { views: ["guest"] })]);
	it("recursion and RD: REFUSED with the CNAME", () => {
		const r = ask(index, "a.example.com.", T.A, asking);
		expect([r.rcode, r.aa, lines(r.answers), r.pending]).toEqual([5, true, ["a.example.com. 3600 CNAME x.fwd.example.org."], null]);
	});
	it("without recursion: NOERROR with the CNAME", () => {
		const r = ask(index, "a.example.com.", T.A, { who: client({ recursion: false }) });
		expect([r.rcode, lines(r.answers)]).toEqual([0, ["a.example.com. 3600 CNAME x.fwd.example.org."]]);
	});
});

describe("3.62 P hosted with a cut at Z or above it", () => {
	const Z = "lan.home.example.com.";
	const dsZone = (state, cutAt) => {
		const nodes = cutAt === Z ? { "home.example.com.": ent(), [Z]: cut("ns.example.net.") } : { [cutAt]: cut("ns.example.net.") };
		const lists = state === "failed" ? { failed: [{ zone: Z, hidden: false }] } : {};
		return indexOf([hosted("example.com.", nodes), ...(state === "hidden" ? [hosted(Z, {}, { hidden: true })] : [])], lists);
	};
	for (const cutAt of [Z, "home.example.com."]) {
		it(`cut at ${cutAt}, Z failed: at and below Z is SERVFAIL, with and without recursion`, () => {
			for (const over of [asking, {}]) {
				expect(ask(dsZone("failed", cutAt), Z, T.A, over).rcode).toBe(2);
				expect(ask(dsZone("failed", cutAt), `x.${Z}`, T.A, over).rcode).toBe(2);
			}
		});
		it(`cut at ${cutAt}, Z hidden, client outside: a referral without recursion, pending with it`, () => {
			const index = dsZone("hidden", cutAt);
			const none = ask(index, `x.${Z}`, T.A, { who: outside() });
			expect([none.rcode, none.limit.kind]).toEqual([0, "referral"]);
			const asked = ask(index, `x.${Z}`, T.A, { who: outside({ recursion: true }), over: { recurse: true } });
			expect(asked.pending.route.kind).toBe("delegation");
		});
	}
	it("DS at Z with the cut at Z, Z hidden, a client outside: P's NODATA too", () => {
		for (const who of [outside(), outside({ recursion: true })]) {
			expect(brief(ask(dsZone("hidden", Z), Z, T.DS, { who, over: { recurse: true } }))).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("example.com.")], pending: null });
		}
	});
	it("DS at Z with the cut at Z: P's NODATA, whether Z is hidden or failed", () => {
		for (const state of ["hidden", "failed"]) {
			for (const [who, over] of [[client(), {}], [client({ recursion: true }), { over: { recurse: true } }]]) {
				const r = ask(dsZone(state, Z), Z, T.DS, { who, ...over });
				expect(brief(r)).toEqual({ rcode: 0, aa: true, answers: [], authorities: [SOA("example.com.")], pending: null });
			}
		}
	});
});

describe("3.65 a held zone", () => {
	const Z = "lan.home.example.com.";
	const make = (hidden, everyone) =>
		heldIndex(indexOf([hosted("example.com.", { "a.example.com.": alias(`www.${Z}`) }), hosted(Z, { [`www.${Z}`]: host("10.0.10.20") }, { hidden })]), [{ zone: Z, everyone }], 1);
	const go = (index, name, who) => {
		const r = ask(index, name, T.A, { who });
		return `${r.rcode}${r.error === null ? "" : `/${r.error.code}`}`;
	};
	const cells = (index, who) => ({ direct: go(index, `www.${Z}`, who), chain: go(index, "a.example.com.", who), above: go(index, "home.example.com.", who) });
	it('"all", visible: SERVFAIL error 14 for both clients, directly and through a CNAME; NODATA above', () => {
		for (const who of [client(), outside()]) expect(cells(make(false, true), who)).toEqual({ direct: "2/14", chain: "2/14", above: "0" });
	});
	it('"outside", visible: the LAN client gets the zone, the client outside SERVFAIL', () => {
		expect(cells(make(false, false), client())).toEqual({ direct: "0", chain: "0", above: "0" });
		expect(cells(make(false, false), outside())).toEqual({ direct: "2/14", chain: "2/14", above: "0" });
	});
	it('"all", hidden: SERVFAIL for the LAN client, no zone for the one outside', () => {
		expect(cells(make(true, true), client())).toEqual({ direct: "2/14", chain: "2/14", above: "0" });
		expect(cells(make(true, true), outside())).toEqual({ direct: "3", chain: "3", above: "3" });
	});
	it('"outside", hidden: the LAN client gets the zone, no zone for the one outside', () => {
		expect(cells(make(true, false), client())).toEqual({ direct: "0", chain: "0", above: "0" });
		expect(cells(make(true, false), outside())).toEqual({ direct: "3", chain: "3", above: "3" });
	});
	it("results are never stored", () => expect(ask(make(false, true), `www.${Z}`, T.A).keep).toBeNull());
});
