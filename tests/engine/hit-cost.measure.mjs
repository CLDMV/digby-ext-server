/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/hit-cost.measure.mjs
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
 * @fileoverview What a cache hit on one hot name costs with 0, 10,000 and 40,000 other entries held. Not a suite row: timing
 * does not belong in the rows (the structural row in cache.test proves a hit does no Map set or delete). The proof script runs
 * `node tests/engine/hit-cost.measure.mjs` and wants the cost under 10 microseconds at every size.
 */

import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { a, zeroStats } from "../helpers/reply-fixtures.mjs";

const stats = zeroStats();
const cache = createCache({ clock: createClock(), policy: readPolicy({ cache: { size: 256 * 1024 * 1024 } }), reply: createReply({ wire, stats }), format: String, stats });
const infoOf = (name) => ({ name, type: 1, class: 1, view: "lan", lan: true, route: null, dnssec: false, unchecked: false });
const keep = (name) => cache.put(cacheKey(infoOf(name)), infoOf(name), { rcode: 0, answers: [a(name, "10.0.10.7", 3600)], authorities: [], authenticated: false, next: null });
keep("hot.example.net.");
const hot = cacheKey(infoOf("hot.example.net."));
const cost = () => {
	const samples = [];
	for (let batch = 0; batch < 7; batch++) {
		const start = performance.now();
		for (let i = 0; i < 20000; i++) cache.fresh(hot, {});
		samples.push(((performance.now() - start) * 1000) / 20000);
	}
	return samples.sort((x, y) => x - y)[3];
};
cost();
const none = cost();
let added = 0;
const grow = (to) => {
	for (; added < to; added++) keep(`o${added}.example.net.`);
};
grow(10_000);
const some = cost();
grow(40_000);
const many = cost();
if (cache.size().entries !== 40_001) throw new Error("not all held");
console.log(`HIT COST per hit in microseconds: 0 others ${none.toFixed(3)}, 10,000 others ${some.toFixed(3)}, 40,000 others ${many.toFixed(3)}`);
if (!(many < 10 && some < 10 && none < 10)) {
	console.log("HIT COST TOO HIGH");
	process.exit(1);
}
