/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/limits.test.vitest.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Rows 5.28, 5.29, 5.31 to 5.39, 5.41 and 5.44 of CLDMV/digby#13 (section 21 and clauses 7, 8, 9 and 11): the
 * limit of one entry, the open calls, the lookups, flush, the waiting queries that hold no copy, the stale policy of now, an
 * answer that can't be encoded, the deadlines, `below`, the `TypeError`s, `close()` and the second timer. No sleeps: the clock
 * stand-in and calls the rows end themselves. Row numbers are those of section 21.8 and clause 11.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, a, addressOf, ask, cacheKey, fill, good, make, readPolicy } from "../helpers/miss-env.mjs";

const LIMIT = 2_097_152;
const MIB = 1024 * 1024;
const outside = { lan: false, from: "203.0.113.9" };
const infoOf = (over = {}) => ({ name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: false, route: null, dnssec: false, unchecked: false, ...over });
const keyOf = (over = {}) => cacheKey({ view: "lan", lan: false, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: NAME, ...over });
const txt = (count) => ({ ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 60, data: { strings: Array.from({ length: count }, () => new Uint8Array(0)) } }] });
/** The most empty strings one TXT record may hold under the limit of one entry: 900 + 2 x key + 160 + 72 + 200 + 272 per string. */
const MOST = Math.floor((LIMIT - (900 + 2 * keyOf({ type: TYPE.TXT }).length + 160 + 72 + 200)) / 272);
const NOTHING = () => null;
/** Wait for a promise that may not be settled: its value, or "waiting". */
const now = (pending) => Promise.race([pending, Promise.resolve({ status: "waiting" })]);
const peek = (env, over = {}) => env.cache.lookup(keyOf(over), { zones: env.zones, address: NOTHING, touch: false });
const finishAll = (env) => {
	for (const call of env.calls.splice(0)) call.done(good("10.0.10.8", 60, call.question.name));
};

describe("S5 5.28: the limit of one entry", () => {
	it("5.28 the most the limit allows is kept; one string more is a fault, a failure and SERVFAIL, then no call for 5 s and one after", async () => {
		const env = make();
		expect((await fill(env, txt(MOST), { ...outside, type: TYPE.TXT })).status).toBe("ok");
		expect(peek(env, { type: TYPE.TXT }).entry.size).toBeLessThanOrEqual(LIMIT);
		expect(peek(env, { type: TYPE.TXT }).entry.size).toBeGreaterThan(LIMIT - 272);
		expect(env.stats.fault).toBe(0);
		const over = make();
		const pending = ask(over, { ...outside, type: TYPE.TXT });
		over.calls[0].done(txt(MOST + 1));
		expect((await pending).status).toBe("failed");
		expect(over.stats.fault).toBe(1);
		expect(peek(over, { type: TYPE.TXT }).state).toBe("failure");
		over.clock.advance(4_999);
		expect(await ask(over, { ...outside, type: TYPE.TXT })).toMatchObject({ status: "failed", reason: "stored" });
		expect(over.calls).toHaveLength(1);
		over.clock.advance(1);
		ask(over, { ...outside, type: TYPE.TXT });
		expect(over.calls).toHaveLength(2);
		over.miss.close();
	});

	it("5.28 over the limit with an older expired copy: the stale copy, no new call for stale.retry, then one", async () => {
		const env = make();
		await fill(env, good(), { ...outside, type: TYPE.TXT, answers: undefined });
		await fill(env, { ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 60, data: { strings: [new Uint8Array(3)] } }] }, { ...outside, type: TYPE.TXT, name: NAME });
		env.clock.advance(61_000);
		const pending = ask(env, { ...outside, type: TYPE.TXT });
		env.calls.at(-1).done(txt(MOST + 1));
		expect((await pending).status).toBe("stale");
		const calls = env.calls.length;
		env.clock.advance(29_000);
		expect((await ask(env, { ...outside, type: TYPE.TXT })).status).toBe("stale");
		expect(env.calls).toHaveLength(calls);
		env.clock.advance(1_000);
		ask(env, { ...outside, type: TYPE.TXT });
		expect(env.calls).toHaveLength(calls + 1);
		env.miss.close();
	});

	it("5.28 isolated: a failure, no counter, nothing stored", async () => {
		const env = make();
		const pending = ask(env, { ...outside, type: TYPE.TXT, isolated: true });
		env.calls[0].done(txt(MOST + 1));
		expect((await pending).status).toBe("failed");
		expect(env.stats.fault).toBe(0);
		expect(env.cache.size().entries).toBe(0);
	});

	it("5.28 the walk stops at the limit: a long list of lists is not walked to its end", () => {
		const env = make();
		let reads = 0;
		const list = new Proxy(
			Array.from({ length: 100_000 }, () => []),
			{
				get(target, key, receiver) {
					if (typeof key === "string" && /^\d+$/.test(key)) reads++;
					return Reflect.get(target, key, receiver);
				}
			}
		);
		const info = infoOf({ type: TYPE.TXT });
		const answer = { ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 60, data: { strings: list } }] };
		expect(() => env.cache.put("k", info, answer)).toThrow();
		expect(reads).toBeLessThan(20_000);
	});
});

describe("S5 5.29: an answer over a small cache.size", () => {
	it("5.29 cache.size 1 MiB and an answer that counts 1.5 MiB, asked twice: the answer both times, two calls, nothing kept, nothing pushed out", async () => {
		const env = make({ cache: { size: MIB } });
		for (let i = 0; i < 50; i++) await fill(env, good("10.0.10.7", 60, `n${i}.example.net.`), { ...outside, name: `n${i}.example.net.` });
		const before = env.cache.size();
		for (let round = 1; round <= 2; round++) {
			const pending = ask(env, { ...outside, type: TYPE.TXT });
			env.calls.at(-1).done(txt(5_500));
			expect((await pending).status).toBe("ok");
			expect(env.calls).toHaveLength(50 + round);
		}
		expect(env.cache.size()).toEqual(before);
	});
});

describe("S5 5.31: calls a client started and are still open (21.5)", () => {
	async function expired(env, count) {
		for (let i = 0; i < count; i++) await fill(env, good("10.0.10.7", 60, `n${i}.example.net.`), { ...outside, name: `n${i}.example.net.` });
		env.clock.advance(61_000);
	}
	async function storm(env, count, over) {
		const results = [];
		for (let i = 0; i < count; i++) {
			results.push(ask(env, { ...outside, name: `n${i}.example.net.`, ...over(i) }));
			env.clock.advance(0);
		}
		return Promise.all(results);
	}

	it("5.31 one client: 100 calls, the rest stale and counted, a running name still joined, and all counts back to 0", async () => {
		const env = make({ stale: { wait: 0 } });
		await expired(env, 3000);
		const base = env.calls.length;
		const results = await storm(env, 3000, () => ({}));
		expect(env.miss.size().open).toBe(100);
		expect(env.calls.length - base).toBe(100);
		expect(env.stats.pending.refused).toBe(2900);
		expect(results.filter((result) => result.status === "stale" && result.reason === "limit")).toHaveLength(2900);
		ask(env, { ...outside, name: "n0.example.net." });
		expect(env.calls.length - base).toBe(100);
		expect(env.stats.pending.refused).toBe(2900);
		env.clock.advance(0);
		finishAll(env);
		await Promise.resolve();
		expect(env.miss.size()).toMatchObject({ open: 0, waiting: 0, calls: 0, starters: 0 });
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
	});

	it("5.31 30 clients: 2,000 calls in all", async () => {
		const env = make({ stale: { wait: 0 } });
		await expired(env, 3000);
		const base = env.calls.length;
		await storm(env, 3000, (i) => ({ from: `203.0.113.${(i % 30) + 1}` }));
		expect(env.miss.size().open).toBe(2000);
		expect(env.calls.length - base).toBe(2000);
		expect(env.stats.pending.refused).toBe(1000);
		env.miss.close();
	});

	it("5.31 one internal client: 1,000 calls", async () => {
		const env = make({ stale: { wait: 0 } });
		await expired(env, 3000);
		const base = env.calls.length;
		await storm(env, 3000, () => ({ internal: true }));
		expect(env.calls.length - base).toBe(1000);
		expect(env.stats.pending.refused).toBe(2000);
		env.miss.close();
	});
});

describe("S5 5.31: pending.total on calls", () => {
	it("5.31 a new call over pending.total is refused and counted, nothing is stored, and a join of a running call is still allowed", async () => {
		const env = make({ pending: { total: 2, client: 100, internal: 100 } });
		// the waiters give up at once, the two calls stay open
		for (const name of ["a.example.net.", "b.example.net."]) ask(env, { ...outside, name, deadline: env.clock.now() + 100 });
		env.clock.advance(100);
		expect(env.miss.size()).toMatchObject({ open: 2, waiting: 0 });
		const refused = await ask(env, { ...outside, name: "c.example.net." });
		expect(refused.status).toBe("failed");
		expect(env.stats.pending.refused).toBe(1);
		expect(env.calls).toHaveLength(2);
		ask(env, { ...outside, name: "a.example.net.", from: "203.0.113.4" });
		expect(env.calls).toHaveLength(2);
		expect(env.stats.pending.refused).toBe(1);
		expect(env.cache.size().entries).toBe(0);
		env.miss.close();
	});

	it("5.31 a call that lost its waiters still counts as open until it ends", async () => {
		const env = make();
		ask(env, { ...outside, deadline: env.clock.now() + 100 });
		env.clock.advance(100);
		expect(env.miss.size()).toMatchObject({ waiting: 0, open: 1 });
		env.calls[0].done(good());
		await Promise.resolve();
		expect(env.miss.size().open).toBe(0);
	});
});

describe("S5 5.32: lookups", () => {
	it("5.32 20 lookups, some joined to a client's call and some alone: the 21st is busy, and one ending lets another in", async () => {
		const env = make();
		ask(env, outside);
		for (let i = 0; i < 8; i++) ask(env, { ...outside, isolated: true });
		for (let i = 0; i < 12; i++) ask(env, { ...outside, name: `iso${i}.example.net.`, isolated: true });
		expect(env.miss.size().lookups).toBe(20);
		expect(await ask(env, { ...outside, name: "extra.example.net.", isolated: true })).toEqual({ status: "busy" });
		env.calls[1].done(good("10.0.10.8", 60, "iso0.example.net."));
		await Promise.resolve();
		expect(env.miss.size().lookups).toBe(19);
		const before = env.calls.length;
		ask(env, { ...outside, name: "extra.example.net.", isolated: true });
		expect(env.calls).toHaveLength(before + 1);
		env.miss.close();
	});

	it("5.32 a lookup that joined a client's call counts until it is settled", async () => {
		const env = make();
		const client = ask(env, outside);
		const lookup = ask(env, { ...outside, isolated: true });
		expect(env.miss.size().lookups).toBe(1);
		env.calls[0].done(good());
		await Promise.all([client, lookup]);
		expect(env.miss.size().lookups).toBe(0);
	});
});

describe("S5 5.33: flush and the calls that are running", () => {
	const flushes = {
		name: [{ name: NAME }, false],
		below: [{ name: "example.net.", below: true }, false],
		view: [{ view: "lan" }, false],
		empty: [{}, true]
	};
	for (const [what, [argument, matchesOther]] of Object.entries(flushes)) {
		it(`5.33 flush by ${what}: the waiters get their answers, a new call for the matching ones only, nothing in the cache from the old ones`, async () => {
			const env = make();
			const other = { ...outside, name: "other.example.org.", view: "guest" };
			const waitA = ask(env, outside);
			const waitB = ask(env, other);
			env.miss.flush(argument);
			env.cache.flush(argument);
			ask(env, { ...outside, from: "203.0.113.20" });
			ask(env, { ...other, from: "203.0.113.21" });
			expect(env.calls).toHaveLength(matchesOther ? 4 : 3);
			env.calls[0].done(good("10.0.10.1"));
			env.calls[1].done(good("10.0.10.2", 60, "other.example.org."));
			expect(addressOf(await waitA)).toBe("10.0.10.1");
			expect(addressOf(await waitB)).toBe("10.0.10.2");
			expect(env.cache.size().entries).toBe(matchesOther ? 0 : 1);
			env.miss.close();
		});

		it(`5.33 flush by ${what}, the old call ends with a failure: the waiter fails, nothing is stored`, async () => {
			const env = make();
			const waitA = ask(env, outside);
			env.miss.flush(argument);
			env.cache.flush(argument);
			env.calls[0].fail("timeout");
			expect((await waitA).status).toBe("failed");
			expect(env.cache.size().entries).toBe(0);
		});
	}
});

describe("S5 5.34: a waiting query holds no copy (clause 7)", () => {
	const hidden = () => ({ addresses: [] });
	const inside = () => ({ addresses: ["10.0.10.53"] });
	const variants = {
		flushed: { gone: true },
		"pushed out": { gone: true, size: MIB },
		replaced: { gone: false },
		"made absent": { gone: true }
	};
	async function setup(name) {
		const env = make(variants[name].size === undefined ? undefined : { cache: { size: MIB } });
		await fill(env, good("10.0.10.1"), { ...outside, address: NOTHING });
		env.clock.advance(61_000);
		const waiter = ask(env, { ...outside, address: hidden, zones: {}, deadline: env.clock.now() + 3_000 });
		if (name === "flushed") {
			env.miss.flush({ name: NAME });
			env.cache.flush({ name: NAME });
		} else if (name === "pushed out") {
			for (let i = 0; i < 2500; i++) env.cache.put(`k${i}`, infoOf({ name: `p${i}.example.net.` }), good("10.0.10.7", 3600, `p${i}.example.net.`));
			expect(peek(env)).toBeNull();
		} else if (name === "replaced") {
			env.cache.put(keyOf(), infoOf(), good("10.0.10.9", 3600), { asked: null, zones: env.zones });
		} else {
			const higher = ask(env, { ...outside, address: inside, strict: 1, zones: {}, from: "203.0.113.30" });
			env.calls[2].options.address("ns1.lan.example.com.", null);
			env.calls[2].done(good("10.0.10.5"));
			await higher;
		}
		return { env, waiter };
	}
	for (const name of Object.keys(variants)) {
		it(`5.34 ${name}, at stale.wait: ${variants[name].gone ? "nothing to send, it waits on" : "the fresh copy goes"}`, async () => {
			const { env, waiter } = await setup(name);
			env.clock.advance(1_800);
			const result = await now(waiter);
			if (variants[name].gone) expect(result.status).toBe("waiting");
			else expect(addressOf(result)).toBe("10.0.10.9");
			env.miss.close();
			await waiter;
		});
		it(`5.34 ${name}, at a failure: ${variants[name].gone ? "SERVFAIL" : "the fresh copy"}`, async () => {
			const { env, waiter } = await setup(name);
			env.calls[1].fail("timeout");
			const result = await waiter;
			if (variants[name].gone) expect(result.status).toBe("failed");
			else expect(addressOf(result)).toBe("10.0.10.9");
			env.miss.close();
		});
		it(`5.34 ${name}, at the deadline: ${variants[name].gone ? "SERVFAIL with error 22" : "the fresh copy"}`, async () => {
			const { env, waiter } = await setup(name);
			env.clock.advance(3_000);
			const result = await waiter;
			if (variants[name].gone) expect(result).toMatchObject({ status: "failed", error: { code: 22 } });
			else expect(addressOf(result)).toBe("10.0.10.9");
			env.miss.close();
		});
	}
});

describe("S5 5.35: the stale policy of the moment", () => {
	const set = (env, over) => {
		const next = readPolicy(over);
		env.cache.configure(next);
		env.miss.configure(next);
	};
	async function expiredEnv(advance = 61_000) {
		const env = make();
		await fill(env, good(), outside);
		env.clock.advance(advance);
		return env;
	}

	it("5.35 stale.enabled off, then on again: not used, used, and dump agrees", async () => {
		const env = await expiredEnv();
		expect(env.cache.dump().entries).toHaveLength(1);
		set(env, { stale: { enabled: false } });
		expect(env.cache.dump().entries).toHaveLength(0);
		expect(peek(env)).toBeNull();
		set(env, {});
		expect(env.cache.dump().entries).toHaveLength(1);
		const pending = ask(env, outside);
		env.calls[1].fail("timeout");
		expect((await pending).status).toBe("stale");
	});

	it("5.35 stale.window shorter, then longer: as the policy of that moment says, and dump agrees", async () => {
		const env = await expiredEnv(600_000);
		set(env, { stale: { window: 10 } });
		expect(env.cache.dump().entries).toHaveLength(0);
		expect(peek(env)).toBeNull();
		set(env, { stale: { window: 3_600 } });
		expect(env.cache.dump().entries).toHaveLength(1);
		expect(peek(env).state).toBe("stale");
	});

	it("5.35 a good entry past its window stays counted in cache.size, is never given to a query, and comes back with a longer window", async () => {
		const env = await expiredEnv(600_000);
		set(env, { stale: { window: 10 } });
		expect(env.cache.size()).toMatchObject({ entries: 1 });
		expect(env.cache.size().size).toBeGreaterThan(0);
		expect(env.cache.lookup(keyOf(), { zones: env.zones, address: NOTHING, touch: true })).toBeNull();
		expect(env.cache.fresh(keyOf(), { zones: env.zones, address: NOTHING })).toBeNull();
		const pending = ask(env, outside);
		env.calls[1].fail("timeout");
		expect((await pending).status).toBe("failed");
	});

	it("5.35 while a query waits: turned off before stale.wait, the copy is not sent", async () => {
		const env = await expiredEnv();
		const waiter = ask(env, outside);
		set(env, { stale: { enabled: false } });
		env.clock.advance(1_800);
		expect((await now(waiter)).status).toBe("waiting");
		env.calls[1].fail("timeout");
		expect((await waiter).status).toBe("failed");
	});

	it("5.35 while a query waits: a shorter window before stale.wait, the copy is not sent", async () => {
		const env = await expiredEnv(100_000);
		const waiter = ask(env, outside);
		set(env, { stale: { window: 10 } });
		env.clock.advance(1_800);
		expect((await now(waiter)).status).toBe("waiting");
		env.miss.close();
		await waiter;
	});

	it("5.35 while a query waits: turned on again at the failure, the copy is sent", async () => {
		const env = await expiredEnv();
		set(env, { stale: { enabled: false } });
		const waiter = ask(env, outside);
		set(env, {});
		env.calls[1].fail("timeout");
		expect((await waiter).status).toBe("stale");
	});
});

describe("S5 5.36: an answer the codec can't encode", () => {
	const unencodable = () => ({ ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 86400, data: { strings: [] } }] });
	const over = { ...outside, type: TYPE.TXT };

	it("5.36 fresh and asked 10 times: SERVFAIL, one encode, one call, fault 1, asked again after 5 s", async () => {
		const env = make();
		const bodies = new Set();
		for (let i = 0; i < 10; i++) {
			const result = i === 0 ? await fill(env, unencodable(), over) : await ask(env, over);
			bodies.add(env.cache.body(result.entry));
		}
		expect(bodies.size).toBe(1);
		expect([...bodies][0].rcode).toBe(2);
		expect(env.stats.fault).toBe(1);
		expect(env.calls).toHaveLength(1);
		env.clock.advance(5_000);
		ask(env, over);
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.36 expired without a body: not stale, fault 1", async () => {
		const env = make();
		await fill(env, { ...unencodable(), answers: [{ ...unencodable().answers[0], ttl: 60 }] }, over);
		env.clock.advance(61_000);
		const pending = ask(env, over);
		env.calls[1].fail("timeout");
		expect((await pending).status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});

	it("5.36 TTL 0: SERVFAIL, and body never throws", async () => {
		const env = make();
		const { entry } = await fill(env, { ...unencodable(), answers: [{ ...unencodable().answers[0], ttl: 0 }] }, over);
		expect(env.cache.body(entry).rcode).toBe(2);
	});
});

describe("S5 5.37: the query's own deadline", () => {
	it("5.37 a query that arrived 1 ms before its call started, nobody answers: error 22", async () => {
		const env = make();
		const pending = ask(env, { ...outside, deadline: env.clock.now() + 3_999 });
		env.clock.advance(4_000);
		expect(await pending).toMatchObject({ status: "failed", error: { code: 22 } });
	});

	it("5.37 a deadline that has passed already: no extended error, no call", async () => {
		const env = make();
		const result = await ask(env, { ...outside, deadline: env.clock.now() });
		expect(result).toMatchObject({ status: "failed", error: null });
		expect(env.calls).toHaveLength(0);
	});
});

describe("S5 5.38: flush below compares by labels", () => {
	it("5.38 below example.net.: a\\.example.net. stays, a\\\\.example.net. and a.example.net. go", async () => {
		const env = make();
		for (const name of ["a\\.example.net.", "a\\\\.example.net.", "a.example.net."]) await fill(env, good("10.0.10.7", 60, name), { ...outside, name });
		env.miss.flush({ name: "example.net.", below: true });
		expect(env.cache.flush({ name: "example.net.", below: true })).toEqual({ removed: 2 });
		expect(env.cache.size().entries).toBe(1);
	});
});

describe("S5 5.39: fetch needs strict, dnssec and zones", () => {
	it("5.39 a missing strict, dnssec or zones is a TypeError at once, nothing counted, no call", () => {
		const env = make();
		const base = { key: keyOf(), question: { name: NAME, type: TYPE.A, class: CLASS.IN }, route: null, client: { view: "lan", isLan: false, internal: false, address: "203.0.113.9" }, deadline: env.clock.now() + 4000, stop: () => false, address: NOTHING };
		const full = { ...base, strict: 0, zones: env.zones, dnssec: { wanted: false, unchecked: false } };
		for (const missing of ["strict", "zones", "dnssec"]) {
			const args = { ...full };
			delete args[missing];
			expect(() => env.miss.fetch(args), missing).toThrow(TypeError);
		}
		expect(env.calls).toHaveLength(0);
		expect(env.stats.pending.now).toBe(0);
		expect(env.miss.size().open).toBe(0);
	});
});

describe("S5 5.41: close()", () => {
	it("5.41 calls that lost their place, were flushed and are isolated: every signal aborted, every waiter settled, nothing left", async () => {
		const env = make();
		const waiters = [
			ask(env, outside),
			ask(env, { ...outside, strict: 1, from: "203.0.113.11" }),
			ask(env, { ...outside, name: "gone.example.net.", from: "203.0.113.12" }),
			ask(env, { ...outside, name: "iso.example.net.", isolated: true })
		];
		env.miss.flush({ name: "gone.example.net." });
		expect(env.calls).toHaveLength(4);
		env.miss.close();
		for (const result of await Promise.all(waiters)) expect(result.status).toBe("failed");
		for (const call of env.calls) expect(call.options.signal.aborted).toBe(true);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0 });
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
	});
});

describe("S5 5.44: stale.wait passes with nothing usable", () => {
	async function waiting() {
		const env = make();
		await fill(env, good(), outside);
		env.clock.advance(61_000);
		const waiter = ask(env, { ...outside, deadline: env.clock.now() + 3_000 });
		env.miss.flush({ name: NAME });
		env.cache.flush({ name: NAME });
		env.clock.advance(1_800);
		expect((await now(waiter)).status).toBe("waiting");
		return { env, waiter };
	}

	it("5.44 then the answer comes: the answer, no timer left", async () => {
		const { env, waiter } = await waiting();
		env.calls[1].done(good("10.0.10.5"));
		expect(addressOf(await waiter)).toBe("10.0.10.5");
		expect(env.clock.pending()).toBe(0);
	});

	it("5.44 then the call fails: its reason, no timer left", async () => {
		const { env, waiter } = await waiting();
		env.calls[1].fail("unreachable");
		expect(await waiter).toMatchObject({ status: "failed", error: { code: 23 } });
		expect(env.clock.pending()).toBe(0);
	});

	it("5.44 then the deadline comes: error 22, only the call's own timer left", async () => {
		const { env, waiter } = await waiting();
		env.clock.advance(1_200);
		expect(await now(waiter)).toMatchObject({ status: "failed", error: { code: 22 } });
		expect(env.clock.pending()).toBe(1);
		env.miss.close();
		expect(env.clock.pending()).toBe(0);
	});

	it("5.44 then close(): settled, no timer left", async () => {
		const { env, waiter } = await waiting();
		env.miss.close();
		expect((await waiter).status).toBe("failed");
		expect(env.clock.pending()).toBe(0);
	});
});
