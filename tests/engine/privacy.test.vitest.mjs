/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/privacy.test.vitest.mjs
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
 * @fileoverview Rows 5.24 to 5.27 and 5.42, 5.43 of CLDMV/digby#13 (clauses 1, 5 and 11): what an entry learnt through `address`
 * may be used for, the calls a query may join, what a call that lost its place stores, `fail` against the check, and the
 * 64-line limit. No sleeps: the clock stand-in and calls the rows end themselves. Row numbers are those of section 21.8
 * and clause 11, the same in every file.
 */

import { describe, expect, it } from "vitest";
import { NAME, TYPE, addressOf, ask, cacheKey, fill, good, make } from "../helpers/miss-env.mjs";

const HOST = "ns1.lan.example.com.";
const inside = () => ({ addresses: ["10.0.10.53"] });
const hidden = () => ({ addresses: [] });
const outside = { lan: false, from: "203.0.113.9" };
const look = (call, host = HOST, from = null) => call.options.address(host, from);
const keyOf = (over = {}) => cacheKey({ view: "lan", lan: false, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: NAME, ...over });
/** `address` that counts how often it was asked. */
function counted(fn) {
	const out = (host, from) => {
		out.n++;
		return fn(host, from);
	};
	out.n = 0;
	return out;
}
const stub = (id) => ({ kind: "stub", id, zone: "lan.example.com.", to: ["10.0.10.53:53"] });
const SCENARIOS = [
	{ name: "null", address: () => null, other: inside, from: null, nothing: true },
	{ name: "addresses", address: inside, other: hidden, from: null },
	{ name: "[]", address: hidden, other: inside, from: null },
	{ name: "a route", address: () => ({ route: stub("lan.example.com.#1") }), other: () => ({ route: stub("lan.example.com.#2") }), from: stub("lan.example.com.#1") }
];
const peek = (env, scenario, zones = env.zones) => env.cache.lookup(keyOf(), { zones, address: scenario.address, touch: false });

/** Learn one entry the way a call does: `address` is asked while the call runs, then the call ends. */
async function learn(env, scenario, state) {
	const first = ask(env, { ...outside, address: scenario.address, zones: env.zones });
	look(env.calls[0], HOST, scenario.from);
	if (state === "failure") env.calls[0].fail("timeout");
	else env.calls[0].done(good("10.0.10.60"));
	await first;
	if (state === "expired" || state === "retry") env.clock.advance(61_000);
	if (state === "retry") {
		const again = ask(env, { ...outside, address: scenario.address, zones: env.zones });
		env.calls[1].fail("timeout");
		expect((await again).status).toBe("stale");
		expect(peek(env, scenario).entry.retry).toBeGreaterThan(env.clock.now());
	}
}

describe("S5 5.24: the entry and what address says (clause 1, clause 11)", () => {
	for (const scenario of SCENARIOS) {
		for (const state of ["fresh", "expired", "retry", "failure"]) {
			it(`5.24 learnt while address gave ${scenario.name}, ${state}: the same, something else, the first again`, async () => {
				const env = make();
				await learn(env, scenario, state);
				const calls = env.calls.length;
				// the same index (a new object, address says the same)
				const same = counted(scenario.address);
				const zones = {};
				const one = ask(env, { ...outside, address: same, zones });
				if (state === "fresh") expect(addressOf(await one)).toBe("10.0.10.60");
				if (state === "failure") expect(await one).toMatchObject({ status: "failed", reason: "stored" });
				if (state === "retry") expect(await one).toMatchObject({ status: "stale", reason: "retry" });
				if (state === "expired") {
					expect(env.calls).toHaveLength(calls + 1);
					env.calls.at(-1).fail("timeout");
					expect((await one).status).toBe("stale");
				} else expect(env.calls).toHaveLength(calls);
				if (scenario.nothing) expect(same.n).toBe(0);
				else expect(same.n).toBeGreaterThan(0);
				// the second hit with that index doesn't ask address again
				const asked = same.n;
				await ask(env, { ...outside, address: same, zones });
				expect(same.n).toBe(asked);
				const base = env.calls.length;
				// something else
				const other = counted(scenario.other);
				const two = ask(env, { ...outside, address: other, zones: {} });
				if (scenario.nothing) {
					// always the entry, and address isn't asked: no new call in any state (an expired one has its retry time from the check above)
					const result = await two;
					expect(env.calls).toHaveLength(base);
					expect(other.n).toBe(0);
					expect(result.status).toBe(state === "fresh" ? "ok" : state === "failure" ? "failed" : "stale");
					return;
				}
				expect(env.calls).toHaveLength(base + 1);
				// the first again, nothing stored in between: the entry
				const again = peek(env, scenario);
				expect(again).not.toBeNull();
				expect(again.state).toBe(state === "failure" ? "failure" : state === "fresh" ? "fresh" : "stale");
				env.miss.close();
				await two;
			});
		}
	}

	it("5.24 only the first line of the list compared is not enough: the second line differing is a new call", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: (host) => ({ addresses: [host] }) });
		look(env.calls[0], "ns1.lan.example.com.");
		look(env.calls[0], "ns2.lan.example.com.");
		env.calls[0].done(good("10.0.10.60"));
		await pending;
		await ask(env, { ...outside, address: (host) => ({ addresses: [host] }), zones: {} });
		expect(env.calls).toHaveLength(1);
		const second = (host) => ({ addresses: host === "ns1.lan.example.com." ? [host] : [] });
		ask(env, { ...outside, address: second, zones: {} });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.24 lookup is a peek: it checks and does not write `checked`", async () => {
		const env = make();
		await learn(env, SCENARIOS[1], "fresh");
		const zones = {};
		const found = env.cache.lookup(keyOf(), { zones, address: inside, touch: false });
		expect(found.state).toBe("fresh");
		expect(found.entry.checked).toBe(env.zones);
		env.cache.lookup(keyOf(), { zones, address: inside, touch: true });
		expect(found.entry.checked).toBe(zones);
	});

	it("5.24 what a call keeps of `from` gives address the same answer as the original, for every kind of from", async () => {
		const kinds = [
			null,
			stub("lan.example.com.#1"),
			{ kind: "forward", id: "corp.example.net.#one", zone: "corp.example.net.", to: ["10.0.10.53:53"] },
			{ kind: "delegation", id: "cut#sub.example.net.#ns1.lan.example.com.=", zone: "sub.example.net.", servers: [{ name: "ns1.lan.example.com.", addresses: [] }] },
			{ kind: "server", name: "ns.example.org." }
		];
		// an address() that reads every field there is, so a field the copy lost gives another answer
		const reading = (host, from) => ({ addresses: [`${host}|${JSON.stringify(from)}`] });
		for (const from of kinds) {
			const env = make();
			const pending = ask(env, { ...outside, address: reading });
			look(env.calls[0], HOST, from);
			env.calls[0].done(good("10.0.10.60"));
			await pending;
			expect(addressOf(await ask(env, { ...outside, address: reading, zones: {} })), JSON.stringify(from)).toBe("10.0.10.60");
			expect(env.calls, JSON.stringify(from)).toHaveLength(1);
		}
	});
});

describe("S5 5.25 and 5.26: joining and the call that lost its place (clause 1 point 4, 5)", () => {
	it("5.25 a held call not marked yet: the same strict joins, a higher one starts its own, a third with the higher joins the second", () => {
		const env = make();
		ask(env, outside);
		ask(env, { ...outside, from: "203.0.113.10" });
		expect(env.calls).toHaveLength(1);
		ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		expect(env.calls).toHaveLength(2);
		ask(env, { ...outside, strict: 1, from: "203.0.113.12" });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.25 the same when the held call is marked", () => {
		const env = make();
		ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		ask(env, { ...outside, address: inside, from: "203.0.113.10" });
		ask(env, { ...outside, address: hidden, strict: 1, zones: {}, from: "203.0.113.11" });
		ask(env, { ...outside, address: hidden, strict: 1, zones: {}, from: "203.0.113.12" });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.25 with an expired copy beside the marked call: the copy is absent for the higher one, which starts its own call", async () => {
		const env = make();
		const learnt = ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await learnt;
		env.clock.advance(61_000);
		ask(env, { ...outside, address: inside, from: "203.0.113.10" });
		expect(env.calls).toHaveLength(2);
		const higher = ask(env, { ...outside, address: hidden, strict: 1, zones: {}, from: "203.0.113.11" });
		expect(env.calls).toHaveLength(3);
		ask(env, { ...outside, address: hidden, strict: 1, zones: {}, from: "203.0.113.12" });
		expect(env.calls).toHaveLength(3);
		env.calls[2].fail("timeout");
		expect((await higher).status).toBe("failed");
		env.miss.close();
	});

	it("5.26 the first call ends after the second: the cache has only the second call's answer, the first one's waiters get theirs", async () => {
		const env = make();
		const first = ask(env, outside);
		const second = ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		env.calls[1].done(good("10.0.10.2"));
		expect(addressOf(await second)).toBe("10.0.10.2");
		env.calls[0].done(good("10.0.10.1"));
		expect(addressOf(await first)).toBe("10.0.10.1");
		expect(peek(env, SCENARIOS[0]).entry.answer.answers[0].data.address).toBe("10.0.10.2");
	});

	it("5.26 the first call ends before the second: it stores nothing", async () => {
		const env = make();
		const first = ask(env, outside);
		const second = ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		env.calls[0].done(good("10.0.10.1"));
		expect(addressOf(await first)).toBe("10.0.10.1");
		expect(env.cache.size().entries).toBe(0);
		env.calls[1].done(good("10.0.10.2"));
		await second;
		expect(peek(env, SCENARIOS[0]).entry.answer.answers[0].data.address).toBe("10.0.10.2");
	});

	it("5.26 the first call ends with a failure: no failure and no retry time from it", async () => {
		const env = make();
		await fill(env, good("10.0.10.1"), outside);
		env.clock.advance(61_000);
		const first = ask(env, outside);
		ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		expect(env.calls).toHaveLength(3);
		env.calls[1].fail("timeout");
		expect((await first).status).toBe("stale");
		expect(peek(env, SCENARIOS[0]).entry.retry).toBe(0);
		env.miss.close();
	});

	it("5.26 a failure of a call that lost its place leaves no failure entry and no retry time", async () => {
		const env = make();
		const first = ask(env, outside);
		ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		env.calls[0].fail("timeout");
		expect((await first).status).toBe("failed");
		expect(env.cache.size().entries).toBe(0);
		env.miss.close();
	});

	it("5.26 a marked call that ends in its place after the zones changed: kept, and absent for the next query", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		expect(addressOf(await pending)).toBe("10.0.10.60");
		expect(peek(env, SCENARIOS[1])).not.toBeNull();
		const next = ask(env, { ...outside, address: hidden, zones: {}, strict: 1 });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
		await next;
	});
});

describe("S5 5.27: an isolated query beside an entry and a client's call (clause 11)", () => {
	it("5.27 whose address says something else beside an entry: its own call, the entry, its use order and `checked` unchanged", async () => {
		const env = make();
		await learn(env, SCENARIOS[1], "fresh");
		await fill(env, good("10.0.10.7", 60, "b.example.net."), { ...outside, name: "b.example.net." });
		const entry = peek(env, SCENARIOS[1]).entry;
		const order = () => env.cache.dump().entries.map((one) => one.name);
		const before = order();
		const lookup = ask(env, { ...outside, address: hidden, zones: {}, isolated: true });
		expect(env.calls).toHaveLength(3);
		expect(peek(env, SCENARIOS[1]).entry).toBe(entry);
		expect(entry.checked).toBe(env.zones);
		expect(order()).toEqual(before);
		env.miss.close();
		await lookup;
	});

	it("5.27 beside a client's call with another strict: its own isolated call, never joined", async () => {
		const env = make();
		ask(env, { ...outside, strict: 0 });
		const lookup = ask(env, { ...outside, address: hidden, zones: {}, strict: 1, isolated: true });
		expect(env.calls).toHaveLength(2);
		ask(env, { ...outside, strict: 1, from: "203.0.113.12", address: hidden, zones: {} });
		expect(env.calls).toHaveLength(3);
		env.miss.close();
		await lookup;
	});

	it("5.27 an isolated call is never joined and stores nothing", async () => {
		const env = make();
		const lookup = ask(env, { ...outside, isolated: true });
		ask(env, outside);
		expect(env.calls).toHaveLength(2);
		env.calls[0].done(good("10.0.10.9"));
		await lookup;
		expect(env.cache.size().entries).toBe(0);
		env.miss.close();
	});
});

describe("S5 5.42 and 5.43: fail against the check, and the 64 lines", () => {
	it("5.42 an old good entry that fails the check: the new call fails, SERVFAIL, then the stored failure without a call", async () => {
		const env = make();
		await learn(env, SCENARIOS[1], "expired");
		const zones = {};
		const one = ask(env, { ...outside, address: hidden, zones });
		env.calls.at(-1).fail("timeout");
		expect((await one).status).toBe("failed");
		const calls = env.calls.length;
		expect(await ask(env, { ...outside, address: hidden, zones })).toMatchObject({ status: "failed", reason: "stored" });
		expect(env.calls).toHaveLength(calls);
	});

	it("5.42 the same with an old entry that passes: the stale copy and its retry time, then no call", async () => {
		const env = make();
		await learn(env, SCENARIOS[1], "expired");
		const one = ask(env, { ...outside, address: inside, zones: {} });
		env.calls.at(-1).fail("timeout");
		expect((await one).status).toBe("stale");
		const calls = env.calls.length;
		expect(await ask(env, { ...outside, address: inside, zones: {} })).toMatchObject({ status: "stale", reason: "retry" });
		expect(env.calls).toHaveLength(calls);
	});

	it("5.43 64 different hosts are kept, the 65th gives the answer and keeps nothing", async () => {
		const env = make();
		const some = ask(env, { ...outside, address: inside });
		for (let i = 0; i < 64; i++) look(env.calls[0], `ns${i}.lan.example.com.`);
		env.calls[0].done(good("10.0.10.60"));
		await some;
		expect(env.cache.size().entries).toBe(1);
		const many = ask(env, { ...outside, name: "b.example.net.", address: inside });
		for (let i = 0; i < 65; i++) look(env.calls[1], `ns${i}.lan.example.com.`);
		env.calls[1].done(good("10.0.10.61", 60, "b.example.net."));
		expect(addressOf(await many)).toBe("10.0.10.61");
		expect(env.cache.size().entries).toBe(1);
	});

	it("5.43 the same host and from asked again is noted once; the same host with another from is another line", async () => {
		const env = make();
		const some = ask(env, { ...outside, address: inside });
		for (let i = 0; i < 200; i++) look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await some;
		expect(env.cache.size().entries).toBe(1);
		const lines = ask(env, { ...outside, name: "b.example.net.", address: inside });
		for (let i = 0; i < 65; i++) look(env.calls[1], HOST, stub(`lan.example.com.#${i}`));
		env.calls[1].done(good("10.0.10.61", 60, "b.example.net."));
		await lines;
		expect(env.cache.size().entries).toBe(1);
	});
});
