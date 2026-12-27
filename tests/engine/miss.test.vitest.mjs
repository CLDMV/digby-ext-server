/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/miss.test.vitest.mjs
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
 * @fileoverview S5 rows 5.1, 5.3 to 5.9, 5.12 to 5.16, 5.18 and 5.20, and the privacy and leak rules: one resolver call
 * per question, the limits on queries waiting for it, the deadlines, the stale answers and what an isolated call may keep.
 */

import { describe, expect, it } from "vitest";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { createMiss } from "../../src/lib/engine/miss.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { CLASS, TYPE, a, zeroStats } from "../helpers/reply-fixtures.mjs";
import { createResolver } from "../helpers/resolver.mjs";

const NAME = "www.example.net.";
const NEVER = () => false;
const NOBODY = () => null;
const NO_DNSSEC = { wanted: false, unchecked: false };
const ZERO = { calls: 0, open: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0, refresh: { calls: 0, starters: 0 } };

function soaOf(name, ttl, minimum) {
	return {
		name,
		type: TYPE.SOA,
		class: CLASS.IN,
		ttl,
		data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum }
	};
}

function cname(name, target, ttl = 300) {
	return { name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } };
}

function good(address = "10.0.10.7", ttl = 60, name = NAME) {
	return { rcode: 0, answers: [a(name, address, ttl)], authorities: [], authenticated: false, next: null };
}

function nxdomain() {
	return { rcode: 3, answers: [], authorities: [soaOf("example.net.", 300, 300)], authenticated: false, next: null };
}

/** Everything a miss needs, with the stand-in resolver unless one is given. */
function make({ policy, resolve } = {}) {
	const stats = zeroStats();
	const clock = createClock();
	const given = readPolicy(policy);
	const cache = createCache({ clock, policy: given, reply: createReply({ wire, stats }), format: wire.record.format, stats });
	const resolver = createResolver();
	const miss = createMiss({ stats, clock, timers: clock.timers, policy: given, cache, resolve: resolve === undefined ? resolver.resolve : resolve });
	return { stats, clock, cache, resolver, miss, policy: given, zones: {} };
}

/** One query's way into `fetch`. */
function ask(env, over = {}) {
	const { name = NAME, type = TYPE.A, view = "lan", lan = true, address = "10.0.10.50", internal = false, route = null, dnssec = NO_DNSSEC, addressFn = NOBODY, stop = NEVER, ...rest } = over;
	const key = cacheKey({ view, lan, route: route?.id, dnssec: Boolean(dnssec?.wanted), unchecked: Boolean(dnssec?.unchecked), type, name });
	return env.miss.fetch({
		key,
		question: { name, type, class: CLASS.IN },
		route,
		client: { view, isLan: lan, internal, address },
		deadline: env.clock.now() + env.policy.pending.deadline,
		stop,
		address: addressFn,
		dnssec,
		strict: 0,
		zones: env.zones,
		...rest
	});
}

function keyOf(over = {}) {
	const { name = NAME, type = TYPE.A, view = "lan", lan = true, route = null } = over;
	return cacheKey({ view, lan, route: route?.id, dnssec: false, unchecked: false, type, name });
}

/** Let the promise callbacks run. */
async function settled() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** The cache as it is after a good answer has expired, with the answer still kept for stale use. */
async function withExpired(env, answer = good(), over = {}) {
	env.resolver.answer(over.name ?? NAME, over.type ?? TYPE.A, answer);
	const first = await ask(env, over);
	expect(first.status).toBe("ok");
	env.clock.advance(301_000);
	expect(env.cache.fresh(keyOf(over), { touch: false })).toBeNull();
	return first.entry;
}

describe("S5 miss: one call per question (rows 5.1, 5.3, 5.9)", () => {
	it("5.1 the same question in two views is two entries and two calls", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, good());
		expect((await ask(env, { view: "lan" })).status).toBe("ok");
		expect((await ask(env, { view: "guest" })).status).toBe("ok");
		expect(env.resolver.calls).toHaveLength(2);
		expect(env.cache.size().entries).toBe(2);
	});

	it("5.1 the same view with lan true and false is two entries and two calls", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, good());
		await ask(env, { lan: true });
		await ask(env, { lan: false });
		expect(env.resolver.calls).toHaveLength(2);
		expect(env.cache.size().entries).toBe(2);
		expect(env.resolver.calls.map((call) => call.options.isolated)).toEqual([false, false]);
	});

	it("5.3 50 queries for one held question make one call and get 50 answers", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good());
		const all = Array.from({ length: 50 }, () => ask(env));
		expect(env.resolver.calls).toHaveLength(1);
		expect(env.miss.size().waiting).toBe(50);
		expect(env.stats.pending.now).toBe(50);
		held.release();
		const results = await Promise.all(all);
		expect(results.every((result) => result.status === "ok")).toBe(true);
		expect(new Set(results.map((result) => result.entry)).size).toBe(1);
		expect(env.resolver.calls).toHaveLength(1);
		expect(env.stats.pending.now).toBe(0);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.clock.pending()).toBe(0);
	});

	it("5.9 a forward zone whose fingerprint changes, and a delegation that gets another server, each make a new call", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, good());
		const forward = (fingerprint) => ({ kind: "forward", id: `corp.example.net.#${fingerprint}`, zone: "corp.example.net.", to: ["10.0.10.53:53"] });
		const cut = (servers) => ({ kind: "delegation", id: `cut#sub.example.net.#${servers}`, zone: "sub.example.net.", servers: [] });
		await ask(env, { route: forward("one") });
		await ask(env, { route: forward("one") });
		expect(env.resolver.calls).toHaveLength(1);
		await ask(env, { route: forward("two") });
		await ask(env, { route: cut("ns.example.net.=") });
		await ask(env, { route: cut("ns.example.net.=;ns1.sub.example.net.=10.0.10.53") });
		expect(env.resolver.calls.map((call) => call.route.id)).toEqual([
			"corp.example.net.#one",
			"corp.example.net.#two",
			"cut#sub.example.net.#ns.example.net.=",
			"cut#sub.example.net.#ns.example.net.=;ns1.sub.example.net.=10.0.10.53"
		]);
	});

	it("5.3 the call gets the question, the view, the route, the DO and CD bits, stop, address and a signal", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, good());
		const route = { kind: "forward", id: "corp.example.net.#one", zone: "corp.example.net.", to: ["10.0.10.53:53"] };
		const stop = () => false;
		const seen = [];
		const address = (host, from) => {
			seen.push([host, from]);
			return null;
		};
		await ask(env, { view: "guest", route, dnssec: { wanted: true, unchecked: false }, stop, addressFn: address });
		const [call] = env.resolver.calls;
		expect(call.question).toEqual({ name: NAME, type: TYPE.A, class: CLASS.IN });
		expect(call.options.view).toBe("guest");
		expect(call.options.route).toBe(route);
		expect(call.options.dnssec).toEqual({ wanted: true, unchecked: false });
		expect(call.options.stop).toBe(stop);
		// the call is handed a function that notes what `address` gives, and passes both arguments and the result through
		expect(call.options.address("ns.example.org.", route)).toBeNull();
		expect(seen).toEqual([["ns.example.org.", route]]);
		expect(call.options.isolated).toBe(false);
		expect(call.signal.aborted).toBe(false);
	});
});

describe("S5 miss: the limits (row 5.4)", () => {
	it("5.4 pending.client + 1 from one address is refused, and the slot comes back after an answer", async () => {
		const env = make({ policy: { pending: { client: 3 } } });
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good());
		const waiting = [ask(env), ask(env), ask(env)];
		const refused = await ask(env);
		expect(refused).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.stats.pending.refused).toBe(1);
		expect(env.stats.pending.now).toBe(3);
		held.release();
		expect((await Promise.all(waiting)).map((result) => result.status)).toEqual(["ok", "ok", "ok"]);
		expect(env.miss.size().waiting).toBe(0);
	});

	it("5.4 pending.total + 1 is refused, and the slots come back after a failure", async () => {
		const env = make({ policy: { pending: { total: 5, client: 2 } } });
		const held = env.resolver.hold(NAME);
		const waiting = [1, 2, 3, 4, 5].map((n) => ask(env, { address: `10.0.10.${n}` }));
		expect(env.miss.size().waiting).toBe(5);
		const refused = await ask(env, { address: "10.0.10.6" });
		expect(refused).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.stats.pending.refused).toBe(1);
		held.fail("unreachable");
		const results = await Promise.all(waiting);
		expect(results.every((result) => result.status === "failed" && result.error.code === 23)).toBe(true);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
	});

	it("5.4 101 queries from one address in an internal view all wait, and the slots come back at the deadline", async () => {
		const env = make();
		env.resolver.hold(NAME);
		const waiting = Array.from({ length: 101 }, () => ask(env, { internal: true, address: "10.0.10.1" }));
		expect(env.miss.size().waiting).toBe(101);
		expect(env.stats.pending.refused).toBe(0);
		env.clock.advance(4000);
		const results = await Promise.all(waiting);
		expect(results.every((result) => result.status === "failed")).toBe(true);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
	});

	it("5.4 an internal client is held to pending.internal, and the same count from an outside client is refused sooner", async () => {
		const env = make({ policy: { pending: { client: 2, internal: 4 } } });
		env.resolver.hold(NAME);
		const inside = Array.from({ length: 4 }, () => ask(env, { internal: true, address: "10.0.10.1" }));
		expect(await ask(env, { internal: true, address: "10.0.10.1" })).toMatchObject({ status: "failed", reason: "limit" });
		const outside = [ask(env, { address: "10.0.10.2" }), ask(env, { address: "10.0.10.2" })];
		expect(await ask(env, { address: "10.0.10.2" })).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.stats.pending.refused).toBe(2);
		expect(inside.length + outside.length).toBe(6);
	});

	it("5.4 a query refused over a limit gets the stale answer when there is one", async () => {
		const env = make({ policy: { pending: { total: 1 } } });
		const entry = await withExpired(env);
		env.resolver.hold(NAME);
		ask(env, { address: "10.0.10.1" });
		const refused = await ask(env, { address: "10.0.10.2" });
		expect(refused).toMatchObject({ status: "stale", reason: "limit", entry });
		expect(env.stats.pending.refused).toBe(1);
	});

	it("5.14 a query refused over a limit starts no call and stores nothing, and another client asking the same gets a normal call", async () => {
		const env = make({ policy: { pending: { total: 1 } } });
		const held = env.resolver.hold("one.example.net.");
		env.resolver.answer("one.example.net.", TYPE.A, good("10.0.10.1", 60, "one.example.net."));
		env.resolver.answer(NAME, TYPE.A, good());
		const first = ask(env, { name: "one.example.net.", address: "10.0.10.1" });
		const refused = await ask(env, { address: "10.0.10.2" });
		expect(refused.status).toBe("failed");
		expect(env.resolver.calls).toHaveLength(1);
		expect(env.cache.lookup(keyOf())).toBeNull();
		held.release();
		await first;
		const later = await ask(env, { address: "10.0.10.3" });
		expect(later.status).toBe("ok");
		expect(env.resolver.calls).toHaveLength(2);
	});
});

describe("S5 miss: stale answers (rows 5.5 to 5.8, 5.15)", () => {
	it("5.5 held past stale.wait with an expired positive answer: the stale entry at 1.8 s, the slot free, the later answer fills the cache", async () => {
		const env = make();
		const entry = await withExpired(env);
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good("10.0.10.9", 600));
		const pending = ask(env);
		expect(env.miss.size().waiting).toBe(1);
		env.clock.advance(1799);
		expect(env.miss.size().waiting).toBe(1);
		env.clock.advance(1);
		const result = await pending;
		expect(result).toMatchObject({ status: "stale", reason: "wait", entry, error: { code: 3 } });
		expect(env.miss.size().waiting).toBe(0);
		expect(env.stats.pending.now).toBe(0);
		expect(env.resolver.calls).toHaveLength(2);
		held.release();
		await settled();
		const fresh = env.cache.fresh(keyOf());
		expect(fresh.answer.answers[0].data.address).toBe("10.0.10.9");
		expect(env.clock.pending()).toBe(0);
	});

	it("5.5 an expired NXDOMAIN gives the stale entry with extended error 19", async () => {
		const env = make();
		const entry = await withExpired(env, nxdomain());
		env.resolver.hold(NAME);
		const pending = ask(env);
		env.clock.advance(1800);
		expect(await pending).toMatchObject({ status: "stale", entry, error: { code: 19 } });
	});

	it("5.5 the stale entry also goes out at the query's own deadline when that comes first", async () => {
		const env = make();
		const entry = await withExpired(env);
		env.resolver.hold(NAME);
		const pending = ask(env, { deadline: env.clock.now() + 500 });
		env.clock.advance(500);
		expect(await pending).toMatchObject({ status: "stale", reason: "deadline", entry });
	});

	it("5.6 a failure with an expired entry gives it stale, then again within 30 s with no call, then a new call", async () => {
		const env = make();
		const entry = await withExpired(env);
		env.resolver.fail(NAME, "timeout");
		expect(await ask(env)).toMatchObject({ status: "stale", reason: "failed", entry, error: { code: 3 } });
		expect(env.resolver.calls).toHaveLength(2);
		env.clock.advance(29_999);
		expect(await ask(env)).toMatchObject({ status: "stale", reason: "retry", entry });
		expect(env.resolver.calls).toHaveLength(2);
		expect(env.miss.size().waiting).toBe(0);
		env.clock.advance(1);
		env.resolver.fail(NAME, null);
		env.resolver.answer(NAME, TYPE.A, good("10.0.10.9"));
		expect((await ask(env)).status).toBe("ok");
		expect(env.resolver.calls).toHaveLength(3);
	});

	it("5.7 an entry older than stale.window is not served: the failure is SERVFAIL", async () => {
		const env = make();
		await withExpired(env);
		env.clock.advance(86_400_000);
		env.resolver.fail(NAME, "timeout");
		const result = await ask(env);
		expect(result).toMatchObject({ status: "failed", error: { code: 22 } });
		expect(env.cache.lookup(keyOf(), { touch: false }).state).toBe("failure");
	});

	it("5.8 an NXDOMAIN after an expired positive answer is the answer, not the stale one", async () => {
		const env = make();
		await withExpired(env);
		env.resolver.answer(NAME, TYPE.A, nxdomain());
		const result = await ask(env);
		expect(result.status).toBe("ok");
		expect(result.entry.answer.rcode).toBe(3);
		expect(env.cache.fresh(keyOf()).answer.rcode).toBe(3);
	});

	for (const rcode of [1, 2, 4, 5]) {
		it(`5.15 rcode ${rcode} with an older good entry gives the stale answer and keeps the entry`, async () => {
			const env = make();
			const entry = await withExpired(env);
			env.resolver.answer(NAME, TYPE.A, { rcode, answers: [], authorities: [], authenticated: false, next: null });
			expect(await ask(env)).toMatchObject({ status: "stale", reason: "failed", entry });
			expect(env.cache.lookup(keyOf(), { touch: false }).entry).toBe(entry);
			expect(entry.answer.answers).toHaveLength(1);
		});

		it(`5.15 rcode ${rcode} with no older entry is SERVFAIL, remembered for 5 s`, async () => {
			const env = make();
			env.resolver.answer(NAME, TYPE.A, { rcode, answers: [], authorities: [], authenticated: false, next: null });
			expect(await ask(env)).toMatchObject({ status: "failed", error: null });
			expect(await ask(env)).toMatchObject({ status: "failed", reason: "stored" });
			expect(env.resolver.calls).toHaveLength(1);
			env.clock.advance(5000);
			await ask(env);
			expect(env.resolver.calls).toHaveLength(2);
			expect(env.stats.fault).toBe(0);
		});
	}

	it("5.15 a stored failure keeps its extended error", async () => {
		const env = make();
		env.resolver.fail(NAME, "bogus");
		expect(await ask(env)).toMatchObject({ status: "failed", error: { code: 6 } });
		expect(await ask(env)).toMatchObject({ status: "failed", reason: "stored", error: { code: 6 } });
		expect(env.resolver.calls).toHaveLength(1);
	});

	it("5.5 stale.enabled false: an expired entry is not served, and a failure is SERVFAIL", async () => {
		const env = make({ policy: { stale: { enabled: false } } });
		await withExpired(env);
		env.resolver.fail(NAME, "timeout");
		expect((await ask(env)).status).toBe("failed");
	});
});

describe("S5 miss: failures and faults (rows 5.12, 5.13)", () => {
	const table = [
		["timeout", 22],
		["unreachable", 23],
		["bogus", 6],
		["servfail", null],
		["read-only", null]
	];
	for (const [code, extended] of table) {
		it(`5.12 a rejection with code ${code} is SERVFAIL with ${extended === null ? "no extended error" : `extended error ${extended}`}`, async () => {
			const env = make();
			env.resolver.fail(NAME, code, `message of ${code}`);
			const result = await ask(env);
			expect(result.status).toBe("failed");
			expect(result.error).toEqual(extended === null ? null : { code: extended });
			expect(result.code).toBe(code);
			expect(env.stats.fault).toBe(0);
		});
	}

	it("5.12 a rejection that is not an Error with a code is SERVFAIL with no code", async () => {
		const env = make({ resolve: () => Promise.reject("boom") });
		expect(await ask(env)).toMatchObject({ status: "failed", error: null, code: null });
		const thrown = make({
			resolve: () => {
				throw new Error("sync");
			}
		});
		expect(await ask(thrown)).toMatchObject({ status: "failed", error: null });
	});

	const malformed = [
		["an rcode above 4095", { rcode: 4096, answers: [], authorities: [] }],
		["an rcode that is not a number", { rcode: "0", answers: [], authorities: [] }],
		["answers that are not an array", { rcode: 0, answers: null, authorities: [] }],
		["authorities that are not an array", { rcode: 0, answers: [], authorities: {} }],
		["a next with no CNAME", { rcode: 0, answers: [a(NAME, "10.0.10.7")], authorities: [], next: "host.example.net." }],
		["a next that is not the last CNAME's target", { rcode: 0, answers: [cname(NAME, "a.example.net."), cname("a.example.net.", "b.example.net.")], authorities: [], next: "a.example.net." }],
		["a next that is not a string", { rcode: 0, answers: [cname(NAME, "a.example.net.")], authorities: [], next: 7 }],
		["a record that is not an object", { rcode: 0, answers: [null], authorities: [] }],
		["a CNAME with no target", { rcode: 0, answers: [{ name: NAME, type: TYPE.CNAME, class: CLASS.IN, ttl: 5, data: {} }], authorities: [] }],
		["no answer at all", null]
	];
	for (const [what, answer] of malformed) {
		it(`5.12 ${what} counts as a fault and a failure`, async () => {
			const env = make({ resolve: () => Promise.resolve(answer) });
			expect(await ask(env)).toMatchObject({ status: "failed", error: null });
			expect(env.stats.fault).toBe(1);
			expect(env.cache.lookup(keyOf(), { touch: false }).state).toBe("failure");
			expect(await ask(env)).toMatchObject({ reason: "stored" });
		});
	}

	const unusable = [
		["a TTL that is not a number", { rcode: 0, answers: [a(NAME, "10.0.10.7", Number.NaN)], authorities: [] }],
		["a negative TTL", { rcode: 0, answers: [a(NAME, "10.0.10.7", -1)], authorities: [] }],
		["a SOA with no data", { rcode: 3, answers: [], authorities: [{ name: "example.net.", type: TYPE.SOA, class: CLASS.IN, ttl: 60 }] }],
		["a SOA with a negative minimum", { rcode: 3, answers: [], authorities: [soaOf("example.net.", 60, -5)] }],
		["a SOA with no minimum", { rcode: 3, answers: [], authorities: [{ ...soaOf("example.net.", 60, 0), data: { serial: 1 } }] }]
	];
	for (const [what, answer] of unusable) {
		it(`5.12 ${what} is a fault, and an older entry is kept for stale use`, async () => {
			const env = make();
			const entry = await withExpired(env);
			env.resolver.answer(NAME, TYPE.A, answer);
			expect(await ask(env)).toMatchObject({ status: "stale", reason: "failed", entry });
			expect(env.stats.fault).toBe(1);
			const found = env.cache.lookup(keyOf(), { touch: false });
			expect(found.state).toBe("stale");
			expect(found.entry).toBe(entry);
		});
	}

	it("5.12 a lookup raises no counter: a malformed answer to an isolated call is no fault, and nothing is stored", async () => {
		const env = make({ resolve: () => Promise.resolve(null) });
		expect(await ask(env, { isolated: true })).toMatchObject({ status: "failed" });
		expect(env.stats.fault).toBe(0);
		expect(env.cache.size().entries).toBe(0);
		expect(await ask(env)).toMatchObject({ status: "failed" });
		expect(env.stats.fault).toBe(1);
	});

	it("5.12 a next that is the last CNAME's target, in another letter case, is well formed", async () => {
		const answer = { rcode: 0, answers: [cname(NAME, "Host.Example.NET.")], authorities: [], authenticated: false, next: "host.example.net." };
		const env = make({ resolve: () => Promise.resolve(answer) });
		const result = await ask(env);
		expect(result.status).toBe("ok");
		expect(result.entry.answer).toBe(answer);
		expect(env.stats.fault).toBe(0);
	});

	it("5.12 with no resolver every miss is SERVFAIL with extended error 14, and starts nothing", async () => {
		const env = make({ resolve: null });
		expect(await ask(env)).toMatchObject({ status: "failed", error: { code: 14 }, reason: "not-ready" });
		expect(env.clock.pending()).toBe(0);
		expect(env.cache.size().entries).toBe(0);
	});

	it("5.13 close() with calls held aborts the signals, settles the waiters, and leaves no timer, waiter or call", async () => {
		const env = make();
		env.resolver.hold(NAME);
		env.resolver.hold("two.example.net.");
		const waiting = [ask(env), ask(env, { address: "10.0.10.2" }), ask(env, { name: "two.example.net." })];
		const isolated = ask(env, { name: "two.example.net.", isolated: true, view: "other" });
		expect(env.resolver.calls).toHaveLength(3);
		expect(env.clock.pending()).toBeGreaterThan(0);
		env.miss.close();
		const results = await Promise.all([...waiting, isolated]);
		expect(results.every((result) => result.status === "failed" && result.reason === "closed")).toBe(true);
		expect(env.resolver.calls.every((call) => call.signal.aborted)).toBe(true);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
		expect(env.cache.size().entries).toBe(0);
		expect(await ask(env)).toMatchObject({ status: "failed", reason: "closed" });
		expect(env.resolver.calls).toHaveLength(3);
		env.cache.close();
	});

	it("5.13 a call that finishes after close() stores nothing", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		const waiting = ask(env);
		env.miss.close();
		held.release(good());
		await waiting;
		await settled();
		expect(env.cache.size().entries).toBe(0);
	});
});

describe("S5 miss: an answer that is too large (row 5.22)", () => {
	const many = () => ({
		rcode: 0,
		answers: Array.from({ length: 5000 }, (_, i) => a(NAME, `10.${(i >> 8) & 255}.${i & 255}.1`, 60)),
		authorities: [],
		authenticated: false,
		next: null
	});

	it("5.22 asked 10 times it is one call and one encode, and after its TTL with the resolver failing there is a new call and nothing stale", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, many());
		const first = await ask(env);
		expect(env.cache.fresh(keyOf(), { touch: false })).toBe(first.entry);
		const bodies = new Set();
		for (let i = 0; i < 10; i++) {
			const result = await ask(env);
			expect(result).toMatchObject({ status: "ok", entry: first.entry });
			bodies.add(env.cache.body(result.entry));
		}
		expect(bodies.size).toBe(1);
		expect([...bodies][0].rcode).toBe(2);
		expect(env.stats.oversize).toBe(1);
		expect(env.resolver.calls).toHaveLength(1);
		env.clock.advance(60_000);
		env.resolver.fail(NAME, "timeout");
		expect(await ask(env)).toMatchObject({ status: "failed", error: { code: 22 } });
		expect(env.resolver.calls).toHaveLength(2);
	});

	it("5.22 an answer that was never encoded before it expired is found too large when the copy is looked for, and is not served stale", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, many());
		await ask(env);
		expect(env.stats.oversize).toBe(0);
		env.clock.advance(60_000);
		env.resolver.fail(NAME, "timeout");
		expect(await ask(env)).toMatchObject({ status: "failed", error: { code: 22 } });
		expect(env.stats.oversize).toBe(1);
	});

	it("5.22 a lookup makes no body, so it raises no counter", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, many());
		await ask(env);
		env.clock.advance(60_000);
		env.resolver.fail(NAME, "read-only");
		const result = await ask(env, { isolated: true });
		expect(result).toMatchObject({ status: "failed", code: "read-only" });
		expect(env.stats.oversize).toBe(0);
	});
});

describe("S5 miss: the deadlines (rows 5.16, 7.14 in part)", () => {
	it("5.16 a query that joins a call 3,900 ms old gets SERVFAIL 100 ms later, and the call is aborted at 4,000", async () => {
		const env = make();
		env.resolver.hold(NAME);
		const first = ask(env);
		env.clock.advance(3900);
		const second = ask(env, { address: "10.0.10.2" });
		expect(env.resolver.calls).toHaveLength(1);
		env.clock.advance(99);
		expect(env.resolver.calls[0].signal.aborted).toBe(false);
		expect(env.miss.size().waiting).toBe(2);
		env.clock.advance(1);
		const results = await Promise.all([first, second]);
		expect(results[0].status).toBe("failed");
		expect(results[1]).toMatchObject({ status: "failed", error: { code: 22 } });
		expect(env.resolver.calls[0].signal.aborted).toBe(true);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.clock.pending()).toBe(0);
	});

	it("5.16 the call's own deadline is a failure that is remembered for 5 s", async () => {
		const env = make();
		env.resolver.hold(NAME);
		const pending = ask(env);
		env.clock.advance(4000);
		await pending;
		expect(await ask(env)).toMatchObject({ status: "failed", reason: "stored", error: { code: 22 } });
		expect(env.resolver.calls).toHaveLength(1);
	});

	it("a query whose own deadline comes first gets SERVFAIL, stores nothing, and the call still fills the cache", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good());
		const pending = ask(env, { deadline: env.clock.now() + 1000 });
		env.clock.advance(1000);
		expect(await pending).toMatchObject({ status: "failed", reason: "deadline" });
		expect(env.miss.size().waiting).toBe(0);
		expect(env.cache.lookup(keyOf(), { touch: false })).toBeNull();
		held.release();
		await settled();
		expect(env.cache.fresh(keyOf())).not.toBeNull();
		expect(env.clock.pending()).toBe(0);
	});

	it("a deadline that has passed already starts no call", async () => {
		const env = make();
		expect(await ask(env, { deadline: env.clock.now() })).toMatchObject({ status: "failed", reason: "deadline" });
		expect(env.resolver.calls).toHaveLength(0);
		expect(env.miss.size().waiting).toBe(0);
	});

	it("a call that finishes after its deadline changes nothing", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		const pending = ask(env);
		env.clock.advance(4000);
		await pending;
		held.release(good());
		await settled();
		expect(env.cache.lookup(keyOf(), { touch: false }).state).toBe("failure");
	});
});

describe("S5 miss: isolated calls (rows 5.18, 5.20)", () => {
	it("5.18 an isolated call that fails with read-only while a client asks the same: two calls, the client gets its answer, nothing is stored from the isolated one", async () => {
		const held = [];
		const env = make({
			resolve: (question, options) =>
				new Promise((done, reject) => {
					held.push({ options, done, reject });
				})
		});
		const lookup = ask(env, { isolated: true });
		const client = ask(env);
		expect(held).toHaveLength(2);
		expect(held.map((call) => call.options.isolated)).toEqual([true, false]);
		expect(env.miss.size()).toMatchObject({ calls: 1, isolated: 1 });
		held[0].reject(Object.assign(new Error("only port 53 is allowed"), { code: "read-only" }));
		held[1].done(good());
		const [looked, got] = await Promise.all([lookup, client]);
		expect(looked).toMatchObject({ status: "failed", code: "read-only", message: "only port 53 is allowed", error: null });
		expect(got.status).toBe("ok");
		expect(env.cache.size().entries).toBe(1);
		expect(env.cache.fresh(keyOf()).answer.answers).toHaveLength(1);
		expect(env.stats.pending.now).toBe(0);
	});

	it("5.18 an isolated call that fails stores no failure and no retry time, and one that succeeds stores no answer", async () => {
		const env = make();
		env.resolver.fail(NAME, "read-only");
		await ask(env, { isolated: true });
		expect(env.cache.size().entries).toBe(0);
		env.resolver.fail(NAME, null);
		env.resolver.answer(NAME, TYPE.A, good());
		const result = await ask(env, { isolated: true });
		expect(result.status).toBe("ok");
		expect(result.entry.answer.answers).toHaveLength(1);
		expect(env.cache.size().entries).toBe(0);
		expect(env.cache.fresh(keyOf(), { touch: false })).toBeNull();
		expect((await ask(env)).status).toBe("ok");
		expect(env.resolver.calls).toHaveLength(3);
	});

	it("5.18 an isolated call may wait for a running call, and a call it starts is never joined", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good());
		const client = ask(env);
		const looked = ask(env, { isolated: true });
		expect(env.resolver.calls).toHaveLength(1);
		held.release();
		expect((await looked).entry).toBe((await client).entry);
		const solo = make();
		const gate = solo.resolver.hold(NAME);
		solo.resolver.answer(NAME, TYPE.A, good());
		const isolated = ask(solo, { isolated: true });
		const joiner = ask(solo);
		expect(solo.resolver.calls).toHaveLength(2);
		gate.release();
		await Promise.all([isolated, joiner]);
	});

	it("5.18 isolated calls take no slot and count against no limit", async () => {
		const env = make({ policy: { pending: { total: 1, client: 1 } } });
		env.resolver.hold(NAME);
		const waiting = [ask(env, { isolated: true }), ask(env, { isolated: true }), ask(env, { isolated: true })];
		expect(env.stats.pending.now).toBe(0);
		expect(env.miss.size().waiting).toBe(0);
		expect(env.stats.pending.refused).toBe(0);
		env.clock.advance(4000);
		await Promise.all(waiting);
	});

	it("5.18 at most 20 isolated calls run at once, and the 21st is busy", async () => {
		const env = make();
		const waiting = [];
		for (let i = 0; i < 20; i++) {
			env.resolver.hold(`n${i}.example.net.`);
			waiting.push(ask(env, { name: `n${i}.example.net.`, isolated: true }));
		}
		expect(env.miss.size().isolated).toBe(20);
		expect(await ask(env, { name: "extra.example.net.", isolated: true })).toEqual({ status: "busy" });
		expect(env.resolver.calls).toHaveLength(20);
		env.clock.advance(4000);
		await Promise.all(waiting);
		expect(env.miss.size().isolated).toBe(0);
		env.resolver.answer("extra.example.net.", TYPE.A, good("10.0.10.7", 60, "extra.example.net."));
		expect((await ask(env, { name: "extra.example.net.", isolated: true })).status).toBe("ok");
	});

	it("5.20 an expired entry and an isolated read-only failure: the failure with the entry's age, the entry unchanged and last in the order of use", async () => {
		const env = make({ policy: { cache: { size: 1024 * 1024 } } });
		env.resolver.answer(NAME, TYPE.A, good("10.0.10.7", 60));
		const entry = (await ask(env)).entry;
		const fill = (count, from) => {
			for (let i = from; i < from + count; i++) {
				const name = `f${i}.example.net.`;
				const info = { name, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
				env.cache.put(cacheKey({ ...info, route: undefined }), info, good("10.0.10.7", 86400, name));
			}
		};
		fill(700, 0);
		env.clock.advance(3_660_000);
		env.resolver.fail(NAME, "read-only", "only port 53 is allowed");
		const result = await ask(env, { isolated: true });
		expect(result).toMatchObject({ status: "failed", code: "read-only", cached: { age: 3660, expired: 3600 } });
		expect(result.status).not.toBe("stale");
		expect(entry.retry).toBe(0);
		expect(env.cache.lookup(keyOf(), { touch: false }).entry).toBe(entry);
		// the order of use is unchanged: it is still the oldest, so it goes first
		const before = env.cache.size().entries;
		fill(300, 700);
		expect(env.cache.size().entries).toBeLessThan(before + 300);
		expect(env.cache.lookup(keyOf(), { touch: false })).toBeNull();
		expect(env.cache.fresh(cacheKey({ view: "lan", lan: true, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: "f1.example.net." }), { touch: false })).toBeNull();
	});

	it("5.20 inside the retry window a lookup still makes its own call and never gets the stale answer", async () => {
		const env = make();
		const entry = await withExpired(env);
		env.resolver.fail(NAME, "timeout");
		expect(await ask(env)).toMatchObject({ status: "stale", entry });
		expect(entry.retry).toBeGreaterThan(env.clock.now());
		expect(env.resolver.calls).toHaveLength(2);
		env.resolver.fail(NAME, "read-only");
		expect(await ask(env, { isolated: true })).toMatchObject({ status: "failed", code: "read-only", cached: { age: 301, expired: 241 } });
		expect(env.resolver.calls).toHaveLength(3);
	});

	it("5.20 a normal failure of an isolated call may still give the stale answer, and starts no retry time", async () => {
		const env = make();
		const entry = await withExpired(env);
		env.resolver.fail(NAME, "timeout");
		expect(await ask(env, { isolated: true })).toMatchObject({ status: "stale", entry });
		expect(entry.retry).toBe(0);
		expect(env.resolver.calls).toHaveLength(2);
		await ask(env, { isolated: true });
		expect(env.resolver.calls).toHaveLength(3);
	});
});

describe("S5 miss: privacy (rows 5.18, 5.20, and 3.3)", () => {
	it("a client outside the LAN never joins a LAN client's call, and never gets its answer", async () => {
		const env = make();
		const held = env.resolver.hold("sub.example.com.");
		const inside = ask(env, { name: "sub.example.com.", lan: true });
		const outside = ask(env, { name: "sub.example.com.", lan: false, address: "203.0.113.9" });
		expect(env.resolver.calls).toHaveLength(2);
		expect(env.resolver.calls.map((call) => call.options.view)).toEqual(["lan", "lan"]);
		held.release(good("10.0.10.60", 60, "sub.example.com."));
		const [one, two] = await Promise.all([inside, outside]);
		expect(one.entry).not.toBe(two.entry);
		expect(env.cache.size().entries).toBe(2);
	});

	it("5.18 what an isolated call learns reaches no other client, not even when the call fails afterwards", async () => {
		const env = make();
		const held = env.resolver.hold(NAME);
		env.resolver.answer(NAME, TYPE.A, good("10.0.10.60"));
		const looked = ask(env, { isolated: true });
		held.release(good("10.0.10.60"));
		const answer = (await looked).entry.answer;
		expect(answer.answers[0].data.address).toBe("10.0.10.60");
		env.resolver.answer(NAME, TYPE.A, good("10.0.10.61"));
		const client = await ask(env);
		expect(client.entry.answer.answers[0].data.address).toBe("10.0.10.61");
		expect(env.resolver.calls).toHaveLength(2);
	});

	it("miss.fetch hands address(host, from) to the resolver as it is given, with the call's own route as `from`", async () => {
		const env = make();
		const route = { kind: "delegation", id: "cut#sub.example.net.#ns1.lan.example.com.=", zone: "sub.example.net.", servers: [{ name: "ns1.lan.example.com.", addresses: [] }] };
		env.resolver.server("ns1.lan.example.com.");
		env.resolver.answer(NAME, TYPE.A, good());
		const seen = [];
		const address = (host, from) => {
			seen.push([host, from]);
			return { addresses: [] };
		};
		await ask(env, { route, addressFn: address });
		expect(seen).toEqual([["ns1.lan.example.com.", route]]);
		expect(env.resolver.sent).toEqual([NAME]);
	});

	it("a name server that address() gives no answer for is a name the resolver would look up outside", async () => {
		const env = make();
		env.resolver.server("ns.example.org.", { from: null });
		env.resolver.server("ns2.example.org.", { from: { kind: "server", name: "ns.example.org." } });
		env.resolver.answer(NAME, TYPE.A, good());
		const seen = [];
		await ask(env, {
			addressFn: (host, from) => {
				seen.push([host, from]);
				return host === "ns2.example.org." ? { addresses: [] } : null;
			}
		});
		expect(seen).toEqual([
			["ns.example.org.", null],
			["ns2.example.org.", { kind: "server", name: "ns.example.org." }]
		]);
		expect(env.resolver.sent).toEqual([NAME, "ns.example.org."]);
	});
});

describe("S5 miss: leaks", () => {
	it("after every outcome no timer, waiter, call or slot is left", async () => {
		const env = make();
		env.resolver.answer(NAME, TYPE.A, good());
		await ask(env);
		env.resolver.fail("b.example.net.", "timeout");
		await ask(env, { name: "b.example.net." });
		env.resolver.hold("c.example.net.");
		const gone = ask(env, { name: "c.example.net." });
		env.clock.advance(4000);
		await gone;
		env.resolver.hold("d.example.net.");
		const two = ask(env, { name: "d.example.net.", address: "10.0.10.9" });
		expect(env.miss.size().calls).toBe(1);
		env.miss.close();
		await two;
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.clock.pending()).toBe(0);
		expect(env.stats.pending.now).toBe(0);
	});

	it("configure applies the new limits to the next query", async () => {
		const env = make();
		env.resolver.hold(NAME);
		env.miss.configure(readPolicy({ pending: { client: 1 } }));
		const first = ask(env);
		expect(await ask(env)).toMatchObject({ status: "failed", reason: "limit" });
		env.clock.advance(4000);
		await first;
	});
});
