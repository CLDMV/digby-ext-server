/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x6-limits.test.vitest.mjs
 *	@Date: 2026-12-25T15:10:57-08:00 (1798240257)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:10:57-08:00 (1798240257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The limits of early refresh (CLDMV/digby#112): row Z7, the counts of the misses (brief points 2 and 3), what
 * a throw does (Z9), and the one function that says whether the cache would keep an answer (point 7).
 */

import { describe, expect, it } from "vitest";

import { createMiss } from "../../src/lib/engine/miss.mjs";
import { createCache } from "../../src/lib/engine/cache.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createClock } from "../helpers/clock.mjs";
import { CLASS, TYPE, ask, cacheKey, good, make as envOf, settled, soa, wire } from "../helpers/miss-env.mjs";
import { a, zeroStats } from "../helpers/reply-fixtures.mjs";
import { CORE, classifyBy } from "../helpers/engine-env.mjs";
import { lan } from "../helpers/s7b-env.mjs";
import { make as engineOf } from "../helpers/x6-env.mjs";

const named = (i) => `n${i}.example.net.`;

/** The counters with those of early refresh, whatever the shared fixture has. */
const counters = () => ({ ...zeroStats(), prefetch: { started: 0, failed: 0, skipped: 0 } });

/** A `miss-env` with those counters. */
function make(policy) {
	const env = envOf(policy);
	env.stats.prefetch = counters().prefetch;
	return env;
}

/** What `refresh` takes for a question of this client. */
function argsOf(env, { name = named(0), from = "10.0.10.50", internal = false, strict = 0, ...more } = {}) {
	const dnssec = { wanted: false, unchecked: false };
	return {
		key: cacheKey({ view: "lan", lan: true, dnssec: false, unchecked: false, type: TYPE.A, name }),
		question: { name, type: TYPE.A, class: CLASS.IN },
		route: null,
		client: { view: "lan", isLan: true, internal, address: from },
		stop: () => false,
		address: () => null,
		dnssec,
		strict,
		zones: env.zones,
		...more
	};
}

/** Put an answer for a name into the cache of a `miss-env`. */
const keep = (env, name, ttl = 100) => env.cache.put(argsOf(env, { name }).key, { name, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false }, good("10.0.10.7", ttl, name), { zones: env.zones });

describe("the counts of refreshes (brief points 2 and 3)", () => {
	const zero = { calls: 0, open: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0, refresh: { calls: 0, starters: 0 } };

	it("a refresh is counted apart, and given back once", async () => {
		const env = make();
		env.miss.refresh(argsOf(env));
		env.miss.refresh(argsOf(env, { name: named(1) }));
		env.miss.refresh(argsOf(env, { name: named(2), from: "10.0.10.51" }));
		expect(env.miss.size()).toEqual({ ...zero, calls: 3, refresh: { calls: 3, starters: 2 } });
		for (const call of env.calls) call.done(good("10.0.10.7", 100, call.question.name));
		await settled();
		expect(env.miss.size()).toEqual(zero);
		expect(env.stats.pending).toEqual({ now: 0, refused: 0 });
	});

	it("a client that joins a refresh is a waiter as ever, and no call of its own", async () => {
		const env = make({ pending: { client: 1 } });
		env.miss.refresh(argsOf(env));
		const waits = ask(env, { name: named(0) });
		expect(env.miss.size()).toEqual({ ...zero, calls: 1, waiting: 1, addresses: 1, refresh: { calls: 1, starters: 1 } });
		env.calls[0].done(good("10.0.10.9", 100, named(0)));
		expect((await waits).entry.answer.answers[0].data.address).toBe("10.0.10.9");
		expect(env.calls.length).toBe(1);
		expect(env.miss.size()).toEqual(zero);
	});

	it("refreshes refuse none of a client's own queries", () => {
		const env = make({ pending: { client: 2 } });
		for (let i = 0; i < 10; i++) env.miss.refresh(argsOf(env, { name: named(i) }));
		ask(env, { name: named(20) });
		ask(env, { name: named(21) });
		expect(env.calls.length).toBe(12);
		expect(env.stats.pending.refused).toBe(0);
	});

	for (const strict of [0, 1]) {
		it(`no refresh while a call for the key runs, one of a client with strict ${strict} included`, () => {
			const env = make();
			ask(env, { name: named(0), strict });
			keep(env, named(0));
			env.miss.refresh(argsOf(env));
			expect(env.calls.length).toBe(1);
			expect(env.stats.prefetch).toEqual({ started: 0, failed: 0, skipped: 0 });
		});
	}

	it("no second refresh while one runs, under another strict either", () => {
		const env = make();
		env.miss.refresh(argsOf(env));
		env.miss.refresh(argsOf(env));
		env.miss.refresh(argsOf(env, { strict: 1 }));
		expect(env.calls.length).toBe(1);
	});

	it("a client's query with another strict takes the refresh's place, and the refresh stores nothing", async () => {
		const env = make();
		keep(env, named(0), 2);
		env.miss.refresh(argsOf(env));
		env.clock.advance(2500);
		const waits = ask(env, { name: named(0), strict: 1 });
		expect(env.calls.length).toBe(2);
		env.calls[1].done(good("10.0.10.9", 100, named(0)));
		await waits;
		env.calls[0].done(good("10.0.10.8", 100, named(0)));
		await settled();
		expect(env.cache.lookup(argsOf(env).key).entry.answer.answers[0].data.address).toBe("10.0.10.9");
		expect(env.miss.size()).toEqual(zero);
	});

	it("a lookup that joins a refresh gets what it brought, also when the cache would not keep it", async () => {
		const env = make();
		const target = "t.example.org.";
		const cut = (ttl) => ({ rcode: 0, answers: [{ name: named(0), type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } }], authorities: [], authenticated: false, next: target });
		// an answer cut at a name of ours, noted under a `stop` that says so
		env.cache.put(argsOf(env).key, { name: named(0), type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false }, cut(100), { zones: env.zones, stop: () => true });
		env.miss.refresh(argsOf(env, { stop: () => true }));
		// the lookup has other zones and a `stop` that says otherwise, so the entry does not hold for it and it joins the call
		const waits = ask(env, { name: named(0), isolated: true, stop: () => false, zones: {} });
		expect(env.calls.length).toBe(1);
		env.calls[0].done(cut(0));
		const got = await waits;
		expect(got.status).toBe("ok");
		expect(got.entry.answer.answers[0].ttl).toBe(0);
		expect(env.cache.live(argsOf(env).key)).toBe(true);
		expect(env.stats.prefetch).toEqual({ started: 1, failed: 1, skipped: 0 });
		expect(env.miss.size()).toEqual(zero);
	});

	/** An answer for `named(0)` that is cut at a name of ours, and an entry with it that holds only while `stop` says so. */
	const TARGET = "t.example.org.";
	const cut = (ttl) => ({ rcode: 0, answers: [{ name: named(0), type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target: TARGET } }], authorities: [], authenticated: false, next: TARGET });
	const keepCut = (env) => env.cache.put(argsOf(env).key, { name: named(0), type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false }, cut(100), { zones: env.zones, stop: () => true });
	/** Three uses of the entry for `named(0)`: whether each finds it due. */
	const uses = (env) => [1, 2, 3].map(() => env.cache.hit(argsOf(env).key, true));

	for (const [what, end, status] of [
		["an answer that is not worth keeping", (call) => call.done(cut(0)), "ok"],
		["a failure", (call) => call.fail("unreachable"), "failed"]
	]) {
		it(`a client the entry does not hold for joins a refresh that brings ${what}: the entry stays, and is left alone for a while`, async () => {
			const env = make();
			keepCut(env);
			env.clock.advance(95_000);
			env.miss.refresh(argsOf(env, { stop: () => true }));
			const waits = ask(env, { name: named(0), stop: () => false, zones: {} });
			expect(env.calls.length).toBe(1);
			end(env.calls[0]);
			expect((await waits).status).toBe(status);
			expect(env.cache.live(argsOf(env).key)).toBe(true);
			expect(uses(env)).toEqual([false, false, false]);
			expect(env.stats.prefetch).toEqual({ started: 1, failed: 1, skipped: 0 });
			expect(env.stats.fault).toBe(0);
			expect(env.miss.size()).toEqual(zero);
		});
	}

	it("a lookup that joins a refresh which brings too much: it fails, and no fault is counted", async () => {
		const env = make();
		keepCut(env);
		env.miss.refresh(argsOf(env, { stop: () => true }));
		const waits = ask(env, { name: named(0), isolated: true, stop: () => false, zones: {} });
		env.calls[0].done({ ...good(), answers: Array.from({ length: 12000 }, (_, i) => a(named(0), `10.0.${(i >> 8) & 255}.${i & 255}`, 100)) });
		expect((await waits).status).toBe("failed");
		expect(env.stats.fault).toBe(0);
		expect(env.cache.live(argsOf(env).key)).toBe(true);
	});

	it("a refresh that lost its place and then fails puts no mark on the entry there is now", async () => {
		const env = make();
		keep(env, named(0), 2);
		env.miss.refresh(argsOf(env));
		env.clock.advance(2500);
		const waits = ask(env, { name: named(0), strict: 1 });
		env.calls[1].done(good("10.0.10.9", 12, named(0)));
		await waits;
		env.calls[0].fail("unreachable");
		await settled();
		env.clock.advance(8000);
		expect(uses(env)).toEqual([false, false, true]);
	});

	it("a cache that throws at the end of a refresh: one fault, and the entry is left alone for a while", async () => {
		const env = make();
		keep(env, named(0));
		env.clock.advance(95_000);
		const real = env.cache.keeps;
		env.cache.keeps = () => {
			throw new Error("boom");
		};
		env.miss.refresh(argsOf(env));
		env.calls[0].done(good("10.0.10.9", 100, named(0)));
		await settled();
		env.cache.keeps = real;
		expect(env.stats.fault).toBe(1);
		expect(env.stats.prefetch).toEqual({ started: 1, failed: 1, skipped: 0 });
		expect(uses(env)).toEqual([false, false, false]);
		expect(env.miss.size()).toEqual(zero);
	});
});

describe("the limits (Z7)", () => {
	it("10 for one network that is not internal, 50 in all", () => {
		const env = make();
		for (let i = 0; i < 200; i++) env.miss.refresh(argsOf(env, { name: named(i) }));
		expect(env.calls.length).toBe(10);
		expect(env.stats.prefetch).toEqual({ started: 10, failed: 0, skipped: 190 });
		for (let from = 1; from < 6; from++) for (let i = 0; i < 10; i++) env.miss.refresh(argsOf(env, { name: named(1000 * from + i), from: `10.0.10.${50 + from}` }));
		expect(env.calls.length).toBe(50);
		expect(env.stats.prefetch).toEqual({ started: 50, failed: 0, skipped: 200 });
	});

	it("50 for an internal client", () => {
		const env = make();
		for (let i = 0; i < 200; i++) env.miss.refresh(argsOf(env, { name: named(i), internal: true }));
		expect(env.calls.length).toBe(50);
		expect(env.stats.prefetch).toEqual({ started: 50, failed: 0, skipped: 150 });
	});

	it("none while the open calls are half of pending.total or more", () => {
		const env = make({ pending: { total: 10 } });
		for (let i = 0; i < 4; i++) ask(env, { name: named(i) });
		env.miss.refresh(argsOf(env, { name: named(10) }));
		expect(env.calls.length).toBe(5);
		ask(env, { name: named(4) });
		env.miss.refresh(argsOf(env, { name: named(11) }));
		expect(env.calls.length).toBe(6);
		expect(env.stats.prefetch).toEqual({ started: 1, failed: 0, skipped: 1 });
	});

	it("through the engine: 200 names due at once, and the client's own misses go on", async () => {
		for (const [views, most] of [
			[classifyBy({}), 10],
			[classifyBy({}, CORE), 50]
		]) {
			const api = await engineOf({ views });
			for (let i = 0; i < 200; i++) await api.fill(`n${i}.example.com.`);
			for (const at of [10, 20]) {
				api.to(at);
				for (let i = 0; i < 200; i++) api.hit(`n${i}.example.com.`);
			}
			api.to(95);
			for (let i = 0; i < 200; i++) expect(api.hit(`n${i}.example.com.`)).not.toBe(null);
			expect(api.calls.length).toBe(200 + most);
			expect(api.prefetch()).toEqual({ started: most, failed: 0, skipped: 200 - most });
			expect(api.hit("new.example.com.", lan())).toBe(null);
			expect(api.calls.length).toBe(201 + most);
			expect(api.counters().pending.refused).toBe(0);
			api.engine.close();
		}
	});

	it("a reply that the rate limiter drops sets nothing off", async () => {
		const api = await engineOf({ views: classifyBy({}), policy: { rrl: { rate: 1, window: 5, slip: 0 } } });
		await api.fill();
		for (const at of [10, 89.9]) {
			api.to(at);
			expect(api.hit()).toBe("10.0.20.1");
		}
		// due by now, but the second reply within a second
		api.to(90);
		expect(api.hit()).toBe(null);
		expect(api.counters().dropped.limited).toBe(1);
		expect(api.calls.length).toBe(1);
		api.to(95);
		expect(api.hit()).toBe("10.0.20.1");
		expect(api.calls.length).toBe(2);
		api.engine.close();
	});
});

describe("a throw in a refresh (Z9)", () => {
	const misses = ({ resolve, network }) => {
		const stats = counters();
		const clock = createClock();
		const policy = readPolicy();
		const reply = createReply({ wire, stats });
		const cache = createCache({ clock, policy, reply, format: wire.record.format, stats });
		const miss = createMiss({ stats, clock, timers: clock.timers, policy, cache, resolve, network });
		return { stats, clock, cache, miss, zones: {} };
	};
	const failing = [
		["a resolver that throws", () => {
			throw new Error("boom");
		}, 1],
		["a resolver that rejects with no code", () => Promise.reject(new TypeError("boom")), 1],
		["a resolver that rejects with a code", () => Promise.reject(Object.assign(new Error("unreachable"), { code: "unreachable" })), 0],
		["an answer of the wrong shape", () => ({ rcode: 0 }), 1]
	];
	for (const [what, resolve, fault] of failing) {
		it(`${what}: nothing is thrown, fault is ${fault}, the entry stays`, async () => {
			const env = misses({ resolve });
			keep(env, named(0));
			expect(() => env.miss.refresh(argsOf(env))).not.toThrow();
			await settled();
			expect(env.stats.fault).toBe(fault);
			expect(env.stats.prefetch).toEqual({ started: 1, failed: 1, skipped: 0 });
			expect(env.cache.live(argsOf(env).key)).toBe(true);
		});
	}

	it("a `network` that throws counts the address, with one fault", () => {
		const env = misses({
			resolve: () => new Promise(() => {}),
			network: () => {
				throw new Error("boom");
			}
		});
		env.miss.refresh(argsOf(env));
		expect(env.stats.fault).toBe(1);
		expect(env.miss.size().refresh).toEqual({ calls: 1, starters: 1 });
	});
});

describe("keeps says what put does (brief point 7)", () => {
	const info = { name: named(0), type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
	const many = (count, ttl = 100) => ({ ...good(), answers: Array.from({ length: count }, (_, i) => a(named(0), `10.0.${(i >> 8) & 255}.${i & 255}`, ttl)) });
	const cases = [
		["a good answer", good(), true],
		["a TTL of 0", many(1, 0), false],
		["no records and no SOA", { ...good(), answers: [] }, false],
		["a NODATA with a SOA", { ...good(), answers: [], authorities: [soa()] }, true],
		["over the size of the whole cache", many(5000), false],
		["over the size of an entry", many(12000), false]
	];
	for (const [what, answer, kept] of cases) {
		it(`${what}: ${kept}`, () => {
			const stats = zeroStats();
			const policy = readPolicy({ cache: { size: 1048576 } });
			const cache = createCache({ clock: createClock(), policy, reply: createReply({ wire, stats }), format: wire.record.format, stats });
			expect(cache.keeps("k", info, answer, {})).toBe(kept);
			expect(cache.size().entries).toBe(0);
			try {
				cache.put("k", info, answer, {});
			} catch (error) {
				expect(error.code).toBe("too-big");
			}
			expect(cache.size().entries).toBe(kept ? 1 : 0);
		});
	}

	it("keeps nothing after close", () => {
		const env = make();
		env.cache.close();
		expect(env.cache.keeps("k", info, good(), {})).toBe(false);
	});
});

describe("the setting (brief point 12)", () => {
	it("prefetch.enabled is true unless switched off, and only true or false", () => {
		expect(readPolicy().prefetch).toEqual({ enabled: true });
		expect(readPolicy({ prefetch: { enabled: false } }).prefetch).toEqual({ enabled: false });
		expect(() => readPolicy({ prefetch: { enabled: 1 } })).toThrowError(expect.objectContaining({ code: "BAD_POLICY", field: "prefetch.enabled" }));
		expect(() => readPolicy({ prefetch: { more: true } })).toThrowError(expect.objectContaining({ field: "prefetch.more" }));
	});
});
