/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s10-same.test.vitest.mjs
 *	@Date: 2026-12-25T20:32:49-08:00 (1798259569)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:32:49-08:00 (1798259569)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A lookup says what a packet would be told (CLDMV/digby#13, slice S10): random worlds of zones, clients and public
 * answers, each question asked once as a lookup and once as a packet. Then four faults a second way through the engine would have,
 * each planted in a copy of the engine, which the same worlds or a made case must find.
 */

import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { env, hosted, text, wire } from "../helpers/s7b-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { alias, heldIndex, host, indexOf, part, recA, recCname, recSoa, routed } from "../helpers/s3-zones.mjs";

const NAMES = ["a", "b", "c", "d"].flatMap((label) => [`${label}.example.com.`, `${label}.lan.example.com.`, `${label}.example.net.`, `${label}.corp.example.net.`, `${label}.off.example.org.`]);
const TYPES = [1, 1, 1, 1, 28, 43, 255];
const LANC = Object.freeze({ view: "lan", recursion: true, internal: false, isLan: true });
const CLIENTS = [
	["10.0.10.1", LANC],
	["10.0.11.2", Object.freeze({ view: "guest", recursion: true, internal: false, isLan: false })],
	["10.0.10.3", Object.freeze({ view: "guest", recursion: false, internal: false, isLan: true })],
	["10.0.10.4", Object.freeze({ view: "office", recursion: true, internal: true, isLan: true })]
];
const FLAGS = ["qr", "aa", "tc", "rd", "ra", "ad", "cd"];
const WORLDS = 300;
const QUESTIONS = 20;

/** The random world of one seed. `drawn` hears each two numbers drawn one after the other. */
function worldOf(seed, drawn) {
	const next = seeded(seed);
	let last = null;
	const random = () => {
		const value = next();
		if (last !== null) drawn(`${last} ${value}`);
		last = value;
		return value;
	};
	const pick = (list) => list[Math.floor(random() * list.length)];
	const yes = (chance) => random() < chance;
	let strict = 0;
	const state = { down: false };

	const nodesOf = (apex) => {
		const nodes = {};
		for (const name of NAMES) {
			if (!name.endsWith(`.${apex}`) || !yes(0.7)) continue;
			nodes[name] = yes(0.35) ? host(`10.0.10.${1 + Math.floor(random() * 200)}`) : alias(pick(NAMES.filter((other) => other !== name)));
		}
		return nodes;
	};
	const zones = () => {
		const list = [hosted("infra.example.org.", { "ns.infra.example.org.": host(`10.0.12.${Math.floor(random() * 3)}`) })];
		if (yes(0.95)) list.push(hosted("example.com.", nodesOf("example.com.")));
		if (yes(0.6)) list.push(hosted("lan.example.com.", nodesOf("lan.example.com."), { hidden: yes(0.6) }));
		if (yes(0.6)) list.push(routed("corp.example.net.", pick(["forward", "stub"]), { views: yes(0.6) ? "*" : ["lan"], hidden: yes(0.4), fingerprint: String(Math.floor(random() * 3)).padStart(64, "0") }));
		const index = indexOf(list, { disabled: yes(0.5) ? [{ zone: "off.example.org.", hidden: yes(0.5) }] : [] });
		if (yes(0.15) && list.length > 1) return heldIndex(index, [{ zone: pick(["example.com.", "infra.example.org."]), everyone: yes(0.5) }], ++strict);
		return Object.freeze({ ...index, strict });
	};
	const views = () => {
		// mostly each client is what it is; now and then it has moved
		const map = Object.fromEntries(CLIENTS.map(([address, as]) => [address, yes(0.75) ? as : pick(CLIENTS)[1]]));
		return Object.freeze({ version: 1, classify: (address) => map[address] });
	};

	const table = {};
	NAMES.forEach((name, i) => {
		table[name] = yes(0.5) && i < NAMES.length - 1 ? { to: pick(NAMES.slice(i + 1)) } : yes(0.2) ? { nx: true } : { a: 1 + Math.floor(random() * 200), fails: yes(0.15), flaky: yes(0.3) };
	});
	const hash = (value) => [...value].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7);
	const ttl = (name) => [1, 30, 300, 300][name.charCodeAt(0) % 4];
	/** What the resolver says, by the name, the route and, for some names, where our zones say their server is. */
	const answers = (question, options) => {
		const route = options.route?.id ?? "";
		const records = [];
		let name = question.name;
		const none = () => part({ rcode: table[name] === undefined || table[name].nx ? 3 : 0, answers: records, authorities: [recSoa("net.", 60)] });
		for (;;) {
			const entry = table[name] ?? { nx: true };
			if (entry.nx) return none();
			if (entry.a !== undefined) {
				if (entry.fails || (entry.flaky && state.down)) throw Object.assign(new Error("unreachable"), { code: "unreachable" });
				if (question.type !== 1 && question.type !== 255) return none();
				const said = name[0] === "a" || name[0] === "c" ? JSON.stringify(options.address("ns.infra.example.org.", null)) : "";
				return part({ answers: [...records, recA(name, `203.0.113.${(entry.a + hash(route + said)) % 250}`, ttl(name))] });
			}
			records.push(recCname(name, entry.to, ttl(name)));
			if (options.stop(entry.to)) return part({ answers: records, next: entry.to });
			name = entry.to;
		}
	};
	return { random, pick, yes, state, zones, views, answers };
}

const lower = (record) => text(record).toLowerCase();

/** A packet's reply as it is compared. */
function ofPacket(bytes) {
	const reply = wire.decode(bytes);
	return {
		rcode: reply.rcode,
		flags: FLAGS.filter((flag) => reply.flags[flag] === true),
		error: (reply.edns?.options ?? []).filter((option) => option.code === 15).map((option) => option.infoCode),
		size: bytes.length,
		answers: reply.answers.map(lower),
		authorities: reply.authorities.map(lower)
	};
}

/** A lookup's reply as it is compared. */
const ofLookup = (reply) => ({
	rcode: reply.rcode,
	flags: reply.flags,
	error: reply.error === null ? [] : [reply.error.code],
	size: reply.size,
	answers: reply.answers.map(lower),
	authorities: reply.authorities.map(lower)
});

/**
 * Run the worlds. Both engines get the same packets; the second is also asked each question as a lookup, first. So what the lookup
 * says is compared with the first engine's packet, and the two engines' packets with each other.
 * @param {object} [args]
 * @param {Function} [args.create] - the engine that is asked the lookups, when it isn't the one under `src`
 * @param {boolean} [args.first] - stop at the first difference
 */
async function compare({ create = null, first = false } = {}) {
	const result = { questions: 0, waited: 0, changed: 0, wrong: [], traced: [], cases: new Set(), draws: 0, pairs: new Set() };
	const drawn = (pair) => {
		result.draws++;
		result.pairs.add(pair);
	};
	for (let k = 0; k < WORLDS && !(first && result.wrong.length > 0); k++) {
		const world = worldOf(k + 1, drawn);
		const { pick, yes, state, answers } = world;
		const index = world.zones();
		const views = world.views();
		const a = await env({ index, views, transport: "tcp", answers });
		const b = await env({ index, views, transport: "tcp", answers, create });
		let id = 0;
		for (let i = 0; i < QUESTIONS; i++) {
			if (yes(0.15)) {
				const zones = world.zones();
				a.push(zones);
				b.push(zones);
			}
			let step = yes(0.5) ? 2000 : 0;
			// past every retry time, so that a resolver that came back is not hidden by one
			if (yes(0.15)) {
				state.down = !state.down;
				step = 60_000;
			}
			a.clock.advance(step);
			b.clock.advance(step);
			const over = { name: pick(NAMES), type: pick(TYPES), id: ++id };
			const [address] = pick(CLIENTS);
			const calls = b.calls.length;
			const out = b.engine.lookup({ name: over.name, type: over.type, client: address, listener: "lan", transport: "tcp" });
			out.catch(() => {});
			if (b.calls.length > calls) {
				result.waited++;
				// the zones or the views change while the lookup waits: the packet asked afterwards sees the new ones
				if (yes(0.3)) {
					result.changed++;
					if (yes(0.5)) {
						const zones = world.zones();
						a.push(zones);
						b.push(zones);
					} else {
						const next = world.views();
						a.views(next);
						b.views(next);
					}
				}
			}
			await b.pump();
			const looked = ofLookup(await out);
			const source = { address, port: 40000 };
			await a.answer(over, source);
			await b.answer(over, source);
			const sent = ofPacket(a.channel.sent.at(-1).bytes);
			const other = ofPacket(b.channel.sent.at(-1).bytes);
			result.questions++;
			result.cases.add(JSON.stringify([over.name, over.type, address, looked]));
			if (JSON.stringify(looked) !== JSON.stringify(sent)) result.wrong.push({ world: k, i, over, address, looked, sent });
			if (JSON.stringify(other) !== JSON.stringify(sent)) result.traced.push({ world: k, i, over, address, other, sent });
			if (first && result.wrong.length > 0) break;
		}
	}
	return result;
}

/**
 * The fault the worlds, with their small memory use, can't meet: a lookup that marks what it looks at as just used. True when the
 * entry a lookup looked at is still the first to go.
 */
async function leftInPlace(create) {
	const big = (q) => part({ answers: Array.from({ length: 200 }, (_, i) => recA(q.name, `10.0.20.${i}`)) });
	const api = await env({ answers: big, create, policy: { rrl: { rate: 0 }, cache: { size: 1024 * 1024 } }, views: Object.freeze({ version: 1, classify: () => LANC }) });
	const entries = () => api.engine.status().cache.entries;
	await api.answer({ name: "first.example.net." });
	await api.answer({ name: "second.example.net." });
	const out = api.engine.lookup({ name: "first.example.net.", type: 1, client: "10.0.10.50", listener: "lan" });
	await api.pump();
	await out;
	let held = entries();
	for (let i = 0; i < 2000; i++) {
		await api.answer({ name: `n${i}.example.net.` });
		if (entries() <= held) break;
		held = entries();
	}
	const names = api.engine.cache.dump({ limit: 1000 }).entries.map((entry) => entry.name);
	return !names.includes("first.example.net.") && names.includes("second.example.net.");
}

/** Each fault: a text of `engine.mjs`, there exactly once, and what takes its place. It changes what a lookup does and no packet. */
const FAULTS = {
	"a lookup's call without stop": ["dnssec: options.dnssec,\n\t\t\tstop,", "dnssec: options.dnssec,\n\t\t\tstop: q.look === null ? stop : () => false,"],
	"the client of the first run": ["const client = eyes(q, g);", "const client = (q.first ??= eyes(q, g));"],
	"TTLs not lowered": ["aged(part, clock.now())", "aged(part, q.look === null ? clock.now() : part.stored)"],
	"an entry marked as used": ["partOver(q.look === null, held, name, how)", "partOver(true, held, name, how)"]
};

/** `createEngine` of a copy of the engine with a fault in it, in a folder of its own under `tmp`, removed by the row. */
async function faulty(folder, [from, to]) {
	await cp(fileURLToPath(new URL("../../src/lib/engine/", import.meta.url)), folder, { recursive: true });
	const code = await readFile(`${folder}engine.mjs`, "utf8");
	if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
	await writeFile(`${folder}engine.mjs`, code.replace(from, () => to));
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}engine.mjs`).href)).createEngine;
}

async function withFault(name, run) {
	const folder = fileURLToPath(new URL(`../../tmp/s10-fault-${process.pid}-${Object.keys(FAULTS).indexOf(name)}/`, import.meta.url));
	try {
		return await run(await faulty(folder, FAULTS[name]));
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

describe("lookup says what a packet is told", () => {
	it(`in ${WORLDS} worlds of ${QUESTIONS} questions`, { timeout: 600_000 }, async () => {
		const result = await compare();
		console.log("S10 same", JSON.stringify({ questions: result.questions, different: result.cases.size, waited: result.waited, changed: result.changed, draws: result.draws, wrong: result.wrong.length, traced: result.traced.length }));
		// the generator never came round again, in one world or from one world into another
		expect(result.pairs.size).toBe(result.draws);
		expect(result.wrong.slice(0, 3)).toEqual([]);
		expect(result.traced.slice(0, 3)).toEqual([]);
		expect(result.cases.size).toBeGreaterThanOrEqual(1500);
		expect(result.changed).toBeGreaterThan(100);
	});

	for (const name of ["a lookup's call without stop", "the client of the first run", "TTLs not lowered"]) {
		it(`finds the fault: ${name}`, { timeout: 600_000 }, async () => {
			const result = await withFault(name, (create) => compare({ create, first: true }));
			expect(result.wrong.length).toBeGreaterThan(0);
		});
	}

	it("finds the fault: an entry marked as used", async () => {
		expect(await leftInPlace(null)).toBe(true);
		expect(await withFault("an entry marked as used", leftInPlace)).toBe(false);
	});
});
