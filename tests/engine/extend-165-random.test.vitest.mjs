/**
 * @fileoverview The random run of the mark `extend: false` (CLDMV/digby#165): 300 seeds of names with different lives, settings
 * that differ and change, and calls that fail or hang, each played with some names marked and again with none. A marked answer
 * is never sent at or after its TTL, and a name that is not marked is answered the same in both. Then a fault planted in a copy
 * of the engine, which the run has to find. The digest it prints is of the runs without marks, to compare with the engine before.
 */

import { createHash } from "node:crypto";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { env, reject, settle, text, wire } from "../helpers/s7b-env.mjs";
import { part, recA, recSoa } from "../helpers/s3-zones.mjs";

const SEEDS = 300;
const STEPS = 80;
const NAMES = Array.from({ length: 6 }, (_, i) => `n${i}.example.net.`);

/** What one seed does. `drawn` hears each two numbers drawn one after the other. */
function script(seed, drawn) {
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
	/** A `cache.ttl.min` above `cache.ttl.max` is refused, so the higher minimum goes with the default maximum only. */
	const lives = () => pick([{ min: 0, max: 60 }, { min: 30, max: 60 }, { min: 0, max: 604800 }, { min: 3600, max: 604800 }]);
	const settings = () => ({
		rrl: { rate: 0 },
		cache: { ttl: lives(), negative: { max: pick([10800, 10]) }, failure: pick([1, 5]) },
		stale: { enabled: yes(0.8), window: pick([0, 30, 86400]), wait: pick([0, 1800]) },
		prefetch: { enabled: yes(0.7) }
	});
	const names = NAMES.map(() => ({ ttl: pick([1, 5, 12, 20, 60]), kind: pick(["a", "a", "a", "nx", "nodata"]), marked: yes(0.5) }));
	const policy = settings();
	const steps = Array.from({ length: STEPS }, () => ({
		advance: pick([0, 200, 500, 500, 1000, 1000, 5000, 20_000, 61_000]),
		// most questions are for few names, so that some become popular
		name: yes(0.7) ? pick([0, 1]) : pick([2, 3, 4, 5]),
		down: yes(0.25),
		hang: yes(0.2),
		policy: yes(0.03) ? settings() : null
	}));
	return { names, policy, steps };
}

/**
 * Play a script.
 * @param {object} plan - from `script`
 * @param {object} args
 * @param {boolean} args.marks - whether the names the plan marks are marked
 * @param {Function|null} [args.create] - another engine than the one under `src`
 * @returns {Promise<{ lines: { name: number, line: string }[], late: object[], cases: string[], asked: string }>}
 */
async function play(plan, { marks, create = null }) {
	/** When the answer with this name and serial was given to the engine. */
	const stored = new Map();
	const serials = NAMES.map(() => 0);
	let api;
	const answer = (question) => {
		const name = NAMES.indexOf(question.name);
		const { ttl, kind, marked } = plan.names[name];
		const serial = ++serials[name];
		stored.set(`${name} ${serial}`, api.clock.now());
		const soa = recSoa("example.net.", ttl);
		const said =
			kind === "a"
				? part({ answers: [recA(question.name, `10.0.${20 + name}.${serial}`, ttl)] })
				: part({ rcode: kind === "nx" ? 3 : 0, authorities: [{ ...soa, data: { ...soa.data, serial } }] });
		return marks && marked ? { ...said, extend: false } : said;
	};
	const failing = () => {
		throw reject("unreachable");
	};
	api = await env({ answers: answer, policy: plan.policy, create });
	const result = { lines: [], late: [], cases: [], asked: "" };
	let read = 0;
	/** Look at what was sent since the last look. */
	const look = (step) => {
		for (; read < api.channel.sent.length; read++) {
			const reply = wire.decode(api.channel.sent[read].bytes);
			const { ttl, kind, marked } = plan.names[step.name];
			const soa = reply.authorities[0];
			const serial = reply.answers[0]?.data.address.split(".")[3] ?? soa?.data.serial;
			const errors = (reply.edns?.options ?? []).filter((option) => option.code === 15).map((option) => option.infoCode);
			result.lines.push({ name: step.name, line: JSON.stringify([reply.rcode, errors, reply.answers.map(text), reply.authorities.map(text), soa?.data.serial ?? null]) });
			result.cases.push(JSON.stringify([ttl, kind, marked, plan.policy, step.advance, step.down, step.hang, reply.rcode, errors]));
			if (!marks || !marked || serial === undefined) continue;
			const age = api.clock.now() - stored.get(`${step.name} ${serial}`);
			if (age >= ttl * 1000) result.late.push({ name: step.name, ttl, kind, age, rcode: reply.rcode });
		}
	};
	for (const step of plan.steps) {
		api.clock.advance(step.advance);
		await settle();
		if (step.policy !== null) api.engine.configure(step.policy);
		api.ask({ name: NAMES[step.name] });
		await settle();
		look(step);
		if (step.hang) {
			// past stale.wait, then past the deadline
			for (const more of [2000, 2000]) {
				api.clock.advance(more);
				await settle();
				look(step);
			}
		}
		await api.pump(step.down ? failing : answer);
		look(step);
	}
	// what was asked outside and what was counted
	result.asked = JSON.stringify([api.calls.length, api.counters()]);
	return result;
}

/** Play every seed both ways. With `first`, stop at the first marked answer sent too late. */
async function run({ create = null, first = false } = {}) {
	const out = { replies: 0, draws: 0, pairs: new Set(), cases: new Set(), late: [], differs: [], changed: 0, digest: "" };
	const digest = createHash("sha256");
	for (let seed = 1; seed <= SEEDS && !(first && out.late.length > 0); seed++) {
		const plan = script(seed, (pair) => {
			out.draws++;
			out.pairs.add(pair);
		});
		const marked = await play(plan, { marks: true, create });
		out.late.push(...marked.late.map((late) => ({ seed, ...late })));
		if (first) continue;
		const plain = await play(plan, { marks: false, create });
		out.replies += plain.lines.length;
		for (const each of marked.cases) out.cases.add(each);
		for (const { line } of plain.lines) digest.update(line);
		digest.update(plain.asked);
		for (let name = 0; name < NAMES.length; name++) {
			const [a, b] = [marked, plain].map((result) => JSON.stringify(result.lines.filter((each) => each.name === name)));
			if (a === b) continue;
			if (plan.names[name].marked) out.changed++;
			else out.differs.push({ seed, name });
		}
	}
	out.digest = digest.digest("hex");
	return out;
}

/** `createEngine` of a copy of the engine whose marked entries end one second late, in a folder under `tmp`. */
async function late(folder) {
	await cp(fileURLToPath(new URL("../../src/lib/engine/", import.meta.url)), folder, { recursive: true });
	let code = await readFile(`${folder}cache.mjs`, "utf8");
	for (const [from, to] of [
		["!current.stale.enabled) return entry.expires;", "!current.stale.enabled) return entry.expires + (entry.failure === null && !entry.oversize && !mayOutlive(entry.answer) ? 1000 : 0);"],
		["if (now >= entry.expires && endsAtExpiry(entry)) {", "if (now >= entry.expires && (entry.failure !== null || entry.oversize)) {"],
		// the second look at the clock would hide the fault
		["if (endsAtExpiry(entry)) return null;", "if (entry.failure !== null) return null;"]
	]) {
		if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
		code = code.replace(from, () => to);
	}
	await writeFile(`${folder}cache.mjs`, code);
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}engine.mjs`).href)).createEngine;
}

describe("a marked answer in random runs", () => {
	it(`is never sent at or after its TTL, and changes no other name, over ${SEEDS} seeds`, { timeout: 600_000 }, async () => {
		const result = await run();
		console.log("165 random", JSON.stringify({ replies: result.replies, different: result.cases.size, changed: result.changed, draws: result.draws, late: result.late.length, differs: result.differs.length }));
		console.log("165 plain", result.digest, result.replies);
		// the generator never came round again
		expect(result.pairs.size).toBe(result.draws);
		expect(result.late.slice(0, 3)).toEqual([]);
		expect(result.differs.slice(0, 3)).toEqual([]);
		expect(result.changed).toBeGreaterThan(100);
		expect(result.cases.size).toBeGreaterThan(1000);
	});

	it("finds the fault: a marked entry that ends a second late", { timeout: 600_000 }, async () => {
		const folder = fileURLToPath(new URL(`../../tmp/extend-fault-${process.pid}/`, import.meta.url));
		try {
			const result = await run({ create: await late(folder), first: true });
			expect(result.late.length).toBeGreaterThan(0);
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});
});
