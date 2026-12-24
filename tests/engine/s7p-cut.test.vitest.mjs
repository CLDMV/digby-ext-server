/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7p-cut.test.vitest.mjs
 *	@Date: 2026-12-23T18:00:00-08:00 (1798077600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T18:00:00-08:00 (1798077600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slice S7p of CLDMV/digby#13, MEDIUM 2 of the S7 design review: an answer cut at a zone of ours (`next`) holds only
 * while the query's own `stop` still says that name is ours, or under the very zones index it was checked against. `stop` goes along
 * to `lookup`, `fresh`, `check` and `fail`. No sleeps: the clock stand-in and calls the rows end themselves.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, ask, cacheKey, good, make } from "../helpers/miss-env.mjs";

const CUT = "h.lan.example.com.";
const cname = (name, target, ttl = 3600) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } });
/** What a resolver returns when `stop` said the target is ours: the alias and where it was cut. */
const cutAnswer = (next = CUT) => ({ rcode: 0, answers: [cname(NAME, next)], authorities: [], authenticated: false, next });
const INFO = { name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
const KEY = cacheKey({ view: "lan", lan: true, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: NAME });
const inside = () => ({ addresses: ["10.0.10.53"] });
const hidden = () => ({ addresses: [] });
/** A `stop` that counts how often it was asked and with what. */
function stopper(answer) {
	const stop = (name) => {
		stop.names.push(name);
		if (answer === "throw") throw new Error("stop failed");
		return answer;
	};
	stop.names = [];
	return stop;
}
/** Store a cut answer the way a call does, under the index `zones`. */
function store(env, zones, over = {}) {
	return env.cache.put(KEY, INFO, over.answer ?? cutAnswer(), { asked: over.asked ?? null, zones });
}

describe("S7p an answer cut at a zone of ours (MEDIUM 2)", () => {
	it("7p.1 under another index it holds only while stop says the cut name is ours, for check, fresh and lookup alike", () => {
		const env = make();
		const entry = store(env, {});
		const other = {};
		const yes = stopper(true);
		const no = stopper(false);
		expect(env.cache.check(entry, { zones: other, stop: yes })).toBe(true);
		expect(yes.names).toEqual([CUT]);
		for (const zones of [{}, {}, {}]) {
			expect(env.cache.check(entry, { zones, stop: no })).toBe(false);
			expect(env.cache.fresh(KEY, { zones, stop: no })).toBeNull();
			expect(env.cache.lookup(KEY, { zones, stop: no })).toBeNull();
			expect(env.cache.lookup(KEY, { zones, stop: no, touch: false })).toBeNull();
			expect(env.cache.fresh(KEY, { zones, stop: yes })).toBe(entry);
			expect(env.cache.lookup(KEY, { zones, stop: yes })).toMatchObject({ state: "fresh", entry });
		}
	});

	it("7p.2 under the very index it was checked against it holds without asking stop, a wrong next included", () => {
		const env = make();
		const zones = {};
		const entry = store(env, zones);
		const no = stopper(false);
		for (let i = 0; i < 5; i++) {
			expect(env.cache.check(entry, { zones, stop: no })).toBe(true);
			expect(env.cache.fresh(KEY, { zones, stop: no })).toBe(entry);
			expect(env.cache.lookup(KEY, { zones, stop: no })).toMatchObject({ state: "fresh" });
		}
		expect(no.names).toEqual([]);
	});

	it("7p.3 with no stop it holds as before, and an answer with no next never asks stop", () => {
		const env = make();
		const entry = store(env, {});
		expect(env.cache.check(entry, { zones: {} })).toBe(true);
		expect(env.cache.fresh(KEY, { zones: {} })).toBe(entry);
		expect(env.cache.fresh(KEY, {})).toBe(entry);
		const plain = env.cache.put(KEY, INFO, good("10.0.10.7"), { asked: null, zones: {} });
		const no = stopper(false);
		expect(env.cache.check(plain, { zones: {}, stop: no })).toBe(true);
		expect(env.cache.fresh(KEY, { zones: {}, stop: no })).toBe(plain);
		expect(no.names).toEqual([]);
	});

	it("7p.4 a stop that throws counts as not holding, nothing throws out, and the next query is asked again", () => {
		const env = make();
		const entry = store(env, {});
		const broken = stopper("throw");
		const zones = {};
		expect(() => env.cache.check(entry, { zones, stop: broken })).not.toThrow();
		expect(env.cache.check(entry, { zones, stop: broken })).toBe(false);
		expect(env.cache.fresh(KEY, { zones, stop: broken })).toBeNull();
		expect(env.cache.lookup(KEY, { zones, stop: broken })).toBeNull();
		expect(broken.names).toHaveLength(4);
		// like an `address` that throws, it is no fault of ours and counts nothing
		expect(env.stats.fault).toBe(0);
		// the failed look wrote nothing: the same index with a stop that works is asked, not trusted
		const yes = stopper(true);
		expect(env.cache.check(entry, { zones, stop: yes })).toBe(true);
		expect(yes.names).toEqual([CUT]);
	});

	it("7p.5 a pass is remembered once, under the index it passed for, and a peek writes nothing", () => {
		const env = make();
		const first = {};
		const entry = store(env, first);
		const second = {};
		const yes = stopper(true);
		expect(env.cache.lookup(KEY, { zones: second, stop: yes, touch: false })).toMatchObject({ state: "fresh" });
		expect(entry.checked).toBe(first);
		expect(env.cache.lookup(KEY, { zones: second, stop: yes })).toMatchObject({ state: "fresh" });
		expect(entry.checked).toBe(second);
		expect(yes.names).toHaveLength(2);
		expect(env.cache.check(entry, { zones: second, stop: yes })).toBe(true);
		expect(yes.names).toHaveLength(2);
		// back under the first index: it is not the one checked last, so stop is asked again
		const no = stopper(false);
		expect(env.cache.check(entry, { zones: first, stop: no })).toBe(false);
		expect(no.names).toEqual([CUT]);
	});

	it("7p.6 with a list of what address said and a next, both must still hold", () => {
		const env = make();
		const asked = [{ host: "ns1.lan.example.com.", from: null, said: "10.0.10.53" }];
		const entry = store(env, {}, { asked });
		const yes = stopper(true);
		const no = stopper(false);
		expect(env.cache.check(entry, { zones: {}, address: inside, stop: yes })).toBe(true);
		expect(env.cache.check(entry, { zones: {}, address: hidden, stop: yes })).toBe(false);
		expect(env.cache.check(entry, { zones: {}, address: inside, stop: no })).toBe(false);
		expect(env.cache.check(entry, { zones: {}, address: hidden, stop: no })).toBe(false);
		// no address function: an entry that asked something holds for no other zones, stop or not
		expect(env.cache.check(entry, { zones: {}, stop: yes })).toBe(false);
	});

	it("7p.7 an answer that asked too much to note holds for no other index, whatever stop says", () => {
		const env = make();
		const entry = store(env, {}, { asked: [] });
		expect(env.cache.check(entry, { zones: {}, address: inside, stop: stopper(true) })).toBe(false);
		expect(env.cache.check(entry, { zones: {}, address: inside, stop: stopper(false) })).toBe(false);
	});

	it("7p.8 a failed call replaces an old cut answer that no longer holds for its stop, and keeps one that does", () => {
		const env = make();
		const kept = store(env, {});
		env.clock.advance(3_601_000);
		expect(env.cache.fail(KEY, INFO, null, { zones: {}, stop: stopper(true) })).toBe(kept);
		const entry = store(env, {});
		env.clock.advance(3_601_000);
		const failure = env.cache.fail(KEY, INFO, null, { zones: {}, stop: stopper(false) });
		expect(failure).not.toBe(entry);
		expect(failure.failure).not.toBeNull();
	});

	it("7p.9 p3 at the level of the misses: after the zone of ours is gone the query asks again, and while it is still ours it does not", async () => {
		const env = make();
		const gone = ask(env, { zones: {}, stop: () => true });
		env.calls[0].done(cutAnswer());
		const entry = (await gone).entry;
		expect(env.calls).toHaveLength(1);
		// our zone was deleted: a query under the new index finds the cut name is no longer ours
		const second = ask(env, { zones: {}, stop: () => false });
		expect(env.calls).toHaveLength(2);
		env.calls[1].done(good("10.0.10.9"));
		const result = await second;
		expect(result.entry).not.toBe(entry);
		expect(result.entry.answer.next).toBeNull();
		// the same again with the zone still ours: the stored answer is used, no call
		const env2 = make();
		const stored = ask(env2, { zones: {}, stop: () => true });
		env2.calls[0].done(cutAnswer());
		const first = (await stored).entry;
		const again = await ask(env2, { zones: {}, stop: () => true });
		expect(env2.calls).toHaveLength(1);
		expect(again.entry).toBe(first);
	});

	it("7p.10 a query that joined a call under older zones and whose stop says no does not hold the answer the call ends with", async () => {
		const env = make();
		const older = {};
		const newer = {};
		const first = ask(env, { zones: older, stop: () => true, from: "10.0.10.50" });
		const joined = ask(env, { zones: newer, stop: () => false, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(1);
		env.calls[0].done(cutAnswer());
		const [one, two] = [await first, await joined];
		expect(two.entry).toBe(one.entry);
		expect(env.cache.check(one.entry, { zones: older, stop: () => true })).toBe(true);
		expect(env.cache.check(two.entry, { zones: newer, stop: () => false })).toBe(false);
		expect(env.cache.check(two.entry, { zones: newer, stop: () => true })).toBe(true);
	});

	it("7p.11 a wrong next under the same index is not asked for again and again", async () => {
		const env = make();
		const zones = {};
		const no = stopper(false);
		const first = ask(env, { zones, stop: no });
		env.calls[0].done(cutAnswer());
		const entry = (await first).entry;
		for (let i = 0; i < 5; i++) expect((await ask(env, { zones, stop: no })).entry).toBe(entry);
		expect(env.calls).toHaveLength(1);
		expect(no.names).toEqual([]);
	});

	it("7p.12 the stop of a query that waits is the one its own lookup uses: a query whose stop says no does not take the stored cut answer", async () => {
		const env = make();
		const stored = ask(env, { zones: {}, stop: () => true });
		env.calls[0].done(cutAnswer());
		await stored;
		const fresh = ask(env, { zones: {}, stop: () => false, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(2);
		env.calls[1].done(good("10.0.10.9"));
		expect((await fresh).entry.answer.next).toBeNull();
	});

	it("7p.13 when its call fails, a query whose stop says no is not given the stale cut answer, and one whose stop says yes is", async () => {
		const env = make();
		const older = {};
		const newer = {};
		const stored = ask(env, { zones: older, stop: () => true });
		env.calls[0].done(cutAnswer());
		await stored;
		// past its lifetime and inside the stale window
		env.clock.advance(3_601_000);
		const same = ask(env, { zones: older, stop: () => true, from: "10.0.10.50" });
		const moved = ask(env, { zones: newer, stop: () => false, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(2);
		env.calls[1].fail("timeout");
		expect((await same).status).toBe("stale");
		expect((await moved).status).toBe("failed");
	});

	it("7p.14 a call that fails replaces an old cut answer that does not hold for its own stop", async () => {
		const env = make();
		const older = {};
		const stored = ask(env, { zones: older, stop: () => true });
		env.calls[0].done(cutAnswer());
		await stored;
		env.clock.advance(3_601_000);
		const moved = ask(env, { zones: {}, stop: () => false });
		expect(env.calls).toHaveLength(2);
		env.calls[1].fail("timeout");
		expect((await moved).status).toBe("failed");
		// the stale copy is gone, whatever index asks for it now
		expect(env.cache.lookup(KEY, { zones: older, stop: () => true })).toMatchObject({ state: "failure" });
	});

	it("7p.15 a stop that throws, met through a query: the stored cut answer is not used, the query asks again, and nothing throws out", async () => {
		const env = make();
		const stored = ask(env, { zones: {}, stop: () => true });
		env.calls[0].done(cutAnswer());
		await stored;
		const broken = stopper("throw");
		const again = ask(env, { zones: {}, stop: broken, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(2);
		env.calls[1].done(good("10.0.10.9"));
		expect((await again).entry.answer.next).toBeNull();
		expect(env.stats.fault).toBe(0);
	});

	it("7p.16 a query with no stop does not vouch for the cut: the next query under the same index still asks its own stop", () => {
		const env = make();
		const entry = store(env, {}, { asked: [{ host: "ns1.lan.example.com.", from: null, said: "10.0.10.53" }] });
		const zones = {};
		const no = stopper(false);
		expect(env.cache.check(entry, { zones, address: inside })).toBe(true);
		expect(env.cache.check(entry, { zones, address: inside, stop: no })).toBe(false);
		expect(no.names).toEqual([CUT]);
	});
});
