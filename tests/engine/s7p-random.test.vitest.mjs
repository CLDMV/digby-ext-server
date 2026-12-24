/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7p-random.test.vitest.mjs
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
 * @fileoverview Slice S7p of CLDMV/digby#13: the random run. Worlds are zones indexes that name what `address` says for four hosts and
 * which cut targets are ours. Six questions are answered by a resolver stand-in that is a pure function of the world its call began
 * under, asking `address` for some hosts and cutting an alias at `next` when `stop` says the target is ours. Queries come under
 * many worlds, some of them joining a call that began under another. The reference is written apart from the cache: "a stored answer
 * is used only if every host it asked for and its `next` give the same under the index of now". Every answer the cache lets through
 * must be the answer a fresh call would get under the world of now (apart from an uncut alias that now leads into a zone of ours: the
 * walk of a part cuts that one, not the cache), and `check`, `fresh` and `lookup` must agree with the reference.
 * Three faults are built in (a caller that drops `stop`, one that inverts it, one that asks the address of an older world), and the
 * run must find each. The generator is mulberry32; the run checks that none of its draws repeats and prints how many different cases it met.
 */

import { describe, expect, it } from "vitest";
import { CLASS, TYPE, ask, cacheKey, make, settled } from "../helpers/miss-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";

const SEEDS = 40;
const STEPS = 250;
const HOSTS = ["h0.lan.example.com.", "h1.lan.example.com.", "h2.lan.example.com.", "h3.lan.example.com."];
const TARGETS = ["t0.lan.example.com.", "t1.lan.example.com."];
const SAYINGS = [[], ["10.0.10.1"], ["10.0.10.2"], ["10.0.10.1", "10.0.10.2"]];
/** What each question asks `address` for, and which target its alias leads to (null: no alias). */
const QUESTIONS = [
	{ hosts: [0], target: null },
	{ hosts: [0, 1], target: null },
	{ hosts: [1, 2], target: null },
	{ hosts: [], target: 0 },
	{ hosts: [3], target: 1 },
	{ hosts: [], target: null }
];
const nameOf = (i) => `q${i}.example.net.`;
const keyOf = (i) => cacheKey({ view: "lan", lan: true, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name: nameOf(i) });
const sayOf = (result) => [...result.addresses].sort().join(",");
const cname = (name, target) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl: 3600, data: { target } });
const addressOf = (world) => (host) => ({ addresses: world.hosts[host] });
const stopOf = (world) => (name) => world.ours.has(name);

/** The resolver stand-in: a pure function of what `address` and `stop` say. `trace` is what it asked, for the reference. */
function answerOf(address, stop, i) {
	const { hosts, target } = QUESTIONS[i];
	const trace = hosts.map((h) => ({ host: HOSTS[h], said: sayOf(address(HOSTS[h], null)) }));
	let sum = i;
	for (const line of trace) for (const ch of line.said) sum += ch.charCodeAt(0);
	const ip = `10.0.${sum % 250}.${i + 1}`;
	const name = nameOf(i);
	const a = (owner) => ({ name: owner, type: TYPE.A, class: CLASS.IN, ttl: 3600, data: { address: ip } });
	if (target === null) return { rcode: 0, answers: [a(name)], authorities: [], authenticated: false, next: null, trace };
	const to = TARGETS[target];
	if (stop(to)) return { rcode: 0, answers: [cname(name, to)], authorities: [], authenticated: false, next: to, trace };
	return { rcode: 0, answers: [cname(name, to), a(to)], authorities: [], authenticated: false, next: null, trace };
}
/** The reference. */
const refHolds = (trace, next, world) => trace.every((line) => sayOf(addressOf(world)(line.host)) === line.said) && (next === null || world.ours.has(next));
const bare = ({ trace, ...answer }) => answer;

/** One run of one seed. `fault` changes only what the test hands to the cache's own `check`, `fresh` and `lookup`. */
async function run(seed, fault) {
	const draws = new Set();
	let count = 0;
	const rng = seeded(seed);
	const next = () => {
		const v = rng();
		count++;
		draws.add(v);
		return v;
	};
	const pick = (n) => Math.floor(next() * n);
	let ids = 0;
	const fresh = () => {
		const hosts = {};
		for (const h of HOSTS) hosts[h] = SAYINGS[pick(SAYINGS.length)];
		const ours = new Set(TARGETS.filter(() => next() < 0.5));
		return { id: ++ids, hosts, ours };
	};
	const derive = (from) => {
		const hosts = { ...from.hosts };
		const ours = new Set(from.ours);
		for (let k = pick(3); k > 0; k--) {
			if (next() < 0.5) hosts[HOSTS[pick(HOSTS.length)]] = SAYINGS[pick(SAYINGS.length)];
			else {
				const t = TARGETS[pick(TARGETS.length)];
				if (ours.has(t)) ours.delete(t);
				else ours.add(t);
			}
		}
		return { id: ++ids, hosts, ours };
	};
	const pool = [fresh(), fresh(), fresh()];
	const env = make();
	const model = new Map();
	const out = { violations: 0, queries: 0, cases: new Set(), cutStored: 0, cutRefused: 0, used: 0, refused: 0, joined: 0, hits: 0 };
	/** What the test hands to the cache for a world, under the fault being shown. */
	const context = (world, older) => {
		const real = stopOf(world);
		let stop = real;
		let address = addressOf(world);
		if (fault === "stop dropped") stop = undefined;
		if (fault === "stop inverted") stop = (name) => !real(name);
		if (fault === "old address") address = addressOf(older);
		return { zones: world, address, stop };
	};
	const judge = (res, world, i, older, started) => {
		if (res.status !== "ok") {
			out.violations++;
			return;
		}
		const entry = res.entry;
		const want = refHolds(entry.answer.trace, entry.answer.next, world);
		const used = env.cache.check(entry, context(world, older));
		if (used !== want) out.violations++;
		out.cases.add(`${i}|${started.id}|${world.id}|${want}`);
		if (want) {
			out.used++;
			// an uncut answer whose alias leads into a zone of ours now is cut by the walk of the part (answer.mjs), not by the cache
			const target = QUESTIONS[i].target;
			const walked = entry.answer.next === null && target !== null && world.ours.has(TARGETS[target]);
			if (!walked && JSON.stringify(bare(entry.answer)) !== JSON.stringify(bare(answerOf(addressOf(world), stopOf(world), i)))) out.violations++;
		} else {
			out.refused++;
			if (entry.answer.next !== null) out.cutRefused++;
		}
	};
	for (let step = 0; step < STEPS; step++) {
		const i = pick(QUESTIONS.length);
		const roll = next();
		const world = roll < 0.55 ? pool[pick(pool.length)] : derive(pool[pick(pool.length)]);
		if (roll >= 0.55) pool.push(world);
		const older = pool[pick(pool.length)];
		out.queries++;
		// what the cache says about the stored answer under this world, read without touching it, against the reference
		const stored = model.get(i) ?? null;
		const peek = env.cache.lookup(keyOf(i), { ...context(world, older), touch: false });
		if ((peek !== null && peek.state === "fresh") !== (stored !== null && refHolds(stored.trace, stored.next, world))) out.violations++;
		const before = env.calls.length;
		const mine = ask(env, { name: nameOf(i), zones: world, address: addressOf(world), stop: stopOf(world), from: "10.0.10.50" });
		await settled();
		let other = null;
		let otherWorld = null;
		if (env.calls.length > before) {
			if (next() < 0.3) {
				otherWorld = pool[pick(pool.length)];
				other = ask(env, { name: nameOf(i), zones: otherWorld, address: addressOf(otherWorld), stop: stopOf(otherWorld), from: "10.0.10.51" });
				out.joined++;
				expect(env.calls).toHaveLength(before + 1);
			}
			const call = env.calls.at(-1);
			const answer = answerOf(call.options.address, call.options.stop, i);
			if (answer.next !== null) out.cutStored++;
			call.done(answer);
			model.set(i, { trace: answer.trace, next: answer.next });
		} else out.hits++;
		const result = await mine;
		judge(result, world, i, older, world);
		if (other !== null) judge(await other, otherWorld, i, older, world);
		env.calls.length = 0;
	}
	return { out, draws: draws.size, count };
}

describe("S7p the random run: a stored answer is used only while what it asked and its next still say the same", () => {
	it("7p.R random: no wrong answer used, no disagreement with the reference, every fault found", async () => {
		const cases = new Set();
		const found = { "stop dropped": 0, "stop inverted": 0, "old address": 0 };
		let queries = 0;
		let steps = 0;
		let cutStored = 0;
		let cutRefused = 0;
		let used = 0;
		let refused = 0;
		let joined = 0;
		let hits = 0;
		for (let seed = 1; seed <= SEEDS; seed++) {
			const clean = await run(seed, null);
			// the generator gives a different number at every draw of this run
			expect(clean.draws).toBe(clean.count);
			expect(clean.out.violations, `seed ${seed}`).toBe(0);
			for (const c of clean.out.cases) cases.add(`${seed}|${c}`);
			queries += clean.out.queries;
			steps += STEPS;
			cutStored += clean.out.cutStored;
			cutRefused += clean.out.cutRefused;
			used += clean.out.used;
			refused += clean.out.refused;
			joined += clean.out.joined;
			hits += clean.out.hits;
			for (const fault of Object.keys(found)) if ((await run(seed, fault)).out.violations > 0) found[fault]++;
		}
		console.log(
			`7p.R random: ${SEEDS} seeds, ${steps} steps, ${queries} queries, ${cases.size} different cases; cut answers stored ${cutStored}, refused ${cutRefused}, answers used ${used}, refused ${refused}, joined ${joined}, hits ${hits}; faults found: stop dropped ${found["stop dropped"]} of ${SEEDS}, stop inverted ${found["stop inverted"]} of ${SEEDS}, old address ${found["old address"]} of ${SEEDS}`
		);
		expect(cases.size).toBeGreaterThan(1000);
		for (const n of [cutStored, cutRefused, used, refused, joined, hits]) expect(n).toBeGreaterThan(50);
		for (const fault of Object.keys(found)) expect(found[fault], fault).toBeGreaterThan(SEEDS / 2);
	});
});
