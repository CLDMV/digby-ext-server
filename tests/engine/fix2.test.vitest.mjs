/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/fix2.test.vitest.mjs
 *	@Date: 2026-12-23T12:00:00-08:00 (1798056000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:00:00-08:00 (1798056000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The S5 follow-up in `miss.mjs` (CLDMV/digby#13, briefs engine-s5-fix2 and engine-s5-fix3). Point 1: `finish` settles every
 * waiting query, also when `cache.fail` throws, and the failure is remembered anyway. Point 3: `wellFormed` gets the question and refuses
 * a part whose CNAMEs are not one chain in order, and one whose records belong to another name than the end of the chain. Every title
 * names its point. No sleeps: the clock stand-in and calls the rows end themselves.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, a, addressOf, ask, fill, good, make, settled } from "../helpers/miss-env.mjs";

const HOST = "ns1.lan.example.com.";
const outside = { lan: false, from: "203.0.113.9" };
const cname = (name, target, ttl = 3600) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } });
const rrsig = (name, ttl = 3600) => ({ name, type: 46, class: CLASS.IN, ttl, data: { covered: 1 } });
const dname = (name, target, ttl = 3600) => ({ name, type: 39, class: CLASS.IN, ttl, data: { target } });
const part = (answers, over = {}) => ({ rcode: 0, answers, authorities: [], authenticated: false, next: null, ...over });
const SOA = { name: "example.net.", type: TYPE.SOA, class: CLASS.IN, ttl: 300, data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum: 300 } };
/** Unhandled rejections seen while `body` runs and the loop turns once more. */
async function unhandledDuring(body) {
	const seen = [];
	const note = (reason) => seen.push(reason);
	process.on("unhandledRejection", note);
	try {
		await body();
		await new Promise((done) => setImmediate(done));
	} finally {
		process.off("unhandledRejection", note);
	}
	return seen;
}
const thrower = () => {
	throw new RangeError("the list of what was asked passed the size limit");
};

describe("S5 fix2 point 1: finish settles every waiting query, whatever throws", () => {
	it("fix2.1.1 cache.fail throws when a call fails: both waiting queries get their failure at once, one fault, no call left, nothing unhandled", async () => {
		const env = make();
		env.cache.fail = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			const one = ask(env, outside);
			const two = ask(env, { ...outside, from: "203.0.113.10" });
			expect(env.calls).toHaveLength(1);
			one.then((result) => got.push(result));
			two.then((result) => got.push(result));
			env.calls[0].fail("unreachable");
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed", "failed"]);
		expect(got[0].error).toEqual({ code: 23 });
		expect(env.stats.fault).toBe(1);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, waiting: 0 });
		expect(seen).toEqual([]);
		env.miss.close();
	});

	it("fix2.1.2 cache.fail throws at the call's own deadline: the call ends, the clock step doesn't throw, one fault, nothing waiting", async () => {
		const env = make();
		env.cache.fail = thrower;
		const seen = await unhandledDuring(async () => {
			const one = ask(env, outside);
			one.catch(() => {});
			expect(() => env.clock.advance(env.policy.pending.deadline + 1)).not.toThrow();
			expect((await one).status).toBe("failed");
		});
		expect(env.stats.fault).toBe(1);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, waiting: 0 });
		expect(seen).toEqual([]);
	});

	it("fix2.1.3 cache.fail throws and an expired copy is there: the waiting query is sent the stale answer, not left to its deadline", async () => {
		const env = make();
		await fill(env, good("10.0.10.60"), outside);
		env.clock.advance(61_000);
		env.cache.fail = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			const waiting = ask(env, { ...outside, from: "203.0.113.10" });
			waiting.then((result) => got.push(result));
			env.calls.at(-1).fail("timeout");
			await settled();
		});
		expect(got).toHaveLength(1);
		expect(got[0]).toMatchObject({ status: "stale", reason: "failed" });
		expect(addressOf(got[0])).toBe("10.0.10.60");
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
	});

	it("fix2.1.4 an answer that can't be kept and then cache.fail throws: the fault is counted once, not twice", async () => {
		const env = make();
		env.cache.put = () => {
			throw Object.assign(new RangeError("too-big"), { code: "too-big" });
		};
		env.cache.fail = thrower;
		const got = [];
		await unhandledDuring(async () => {
			ask(env, outside).then((result) => got.push(result));
			env.calls[0].done(good());
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, waiting: 0 });
	});

	it("fix2.1.10 a refused part and then cache.fail throws: the fault is counted once, not twice", async () => {
		const env = make();
		env.cache.fail = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, outside).then((result) => got.push(result));
			env.calls[0].done(part([cname("b.example.net.", "c.example.net."), cname(NAME, "b.example.net.")]));
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
	});

	it("fix2.1.5 cache.put throws something that isn't a size error and cache.fail throws too: the query still gets its failure", async () => {
		const env = make();
		env.cache.put = thrower;
		env.cache.fail = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, outside).then((result) => got.push(result));
			env.calls[0].done(good());
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
	});

	it("fix2.1.6 the call is gone from the running calls, so the same question starts a new call", async () => {
		const env = make();
		env.cache.fail = thrower;
		const first = ask(env, outside);
		first.catch(() => {});
		env.calls[0].fail("unreachable");
		await settled();
		ask(env, { ...outside, from: "203.0.113.11" });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("fix2.1.8 a look into the cache that throws while the waiting query is answered: it still gets a failure", async () => {
		const env = make();
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, outside).then((result) => got.push(result));
			env.cache.lookup = thrower;
			env.calls[0].fail("unreachable");
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(seen).toEqual([]);
		env.miss.close();
	});

	it("fix2.1.9 the list of what was asked passes the size limit of an entry (a route with 60,000 servers): cache.fail really throws, and the waiting queries still get their failure", async () => {
		const env = make();
		const servers = Array.from({ length: 60_000 }, (_, i) => ({ name: `ns${i}.sub.example.net.`, addresses: [] }));
		const route = { kind: "delegation", id: "cut#sub.example.net.#big", zone: "sub.example.net.", servers };
		const got = [];
		const seen = await unhandledDuring(async () => {
			const one = ask(env, { ...outside, address: () => ({ addresses: ["10.0.10.53"] }) });
			one.then((result) => got.push(result));
			ask(env, { ...outside, from: "203.0.113.10", address: () => ({ addresses: ["10.0.10.53"] }) }).then((result) => got.push(result));
			env.calls[0].options.address(HOST, route);
			env.calls[0].fail("unreachable");
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed", "failed"]);
		expect(env.stats.fault).toBe(1);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, waiting: 0 });
		expect(seen).toEqual([]);
		env.miss.close();
	});

	it("fix2.1.7 with nothing throwing, a failed call is still stored as a failure and the waiting query gets the failure", async () => {
		const env = make();
		const one = ask(env, outside);
		env.calls[0].fail("unreachable");
		expect((await one).status).toBe("failed");
		expect(env.stats.fault).toBe(0);
		expect((await ask(env, outside)).reason).toBe("stored");
	});
});

describe("S5 fix3: the failure is remembered, the timers' look is safe, and an error reply is no fault", () => {
	it("fix3.1.1 cache.fail throws for a long list of what was asked (a route with 60,000 servers): the failure is stored once more with no list, and the next query waits for it", async () => {
		const env = make();
		const servers = Array.from({ length: 60_000 }, (_, i) => ({ name: `ns${i}.sub.example.net.`, addresses: [] }));
		const route = { kind: "delegation", id: "cut#sub.example.net.#big", zone: "sub.example.net.", servers };
		const address = () => ({ addresses: ["10.0.10.53"] });
		const seen = await unhandledDuring(async () => {
			const one = ask(env, { ...outside, address });
			env.calls[0].options.address(HOST, route);
			env.calls[0].fail("unreachable");
			expect((await one).status).toBe("failed");
		});
		expect(seen).toEqual([]);
		expect(env.stats.fault).toBe(1);
		expect(env.cache.size().entries).toBe(1);
		expect(await ask(env, { ...outside, address })).toMatchObject({ status: "failed", reason: "stored" });
		expect(env.calls).toHaveLength(1);
		env.clock.advance((env.policy.cache.failure + 1) * 1000);
		ask(env, { ...outside, address });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("fix3.1.2 cache.fail throws once and the second try with an empty list works: stored, and the second try is the one that stays", async () => {
		const env = make();
		const real = env.cache.fail;
		const lists = [];
		env.cache.fail = (key, info, error, detail) => {
			lists.push(detail.asked);
			if (detail.asked === null || detail.asked.length > 0) return thrower();
			return real(key, info, error, detail);
		};
		const one = ask(env, outside);
		env.calls[0].fail("unreachable");
		expect((await one).status).toBe("failed");
		expect(lists).toEqual([null, []]);
		expect(env.stats.fault).toBe(1);
		expect(await ask(env, outside)).toMatchObject({ reason: "stored" });
		expect(env.calls).toHaveLength(1);
	});

	it("fix3.1.3 cache.fail throws every time: the queries still get their failure, one fault, nothing unhandled", async () => {
		const env = make();
		env.cache.fail = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, outside).then((result) => got.push(result));
			env.calls[0].fail("unreachable");
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
	});

	it("fix3.1.4 the look at the query's own deadline throws: SERVFAIL with extended error 22, one fault, nothing unhandled", async () => {
		const env = make();
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, { ...outside, deadline: env.clock.now() + 1000 }).then((result) => got.push(result));
			env.cache.lookup = thrower;
			expect(() => env.clock.advance(1000)).not.toThrow();
			await settled();
		});
		expect(got).toHaveLength(1);
		expect(got[0]).toMatchObject({ status: "failed", reason: "deadline", error: { code: 22 } });
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
		env.miss.close();
	});

	it("fix3.1.5 the look at stale.wait throws: one fault, the query goes on waiting, and the call's failure then settles it", async () => {
		const env = make();
		await fill(env, good("10.0.10.60"), outside);
		env.clock.advance(61_000);
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, { ...outside, from: "203.0.113.10" }).then((result) => got.push(result));
			env.cache.lookup = thrower;
			expect(() => env.clock.advance(env.policy.stale.wait)).not.toThrow();
			await settled();
			expect(got).toEqual([]);
			env.calls.at(-1).fail("timeout");
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
	});

	it("fix3.1.6 a lookup (isolated) whose deadline look throws raises no counter", async () => {
		const env = make();
		const got = [];
		await unhandledDuring(async () => {
			ask(env, { ...outside, isolated: true, deadline: env.clock.now() + 1000 }).then((result) => got.push(result));
			env.cache.lookup = thrower;
			env.clock.advance(1000);
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(0);
		env.miss.close();
	});

	it("fix3.3.2 an error reply with a badly ordered chain, or a record of another name, is a failure and no fault", async () => {
		for (const rcode of [2, 5]) {
			const env = make();
			const result = await fill(env, part([cname("b.example.net.", "c.example.net."), cname(NAME, "b.example.net."), a("host.example.net.", "10.0.10.7")], { rcode }), outside);
			expect(result.status, String(rcode)).toBe("failed");
			expect(env.stats.fault, String(rcode)).toBe(0);
			expect((await ask(env, outside)).reason).toBe("stored");
		}
	});

	it("fix3.3.3 an error reply that is malformed in its shape is still a fault", async () => {
		const env = make();
		const result = await fill(env, part([a(NAME, "10.0.10.7", -1)], { rcode: 2 }), outside);
		expect(result.status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});
});

describe("S5 fix2 point 3: wellFormed gets the question and refuses a part that is not one chain in order", () => {
	const A1 = "a.example.net.";
	const B1 = "b.example.net.";
	const C1 = "c.example.net.";
	const refusedRows = [
		["out of order: the second link first", part([cname(B1, C1), cname(NAME, B1), a(C1, "10.0.10.7")])],
		["out of order, with next at the end of the listed chain", part([cname(B1, C1), cname(NAME, B1)], { next: B1 })],
		["out of order, with next the end of the right chain", part([cname(B1, C1), cname(NAME, B1)], { next: C1 })],
		["two CNAMEs for one owner", part([cname(NAME, A1), cname(NAME, B1), a(B1, "10.0.10.7")])],
		["two CNAMEs for one owner, the same target twice", part([cname(NAME, A1), cname(NAME, A1), a(A1, "10.0.10.7")])],
		["a CNAME that belongs to no link, after the chain", part([cname(NAME, A1), cname(C1, B1), a(A1, "10.0.10.7")])],
		["a CNAME that belongs to no link, before the chain", part([cname(C1, B1), cname(NAME, A1), a(A1, "10.0.10.7")])],
		["a chain that doesn't begin at the question's name", part([cname(A1, B1), a(B1, "10.0.10.7")])],
		["a loop back to the question's name", part([cname(NAME, A1), cname(A1, NAME)])],
		["a loop into the middle of the chain", part([cname(NAME, A1), cname(A1, B1), cname(B1, A1)])],
		["a CNAME to itself", part([cname(NAME, NAME)])],
		["next: null with the address owned by the middle of the chain", part([cname(NAME, A1), cname(A1, B1), a(A1, "10.0.10.7")])],
		["next: null with the address owned by the name asked, a chain beside it", part([cname(NAME, A1), a(NAME, "10.0.10.7")])],
		["next: null with the address owned by a name outside the chain", part([cname(NAME, A1), a("host.example.net.", "10.0.10.7")])],
		["next: null, a hosted name's own address after a chain that ends elsewhere", part([cname(NAME, "out.example.org."), a("host.example.net.", "10.0.10.7")])],
		["a next that is the middle of the chain", part([cname(NAME, A1), cname(A1, B1)], { next: A1 })],
		["a next with a record that isn't part of the chain", part([cname(NAME, A1), a("host.example.net.", "10.0.10.7")], { next: A1 })],
		["a next with the address of the chain's end beside it", part([cname(NAME, A1), a(A1, "10.0.10.7")], { next: A1 })],
		["no CNAME, an address owned by a hosted name", part([a("www.lan.example.com.", "203.0.113.7")])],
		["no CNAME, an address owned by another name", part([a(A1, "10.0.10.7")])],
		["a DNAME without its CNAME, and the address of a hosted name", part([dname("example.net.", "lan.example.com."), a("www.lan.example.com.", "203.0.113.7")])],
		["a DNAME and an RRSIG without a CNAME, and the address of another name", part([dname("example.net.", "lan.example.com."), rrsig(NAME), a(A1, "10.0.10.7")])],
		["no CNAME, two records, the second owned by another name", part([a(NAME, "10.0.10.7"), a(A1, "10.0.10.8")])],
		["a next after a part with no chain at all", part([a(NAME, "10.0.10.7")], { next: A1 })]
	];
	for (const [label, answer] of refusedRows) {
		it(`fix2.3.1 refused: ${label}: SERVFAIL, one fault, remembered for cache.failure seconds and never for the records' TTL`, async () => {
			const env = make();
			const result = await fill(env, answer, outside);
			expect(result.status).toBe("failed");
			expect(env.stats.fault).toBe(1);
			expect(env.cache.size().entries).toBe(1);
			expect((await ask(env, outside)).reason).toBe("stored");
			expect(env.calls).toHaveLength(1);
			env.clock.advance((env.policy.cache.failure + 1) * 1000);
			ask(env, outside);
			expect(env.calls).toHaveLength(2);
			env.miss.close();
		});
	}

	const acceptedRows = [
		["a chain in order, the address at its end", part([cname(NAME, A1), cname(A1, B1), a(B1, "10.0.10.7")])],
		["a chain in order, with next at its end", part([cname(NAME, A1), cname(A1, B1)], { next: B1 })],
		["no chain, the address of the name asked", part([a(NAME, "10.0.10.7")])],
		["a chain of one link, next at its target", part([cname(NAME, A1)], { next: A1 })],
		["an empty answer with a chain: NODATA at its end", part([cname(NAME, A1), cname(A1, B1)], { authorities: [SOA] })],
		["an empty answer with a chain: NXDOMAIN at its end", part([cname(NAME, A1)], { rcode: 3, authorities: [SOA] })],
		["an empty answer, no chain: NODATA", part([], { authorities: [SOA] })],
		["no CNAME, several records owned by the name asked", part([a(NAME, "10.0.10.7"), a(NAME, "10.0.10.8"), rrsig(NAME)])],
		["a DNAME beside the address of the name asked, no CNAME", part([dname("net.", "example.org."), a(NAME, "10.0.10.7")])],
		["no CNAME, the name asked in another letter case", part([a("WWW.EXAMPLE.NET.", "10.0.10.7")])],
		["letter case: owners, targets and the address in other cases", part([cname("WWW.Example.NET.", "A.Example.Net."), cname("a.EXAMPLE.net.", "B.example.NET."), a("b.Example.Net.", "10.0.10.7")])],
		["letter case: next in other case", part([cname(NAME, "A.Example.Net.")], { next: "a.EXAMPLE.net." })],
		["DNAME in the authority section beside the CNAME it made", part([cname(NAME, "www.example.org."), a("www.example.org.", "10.0.10.7")], { authorities: [dname("example.net.", "example.org.")] })],
		["DNAME in the answer beside the CNAME it made", part([dname("example.net.", "example.org."), cname(NAME, "www.example.org."), a("www.example.org.", "10.0.10.7")])],
		["DNAME with its CNAME, the chain going on, next at its end", part([dname("example.net.", "example.org."), cname(NAME, "www.example.org.")], { next: "www.example.org." })],
		["RRSIGs beside the CNAMEs and the address (DO set)", part([cname(NAME, A1), rrsig(NAME), cname(A1, B1), rrsig(A1), a(B1, "10.0.10.7"), rrsig(B1)])],
		["RRSIGs beside a chain with next at its end", part([cname(NAME, A1), rrsig(NAME)], { next: A1 })]
	];
	for (const [label, answer] of acceptedRows) {
		it(`fix2.3.2 accepted: ${label}`, async () => {
			const env = make();
			const result = await fill(env, answer, { ...outside, dnssec: { wanted: true, unchecked: false } });
			expect(result.status).toBe("ok");
			expect(env.stats.fault).toBe(0);
		});
	}

	it("fix2.3.3 a CNAME or ANY question isn't held to one chain: two CNAMEs for the name asked, and an RRSIG beside them, go through", async () => {
		for (const type of [TYPE.CNAME, TYPE.ANY]) {
			const env = make();
			const result = await fill(env, part([cname(NAME, A1), cname(NAME, B1), rrsig(NAME), a(NAME, "10.0.10.7")]), { ...outside, type });
			expect(result.status, String(type)).toBe("ok");
			expect(env.stats.fault).toBe(0);
		}
	});

	for (const type of [TYPE.CNAME, TYPE.ANY]) {
		const asked = type === TYPE.CNAME ? "CNAME" : "ANY";
		it(`fix3.3.1 a ${asked} question: a record owned by another name is refused, as is a next, even the last target`, async () => {
			const parts = [
				["a record of another name", part([cname(NAME, A1), a(C1, "10.0.10.7")])],
				["the chain's end after the CNAME", part([cname(NAME, A1), a(A1, "10.0.10.7")])],
				["a hosted name's address", part([a("www.lan.example.com.", "10.0.10.20")])],
				["a next equal to the last target", part([cname(NAME, A1)], { next: A1 })],
				["a next with nothing else", part([], { next: A1 })]
			];
			for (const [what, answer] of parts) {
				const env = make();
				const result = await fill(env, answer, { ...outside, type });
				expect(result.status, what).toBe("failed");
				expect(env.stats.fault, what).toBe(1);
			}
		});
	}

	it("fix2.3.4 a lookup (isolated) with a refused part: a failure, and no counter (section 12.3)", async () => {
		const env = make();
		const result = await fill(env, part([cname(B1, C1), cname(NAME, B1)]), { ...outside, isolated: true });
		expect(result.status).toBe("failed");
		expect(env.stats.fault).toBe(0);
	});

	it("fix2.3.5 a record with no string name is a failure and a fault, not a throw out of the call's answer handler", async () => {
		const env = make();
		const seen = await unhandledDuring(async () => {
			const result = await fill(env, part([cname(NAME, A1), { name: 7, type: TYPE.A, class: CLASS.IN, ttl: 60, data: { address: "10.0.10.7" } }]), outside);
			expect(result.status).toBe("failed");
		});
		expect(seen).toEqual([]);
		expect(env.stats.fault).toBe(1);
	});

	it("fix2.3.6 an old copy and a refused part: the waiting query gets the old copy as stale, and the refusal is a fault", async () => {
		const env = make();
		await fill(env, good("10.0.10.60"), outside);
		env.clock.advance(61_000);
		const waiting = ask(env, { ...outside, from: "203.0.113.10" });
		env.calls.at(-1).done(part([cname(B1, C1), cname(NAME, B1)]));
		expect(await waiting).toMatchObject({ status: "stale", reason: "failed" });
		expect(env.stats.fault).toBe(1);
	});
});
