/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/review-random.test.vitest.mjs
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
 * @fileoverview Random runs of the cache and the misses together against what must always hold (seeded, mulberry32).
 */

import { expect, it } from "vitest";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { createMiss } from "../../src/lib/engine/miss.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createClock } from "../helpers/clock.mjs";
import { a, seeded, zeroStats } from "../helpers/reply-fixtures.mjs";

const SOA = { name: "example.net.", type: 6, class: 1, ttl: 30, data: { minimum: 20 } };
it("random: nobody gets another question's answer, and every counter, slot and timer comes back", async () => {
	const cases = new Set();
	const windows = new Set();
	let draws = 0;
	let asked = 0;
	for (let seed = 1; seed <= 24; seed++) {
		const next = seeded(seed * 7919);
		let last = [0, 0];
		const random = (n) => {
			const v = next();
			draws++;
			windows.add(`${last[0]}|${last[1]}|${v}`);
			last = [last[1], v];
			return Math.floor(v * n);
		};
		const stats = zeroStats();
		const clock = createClock();
		const policy = readPolicy({ cache: { size: 1048576 }, stale: { window: 200, wait: [0, 1800, 10000][seed % 3] }, pending: { total: 12, client: 5, internal: 9 } });
		const reply = { body: (question, result) => (result.answers.length > 50 ? null : { bytes: new Uint8Array(60), rcode: result.rcode, records: {} }) };
		const cache = createCache({ clock, policy, reply, format: String, stats });
		const calls = [];
		const resolve = (question, options) => {
			if (random(40) === 0) throw new Error("sync");
			return new Promise((done, reject) => calls.push({ who: options.stop.who, isolated: options.isolated, signal: options.signal, done, reject }));
		};
		const zones = {};
		const miss = createMiss({ stats, clock, timers: clock.timers, policy, cache, resolve });
		let open = 0;
		const bad = [];
		for (let step = 0; step < 1500; step++) {
			const op = random(100);
			if (op < 55) {
				const q = { view: ["lan", "guest"][random(2)], lan: random(2) === 0, route: [null, "z#1"][random(2)], dnssec: random(4) === 0, unchecked: random(4) === 0, type: [1, 28][random(2)], name: `n${random(3)}.example.net.` };
				const who = JSON.stringify(q);
				const isolated = random(6) === 0;
				open++;
				asked++;
				miss.fetch({
					key: cacheKey(q),
					question: { name: q.name, type: q.type, class: 1 },
					route: q.route === null ? null : { id: q.route },
					client: { view: q.view, isLan: q.lan, internal: random(3) === 0, address: `10.0.10.${random(4)}` },
					deadline: clock.now() + [4000, 4000, 700, 0][random(4)],
					stop: Object.assign(() => false, { who }),
					address: () => null,
					isolated,
					strict: 0,
					zones,
					dnssec: { wanted: q.dnssec, unchecked: q.unchecked }
				}).then((result) => {
					open--;
					cases.add(`${isolated}|${result.status}|${result.reason ?? ""}|${result.error?.code ?? ""}|${result.entry?.answer?.kind ?? ""}`);
					const answer = result.entry?.answer;
					if (answer && answer.who !== who) bad.push(`wrong question: ${who} got ${answer.who}`);
					if (answer && answer.isolated && !isolated) bad.push("a client got what an isolated call learnt");
					if (result.status === "ok" && ![0, 3].includes(answer.rcode)) bad.push(`ok with rcode ${answer.rcode}`);
					if (result.status === "stale" && clock.now() < result.entry.expires) bad.push("a fresh entry sent as stale");
					if (result.entry && random(2) === 0) cache.body(result.entry);
				});
			} else if (op < 85) {
				if (calls.length > 0) {
					const call = calls.splice(random(calls.length), 1)[0];
					const kind = random(8);
					const base = { who: call.who, isolated: call.isolated, kind, rcode: 0, answers: [a(JSON.parse(call.who).name, "10.0.10.7", 1 + random(90))], authorities: [], next: null };
					if (kind < 3) call.done(base);
					else if (kind === 3) call.done({ ...base, rcode: 3, answers: [], authorities: [SOA] });
					else if (kind === 4) call.done({ ...base, rcode: 2 });
					else if (kind === 5) call.done({ ...base, answers: Array.from({ length: 60 }, () => a(JSON.parse(call.who).name, "10.0.10.7", 40)) });
					else if (kind === 6) call.done([null, 7, { rcode: 0 }][random(3)]);
					else call.reject(Object.assign(new Error("x"), { code: ["timeout", "read-only", "bogus"][random(3)] }));
				}
			} else if (op < 98) clock.advance([1, 400, 1800, 4000, 30000, 100000][random(6)]);
			else {
				const what = random(2) === 0 ? {} : { name: "n1.example.net." };
				miss.flush(what);
				cache.flush(what);
			}
			for (let i = 0; i < 12; i++) await Promise.resolve();
			if (stats.pending.now !== miss.size().waiting) bad.push("pending.now isn't the number waiting");
			if (miss.size().waiting > 12) bad.push("over pending.total");
			if (miss.size().open > 12) bad.push("over pending.total of open calls");
			if (cache.size().size > 1048576 || cache.size().size < 0) bad.push(`size ${cache.size().size}`);
			if (bad.length > 0) break;
		}
		expect(bad.slice(0, 3), `seed ${seed}`).toEqual([]);
		clock.advance(4000);
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect({ queries: open, timers: clock.pending(), ...miss.size(), now: stats.pending.now }).toEqual({ queries: 0, open: 0, timers: 0, calls: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0, refresh: { calls: 0, starters: 0 }, now: 0 });
		cache.flush();
		expect(cache.size()).toEqual({ entries: 0, size: 0 });
	}
	console.log(`RANDOM ${asked} questions, ${cases.size} different outcomes, ${draws} draws, ${windows.size} different windows of three`);
	expect(cases.size).toBeGreaterThan(20);
	expect(windows.size).toBe(draws);
});
