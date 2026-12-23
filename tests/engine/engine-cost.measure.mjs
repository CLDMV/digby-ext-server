/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/engine-cost.measure.mjs
 *	@Date: 2026-12-23T12:25:13-08:00 (1798057513)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:25:13-08:00 (1798057513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What a stored hit costs through the whole engine (CLDMV/digby#13, slice S6, design 10.2 and B1): 100,000 queries over
 * 1,000 names in 20 zones, each with EDNS and a client cookie, after one warm-up pass, and what one query costs on average and at the
 * 99th percentile. The proof script runs `node tests/engine/engine-cost.measure.mjs`; it is not a suite row, because timing doesn't
 * belong in the rows. It also checks that the hits really were hits: the store missed once for each of the 1,000 names and every other query was a hit.
 */

import { bytesOf, cookie, edns, from, makeEnv } from "../helpers/engine-env.mjs";
import { host, hosted } from "../helpers/s3-zones.mjs";

const ZONES = 20;
const NAMES = 1000;
const QUERIES = 100_000;
const MEAN = 50;
const P99 = 500;

const zones = Array.from({ length: ZONES }, (_, z) =>
	hosted(
		`zone${z}.example.com.`,
		Object.fromEntries(Array.from({ length: NAMES / ZONES }, (__, n) => [`h${n}.zone${z}.example.com.`, host(`10.0.${z}.${n + 1}`)]))
	)
);
const env = await makeEnv({ zones, policy: { rrl: { rate: 0 } } });
const channel = env.udp();
const names = [];
for (let z = 0; z < ZONES; z++) for (let n = 0; n < NAMES / ZONES; n++) names.push(`h${n}.zone${z}.example.com.`);
const queries = names.map((name, i) => bytesOf({ name, id: i, edns: edns({ options: [cookie(new Uint8Array(8).fill(i & 255))] }) }));
const source = from(50);
const to = { address: "10.0.10.11", port: 53 };

// warm: every name asked once, so the bodies are stored and the code is compiled
for (const q of queries) channel.raw(q, source, to);
channel.sent.length = 0;

const samples = new Float64Array(QUERIES);
const start = performance.now();
for (let i = 0; i < QUERIES; i++) {
	const q = queries[i % queries.length];
	const t0 = performance.now();
	channel.raw(q, source, to);
	samples[i] = performance.now() - t0;
	if (channel.sent.length > 1000) channel.sent.length = 0;
}
const total = performance.now() - start;
samples.sort();
const mean = (samples.reduce((x, y) => x + y, 0) / QUERIES) * 1000;
const p99 = samples[Math.floor(QUERIES * 0.99)] * 1000;
const counters = env.counters();
console.log(`ENGINE HIT COST ${QUERIES} queries over ${names.length} names in ${ZONES} zones: mean ${mean.toFixed(1)} us, p99 ${p99.toFixed(1)} us (target mean ${MEAN}, p99 ${P99}); loop ${(total / 1000).toFixed(2)} s; bodies hit ${counters.bodies.hit}, miss ${counters.bodies.miss}`);
if (counters.bodies.miss !== names.length) {
	console.log(`ENGINE HIT COST BAD: ${counters.bodies.miss} misses, expected ${names.length}`);
	process.exit(1);
}
if (!(mean <= MEAN && p99 <= P99)) {
	console.log("ENGINE HIT COST TOO HIGH");
	process.exit(1);
}
