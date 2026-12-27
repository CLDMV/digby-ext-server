/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7c-same.test.vitest.mjs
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
 * @fileoverview Row 7.59 of the query engine (CLDMV/digby#13, slice S7c), the main proof: one world, two engines, the same
 * questions at the same times. One may send an answer of the resolver from its stored octets, the other has one more switched-off
 * zone and never does. The OCTETS of each pair of replies must be the same, and so must the counters at the end. Run again with
 * switched-off zones the clients ask about, and once for each of five faults built into a copy of the engine, which the run finds.
 */

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { seeded } from "../helpers/reply-fixtures.mjs";
import { host, alias, indexOf, part, recA, recCname, record, recSig, recSoa, routed, T } from "../helpers/s3-zones.mjs";
import { bytesOf, edns, env, hosted, LANC, lan, OUT, out, shown } from "../helpers/s7b-env.mjs";
import { cookie } from "../helpers/engine-env.mjs";
import { OFF } from "../helpers/s7c-env.mjs";

const seen = vi.hoisted(() => ({ bodies: 0 }));

vi.mock("../../src/lib/engine/cache.mjs", async (original) => (await import("../helpers/s7c-env.mjs")).counting(await original(), seen));

const CORE = Object.freeze({ view: "core", recursion: true, internal: true, isLan: true });
const VIEWS = Object.freeze({ version: 1, classify: (from) => (from.startsWith("10.0.11.") ? OUT : from.startsWith("10.0.12.") ? CORE : LANC) });
const CLIENTS = { lan: lan(), out: out(), core: { address: "10.0.12.50", port: 40000 } };
const SWITCHED = {
	none: [],
	public: [{ zone: "sw.example.net.", hidden: false }],
	private: [{ zone: "psw.example.net.", hidden: true }],
	both: [
		{ zone: "sw.example.net.", hidden: false },
		{ zone: "psw.example.net.", hidden: true }
	]
};
const PLACES = ["h.example.com.", "k.fwd.example.com.", "p.priv.example.com.", "gone.example.net.", "quiet.example.net.", "x.late.example.net."];
const NAMES = [
	...Array.from({ length: 6 }, (_, i) => `n${i}.example.net.`),
	"c15.example.net.",
	"c16.example.net.",
	"c17.example.net.",
	"c18.example.net.",
	"gone.example.net.",
	"quiet.example.net.",
	"x.late.example.net.",
	"fwd.example.com.",
	"k.fwd.example.com.",
	"al.example.com.",
	"h.example.com."
];
const SWITCHED_NAMES = ["x.sw.example.net.", "x.psw.example.net."];

/** The zones of ours: `version` 1 is after a swap, with another address of ours and one more zone over an outside name. */
function zonesOf(version) {
	const list = [
		hosted("example.com.", { "h.example.com.": host(`10.0.10.${5 + version}`), "al.example.com.": alias("n0.example.net.") }),
		routed("fwd.example.com."),
		hosted("priv.example.com.", { "p.priv.example.com.": host("10.0.10.7") }, { hidden: true }),
		hosted("deep.gone.example.net."),
		hosted("deep.quiet.example.net.", {}, { hidden: true })
	];
	if (version === 1) list.push(hosted("late.example.net.", { "x.late.example.net.": host("10.0.10.9") }));
	return list;
}

/** A number for a text (FNV-1a), to seed what the resolver says of one name. */
function numberOf(text) {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
	return h;
}

/** The resolver of one world: what it says of a name and type depends on the seed, the name and the type alone. */
const resolverOf = (seed) => (question, options) => {
	const { name, type } = question;
	const random = seeded(numberOf(`${seed}|${name}|${type}`));
	const pick = (list) => list[Math.floor(random() * list.length)];
	const yes = (chance) => random() < chance;
	const ttl = pick([0, 1, 60, 300, 300, 300]);
	const authenticated = yes(0.4);
	const signed = yes(0.3);
	const soa = yes(0.75) ? [recSoa("example.net.", ttl)] : [];
	const sign = (records) => (signed ? records.flatMap((r) => [r, recSig(r.name, r.type, "example.net.", { ttl })]) : records);
	const dataAt = (at) => {
		if (type === T.AAAA) return record(at, T.AAAA, { address: "2001:db8::1" }, ttl);
		if (type === 16) return record(at, 16, { strings: [Buffer.from(`seed ${seed}`)] }, ttl);
		if (type === T.DS) return record(at, T.DS, { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array(32) }, ttl);
		return recA(at, "203.0.113.7", ttl);
	};
	if (type === T.DS && options.route?.zone === "fwd.example.com." && name === "fwd.example.com.") return part({ authorities: [recSoa(name, ttl), recSig(name, T.SOA, name, { ttl })], authenticated });
	if (type === T.CNAME) return part({ answers: yes(0.6) ? sign([recCname(name, pick(PLACES), ttl)]) : [], authorities: soa, authenticated });

	const denial = name === "gone.example.net." || name === "quiet.example.net.";
	const long = /^c(1[5-8])\./.exec(name);
	let links = long === null ? pick([0, 0, 0, 1, 2, 3]) : Number(long[1]);
	const place = long === null && !denial && yes(0.35) ? pick(PLACES.filter((other) => other !== name)) : null;
	if (place !== null && links === 0) links = 1;
	const names = [name, ...Array.from({ length: links }, (_, i) => `l${i}.${name}`)];
	if (place !== null) names[links] = place;
	if (links > 1 && long === null && yes(0.05)) names[links] = name;

	const cnames = names.slice(0, -1).map((from, i) => recCname(from, names[i + 1], ttl));
	// an honest resolver stops at a name of ours; another one gives the whole chain, which the engine cuts
	if (yes(0.5)) {
		const cut = cnames.findIndex((r) => options.stop(r.data.target));
		if (cut !== -1) return part({ answers: sign(cnames.slice(0, cut + 1)), next: cnames[cut].data.target, authenticated });
	}
	const end = names[links];
	const what = denial ? pick(["nxdomain", "nxdomain", "data"]) : pick(["data", "data", "data", "data", "nxdomain", "nodata"]);
	if (what === "data") return part({ answers: sign([...cnames, dataAt(end)]), authenticated });
	return part({ rcode: what === "nxdomain" ? 3 : 0, answers: sign(cnames), authorities: soa, authenticated });
};

/** A question of the run, and the client that asks it. */
function questionOf(random, names) {
	const pick = (list) => list[Math.floor(random() * list.length)];
	const yes = (chance) => random() < chance;
	const name = [...pick(names)].map((letter) => (yes(0.2) ? letter.toUpperCase() : letter)).join("");
	const type = name.toLowerCase() === "fwd.example.com." && yes(0.7) ? T.DS : pick([T.A, T.A, T.A, T.A, T.AAAA, T.CNAME, T.DS, 16]);
	const transport = pick(["udp", "udp", "udp", "tcp", "tls", "https"]);
	let opt = null;
	if (yes(0.85)) {
		const options = [];
		if (yes(0.4)) options.push(cookie());
		if (yes(0.2)) options.push({ code: 11, timeout: null });
		if (yes(0.2)) options.push({ code: 12, length: 20 });
		opt = edns({ size: pick([512, 1232]), dnssecOk: yes(0.35), options });
	}
	return { message: { name, type, edns: opt, rd: yes(0.9), ad: yes(0.3), cd: yes(0.15) }, transport, client: pick(["lan", "lan", "out", "out", "core"]) };
}

/**
 * One world, run through both engines.
 * @param {object} args
 * @param {number} args.seed
 * @param {"none"|"public"|"private"|"both"} [args.switched] - the zones switched off in both
 * @param {Function} [args.create] - `createEngine` of the engine that may send stored octets
 */
async function compare({ seed, switched = "none", create = null }) {
	const off = SWITCHED[switched];
	const resolver = resolverOf(seed);
	const random = seeded(seed);
	const names = switched === "none" ? NAMES : [...NAMES, ...SWITCHED_NAMES, ...SWITCHED_NAMES, ...SWITCHED_NAMES];
	const questions = Array.from({ length: 40 }, () => questionOf(random, names));
	const order = questions.flatMap((q) => [q, q, q]);
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[order[i], order[j]] = [order[j], order[i]];
	}
	const swaps = new Set([Math.floor(random() * order.length), Math.floor(random() * order.length)]);

	const sides = [];
	for (const [i, disabled] of [off, [...off, ...OFF]].entries()) {
		// the zones before and after a swap: one index for each, so that nothing is new between swaps
		const indexes = [0, 1].map((version) => indexOf(zonesOf(version), { disabled }));
		const api = await env({ index: indexes[0], views: VIEWS, answers: resolver, create: i === 0 ? create : null });
		const sent = [];
		const channels = {};
		for (const transport of ["udp", "tcp", "tls", "https"]) channels[transport] = api.engine.open({ listener: "lan", transport, send: (bytes) => (sent.push(bytes), true) });
		sides.push({ api, sent, channels, indexes });
	}

	const result = { wrong: [], replies: 0, bodies: { lan: 0, out: 0, core: 0 }, fromBody: new Set(), stored: 0, slowBodies: 0, long: [], asked: new Set() };
	let version = 0;
	for (const [n, q] of order.entries()) {
		const wait = random();
		const ms = wait < 0.002 ? 400_000 : wait < 0.006 ? 100_000 : wait < 0.02 ? 30_000 : Math.floor(random() * 1000);
		if (swaps.has(n)) version = 1 - version;
		const bytes = bytesOf({ ...q.message, id: n + 1 });
		const got = [];
		for (const [i, side] of sides.entries()) {
			side.api.clock.advance(ms);
			side.api.push(side.indexes[version]);
			const before = side.sent.length;
			const bodies = seen.bodies;
			side.channels[q.transport](bytes, CLIENTS[q.client], { address: "10.0.10.11", port: 53 });
			await side.api.pump();
			if (i === 0) {
				const from = seen.bodies - bodies;
				result.bodies[q.client] += from;
				if (from > 0) {
					result.stored++;
					result.fromBody.add(JSON.stringify([seed, q]));
				}
			} else result.slowBodies += seen.bodies - bodies;
			got.push(side.sent.length > before ? side.sent.at(-1) : null);
		}
		result.asked.add(JSON.stringify([seed, q]));
		result.replies++;
		const [fast, slow] = got.map((reply) => (reply === null ? null : Buffer.from(reply).toString("hex")));
		if (fast !== slow) result.wrong.push({ seed, n, q: q.message, client: q.client, fast: got[0] && shown(got[0]), slow: got[1] && shown(got[1]) });
		// what a client that may see a switched-off zone is told of its names lives 60 s at most
		const name = q.message.name.toLowerCase();
		const about = off.some(({ zone, hidden }) => name.endsWith(`.${zone}`) && (!hidden || q.client !== "out"));
		if (about && got[0] !== null) {
			const reply = shown(got[0]);
			for (const line of [...reply.answers, ...reply.authorities]) if (Number(line.split(" ")[1]) > 60) result.long.push({ seed, n, line });
		}
	}
	const counted = sides.map((side) => {
		const { rcode, source, replies, truncated } = side.api.counters();
		return { rcode, source, replies, truncated };
	});
	if (JSON.stringify(counted[0]) !== JSON.stringify(counted[1])) result.wrong.push({ seed, counted });
	return result;
}

/** Each fault: a file of the engine, a text there exactly once, what takes its place, and the zones switched off to meet it. */
const FAULTS = {
	"no test of the length": ["answer.mjs", "const walked = { links: 0, seen: new Set(chain.seen) };", "const walked = { links: -100, seen: new Set(chain.seen) };", "none"],
	"no stop in the walk": ["answer.mjs", "if (!linked(walked, target) || stop(target)) return false;", "if (!linked(walked, target)) return false;", "none"],
	"a name above ours not looked for": ["answer.mjs", "return !(said.rcode === NXDOMAIN && oursBelow(generation.zones, client, name));", "return true;", "none"],
	"the age rounded down": ["engine.mjs", "{ age: ageOf(entry.stored, clock.now()) }", "{ age: Math.floor((clock.now() - entry.stored) / 1000) }", "none"],
	"the switched-off zones not looked at": ["answer.mjs", "if (briefs(generation.zones, client)) return false;", "", "public"]
};

/** `createEngine` of a copy of the engine with one fault in it, in a folder of its own under `tmp`. */
async function faulty(folder, [file, from, to]) {
	await cp(fileURLToPath(new URL("../../src/lib/engine/", import.meta.url)), folder, { recursive: true });
	const code = await readFile(`${folder}${file}`, "utf8");
	if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
	await writeFile(`${folder}${file}`, code.replace(from, () => to));
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}engine.mjs`).href)).createEngine;
}

describe("S7c: row 7.59", () => {
	it("every reply has the octets of the one put together anew, and the counters agree", async () => {
		const total = { wrong: [], replies: 0, stored: 0, fromBody: 0, asked: 0, slowBodies: 0 };
		for (let seed = 1; seed <= 300; seed++) {
			const one = await compare({ seed });
			total.wrong.push(...one.wrong);
			total.replies += one.replies;
			total.stored += one.stored;
			total.fromBody += one.fromBody.size;
			total.asked += one.asked.size;
			total.slowBodies += one.slowBodies;
		}
		console.log("7.59", JSON.stringify({ replies: total.replies, questions: total.asked, fromBody: total.stored, questionsFromBody: total.fromBody, wrong: total.wrong.length }));
		expect(total.wrong.slice(0, 3)).toEqual([]);
		expect([total.replies, total.slowBodies]).toEqual([36_000, 0]);
		expect([total.stored >= 3000, total.fromBody >= 300, total.asked >= 10_000]).toEqual([true, true, true]);
	}, 600_000);

	it("and with zones switched off: a stored body only for a client that may see none of them", async () => {
		const total = { wrong: [], long: [], lanPrivate: 0, outPrivate: 0, open: 0 };
		for (let seed = 1001; seed <= 1100; seed++) {
			const switched = ["public", "private", "both"][seed % 3];
			const one = await compare({ seed, switched });
			total.wrong.push(...one.wrong);
			total.long.push(...one.long);
			if (switched === "private") {
				total.lanPrivate += one.bodies.lan + one.bodies.core;
				total.outPrivate += one.bodies.out;
			} else total.open += one.bodies.lan + one.bodies.core + one.bodies.out;
		}
		console.log("7.59 off", JSON.stringify({ outPrivate: total.outPrivate, wrong: total.wrong.length, long: total.long.length }));
		expect(total.wrong.slice(0, 3)).toEqual([]);
		expect(total.long.slice(0, 3)).toEqual([]);
		expect([total.lanPrivate, total.open, total.outPrivate >= 100]).toEqual([0, 0, true]);
	}, 600_000);

	it("the comparison finds each of five faults built into the engine", async () => {
		const found = {};
		let n = 0;
		// an unchanged copy first: what a copy finds is then its fault's doing
		const control = ["answer.mjs", "export function whole(", "export function whole(", "none"];
		for (const [fault, [file, from, to, switched]] of Object.entries({ "no fault": control, ...FAULTS })) {
			const folder = fileURLToPath(new URL(`../../tmp/s7c-fault-${process.pid}-${++n}/`, import.meta.url));
			await mkdir(folder, { recursive: true });
			try {
				const create = await faulty(folder, [file, from, to]);
				found[fault] = false;
				for (let seed = 1; seed <= (fault === "no fault" ? 10 : 60) && !found[fault]; seed++) found[fault] = (await compare({ seed, switched, create })).wrong.length > 0;
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		}
		expect(found).toEqual({ "no fault": false, ...Object.fromEntries(Object.keys(FAULTS).map((fault) => [fault, true])) });
	}, 600_000);
});
