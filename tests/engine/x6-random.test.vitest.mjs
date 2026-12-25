/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x6-random.test.vitest.mjs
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
 * @fileoverview The random run of early refresh (CLDMV/digby#112): 300 seeds of clients inside and outside asking for names
 * with different lives, servers that fail for a while, zones and settings that change, each played with and without early
 * refresh against a model of what every client has to get.
 */

import { describe, expect, it, vi } from "vitest";

import { edns, env, hosted, reject } from "../helpers/s7b-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { host, indexOf, part, recA, routed } from "../helpers/s3-zones.mjs";

const seen = vi.hoisted(() => ({ misses: null, refresh: null }));

vi.mock("../../src/lib/engine/miss.mjs", async (original) => {
	const real = await original();
	return {
		...real,
		createMiss(options) {
			const misses = real.createMiss(options);
			seen.misses = misses;
			return {
				...misses,
				refresh(args) {
					misses.refresh(args);
					seen.refresh?.(args);
				}
			};
		}
	};
});

const NAMES = [...Array.from({ length: 13 }, (_, i) => `n${i}.example.net.`), "www.corp.example.com."];
const inside = { view: "lan", recursion: true, internal: false, isLan: true };
const trusted = { view: "lan", recursion: true, internal: true, isLan: true };
const outside = { view: "guest", recursion: true, internal: false, isLan: false };
const views = Object.freeze({ version: 1, classify: (address) => (address.startsWith("10.0.11.") ? outside : address.startsWith("10.0.13.") ? trusted : inside) });
const CLIENTS = ["10.0.10.50", "10.0.10.51", "10.0.11.50", "10.0.11.51", "10.0.13.50"];

/** The zones there can be: the forward zone, and primary zones over some of the names. */
const COVERS = [[], [0], [1, 2], [0, 3]];
const INDEXES = COVERS.map((covers) => indexOf([routed("corp.example.com.", "forward", { views: ["lan", "guest"] }), ...covers.map((k) => hosted(NAMES[k], { [NAMES[k]]: host(`10.0.99.${k}`) }))]));

/** What one seed does, the same with and without early refresh. */
function script(seed) {
	const random = seeded(seed);
	const drawn = [];
	const next = () => {
		const value = random();
		drawn.push(value);
		return value;
	};
	const pick = (n) => Math.floor(next() * n);
	const ttls = NAMES.map(() => [9, 12, 20, 40, 100][pick(5)]);
	const failing = seed % 2 === 0;
	const steps = Array.from({ length: 120 }, () => ({
		advance: next() < 0.1 ? 2000 + pick(15000) : pick(1500),
		// most questions are for few names, so that some become popular
		name: next() < 0.75 ? pick(3) : pick(NAMES.length),
		client: pick(CLIENTS.length),
		dnssec: next() < 0.1,
		zones: next() < 0.04 ? pick(INDEXES.length) : null,
		stale: next() < 0.03,
		down: failing && next() < 0.2,
		hold: next() < 0.5
	}));
	return { ttls, steps, failing, repeated: drawn.length - new Set(drawn).size };
}

/**
 * Play a script.
 * @param {object} plan - from `script`
 * @param {boolean} early - with early refresh
 * @param {"expiry"|"records"|null} [fault] - a mistake put in on purpose, which the run has to find
 */
async function play(plan, early, fault = null) {
	const problems = [];
	const replies = [];
	const born = new Map();
	const counts = { refreshes: 0, held: 0, joined: 0, stale: 0 };
	let down = false;
	let asking = null;
	let api = null;
	const policy = (stale) => ({ rrl: { rate: 0 }, prefetch: { enabled: early }, stale: { enabled: stale } });
	const answers = (question, options, n, begun) => {
		if (down) throw reject("unreachable");
		let k = NAMES.indexOf(question.name);
		const ttl = plan.ttls[k];
		if (fault === "records" && begun.refresh) k += 100;
		const address = `10.${k}.${(options.view === "guest" ? 2 : 1) + (options.dnssec.wanted ? 4 : 0)}.${n % 250}`;
		born.set(address, { until: api.clock.now() + ttl * 1000 - (fault === "expiry" ? 5000 : 0), life: ttl * 1000 });
		return part({ answers: [recA(question.name, address, ttl)] });
	};
	api = await env({ views, index: INDEXES[0], policy: policy(true), answers, begin: () => ({ refresh: false, at: 0 }) });
	let stale = true;

	const check = (holds, what) => {
		if (!holds) problems.push(what);
	};
	seen.refresh = (args) => {
		const call = api.calls.at(-1);
		if (call === undefined || call.begun.at !== 0 || call.question.name !== args.question.name) return;
		// a call that has just begun under `refresh`
		call.begun.at = api.clock.now();
		call.begun.refresh = true;
		call.begun.by = args.client;
		counts.refreshes++;
		check(early, "a refresh with early refresh off");
		check(asking !== null && args.question.name === NAMES[asking.name] && args.client.address === CLIENTS[asking.client], "a refresh nobody asked for");
		const last = api.channel.sent.length > asking.before ? api.last() : null;
		check(last !== null, "a refresh before the reply");
		const had = born.get(last?.answers[0]?.split(" ").at(-1));
		check(had !== undefined && had.life >= 10_000 && had.until - api.clock.now() <= Math.max(had.life / 10, 5000), "a refresh of an answer that has time left");
		const running = api.calls.filter((other) => other.begun.refresh && !other.begun.over);
		check(seen.misses.size().refresh.calls <= 50 && running.length <= 50, "more than 50 refreshes");
		check(args.client.internal || running.filter((other) => other.begun.by.address === args.client.address).length <= 10, "more than 10 refreshes for one network");
	};
	const release = async (match) => {
		await api.release((call) => {
			if (!match(call)) return false;
			call.begun.over = true;
			return true;
		});
	};
	// every call but a refresh is marked when it is first seen, so `begun.at` 0 means "new"
	const mark = () => {
		for (const call of api.calls) if (call.begun.at === 0) call.begun.at = -1;
	};

	for (const step of plan.steps) {
		asking = null;
		down = step.down;
		// a held refresh is ended before its deadline
		if (api.calls.some((call) => call.begun.refresh && !call.begun.over && api.clock.now() + step.advance - call.begun.at >= 3500)) await release(() => true);
		api.clock.advance(step.advance);
		if (step.zones !== null) api.push(INDEXES[step.zones]);
		if (step.stale) api.engine.configure(policy((stale = !stale)));
		const covers = COVERS[INDEXES.indexOf(api.snap.zones)];
		asking = { ...step, before: api.channel.sent.length };
		mark();
		api.ask({ name: NAMES[step.name], edns: edns({ dnssecOk: step.dnssec }) }, { address: CLIENTS[step.client], port: 40000 });
		await release((call) => !call.begun.refresh && !call.begun.over);
		if (api.channel.sent.length === asking.before) {
			counts.joined++;
			await release((call) => !call.begun.over);
		}
		if (!step.hold) await release((call) => !call.begun.over);
		else counts.held += api.calls.filter((call) => call.begun.refresh && !call.begun.over).length;
		check(api.channel.sent.length === asking.before + 1, "not one reply for one question");

		const reply = api.last();
		const address = reply.answers[0]?.split(" ").at(-1) ?? null;
		const rights = (step.client === 2 || step.client === 3 ? 2 : 1) + (step.dnssec ? 4 : 0);
		const truth = covers.includes(step.name) ? `10.0.99.${step.name}` : `10.${step.name}.${rights}.`;
		if (address !== null) {
			check(covers.includes(step.name) ? address === truth : address.startsWith(truth), `records: ${address} for ${truth}`);
			if (!covers.includes(step.name)) {
				const had = born.get(address);
				const ttl = Number(reply.answers[0].split(" ")[1]);
				if (reply.error.includes(3)) counts.stale++;
				else check(had !== undefined && api.clock.now() < had.until && ttl * 1000 <= had.until - api.clock.now(), "an answer used after its end");
			}
		} else check(down || plan.failing, "no records although no server failed");
		replies.push(`${reply.rcode} ${covers.includes(step.name) ? address : (address?.split(".").slice(0, 3).join(".") ?? "-")}`);
	}
	asking = null;
	down = false;
	await release((call) => !call.begun.over);
	const size = seen.misses.size();
	check([...Object.values({ ...size, refresh: 0 }), ...Object.values(size.refresh)].every((count) => count === 0) && api.counters().pending.now === 0, `counts at the end: ${JSON.stringify(size)}`);
	check(api.counters().fault === 0, "a fault");
	const prefetch = api.counters().prefetch;
	check(prefetch.started === counts.refreshes, `started ${prefetch.started}, seen ${counts.refreshes}`);
	seen.refresh = null;
	api.engine.close();
	return { problems, replies, counts, failed: prefetch.failed };
}

describe("early refresh against a model", () => {
	it("300 seeds: the same records with and without it, none past its end, nothing left counted", async () => {
		const total = { refreshes: 0, held: 0, joined: 0, stale: 0, failed: 0 };
		const different = new Set();
		let compared = 0;
		for (let seed = 1; seed <= 300; seed++) {
			const plan = script(seed);
			// two equal numbers among a thousand of 32 bits happen by chance; a generator that repeats gives many
			expect(plan.repeated, `seed ${seed}: the generator repeats`).toBeLessThan(3);
			const early = await play(plan, true);
			const without = await play(plan, false);
			expect(early.problems, `seed ${seed} with`).toEqual([]);
			expect(without.problems, `seed ${seed} without`).toEqual([]);
			if (!plan.failing) {
				compared++;
				expect(early.replies, `seed ${seed}`).toEqual(without.replies);
			}
			for (const key of Object.keys(early.counts)) total[key] += early.counts[key];
			total.failed += early.failed;
			different.add(early.replies.join());
		}
		console.log(`x6 random: ${different.size} different runs, ${compared} compared reply by reply, ${JSON.stringify(total)}`);
		expect(different.size).toBe(300);
		expect(total.refreshes).toBeGreaterThan(300);
		for (const key of ["held", "joined", "stale", "failed"]) expect(total[key], key).toBeGreaterThan(0);
	}, 300_000);

	for (const [fault, found] of [
		["expiry", "an answer used after its end"],
		["records", "records:"]
	]) {
		it(`the run finds a mistake put in on purpose: ${fault}`, async () => {
			const problems = [];
			for (let seed = 1; seed <= 20; seed += 2) problems.push(...(await play(script(seed), true, fault)).problems);
			expect(problems.some((problem) => problem.startsWith(found))).toBe(true);
		});
	}
});
