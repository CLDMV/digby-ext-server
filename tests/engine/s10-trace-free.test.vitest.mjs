/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s10-trace-free.test.vitest.mjs
 *	@Date: 2026-12-25T20:32:49-08:00 (1798259569)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:32:49-08:00 (1798259569)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A lookup leaves no trace (CLDMV/digby#13, slice S10, row 10.3): not in the counters, the limits, the memory and its
 * order, the calls under way, the classified clients or the timers, and no client's question finds what it asked.
 */

import { describe, expect, it } from "vitest";
import { down, hosted, plain, short } from "../helpers/s7b-env.mjs";
import { alias, host, part, recA } from "../helpers/s3-zones.mjs";
import { A, APP, line, looked, named, question, world } from "../helpers/s10-env.mjs";

const OWN = "h.example.com.";
const ZONES = [hosted("example.com.", { [OWN]: host("10.0.10.20"), "out.example.com.": alias(APP) })];
const LIMITED = { rrl: { rate: 5, window: 1 } };

/** Everything a client's question could be changed by. */
const kept = (api) => ({ status: api.engine.status(), dump: api.engine.cache.dump({ limit: 1000 }), timers: api.clock.pending() });

/** What public DNS says in these rows. */
const answers = (q) => {
	if (q.name.startsWith("fail")) return down();
	if (q.name.startsWith("old")) return part({ answers: [recA(q.name, "203.0.113.8", 1)] });
	return plain(q);
};
/** Asks `address` something it can't read, which is a fault counted by whoever asked. */
const begin = (q, options) => {
	if (q.name.startsWith("odd") && options.isolated) options.address(123, null);
};

/** An engine with something of each kind in its memory. */
async function filled() {
	const api = await world({ zones: ZONES, answers, begin, policy: LIMITED });
	for (const name of [OWN, APP, "old.example.net.", "fail.example.net."]) await api.answer({ name }, { address: "10.0.10.7", port: 40000 });
	api.clock.advance(2000);
	return api;
}

/** How many of 20 questions from one address are answered. */
async function burst(api) {
	const before = api.channel.sent.length;
	for (let i = 0; i < 20; i++) api.ask({ name: OWN });
	await api.pump();
	return api.channel.sent.length - before;
}

describe("lookup leaves nothing behind", () => {
	it("leaves the counters, the memory, the calls, the timers and the limits as they were, after 100 of every kind", async () => {
		const api = await filled();
		const other = await filled();
		const before = kept(api);
		const made = api.calls.length;
		const names = [OWN, "out.example.com.", APP, "old.example.net.", "fail.example.net.", "unknown.example.net.", "odd1.example.net.", "odd2.example.net.", "nothere.example.com.", "h.example.com."];
		for (let i = 0; i < 100; i++) await looked(api, { name: names[i % names.length], client: Math.floor(i / names.length) % 2 === 0 ? "10.0.10.50" : "10.0.11.50" });
		expect(kept(api)).toEqual(before);
		expect(api.calls.slice(made).every((call) => call.options.isolated === true)).toBe(true);
		expect(api.calls.length).toBeGreaterThan(made);
		const limit = await burst(other);
		expect(limit).toBeLessThan(20);
		for (let i = 0; i < 100; i++) await looked(api, { name: OWN });
		expect(await burst(api)).toBe(limit);
	});

	it("does not mark an entry as just used: the one it looked at still goes first", async () => {
		const big = (q) => part({ answers: Array.from({ length: 200 }, (_, i) => recA(q.name, `10.0.20.${i}`)) });
		const api = await world({ answers: big, policy: { rrl: { rate: 0 }, cache: { size: 1024 * 1024 } } });
		const entries = () => api.engine.status().cache.entries;
		await api.answer({ name: "first.example.net." });
		await api.answer({ name: "second.example.net." });
		await looked(api, { name: "first.example.net." });
		let held = entries();
		for (let i = 0; i < 2000; i++) {
			await api.answer({ name: `n${i}.example.net.` });
			if (entries() <= held) break;
			held = entries();
		}
		const names = api.engine.cache.dump({ limit: 1000 }).entries.map((entry) => entry.name);
		expect([names.includes("first.example.net."), names.includes("second.example.net.")]).toEqual([false, true]);
	});

	it("counts no use of an entry, so an entry near its end is not asked again for it", async () => {
		const api = await world();
		await api.answer({ name: APP });
		await api.answer({ name: APP });
		api.clock.advance(285_000);
		for (let i = 0; i < 5; i++) await looked(api);
		await api.answer({ name: APP });
		expect(api.calls).toHaveLength(1);
		// the third use by a client is what asks again
		await api.answer({ name: APP });
		expect(api.calls).toHaveLength(2);
	});

	it("keeps no classified client: the client's own question is classified afresh", async () => {
		const seen = [];
		const api = await world({ zones: ZONES, views: named({ seen }) });
		await looked(api, { name: OWN });
		await api.answer({ name: OWN });
		expect(seen).toEqual(["10.0.10.50", "10.0.10.50"]);
	});

	it("stores nothing, so the client that asks next makes a call of its own, and that answer is kept", async () => {
		const api = await world();
		expect(line(await looked(api))).toBe("0 [] 203.0.113.7");
		expect(api.engine.cache.dump().entries).toEqual([]);
		expect(short(await api.answer({ name: APP }))).toBe("0 [] 203.0.113.7");
		expect(api.calls.map((call) => call.options.isolated)).toEqual([true, false]);
		expect(api.engine.cache.dump().entries).toHaveLength(1);
	});

	it("is not joined by the client that asks while it waits", async () => {
		const api = await world();
		const out = api.engine.lookup(question());
		api.ask({ name: APP });
		expect(api.calls).toHaveLength(2);
		await api.pump();
		await out;
		expect(api.engine.cache.dump().entries).toHaveLength(1);
	});

	it("says SERVFAIL for an answer that is too large or can't be put into octets, and counts neither", async () => {
		const large = (q) => part({ answers: Array.from({ length: 5000 }, (_, i) => recA(q.name, `10.0.${i >> 8}.${i & 255}`, 1)) });
		const broken = (q) => part({ answers: [recA(q.name, "not an address", 1)] });
		for (const give of [large, broken]) {
			const api = await world({ answers: give });
			const before = kept(api);
			const reply = await looked(api);
			expect([reply.rcode, reply.answers, reply.authorities, reply.source]).toEqual([2, [], [], "none"]);
			expect(kept(api)).toEqual(before);
			// and with an expired copy of it in the memory
			await api.answer({ name: APP });
			api.clock.advance(2000);
			const full = kept(api);
			expect((await looked(api)).rcode).toBe(2);
			expect(kept(api)).toEqual(full);
		}
	});

	it("dumps the whole page where one record can't be written out", async () => {
		const api = await world({ answers: (q) => (q.name === APP ? part({ answers: [recA(q.name, "not an address"), recA(q.name, "203.0.113.9")] }) : plain(q)) });
		await api.answer({ name: APP });
		await api.answer({ name: "after.example.net." });
		const { entries, next } = api.engine.cache.dump();
		expect(entries.map((entry) => entry.records)).toEqual([["; a record that can't be written out", "www.example.net. 300 IN A 203.0.113.9"], ["after.example.net. 300 IN A 203.0.113.7"]]);
		expect(next).toBe(null);
	});
});
