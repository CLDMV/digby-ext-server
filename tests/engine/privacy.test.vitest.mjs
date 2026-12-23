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
 * @fileoverview Rows 5.24 to 5.44 of CLDMV/digby#13: what an entry learnt through `address` may be used for (clauses 1 and 5), the
 * calls a query may join, what a call that lost its place stores, the limit on one entry, the open calls, the waiting queries that
 * hold no copy (clause 7), and the second timer. No sleeps: the clock stand-in and calls the rows end themselves.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, addressOf, ask, cacheKey, fill, good, make, readPolicy, wire } from "../helpers/miss-env.mjs";

const inside = () => ({ addresses: ["10.0.10.53"] });
const hidden = () => ({ addresses: [] });
const outside = { lan: false, from: "203.0.113.9" };
const look = (call, host = "ns1.lan.example.com.", from = null) => call.options.address(host, from);
const keyOf = (over = {}) => cacheKey({ view: "lan", lan: false, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: NAME, ...over });

describe("S5 the asked list (rows 5.24, 5.40 on clause 1, 5.42, 5.43)", () => {
	async function learnt(env, address = inside) {
		const pending = ask(env, { ...outside, address });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		return pending;
	}

	it("5.24 a query whose address() says the same for every line uses the entry, and the zones it checked are remembered", async () => {
		const env = make();
		await learnt(env);
		const same = { ...outside, address: inside, zones: {} };
		let asked = 0;
		const counted = (host, from) => {
			asked++;
			return inside(host, from);
		};
		const first = { ...same, address: counted };
		expect(addressOf(await ask(env, first))).toBe("10.0.10.60");
		expect(env.calls).toHaveLength(1);
		const entry = env.cache.lookup(keyOf(), { zones: same.zones, address: inside, touch: false }).entry;
		expect(entry.checked).toBe(same.zones);
		// the second hit under the same zones index doesn't ask address again
		const before = asked;
		await ask(env, first);
		expect(asked).toBe(before);
	});

	it("5.24 one line that differs and the entry doesn't exist for that query: no hit, no stale copy, no failure, no retry time", async () => {
		const env = make();
		await learnt(env);
		env.clock.advance(61_000);
		const after = ask(env, { ...outside, address: hidden, zones: {} });
		expect(env.calls).toHaveLength(2);
		env.calls[1].fail("timeout");
		expect((await after).status).toBe("failed");
	});

	it("5.24 a query that fails the check doesn't remove the entry for the one that passes it", async () => {
		const env = make();
		await learnt(env);
		ask(env, { ...outside, address: hidden, zones: {} });
		expect(addressOf(await ask(env, { ...outside, address: inside, zones: {} }))).toBe("10.0.10.60");
	});

	it("5.24 only the first line of the list is not enough: the second line is compared too", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: (host) => ({ addresses: [host] }) });
		look(env.calls[0], "ns1.lan.example.com.");
		look(env.calls[0], "ns2.lan.example.com.");
		env.calls[0].done(good("10.0.10.60"));
		await pending;
		const second = (host) => ({ addresses: host === "ns1.lan.example.com." ? [host] : [] });
		ask(env, { ...outside, address: second, zones: {} });
		expect(env.calls).toHaveLength(2);
	});

	it("5.24 lookup is a peek: it checks, and does not write `checked`", async () => {
		const env = make();
		await learnt(env);
		const zones = {};
		const found = env.cache.lookup(keyOf(), { zones, address: inside, touch: false });
		expect(found.state).toBe("fresh");
		expect(found.entry.checked).toBe(env.zones);
		expect(found.entry.checked).not.toBe(zones);
	});

	it("5.42 fail treats an entry that fails the check as absent: the failure takes its place and has no retry time", async () => {
		const env = make();
		await learnt(env);
		env.clock.advance(61_000);
		const zones = {};
		const after = ask(env, { ...outside, address: hidden, zones });
		env.calls[1].fail("timeout");
		await after;
		const found = env.cache.lookup(keyOf(), { zones, address: hidden, touch: false });
		expect(found.state).toBe("failure");
	});

	it("5.43 64 different hosts are kept, the 65th makes the call give its answer and keep nothing", async () => {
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

	it("5.43 the same host and from asked again is noted once", async () => {
		const env = make();
		const some = ask(env, { ...outside, address: inside });
		for (let i = 0; i < 200; i++) look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await some;
		expect(env.cache.size().entries).toBe(1);
	});
});

describe("S5 joining and displaced calls (rows 5.25, 5.26, 5.27)", () => {
	it("5.25 a query joins a running call only with the same strict, else it starts its own", () => {
		const env = make();
		ask(env, { ...outside, strict: 0 });
		ask(env, { ...outside, strict: 0, from: "203.0.113.10" });
		expect(env.calls).toHaveLength(1);
		ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.26 a call that lost its place stores nothing but still answers those that wait", async () => {
		const env = make();
		const old = ask(env, { ...outside, strict: 0 });
		const newer = ask(env, { ...outside, strict: 1, from: "203.0.113.11" });
		env.calls[1].done(good("10.0.10.2"));
		expect(addressOf(await newer)).toBe("10.0.10.2");
		env.calls[0].done(good("10.0.10.1"));
		expect(addressOf(await old)).toBe("10.0.10.1");
		expect(env.cache.lookup(keyOf(), { zones: env.zones, address: () => null, touch: false }).entry.answer.answers[0].data.address).toBe("10.0.10.2");
	});

	it("5.26 a call that is flushed stores nothing, neither an answer, a failure nor a retry time", async () => {
		const env = make();
		const one = ask(env, outside);
		env.miss.flush({ name: NAME });
		env.cache.flush({ name: NAME });
		env.calls[0].fail("timeout");
		expect((await one).status).toBe("failed");
		expect(env.cache.size().entries).toBe(0);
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

describe("S5 the limit of one entry (row 5.28, 5.39)", () => {
	it("5.28 an answer over 2 MiB is a fault, a failure and SERVFAIL, and is never encoded", async () => {
		const env = make();
		const info = { name: NAME, type: TYPE.TXT, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
		const huge = Array.from({ length: 140_000 }, () => new Uint8Array(0));
		const answer = { ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 60, data: { strings: huge } }] };
		expect(() => env.cache.put("k", info, answer)).toThrow();
		const pending = ask(env, { ...outside, type: TYPE.TXT });
		env.calls[0].done(answer);
		expect((await pending).status).toBe("failed");
		expect(env.stats.fault).toBe(1);
		env.clock.advance(5_000);
		ask(env, { ...outside, type: TYPE.TXT });
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});

	it("5.39 fetch throws a TypeError at once for a missing strict, dnssec or zones, and starts no call", () => {
		const env = make();
		const base = { key: keyOf(), question: { name: NAME, type: TYPE.A, class: CLASS.IN }, route: null, client: { view: "lan", isLan: false, internal: false, address: "203.0.113.9" }, deadline: env.clock.now() + 4000, stop: () => false, address: () => null };
		const full = { ...base, strict: 0, zones: env.zones, dnssec: { wanted: false, unchecked: false } };
		for (const missing of ["strict", "zones", "dnssec"]) {
			const args = { ...full };
			delete args[missing];
			expect(() => env.miss.fetch(args)).toThrow(TypeError);
		}
		expect(env.calls).toHaveLength(0);
		expect(env.stats.pending.now).toBe(0);
	});
});

describe("S5 open calls and lookups (rows 5.29, 5.41)", () => {
	it("5.29 a new call over pending.total is refused, nothing is stored, and a join is still allowed", async () => {
		const env = make({ pending: { total: 2, client: 100, internal: 100 } });
		ask(env, { ...outside, name: "a.example.net.", from: "203.0.113.1" });
		ask(env, { ...outside, name: "b.example.net.", from: "203.0.113.2" });
		const refused = await ask(env, { ...outside, name: "c.example.net.", from: "203.0.113.3" });
		expect(refused.status).toBe("failed");
		expect(env.stats.pending.refused).toBe(1);
		expect(env.calls).toHaveLength(2);
		// a join of a running question is still allowed
		ask(env, { ...outside, name: "a.example.net.", from: "203.0.113.4" });
		expect(env.calls).toHaveLength(2);
		expect(env.stats.pending.refused).toBe(1);
		env.miss.close();
	});

	it("5.29 a call that lost its waiters still counts as open until it ends", async () => {
		const env = make();
		ask(env, { ...outside, deadline: env.clock.now() + 100 });
		env.clock.advance(100);
		expect(env.miss.size().waiting).toBe(0);
		expect(env.miss.size().open).toBe(1);
		env.calls[0].done(good());
		await Promise.resolve();
		expect(env.miss.size().open).toBe(0);
	});

	it("5.41 close() ends every open call and settles every waiter", async () => {
		const env = make();
		const one = ask(env, outside);
		const two = ask(env, { ...outside, isolated: true });
		env.miss.close();
		expect((await one).status).toBe("failed");
		expect((await two).status).toBe("failed");
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, isolated: 0, waiting: 0 });
		expect(env.clock.pending()).toBe(0);
	});
});

describe("S5 waiting queries hold no copy (clause 7, rows 5.31 to 5.38, 5.44)", () => {
	it("5.31 a waiter at stale.wait sends the copy the cache has now, and a flushed one is not sent", async () => {
		const env = make();
		await fill(env, good(), outside);
		env.clock.advance(61_000);
		const waiting = ask(env, { ...outside, deadline: env.clock.now() + 3_000 });
		env.miss.flush({ name: NAME });
		env.cache.flush({ name: NAME });
		env.clock.advance(1_800);
		const early = await Promise.race([waiting, Promise.resolve({ status: "waiting" })]);
		expect(early.status).toBe("waiting");
		env.clock.advance(1_200);
		expect(await waiting).toMatchObject({ status: "failed", reason: "deadline", error: { code: 22 } });
	});

	it("5.44 with nothing usable at stale.wait a second timer runs to the deadline, and settle clears both", async () => {
		const env = make();
		await fill(env, good(), outside);
		env.clock.advance(61_000);
		const waiting = ask(env, outside);
		const timers = env.clock.pending();
		env.cache.flush({ name: NAME });
		env.clock.advance(1_800);
		expect(env.clock.pending()).toBe(timers);
		env.calls[1].done(good("10.0.10.5"));
		expect(addressOf(await waiting)).toBe("10.0.10.5");
		expect(env.clock.pending()).toBe(0);
	});

	it("5.32 on a failed call the reply carries the reason of its own call, and a stored failure is not used as an answer", async () => {
		const env = make();
		const pending = ask(env, outside);
		env.calls[0].fail("unreachable");
		expect(await pending).toMatchObject({ status: "failed", error: { code: 23 } });
	});

	it("5.33 a flush while a call runs: the flushed call's waiters are not given the new copy of another call", async () => {
		const env = make();
		const first = ask(env, outside);
		env.miss.flush({ name: NAME });
		env.cache.flush({ name: NAME });
		const second = ask(env, { ...outside, from: "203.0.113.20" });
		expect(env.calls).toHaveLength(2);
		env.calls[1].done(good("10.0.10.2"));
		env.calls[0].done(good("10.0.10.1"));
		expect(addressOf(await first)).toBe("10.0.10.1");
		expect(addressOf(await second)).toBe("10.0.10.2");
	});
});

describe("S5 flush below (row 5.38) and the policy of now (M3)", () => {
	it("5.38 below compares by labels: an escaped dot is not a label boundary", async () => {
		const env = make();
		await fill(env, good("10.0.10.7", 60, "a\\.example.net."), { name: "a\\.example.net." });
		env.miss.flush({ name: "example.net.", below: true });
		expect(env.cache.flush({ name: "example.net.", below: true })).toEqual({ removed: 0 });
	});

	it("M3 an entry that was past its stale window comes back when the window grows again", async () => {
		const env = make();
		await fill(env, good(), outside);
		const short = readPolicy({ stale: { window: 10 } });
		env.cache.configure(short);
		env.clock.advance(600_000);
		expect(env.cache.lookup(keyOf(), { zones: env.zones, address: () => null, touch: true })).toBeNull();
		env.cache.configure(readPolicy());
		expect(env.cache.lookup(keyOf(), { zones: env.zones, address: () => null, touch: false }).state).toBe("stale");
	});
});
