/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7a-random.test.vitest.mjs
 *	@Date: 2026-12-24T08:00:00-08:00 (1798128000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T08:00:00-08:00 (1798128000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The random run of CLDMV/digby#13, slice S7a (row 7.50, the half that the stand-in allows): the reply of a question that
 * waits is, octet for octet, the reply the engine of `dev` before S7a gave. Both engines get the same queries in the same order
 * (random headers, EDNS options, cookies, letter case, names with a pointer in them, a TSIG record, short packets, both transports, and
 * several queries waiting at once) and the same answers from the misses in a random order, and every reply, its `from` and `to`, and the
 * counters are compared. The run checks that its own generator does not repeat, says how many different cases it covered, and runs
 * again with three faults put into the new engine to show that it finds them.
 */

import { describe, expect, it } from "vitest";
import { wire } from "../helpers/codec.mjs";
import { appendTsig, bytesOf, cookie, edns } from "../helpers/engine-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { engineOf, pointerQuery } from "../helpers/s7a-env.mjs";

const SEEDS = 40;
const STEPS = 90;
const TEXT = { 3: "Stale Answer", 6: "DNSSEC Bogus", 14: "Not Ready", 19: "Stale NXDOMAIN Answer", 22: "No Reachable Authority", 23: "Network Error" };
const NAMES = ["example.org.", "www.example.net.", "a.b.c.example.org.", "mail.example.org.", "x1.example.net.", "www.example.com.", "nope.example.com.", "example.com."];
const TYPES = [1, 28, 15, 16, 255, 5, 2, 12, 6, 33, 99];
const OUTCOMES = [14, 22, 23, 6, 3, 19, 99, null, "ok", "stale", "busy"];

/**
 * A generator with a counter, and a set of every pair of draws in a row it gave. A generator that has started to repeat gives a pair
 * twice (one value alone can come twice from a good generator).
 */
function rngOf(seed, seen) {
	const next = seeded(seed);
	let before = -1;
	const draw = () => {
		const value = next();
		const at = Math.round(value * 4294967296);
		seen.draws++;
		seen.pairs.add(`${before}:${at}`);
		before = at;
		return value;
	};
	const int = (n) => Math.floor(draw() * n);
	return { draw, int, pick: (list) => list[int(list.length)], chance: (p) => draw() < p, octets: (n) => Uint8Array.from({ length: n }, () => int(256)) };
}

const spell = (rng, name) => [...name].map((c) => (rng.chance(0.5) ? c.toUpperCase() : c)).join("");

/** One random query: its octets, the transport and the source; and the text of it, so that two cases can be told apart. */
function queryOf(rng) {
	const labels = spell(rng, rng.pick(NAMES)).split(".").filter(Boolean);
	const name = `${labels.join(".")}.`;
	const type = rng.pick(TYPES);
	const id = rng.int(65536);
	const rd = rng.chance(0.92);
	const options = [];
	if (rng.chance(0.3)) options.push(cookie(rng.octets(8), rng.chance(0.5) ? rng.octets(16) : null));
	if (rng.chance(0.2)) options.push({ code: 11, timeout: null });
	if (rng.chance(0.2)) options.push({ code: 12, length: rng.chance(0.1) ? 20000 + rng.int(40000) : rng.int(3000) });
	if (rng.chance(0.1)) options.push({ code: 65001, data: rng.octets(rng.int(50)) });
	const opt = rng.chance(0.75) ? edns({ size: rng.pick([512, 900, 1232, 4096]), version: rng.chance(0.96) ? 0 : 1, dnssecOk: rng.chance(0.4), options }) : null;
	const ad = rng.chance(0.2);
	const cd = rng.chance(0.2);
	const form = rng.chance(0.2) ? "pointer" : rng.chance(0.03) ? "tsig" : "plain";
	let data;
	if (form === "pointer") data = pointerQuery({ labels, type, id, rd, edns: opt });
	else {
		data = bytesOf({ name, type, id, rd, ad, cd, edns: opt });
		if (form === "tsig") data = appendTsig(data);
	}
	let cut = null;
	if (rng.chance(0.03)) data = data.slice(0, (cut = 12 + rng.int(data.length - 12)));
	const transport = rng.chance(0.3) ? "tcp" : "udp";
	const last = 1 + rng.int(60);
	const port = 1024 + rng.int(60000);
	return { data, transport, last, port, text: JSON.stringify({ name, type, id, rd, ad, cd, form, cut, transport, last, port, opt: opt && { ...opt, options: options.map((o) => ({ ...o, client: o.client && Array.from(o.client), server: o.server && Array.from(o.server), data: o.data && Array.from(o.data) })) } }) };
}

/** The wire surface of the new engine with a fault in what `decode` gives. */
function faulty(kind) {
	return Object.create(wire, {
		decode: {
			value: (data) => {
				const m = wire.decode(data);
				if (kind === "lower" && m.questions.length > 0) return { ...m, questions: m.questions.map((q) => ({ ...q, name: q.name.toLowerCase() })) };
				if (kind === "cookie" && m.edns) return { ...m, edns: { ...m.edns, options: m.edns.options.filter((o) => o.code !== 10) } };
				if (kind === "do" && m.edns) return { ...m, edns: { ...m.edns, dnssecOk: !m.edns.dnssecOk } };
				return m;
			}
		}
	});
}

/** A misses object that answers each call the way the run says, in the order the run says. */
function fakeMisses(table) {
	const calls = [];
	return {
		calls,
		misses: {
			fetch: () => new Promise((resolve) => calls.push(resolve)),
			flush: () => ({ displaced: 0 }),
			configure() {},
			size: () => ({ open: calls.length }),
			close() {}
		},
		release(outcomes, order) {
			const resolves = calls.splice(0);
			for (const i of order) {
				const code = outcomes[i];
				if (typeof code === "string") resolves[i]({ status: code, entry: null, reason: "x" });
				else resolves[i]({ status: "failed", error: code === null ? null : table(code), reason: "x", code: null, message: null, cached: null });
			}
		}
	};
}

/** One seed: both engines, the same steps. Gives what differed and what was covered. */
async function runSeed(seed, fault, seen, policy) {
	const rng = rngOf(seed, seen);
	const old = fakeMisses((code) => ({ code, ...(TEXT[code] === undefined ? {} : { text: TEXT[code] }) }));
	const mine = fakeMisses((code) => ({ code }));
	const a = await engineOf("before", { misses: old.misses, policy, seed });
	const b = await engineOf("new", { misses: mine.misses, policy, seed, surface: fault === null ? wire : faulty(fault) });
	const channels = (env) => ({ udp: env.transport.udp({ listener: "lan" }), tcp: env.transport.tcp({ listener: "lan" }) });
	const ca = channels(a);
	const cb = channels(b);
	const differences = [];
	let queries = 0;
	let waited = 0;
	for (let step = 0; step < STEPS; step++) {
		const batch = Array.from({ length: 1 + rng.int(4) }, () => queryOf(rng));
		const returned = [];
		for (const q of batch) {
			seen.cases.add(q.text);
			queries++;
			const source = { address: `10.0.10.${q.last}`, port: q.port };
			returned.push(ca[q.transport].raw(q.data, source), cb[q.transport].raw(Uint8Array.from(q.data), { ...source }));
		}
		await new Promise((resolve) => setImmediate(resolve));
		if (old.calls.length !== mine.calls.length) differences.push(`step ${step}: ${old.calls.length} calls, ${mine.calls.length} calls`);
		const n = Math.min(old.calls.length, mine.calls.length);
		waited += n;
		const outcomes = Array.from({ length: n }, () => rng.pick(OUTCOMES));
		const order = outcomes.map((_, i) => i);
		for (let i = order.length - 1; i > 0; i--) {
			const j = rng.int(i + 1);
			[order[i], order[j]] = [order[j], order[i]];
		}
		old.release(outcomes, order);
		mine.release(outcomes, order);
		await Promise.all(returned);
		for (const kind of ["udp", "tcp"]) {
			const x = ca[kind].sent;
			const y = cb[kind].sent;
			if (x.length !== y.length) differences.push(`step ${step} ${kind}: ${x.length} replies, ${y.length} replies`);
			for (let i = 0; i < Math.min(x.length, y.length); i++) {
				const same = Buffer.from(x[i].bytes).equals(Buffer.from(y[i].bytes)) && x[i].from.address === y[i].from.address && x[i].from.port === y[i].from.port && x[i].to.address === y[i].to.address;
				if (!same) differences.push(`step ${step} ${kind} reply ${i}: ${Buffer.from(x[i].bytes).toString("hex").slice(0, 80)} against ${Buffer.from(y[i].bytes).toString("hex").slice(0, 80)}`);
			}
		}
		if (JSON.stringify(a.engine.status().counters) !== JSON.stringify(b.engine.status().counters)) differences.push(`step ${step}: the counters differ`);
		if (differences.length > 0) break;
	}
	a.engine.close();
	b.engine.close();
	return { differences, queries, waited };
}

describe("7.50 the reply of a waiting question is what the engine gave before this change", () => {
	it("random headers, EDNS, cookies, letter case, pointers and transports: every reply, its from and to, and the counters are the same; three faults are found", async () => {
		const seen = { draws: 0, pairs: new Set(), cases: new Set() };
		let queries = 0;
		let waited = 0;
		const bad = [];
		for (let seed = 1; seed <= SEEDS; seed++) {
			const run = await runSeed(seed, null, seen, seed % 2 === 0 ? { rrl: { rate: 0 } } : undefined);
			queries += run.queries;
			waited += run.waited;
			if (run.differences.length > 0) bad.push(`seed ${seed}: ${run.differences[0]}`);
		}
		// the generator gave a different number every time, and the queries were different cases
		expect(seen.pairs.size).toBe(seen.draws);
		expect(waited).toBeGreaterThan(queries / 4);
		const found = {};
		for (const kind of ["lower", "cookie", "do"]) {
			found[kind] = 0;
			for (let seed = 1; seed <= SEEDS; seed++) if ((await runSeed(seed, kind, { draws: 0, pairs: new Set(), cases: new Set() }, { rrl: { rate: 0 } })).differences.length > 0) found[kind]++;
		}
		console.log(`7a.R random: ${SEEDS} seeds, ${queries} queries, ${seen.cases.size} different cases, ${waited} of them waited, ${seen.draws} draws, ${seen.pairs.size} different pairs of draws; faults found: lowercased name ${found.lower} of ${SEEDS}, cookie option ${found.cookie} of ${SEEDS}, DO flag ${found.do} of ${SEEDS}`);
		expect(bad).toEqual([]);
		expect(seen.cases.size).toBeGreaterThan(queries * 0.99);
		expect(found.lower).toBeGreaterThan(0);
		expect(found.cookie).toBeGreaterThan(0);
		expect(found.do).toBeGreaterThan(0);
	});
});
