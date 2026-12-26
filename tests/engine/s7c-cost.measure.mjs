/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7c-cost.measure.mjs
 *	@Date: 2026-12-25T18:00:00-08:00 (1798250400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T18:00:00-08:00 (1798250400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What an answer of the resolver costs from the cache (CLDMV/digby#13, slice S7c, design B4): 100,000 questions over
 * 1,000 names outside our zones, half of them chains of three CNAMEs, each with EDNS and a cookie, with 1,000 hosted zones beside
 * them. A warm-up of two rounds fetches and then makes the bodies. The proof script runs
 * `node tests/engine/s7c-cost.measure.mjs`; it is not a suite row, because timing doesn't belong in the rows. With `base` as its
 * argument it runs on the tree before the slice and only prints.
 *
 * Limits: a mean of 50 us a question, and 5 us for `cache.fresh` with `whole` on a chain of three. Also printed, with no limit: the
 * same with one public zone switched off, where every answer is put together anew.
 */


import * as answering from "../../src/lib/engine/answer.mjs";
import { createCache } from "../../src/lib/engine/cache.mjs";
import { createEngine } from "../../src/lib/engine/engine.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createStats } from "../../src/lib/engine/stats.mjs";
import { stops } from "../../src/lib/engine/zone.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { bytesOf, cookie, edns, LAN } from "../helpers/engine-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { client, host, hosted, indexOf, options, part, recA, recCname } from "../helpers/s3-zones.mjs";
import { createTransport } from "../helpers/transport.mjs";

const ZONES = 1000;
const NAMES = 1000;
const QUERIES = 100_000;
const MEAN = 50;
const WHOLE = 5;
const BASE = process.argv[2] === "base";

const zones = Array.from({ length: ZONES }, (_, z) => hosted(`zone${z}.example.com.`, { [`h.zone${z}.example.com.`]: host("10.0.10.20") }));
const names = Array.from({ length: NAMES }, (_, i) => `w${i}.example.net.`);
/** The resolver's answer: every second name is a chain of three CNAMEs. */
function said(name) {
	const i = Number(name.slice(1, name.indexOf(".")));
	if (i % 2 === 0) return part({ answers: [recA(name, "203.0.113.7", 3600)] });
	const chain = [name, `a.${name}`, `b.${name}`, `c.${name}`];
	return part({ answers: [...chain.slice(0, -1).map((from, j) => recCname(from, chain[j + 1], 3600)), recA(chain[3], "203.0.113.7", 3600)] });
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
let bad = false;
const fail = (why) => {
	console.log(`S7C COST BAD: ${why}`);
	bad = true;
};

async function engineCost(label, disabled, stored) {
	let encodes = 0;
	let calls = 0;
	const surface = new Proxy(wire, {
		get(target, property) {
			if (property !== "encode") return Reflect.get(target, property);
			return (...args) => {
				encodes++;
				return target.encode(...args);
			};
		}
	});
	const clock = createClock();
	const random = seeded(7);
	const snap = { views: Object.freeze({ version: 1, classify: () => LAN }), zones: indexOf(zones, { disabled }) };
	const engine = createEngine({
		wire: surface,
		snapshots: () => snap,
		clock,
		timers: clock.timers,
		random: (n) => Uint8Array.from({ length: n }, () => Math.floor(random() * 256)),
		policy: { rrl: { rate: 0 } },
		resolve: async (question) => {
			calls++;
			return said(question.name);
		}
	});
	const channel = createTransport(engine).udp({ listener: "lan" });
	const source = { address: "10.0.10.50", port: 40000 };
	const to = { address: "10.0.10.11", port: 53 };
	const queries = names.map((name, i) => bytesOf({ name, id: i, edns: edns({ options: [cookie(new Uint8Array(8).fill(i & 255))] }) }));

	// warm: the first round fetches, the second makes each body and compiles the code
	for (let round = 0; round < 2; round++) {
		for (const q of queries) {
			channel.raw(q, source, to);
			for (let i = 0; i < 3; i++) await tick();
		}
	}
	if (calls !== NAMES || channel.sent.length !== 2 * NAMES) fail(`${label}: warm-up made ${calls} calls and ${channel.sent.length} replies`);
	channel.sent.length = 0;

	const before = { encodes, calls, cache: engine.status().counters.source.cache };
	const samples = new Float64Array(QUERIES);
	let replies = 0;
	for (let i = 0; i < QUERIES; i++) {
		const q = queries[i % queries.length];
		const t0 = performance.now();
		channel.raw(q, source, to);
		samples[i] = performance.now() - t0;
		replies += channel.sent.length;
		channel.sent.length = 0;
	}
	samples.sort();
	const mean = (samples.reduce((x, y) => x + y, 0) / QUERIES) * 1000;
	const p99 = samples[Math.floor(QUERIES * 0.99)] * 1000;
	const made = encodes - before.encodes;
	const cached = engine.status().counters.source.cache - before.cache;
	console.log(`S7C ${label}: ${QUERIES} questions, mean ${mean.toFixed(1)} us, p99 ${p99.toFixed(1)} us; replies ${replies}, from the cache ${cached}, calls ${calls - before.calls}, encodes ${made}`);
	if (replies !== QUERIES || cached !== QUERIES || calls !== before.calls) fail(`${label}: not every question was answered from the cache`);
	// a stored body is not encoded again; a reply put together anew is
	if (stored ? made !== 0 : made < QUERIES) fail(`${label}: ${made} encodes`);
	engine.close();
	return mean;
}

/** `cache.fresh` and `whole` for a chain of three: the median of 7 batches of 20,000. */
function wholeCost() {
	const clock = createClock();
	const stats = createStats();
	const reply = createReply({ wire, stats });
	const cache = createCache({ clock, policy: readPolicy({}), reply, format: wire.record.format, stats });
	const index = indexOf(zones);
	const name = "w1.example.net.";
	const info = { name, type: 1, class: 1, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
	cache.put("k", info, said(name), { asked: null, zones: index });
	const generation = { zones: index };
	const asker = client({ recursion: true });
	const first = answering.answer(generation, asker, { name, type: 1, class: 1 }, options());
	const stop = (target) => stops(index, target, { lan: true, route: null, type: 1 });
	const address = () => null;
	const batches = [];
	let yes = 0;
	for (let batch = 0; batch < 8; batch++) {
		const t0 = performance.now();
		for (let i = 0; i < 20_000; i++) {
			const entry = cache.fresh("k", { zones: index, address, stop });
			if (answering.whole(generation, asker, first, entry.answer, stop)) yes++;
		}
		// the first batch only compiles
		if (batch > 0) batches.push(((performance.now() - t0) / 20_000) * 1000);
	}
	batches.sort((x, y) => x - y);
	console.log(`S7C fresh and whole, chain of three: median ${batches[3].toFixed(2)} us (batches ${batches.map((b) => b.toFixed(2)).join(" ")}), yes ${yes}`);
	if (yes !== 160_000) fail(`whole said yes ${yes} times of 160,000`);
	if (!(batches[3] <= WHOLE)) fail(`fresh and whole above ${WHOLE} us`);
}

const mean = await engineCost("hit", [], !BASE);
// on the base too: what a switched-off zone costs is compared with what the same question cost before
await engineCost("hit, one public zone switched off", [{ zone: "off.example.org.", hidden: false }], false);
if (!BASE) {
	if (!(mean <= MEAN)) fail(`mean above ${MEAN} us`);
	wholeCost();
}
if (bad) process.exit(1);
console.log("S7C COST OK");
