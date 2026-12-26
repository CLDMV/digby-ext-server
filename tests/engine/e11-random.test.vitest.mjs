/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e11-random.test.vitest.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Random runs of the list of who asks against a plain model that keeps every question with its time (CLDMV/digby#113,
 * row A24). The faults are copies of `askers.mjs` with one rule wrong, which the same runs have to find.
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { HOME, MINUTE, NOREC, PUBLIC, SHUT, viewsOf } from "../helpers/askers-env.mjs";
import { createClock } from "../helpers/clock.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { parseAddress } from "../../src/lib/engine/address.mjs";

const RUNS = 300;
const STEPS = 400;
/** The seed of run `n` is far from that of the next, so no run walks the draws of another. */
const seedOf = (n) => 1_000_003 * (n + 1);
const DAY = 24 * 60 * MINUTE;
const ADDRESSES = [...Array.from({ length: 9 }, (_, i) => `10.0.10.${i + 1}`), "203.0.113.1", "203.0.113.2", "203.0.113.3"];
const LISTENERS = ["lan", "guest"];
const CLIENTS = [HOME, HOME, HOME, PUBLIC, SHUT, NOREC];
const near = (octets) => octets[0] === 10;
const place = (client) => (!client.internal ? "outside" : client.recursion ? "inside" : "recursion");
const side = ({ view, internal, recursion }) => ({ view, internal, recursion });

/** The model: every question with its time, and nothing counted ahead. */
function model(clock, held) {
	const map = new Map();
	let seen = null;
	const minute = (time) => Math.floor(time / MINUTE);
	const count = (one) => one.times.filter((time) => minute(time) > minute(clock.now()) - 10).length;
	const lapse = (one) => {
		if (clock.now() - one.times.at(-1) >= DAY) Object.assign(one, { turned: false, since: null });
	};
	const judge = (one) => {
		if (place(one.client) === "inside") Object.assign(one, { turned: false, since: null });
		else if (one.near && one.since === null && (one.turned || count(one) > 50)) one.since = clock.wall();
	};
	const settle = () => {
		if (held.views === seen) return;
		seen = held.views;
		for (const one of map.values()) {
			lapse(one);
			one.client = seen.classify(one.address, one.listener);
			judge(one);
		}
	};
	const busiest = (list) => list.sort((a, b) => count(b) - count(a) || b.times.at(-1) - a.times.at(-1));
	return {
		map,
		count,
		asked(address, listener, client) {
			settle();
			let one = map.get(`${address}|${listener}`);
			if (one === undefined) {
				const local = near(parseAddress(address));
				if (!local && place(client) !== "inside") return;
				one = { address, listener, near: local, times: [], turned: false, since: null, client };
				map.set(`${address}|${listener}`, one);
			} else lapse(one);
			one.times.push(clock.now());
			one.client = client;
			judge(one);
		},
		turned(address, listener) {
			settle();
			const one = map.get(`${address}|${listener}`);
			if (one === undefined) return;
			lapse(one);
			one.turned = true;
			judge(one);
		},
		strangers() {
			settle();
			for (const one of map.values()) lapse(one);
			return busiest([...map.values()].filter((one) => one.since !== null)).map((one) => ({
				address: one.address,
				listener: one.listener,
				asked: count(one),
				refused: one.turned,
				reason: place(one.client),
				since: one.since
			}));
		},
		leaving(classify) {
			settle();
			return busiest([...map.values()].filter((one) => place(one.client) === "inside" && count(one) > 50))
				.map((one) => ({ one, after: classify(one.address, one.listener) }))
				.filter(({ after }) => place(after) !== "inside")
				.map(({ one, after }) => ({ address: one.address, listener: one.listener, asked: count(one), before: side(one.client), after: side(after) }));
		}
	};
}

/**
 * Runs until the first step at which the list and the model differ.
 * @returns {{ wrong: string|null, states: number, draws: number, seen: object }}
 */
function walk(createAskers, runs) {
	const states = new Set();
	// a value alone repeats by chance among so many; a pair of neighbours does not, unless the generator came round
	const draws = new Set();
	const seen = { strangers: 0, leaving: 0, lapsed: 0 };
	let drawn = 0;
	let before = -1;
	for (let run = 0; run < runs; run++) {
		const random = seeded(seedOf(run));
		const draw = () => {
			const value = random();
			draws.add(`${before},${value}`);
			before = value;
			drawn++;
			return value;
		};
		const pick = (list) => list[Math.floor(draw() * list.length)];
		const snapshots = Array.from({ length: 4 }, (_, version) => {
			const table = new Map();
			for (const address of ADDRESSES) for (const listener of LISTENERS) table.set(`${address}|${listener}`, pick(CLIENTS));
			return viewsOf((address, listener) => table.get(`${address}|${listener}`), version);
		});
		const clock = createClock();
		const held = { views: snapshots[0] };
		const real = createAskers({ near, views: () => held.views, clock });
		const plain = model(clock, held);
		const hot = [pick(ADDRESSES), pick(ADDRESSES)];
		for (let step = 0; step < STEPS; step++) {
			const what = draw();
			const address = draw() < 0.5 ? pick(hot) : pick(ADDRESSES);
			const listener = pick(LISTENERS);
			if (what < 0.45) {
				const times = draw() < 0.3 ? 1 + Math.floor(draw() * 60) : 1;
				for (let i = 0; i < times; i++) {
					const client = held.views.classify(address, listener);
					real.asked(parseAddress(address), listener, client);
					plain.asked(address, listener, client);
				}
			} else if (what < 0.55) {
				real.turned(parseAddress(address), listener);
				plain.turned(address, listener);
			} else if (what < 0.7) {
				held.views = pick(snapshots);
			} else if (what < 0.98) {
				clock.advance(pick([1000, 20_000, MINUTE, MINUTE, 3 * MINUTE, 9 * MINUTE, 10 * MINUTE]));
			} else {
				clock.advance(pick([DAY - MINUTE, DAY, 2 * DAY]));
				seen.lapsed++;
			}
			const other = pick(snapshots);
			const want = { strangers: plain.strangers(), leaving: plain.leaving(other.classify) };
			const got = { strangers: real.strangers(), leaving: real.leaving(other.classify) };
			if (JSON.stringify(got) !== JSON.stringify(want)) return { wrong: `run ${run}, step ${step}`, states: states.size, draws: drawn - draws.size, seen };
			seen.strangers += want.strangers.length;
			seen.leaving += want.leaving.length;
			states.add(JSON.stringify([...plain.map.values()].map((one) => [one.address, one.listener, plain.count(one), one.turned, one.since !== null, place(one.client)])));
		}
	}
	return { wrong: null, states: states.size, draws: drawn - draws.size, seen };
}

/** Each fault: texts of `askers.mjs`, each there exactly once, and what takes their place. */
const FAULTS = {
	"busy from 50 on": [["countOf(entry, minute) > BUSY;", "countOf(entry, minute) >= BUSY;"]],
	"recursion not looked at": [['return client.recursion === true ? "inside" : "recursion";', 'return "inside";']],
	"a slot never cleared": [["past <= minute; past++) entry.slots[past % SLOTS] = 0;", "past <= minute; past++);"]],
	"a new snapshot seen by a question only": [
		["const now = settle();\n\t\t\tfor (const entry of table.values()) lapse(entry, now);", "const now = clock.now();\n\t\t\tfor (const entry of table.values()) lapse(entry, now);"],
		["const minute = minuteOf(settle());", "const minute = minuteOf(clock.now());"]
	],
	"inside clears nothing": [['if (placeOf(entry.client) === "inside") {\n\t\t\tentry.turned = false;\n\t\t\tentry.since = null;', 'if (placeOf(entry.client) === "inside") {']],
	"the listener not in the key": [
		["const key = listenerKey(text, listener);", "const key = text;"],
		["table.get(listenerKey(textOf(octets), listener))", "table.get(textOf(octets))"]
	]
};

/** `createAskers` of a copy with a fault in it, in a folder of its own under `tmp`. */
async function faulty(folder, edits) {
	await cp(fileURLToPath(new URL("../../src/lib/engine/", import.meta.url)), folder, { recursive: true });
	let code = await readFile(`${folder}askers.mjs`, "utf8");
	for (const [from, to] of edits) {
		if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
		code = code.replace(from, () => to);
	}
	await writeFile(`${folder}askers.mjs`, code);
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}askers.mjs`).href)).createAskers;
}

describe("random runs against a plain model", () => {
	it("A24 the list says what the model says, after every step", async () => {
		const { createAskers } = await import("../../src/lib/engine/askers.mjs");
		const { wrong, states, draws, seen } = walk(createAskers, RUNS);
		console.log("A24", JSON.stringify({ runs: RUNS, steps: STEPS, states, repeatedDraws: draws, ...seen }));
		expect(wrong).toBeNull();
		// the generator never came round again, in one run or from one run into another
		expect(draws).toBe(0);
		expect(states).toBeGreaterThan(5000);
		expect(Math.min(seen.strangers, seen.leaving, seen.lapsed)).toBeGreaterThan(100);
	}, 300_000);

	for (const [name, edits] of Object.entries(FAULTS)) {
		it(`A24 finds the fault "${name}"`, async () => {
			const tmp = fileURLToPath(new URL("../../tmp/", import.meta.url));
			await mkdir(tmp, { recursive: true });
			const folder = `${await mkdtemp(`${tmp}e11-fault-`)}/`;
			try {
				expect(walk(await faulty(folder, edits), RUNS).wrong).not.toBeNull();
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		}, 300_000);
	}
});
