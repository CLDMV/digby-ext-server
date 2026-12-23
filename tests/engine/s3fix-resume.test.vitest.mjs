/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3fix-resume.test.vitest.mjs
 *	@Date: 2026-12-23T11:46:03-08:00 (1798055163)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T11:46:03-08:00 (1798055163)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview Follow-up rows for the review of engine S3 (CLDMV/digby#13), the part that `resume` carries: M1 (a `next` the chain
 * didn't reach), M2 (the limit name through `resume`), L1 (AA on a chain that began outside), L2 (the zone checked again on every path),
 * L4 (one step per name), L6 (the limit of a denial without a SOA) and the rows 3.58 and the 17-link limit that had none.
 */

import { describe, expect, it } from "vitest";
import { answer, resume } from "../../src/lib/engine/answer.mjs";
import { T, alias, client, ent, heldIndex, host, hosted, indexOf, lines, options, part, recA, recCname, recNsec, recSig, recSoa, routed } from "../helpers/s3-zones.mjs";

const gen = (index) => ({ zones: index });
const rec = client({ recursion: true });
const DO = { dnssec: { wanted: true, unchecked: false } };
const ask = (index, name, type = T.A, over = {}) => answer(gen(index), rec, { name, type, class: 1 }, options({ recurse: true, ...over }));
const go = (index, result, p, over = {}) => resume(gen(index), rec, result, p, options({ recurse: true, ...over }));
const code = (r) => [r.rcode, r.error === null ? null : r.error.code];
// A throw is a wrong answer, not a crash of the row: it fails on what the row expects.
const safe = (run) => {
	try {
		return run();
	} catch (err) {
		return [`threw ${err.name}`, null];
	}
};

describe("M1 a `next` that the chain didn't reach", () => {
	const index = indexOf([hosted("example.com.", {})]);
	const q = "q.example.net.";
	const first = () => ask(index, q);
	// What goes round: the part is given again each time, as a cache that holds it would.
	const rounds = (p) => {
		const stats = options().stats;
		let r = first();
		let n = 0;
		while (r.pending !== null && n < 40) {
			r = go(index, r, p, { stats });
			n++;
		}
		return { r, n, stats };
	};
	const reached = {
		"a CNAME of another name, next the question": part({ answers: [recCname("other.example.net.", q)], next: q }),
		"a gap in the middle of the chain": part({ answers: [recCname(q, "b.example.net."), recCname("c.example.net.", "d.example.net.")], next: "d.example.net." }),
		"no records, next the question": part({ next: q }),
		"no records, next another name": part({ next: "z.example.net." })
	};
	for (const [what, p] of Object.entries(reached)) {
		it(`${what}: SERVFAIL after one round, counted as a fault`, () => {
			const { r, n, stats } = rounds(p);
			expect([r.pending, r.rcode, n, stats.fault]).toEqual([null, 2, 1, 1]);
		});
	}
	const loops = {
		"a CNAME to itself": part({ answers: [recCname(q, q)], next: q }),
		"a loop of two": part({ answers: [recCname(q, "r.example.net."), recCname("r.example.net.", q)], next: q })
	};
	for (const [what, p] of Object.entries(loops)) {
		it(`${what}: SERVFAIL after one round`, () => {
			const { r, n } = rounds(p);
			expect([r.pending, r.rcode, n]).toEqual([null, 2, 1]);
		});
	}
	it("no part, however odd, asks the same question again without counting a link", () => {
		const odd = [
			...Object.values(reached),
			...Object.values(loops),
			part({ answers: [recCname(q, "r.example.net.")], next: "R.EXAMPLE.NET." }),
			part({ answers: [recCname("Q.EXAMPLE.NET.", "r.example.net.")], next: "r.example.net." }),
			part({ answers: [recA(q, "203.0.113.9")], next: q }),
			part({ answers: [recA(q, "203.0.113.9")] }),
			part({ rcode: 3 }),
			part({ rcode: 2 }),
			part({ answers: [recCname(q, "r.example.net."), recCname("r.example.net.", "s.example.net.")], next: "r.example.net." })
		];
		let worked = 0;
		for (const p of odd) {
			const r = go(index, first(), p);
			const same = r.pending !== null && r.pending.question.name === q && r.chain.links === 0;
			expect(same, JSON.stringify(p.answers.map((x) => [x.name, x.data]))).toBe(false);
			worked++;
		}
		expect(worked).toBe(odd.length);
	});
	it("a part that does reach its next goes on: the question for the target, one link counted", () => {
		const r = go(index, first(), part({ answers: [recCname(q, "r.example.net.")], next: "R.EXAMPLE.NET." }));
		expect([r.pending.question.name, r.chain.links, r.rcode]).toEqual(["r.example.net.", 1, 0]);
	});
});

describe("M2 the limit name of an alias made from a wildcard, through resume", () => {
	const index = indexOf([hosted("example.com.", { "out.example.com.": ent(), "*.out.example.com.": alias("www.example.net."), "www.example.com.": host("10.0.10.20") })]);
	it("finished by the resolver: the wildcard's name", () => {
		const first = ask(index, "r1.out.example.com.");
		expect(first.pending.question.name).toBe("www.example.net.");
		const done = go(index, first, part({ answers: [recA("www.example.net.", "203.0.113.9")] }));
		expect(done.limit).toEqual({ kind: "answer", name: "*.out.example.com." });
	});
	it("cut by a target that is ours, and answered here: the wildcard's name too", () => {
		const first = ask(index, "r2.out.example.com.");
		const done = go(index, first, part({ answers: [recCname("www.example.net.", "www.example.com.")] }));
		expect([lines(done.answers).at(-1), done.limit]).toEqual(["www.example.com. 3600 A 10.0.10.20", { kind: "answer", name: "*.out.example.com." }]);
	});
});

describe("L1 AA on a chain, when the proof can't be fetched", () => {
	const home = hosted("home.arpa.", {});
	it("a chain that began outside: AA 0, the CNAME first", () => {
		const index = indexOf([home]);
		const first = ask(index, "a.example.net.", T.DS, DO);
		const mid = go(index, first, part({ answers: [recCname("a.example.net.", "home.arpa.")], next: "home.arpa." }), DO);
		expect(mid.pending.proof).toBe(true);
		const done = go(index, mid, null, DO);
		expect([done.rcode, done.aa, done.answers[0].name]).toEqual([0, false, "a.example.net."]);
	});
	it("a chain that began in a hosted zone: AA 1", () => {
		const index = indexOf([hosted("example.com.", { "a.example.com.": alias("home.arpa.") }), home]);
		const mid = ask(index, "a.example.com.", T.DS, DO);
		expect(mid.pending.proof).toBe(true);
		const done = go(index, mid, null, DO);
		expect([done.rcode, done.aa, done.answers[0].name]).toEqual([0, true, "a.example.com."]);
	});
	it("no chain: AA 1", () => {
		const index = indexOf([home]);
		const done = go(index, ask(index, "home.arpa.", T.DS, DO), null, DO);
		expect([done.rcode, done.aa]).toEqual([0, true]);
	});
});

describe("L2 resume looks at the zone again on every path", () => {
	const home = () => indexOf([hosted("home.arpa.", {})]);
	const proof = () => ask(home(), "home.arpa.", T.DS, DO);
	const heldAll = (index, zone) => heldIndex(index, [{ zone, everyone: true }], 1);
	describe("the proof can't be fetched, and the zone is now", () => {
		it("a forward zone: SERVFAIL error 14", () => expect(safe(() => code(go(indexOf([routed("home.arpa.", "forward")]), proof(), null, DO)))).toEqual([2, 14]));
		it("a stub zone: SERVFAIL error 14", () => expect(safe(() => code(go(indexOf([routed("home.arpa.", "stub")]), proof(), null, DO)))).toEqual([2, 14]));
		it("held: SERVFAIL error 14", () => expect(code(go(heldAll(home(), "home.arpa."), proof(), null, DO))).toEqual([2, 14]));
		it("failed: SERVFAIL error 14", () => expect(code(go(indexOf([], { failed: [{ zone: "home.arpa.", hidden: false }] }), proof(), null, DO))).toEqual([2, 14]));
		it("gone, with a hosted parent: SERVFAIL, not the parent's SOA", () => {
			const done = go(indexOf([hosted("arpa.", {})]), proof(), null, DO);
			expect([done.rcode, done.answers, done.authorities]).toEqual([2, [], []]);
		});
		it("a part came back and the zone is held: SERVFAIL error 14, none of the part", () => {
			const done = go(heldAll(home(), "home.arpa."), proof(), part({ authorities: [recSoa("home.arpa.")] }), DO);
			expect([code(done), done.authorities]).toEqual([[2, 14], []]);
		});
		it("still there: the zone's own NODATA (3.51)", () => expect(code(go(home(), proof(), null, DO))).toEqual([0, null]));
	});
	describe("a stub or forward zone is asked again, above, and is now", () => {
		const SIGNED = [recSoa("sub.example.org."), recNsec("sub.example.org.", "a.sub.example.org.", [T.SOA, T.NS]), recSig("sub.example.org.", T.NSEC, "sub.example.org.")];
		const stub = () => indexOf([routed("sub.example.org.", "stub")]);
		const first = () => ask(stub(), "sub.example.org.", T.DS, DO);
		it("still the same: it asks again", () => expect(go(stub(), first(), part({ authorities: SIGNED }), DO).pending).not.toBeNull());
		it("held: SERVFAIL error 14, nobody asked", () => {
			const done = go(heldAll(stub(), "sub.example.org."), first(), part({ authorities: SIGNED }), DO);
			expect([code(done), done.pending]).toEqual([[2, 14], null]);
		});
		it("the second call fails and the zone is held: SERVFAIL error 14, not the first reply", () => {
			const again = go(stub(), first(), part({ authorities: SIGNED }), DO);
			expect(again.pending.reply).not.toBeNull();
			const done = go(heldAll(stub(), "sub.example.org."), again, null, DO);
			expect([code(done), done.answers, done.pending]).toEqual([[2, 14], [], null]);
		});
		it("the second call is returning and the zone is hosted now: SERVFAIL error 14", () => {
			const again = go(stub(), first(), part({ authorities: SIGNED }), DO);
			expect(again.pending.reply).not.toBeNull();
			expect(safe(() => code(go(indexOf([hosted("sub.example.org.", {})]), again, null, DO)))).toEqual([2, 14]);
		});
		it("the second call fails and the zone is gone: SERVFAIL", () => {
			const again = go(stub(), first(), part({ authorities: SIGNED }), DO);
			expect(go(indexOf([hosted("example.org.", {})]), again, null, DO).rcode).toBe(2);
		});
	});
	describe("the resolver's part for a name in a zone that is now closed or held", () => {
		const fwd = () => indexOf([routed("fwd.example.org.", "forward")]);
		const first = () => ask(fwd(), "x.fwd.example.org.");
		const p = () => part({ answers: [recA("x.fwd.example.org.", "203.0.113.9")] });
		it("still the same: the part answers", () => expect(lines(go(fwd(), first(), p()).answers)).toEqual(["x.fwd.example.org. 300 A 203.0.113.9"]));
		it("held: SERVFAIL error 14, none of the part", () => {
			const done = go(heldAll(fwd(), "fwd.example.org."), first(), p());
			expect([code(done), done.answers]).toEqual([[2, 14], []]);
		});
		it("failed: SERVFAIL error 14", () => expect(code(go(indexOf([], { failed: [{ zone: "fwd.example.org.", hidden: false }] }), first(), p()))).toEqual([2, 14]));
	});
});

describe("L4 steps: one for every name visited", () => {
	const none = indexOf([hosted("example.com.", { "www.example.com.": host("10.0.10.20") })]);
	const steps = (r) => r.steps.map((s) => [s.name, s.found]);
	it("a name finished by the resolver: one step", () => {
		const done = go(none, ask(none, "www.example.net."), part({ answers: [recA("www.example.net.", "203.0.113.9")] }));
		expect(steps(done)).toEqual([["www.example.net.", "resolver"]]);
	});
	it("a, b and c in one part: all three, in order", () => {
		const done = go(none, ask(none, "a.example.net."), part({ answers: [recCname("a.example.net.", "b.example.net."), recCname("b.example.net.", "c.example.net."), recA("c.example.net.", "203.0.113.9")] }));
		expect(steps(done)).toEqual([["a.example.net.", "resolver"], ["b.example.net.", "resolver"], ["c.example.net.", "resolver"]]);
	});
	it("a part cut at a name of ours: the resolver's names, then the hosted one", () => {
		const done = go(none, ask(none, "a.example.net."), part({ answers: [recCname("a.example.net.", "b.example.net."), recCname("b.example.net.", "www.example.com.")] }));
		expect(steps(done)).toEqual([["a.example.net.", "resolver"], ["b.example.net.", "resolver"], ["www.example.com.", "data"]]);
	});
	it("a part with a next that is reached: the resolver's names, then the next name's own step", () => {
		const done = go(none, ask(none, "a.example.net."), part({ answers: [recCname("a.example.net.", "b.example.net."), recCname("b.example.net.", "c.example.net.")], next: "c.example.net." }));
		expect(steps(done)).toEqual([["a.example.net.", "resolver"], ["b.example.net.", "resolver"], ["c.example.net.", "outside"]]);
	});
	it("the proof can't be fetched: the name once, as the zone's NODATA", () => {
		const index = indexOf([hosted("home.arpa.", {})]);
		const done = go(index, ask(index, "home.arpa.", T.DS, DO), null, DO);
		expect(steps(done)).toEqual([["home.arpa.", "nodata"]]);
	});
});

describe("F1 the limit of a denial without a SOA, for an alias made from a wildcard", () => {
	const index = indexOf([hosted("example.com.", { "out.example.com.": ent(), "*.out.example.com.": alias("www.example.net.") })]);
	for (const [what, p, kind] of [["NXDOMAIN", part({ rcode: 3 }), "nxdomain"], ["NODATA", part({}), "nodata"]]) {
		it(`${what} without a SOA: random names share the wildcard's bucket`, () => {
			for (const n of ["r1", "r2", "r3"]) expect(go(index, ask(index, `${n}.out.example.com.`), p).limit).toEqual({ kind, name: "*.out.example.com." });
		});
	}
});

describe("F2 a pending without a reply field", () => {
	it("an NXDOMAIN part is the answer, not a crash", () => {
		const none = indexOf([hosted("example.com.", {})]);
		const first = ask(none, "q.example.net.");
		const { reply, ...bare } = first.pending;
		expect(reply).toBeNull();
		expect(safe(() => [go(none, { ...first, pending: bare }, part({ rcode: 3 })).rcode, null])).toEqual([3, null]);
	});
});

describe("L6 the limit of a denial without a SOA is the name asked for", () => {
	const none = indexOf([hosted("example.com.", {})]);
	it("NXDOMAIN at the end of an alias", () => {
		const done = go(none, ask(none, "a.example.net."), part({ rcode: 3, answers: [recCname("a.example.net.", "b.example.net.")] }));
		expect(done.limit).toEqual({ kind: "nxdomain", name: "a.example.net." });
	});
	it("NODATA at the end of an alias", () => {
		const done = go(none, ask(none, "a.example.net."), part({ answers: [recCname("a.example.net.", "b.example.net.")] }));
		expect(done.limit).toEqual({ kind: "nodata", name: "a.example.net." });
	});
	it("with a SOA, the SOA's name", () => {
		const done = go(none, ask(none, "a.example.net."), part({ rcode: 3, authorities: [recSoa("example.net.")] }));
		expect(done.limit).toEqual({ kind: "nxdomain", name: "example.net." });
	});
});

describe("the 17-link limit through resume", () => {
	const none = indexOf([hosted("example.com.", {})]);
	const chain = (n) => part({ answers: [...Array.from({ length: n }, (_, i) => recCname(`n${i}.example.net.`, `n${i + 1}.example.net.`)), recA(`n${n}.example.net.`, "203.0.113.9")] });
	it("16 links in one part are answered", () => {
		const done = go(none, ask(none, "n0.example.net."), chain(16));
		expect([done.rcode, done.chain.links]).toEqual([0, 16]);
	});
	it("17 links are SERVFAIL", () => expect(go(none, ask(none, "n0.example.net."), chain(17)).rcode).toBe(2));
});

describe("3.58 (L8) A through an alias, the part is not cut where the route is the zone's own", () => {
	const A = (index, aliasName, target) => {
		const first = ask(index, aliasName);
		return go(index, first, part({ answers: [recCname(aliasName, target), recA(target, "203.0.113.99")] }));
	};
	it("a stub zone: the servers' own chain stands", () => {
		const done = A(indexOf([routed("sub.example.org.", "stub")]), "alias.sub.example.org.", "sub.example.org.");
		expect([lines(done.answers), done.pending]).toEqual([["alias.sub.example.org. 300 CNAME sub.example.org.", "sub.example.org. 300 A 203.0.113.99"], null]);
	});
	it("a reserved forward zone: the servers' own chain stands", () => {
		const done = A(indexOf([routed("home.arpa.", "forward")]), "alias.home.arpa.", "home.arpa.");
		expect([lines(done.answers), done.pending]).toEqual([["alias.home.arpa. 300 CNAME home.arpa.", "home.arpa. 300 A 203.0.113.99"], null]);
	});
	it("a hosted zone: the part is cut at the target, and the zone answers for it", () => {
		const index = indexOf([hosted("example.com.", { "www.example.com.": host("10.0.10.20") })]);
		const done = A(index, "x.example.net.", "www.example.com.");
		expect([lines(done.answers), done.pending]).toEqual([["x.example.net. 300 CNAME www.example.com.", "www.example.com. 3600 A 10.0.10.20"], null]);
	});
});
