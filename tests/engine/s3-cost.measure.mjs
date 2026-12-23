/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-cost.measure.mjs
 *	@Date: 2026-12-23T10:33:31-08:00 (1798050811)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:33:31-08:00 (1798050811)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview The cost of the hot path of slice S3 (CLDMV/digby#13, DESIGN section 10): `findZone` over many zones, and one hit in a zone
 * of 50,000 names, against the same with a handful. A script, not a test: it prints its numbers and exits 1 when a cost is over its
 * limit or grows with the number of zones or names. Run it with `node tests/engine/s3-cost.measure.mjs` in the pod, on an idle box.
 */

import { answer } from "../../src/lib/engine/answer.mjs";
import { findZone } from "../../src/lib/engine/zone.mjs";
import { T, client, host, hosted, indexOf, options } from "../helpers/s3-zones.mjs";

const FIND_LIMIT_NS = 5000;
const HIT_LIMIT_NS = 20000;
const GROWTH_LIMIT = 3;

/** The nanoseconds one call takes: the best of five runs of `times` calls, after a warm-up. */
function perCall(fn, times) {
	for (let i = 0; i < times; i++) fn(i);
	let best = Infinity;
	for (let run = 0; run < 5; run++) {
		const start = process.hrtime.bigint();
		for (let i = 0; i < times; i++) fn(i);
		best = Math.min(best, Number(process.hrtime.bigint() - start) / times);
	}
	return best;
}

function zonesIndex(count) {
	const zones = [hosted("example.com.", {})];
	for (let i = 0; i < count - 1; i++) zones.push(hosted(`z${i}.example.org.`, {}));
	return indexOf(zones);
}

function namesIndex(count) {
	const nodes = {};
	for (let i = 0; i < count; i++) nodes[`n${i}.example.com.`] = host("10.0.10.20");
	return indexOf([hosted("example.com.", nodes)]);
}

const who = client();
let bad = 0;
const say = (text, ok) => {
	if (!ok) bad++;
	console.log(`${text}: ${ok ? "yes" : "NO"}`);
};

const few = zonesIndex(1);
const many = zonesIndex(10000);
const names = Array.from({ length: 1000 }, (_, i) => `n${i}.sub.z${i % 9000}.example.org.`);
const small = perCall((i) => findZone(few, `n${i % 1000}.sub.example.com.`, { lan: true }), 200000);
const large = perCall((i) => findZone(many, names[i % 1000], { lan: true }), 200000);
console.log(`FINDZONE COST per call ${large.toFixed(0)} ns with 10000 zones, ${small.toFixed(0)} ns with 1 zone`);
say(`FINDZONE under ${FIND_LIMIT_NS} ns`, large < FIND_LIMIT_NS);
say(`FINDZONE does not grow with the zones (ratio under ${GROWTH_LIMIT})`, large / small < GROWTH_LIMIT);

const little = namesIndex(50);
const big = namesIndex(50000);
const ask = (index) => (i) => answer({ zones: index }, who, { name: `n${i % 50}.example.com.`, type: T.A, class: 1 }, options({ stats: null }));
const hitSmall = perCall(ask(little), 100000);
const hitBig = perCall(ask(big), 100000);
console.log(`HIT COST per hit ${hitBig.toFixed(0)} ns in a zone of 50000 names, ${hitSmall.toFixed(0)} ns in one of 50`);
say(`HIT under ${HIT_LIMIT_NS} ns`, hitBig < HIT_LIMIT_NS);
say(`HIT does not grow with the names (ratio under ${GROWTH_LIMIT})`, hitBig / hitSmall < GROWTH_LIMIT);
console.log(bad === 0 ? "COST OK" : `COST BAD: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
