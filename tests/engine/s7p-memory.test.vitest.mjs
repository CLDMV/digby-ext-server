/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7p-memory.test.vitest.mjs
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
 * @fileoverview Slice S7p of CLDMV/digby#13, MEDIUM 4 of the S7 design review: `checked` still reads as the index but is held only through a `WeakRef`, and nothing else in the cache
 * or in a finished call keeps a zones index alive. The rows make real garbage collections, the way the S5 rows of the cache do
 * (`--expose-gc` is switched on at run time and read from a new context), and ask the `WeakRef`s of the indexes they made. A control
 * row holds one index on purpose and finds it alive. No sleeps: the clock stand-in, and one turn of the event loop before each collection.
 */

import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, ask, cacheKey, good, make } from "../helpers/miss-env.mjs";

const HOST = "ns1.lan.example.com.";
const INFO = (name) => ({ name, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false });
const keyOf = (name) => cacheKey({ view: "lan", lan: true, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name });
/** A zones index of some weight, and a weak reference to it. */
const index = (refs) => {
	const zones = { payload: new Array(20_000).fill(7) };
	refs.push(new WeakRef(zones));
	return zones;
};
const alive = (refs) => refs.filter((ref) => ref.deref() !== undefined).length;
async function collect() {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc");
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setImmediate(resolve));
		gc();
	}
}

describe("S7p nothing keeps a zones index alive (MEDIUM 4)", () => {
	it("7p.30 `checked` reads as the index the call began with and is held weakly, and is null when there was none", () => {
		const env = make();
		const zones = {};
		const put = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked: null, zones });
		expect(put.ref).toBeInstanceOf(WeakRef);
		expect(put.checked).toBe(zones);
		expect(env.cache.put(keyOf("b.example.net."), INFO("b.example.net."), good("10.0.10.8", 60, "b.example.net."), { asked: null }).checked).toBeNull();
		expect(env.cache.put(keyOf("c.example.net."), INFO("c.example.net."), good("10.0.10.9", 60, "c.example.net."), { asked: null, zones: null }).checked).toBeNull();
		expect(env.cache.transient(INFO(NAME), good(), { asked: null, zones }).checked).toBe(zones);
		expect(env.cache.fail("d.example.net.", INFO("d.example.net."), null, { asked: null, zones }).checked).toBe(zones);
		// a pass under another index is remembered the same way
		const asked = [{ host: HOST, from: null, said: "" }];
		const entry = env.cache.put(keyOf("e.example.net."), INFO("e.example.net."), good("10.0.10.7", 60, "e.example.net."), { asked, zones });
		const other = {};
		expect(env.cache.check(entry, { zones: other, address: () => ({ addresses: [] }) })).toBe(true);
		expect(entry.ref).toBeInstanceOf(WeakRef);
		expect(entry.checked).toBe(other);
	});

	it("7p.36 a copy of an entry does not carry the index, and a plain part with its own `checked` is checked by it", () => {
		const env = make();
		const zones = {};
		const asked = [{ host: HOST, from: null, said: "" }];
		const entry = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked, zones });
		expect({ ...entry }.checked).toBeUndefined();
		expect(Object.keys(entry)).not.toContain("checked");
		let n = 0;
		const address = () => (n++, { addresses: [] });
		expect(env.cache.check({ asked, checked: zones }, { zones, address })).toBe(true);
		expect(n).toBe(0);
		expect(env.cache.check({ asked, checked: {} }, { zones, address })).toBe(true);
		expect(n).toBe(1);
	});

	it("7p.39 an entry checked against 50 other indexes in turn keeps none of them", async () => {
		const env = make();
		const refs = [];
		const asked = [{ host: HOST, from: null, said: "" }];
		const entry = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked, zones: index(refs) });
		const address = () => ({ addresses: [] });
		for (let i = 0; i < 50; i++) expect(env.cache.check(entry, { zones: index(refs), address })).toBe(true);
		await collect();
		expect(alive(refs)).toBe(0);
		expect(entry.checked).toBeNull();
	});

	it("7p.38 an entry with no index is not taken for one checked against null zones: address is still asked", () => {
		const env = make();
		const asked = [{ host: HOST, from: null, said: "10.0.10.53" }];
		const entry = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked });
		expect(entry.checked).toBeNull();
		expect(env.cache.check(entry, { zones: null, address: () => ({ addresses: [] }) })).toBe(false);
		expect(env.cache.check(entry, { zones: null, address: () => ({ addresses: ["10.0.10.53"] }) })).toBe(true);
	});

	it("7p.37 a check under the index the entry has is no new WeakRef, and only a changed index makes one", () => {
		const env = make();
		const zones = {};
		const asked = [{ host: HOST, from: null, said: "" }];
		const entry = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked, zones });
		const address = () => ({ addresses: [] });
		const Real = globalThis.WeakRef;
		let made = 0;
		globalThis.WeakRef = class extends Real {
			constructor(target) {
				super(target);
				made++;
			}
		};
		try {
			for (let i = 0; i < 100; i++) expect(env.cache.check(entry, { zones, address })).toBe(true);
			expect(made).toBe(0);
			const other = {};
			for (let i = 0; i < 100; i++) expect(env.cache.check(entry, { zones: other, address })).toBe(true);
			expect(made).toBe(1);
			expect(entry.checked).toBe(other);
			// the setter itself makes none when the index is the one it has
			entry.checked = other;
			entry.checked = other;
			expect(made).toBe(1);
			entry.checked = zones;
			expect(made).toBe(2);
		} finally {
			globalThis.WeakRef = Real;
		}
	});

	it("7p.31 100 pushes of a zone with an outside answer stored after each: the old indexes go, the answers stay", async () => {
		const env = make();
		const refs = [];
		for (let v = 0; v < 100; v++) {
			const name = `w${v}.example.net.`;
			env.cache.put(keyOf(name), INFO(name), good("10.0.10.7", 3600, name), { asked: null, zones: index(refs) });
		}
		await collect();
		expect(alive(refs)).toBe(0);
		expect(env.cache.size().entries).toBe(100);
		expect(env.cache.fresh(keyOf("w5.example.net."))).not.toBeNull();
	});

	it("7p.32 control: an index the test holds stays alive, and its entry still holds for it without asking", async () => {
		const env = make();
		const refs = [];
		const kept = index(refs);
		const entry = env.cache.put(keyOf(NAME), INFO(NAME), good(), { asked: [{ host: HOST, from: null, said: "" }], zones: kept });
		for (let v = 0; v < 10; v++) env.cache.put(keyOf(`w${v}.example.net.`), INFO(`w${v}.example.net.`), good("10.0.10.7", 3600, `w${v}.example.net.`), { asked: null, zones: index(refs) });
		await collect();
		expect(alive(refs)).toBe(1);
		expect(refs[0].deref()).toBe(kept);
		let asked = 0;
		expect(env.cache.check(entry, { zones: kept, address: () => (asked++, null) })).toBe(true);
		expect(asked).toBe(0);
	});

	it("7p.33 finished calls keep none: an answer, a failure, a joined call, a call that lost its place, a deadline", async () => {
		const env = make();
		const refs = [];
		const run = async (how, n) => {
			const zones = index(refs);
			// the closures of `address` and `stop` hold the index, as the engine's do
			const address = () => (zones.payload.length > 0 ? { addresses: [] } : null);
			const stop = (name) => zones.payload.length > 0 && name === "h.lan.example.com.";
			const name = `m${n}.example.net.`;
			const pending = ask(env, { name, zones, address, stop, from: "10.0.10.50" });
			env.calls[0].options.address(HOST, null);
			if (how === "joined") {
				const second = index(refs);
				const joined = ask(env, { name, zones: second, address: () => (second.payload.length > 0 ? { addresses: [] } : null), stop: () => second.payload.length > 0, from: "10.0.10.51" });
				env.calls[0].done(good("10.0.10.7", 60, name));
				await Promise.all([pending, joined]);
			} else if (how === "fail") {
				env.calls[0].fail("timeout");
				await pending;
			} else if (how === "lost") {
				env.miss.flush({ name });
				env.calls[0].done(good("10.0.10.7", 60, name));
				await pending;
			} else if (how === "deadline") {
				env.clock.advance(env.policy.pending.deadline + 1);
				await pending;
			} else {
				env.calls[0].done(good("10.0.10.7", 60, name));
				await pending;
			}
			// the stand-in resolver's own list of open calls holds each call's options; that is the test's, not the engine's
			env.calls.length = 0;
		};
		const ways = ["ok", "fail", "joined", "lost", "deadline"];
		for (let i = 0; i < 20; i++) await run(ways[i % ways.length], i);
		expect(refs.length).toBe(24);
		await collect();
		expect(alive(refs)).toBe(0);
		expect(env.miss.size()).toMatchObject({ calls: 0, open: 0, waiting: 0 });
	});

	it("7p.34 a call that is still open holds its index, and lets it go when it ends", async () => {
		const env = make();
		const refs = [];
		const start = () => {
			const zones = index(refs);
			return ask(env, { zones, address: () => (zones.payload.length > 0 ? { addresses: [] } : null), stop: () => zones.payload.length > 0 });
		};
		const pending = start();
		await collect();
		expect(alive(refs)).toBe(1);
		env.calls[0].done(good());
		await pending;
		env.calls.length = 0;
		await collect();
		expect(alive(refs)).toBe(0);
	});
});
