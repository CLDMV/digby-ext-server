/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/memory.measure.mjs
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
 * @fileoverview Row 5.30 of CLDMV/digby#13 (section 21.4, clause 9): what an entry counts against what it takes, measured.
 * Not a suite row: `node --expose-gc tests/engine/memory.measure.mjs <case>` in plain Node. The records come through the codec,
 * as the resolver's will, in chunks that fit one packet. Each kind may take at most 1.1 x what it counts, and one A may count
 * at most 2 x what it takes. It prints both numbers and the growth of `rss`; bodies are not made.
 */

import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { TYPE, a, zeroStats } from "../helpers/reply-fixtures.mjs";

const NAME = "www.example.net.";
const escaped = `${"\\007".repeat(60)}.${"\\008".repeat(60)}.${"\\009".repeat(60)}.example.net.`;
const rec = (type, ttl, data, name = NAME) => ({ name, type, class: 1, ttl, data });
const NSEC = 47;
const SVCB = 64;
const cases = {
	"one-a": [5000, TYPE.A, [a(NAME, "10.0.10.7")], 1],
	"a-4000": [40, TYPE.A, Array.from({ length: 4000 }, (_, i) => a(NAME, `10.${(i >> 8) & 255}.${i & 255}.7`)), 1],
	"txt-230": [200, TYPE.TXT, [rec(TYPE.TXT, 300, { strings: Array.from({ length: 230 }, () => new Uint8Array(255).fill(65)) })], 1],
	"txt-empty": [20, TYPE.TXT, [rec(TYPE.TXT, 300, { strings: Array.from({ length: 7000 }, () => new Uint8Array(0)) })], 1],
	"txt-900": [30, TYPE.TXT, Array.from({ length: 900 }, () => rec(TYPE.TXT, 300, { strings: [new Uint8Array(65).fill(66)] })), 1],
	nsec: [500, NSEC, [rec(NSEC, 300, { next: "z.example.net.", types: Array.from({ length: 250 }, (_, i) => i + 1) })], 1],
	svcb: [40, SVCB, [rec(SVCB, 300, { priority: 1, target: "svc.example.net.", params: [{ key: 4, value: Array.from({ length: 4000 }, (_, i) => `10.${(i >> 8) & 255}.${i & 255}.9`) }] })], 1],
	escaped: [2000, TYPE.A, Array.from({ length: 8 }, (_, i) => rec(TYPE.CNAME, 300, { target: `n${i + 1}.${escaped}` }, `n${i}.${escaped}`)).concat([a(`n8.${escaped}`, "10.0.10.7")]), 1]
};
const chosen = cases[process.argv[2]];
if (chosen === undefined) throw new Error(`no such case: ${process.argv[2]}; one of ${Object.keys(cases).join(", ")}`);
const [count, type, records] = chosen;

/** Decode the records the way a resolver's reply gives them: through packets of at most 300 records. */
function throughCodec() {
	const out = [];
	for (let at = 0; at < records.length; at += 300) {
		const packet = wire.encode({ id: 0, flags: { qr: true }, rcode: 0, questions: [{ name: NAME, type, class: 1 }], answers: records.slice(at, at + 300) });
		out.push(...wire.decode(packet).answers);
	}
	return out;
}

const stats = zeroStats();
const cache = createCache({ clock: createClock(), policy: readPolicy({ cache: { size: 1073741824 } }), reply: createReply({ wire, stats }), format: String, stats });
const memory = () => {
	for (let i = 0; i < 4; i++) globalThis.gc();
	const m = process.memoryUsage();
	return { heap: m.heapUsed + m.external, rss: m.rss };
};
function keep(i) {
	const info = { name: `w${i}.example.net.`, type, class: 1, view: "lan", lan: true, route: null, dnssec: false, unchecked: false };
	cache.put(cacheKey(info), info, { rcode: 0, answers: throughCodec(), authorities: [], authenticated: false, next: null });
}
for (let i = 0; i < 5; i++) keep(-1 - i);
const before = memory();
const counted = cache.size().size;
for (let i = 0; i < count; i++) keep(i);
const after = memory();
const used = Math.round((after.heap - before.heap) / count);
const weighed = Math.round((cache.size().size - counted) / count);
if (cache.size().entries !== count + 5) throw new Error("not all held");
const ratio = used / weighed;
const limit = process.argv[2] === "one-a" ? "counts at most 2 x what it takes" : "takes at most 1.1 x what it counts";
const ok = process.argv[2] === "one-a" ? weighed <= 2 * used : used <= 1.1 * weighed;
console.log(
	`MEMORY ${process.argv[2]}: counted ${weighed}, takes ${used}, takes/counted ${ratio.toFixed(2)}, rss grew ${Math.round((after.rss - before.rss) / count)} per entry; ` +
		`a full 64 MiB cache takes ${Math.round((64 * used) / weighed)} MiB; ${limit}: ${ok ? "yes" : "NO"}`
);
if (!ok) process.exit(1);
