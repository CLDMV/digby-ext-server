/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x5-hidden.test.vitest.mjs
 *	@Date: 2026-12-25T20:00:00-08:00 (1798257600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:00:00-08:00 (1798257600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview X5 part A, E8 (CLDMV/digby#13, #16): `address(name, { kind: "hidden" })`, and what follows from it: a client
 * outside can't tell a private zone that is on from one that is off or failed, and nobody is asked about its names.
 */

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { address } from "../../src/lib/engine/zone.mjs";
import { seeded, zeroStats } from "../helpers/reply-fixtures.mjs";
import { client, host, indexOf, outside, routed } from "../helpers/s3-zones.mjs";
import { env, hosted, lan, once, out } from "../helpers/s7b-env.mjs";
import { rules } from "../helpers/x5-env.mjs";

const HIDDEN = { kind: "hidden" };
const PRIVATE = "lan.example.com.";
const private_ = () => hosted(PRIVATE, { [`host.${PRIVATE}`]: host("10.0.10.20") }, { hidden: true });
const FORWARD = () => routed("example.com.", "forward");

/** The index with the private zone on, switched off, or off and failed. */
function world(state, more = []) {
	const gone = [{ zone: PRIVATE, hidden: true }];
	if (state === "on") return indexOf([private_(), ...more]);
	return indexOf(more, state === "off" ? { disabled: gone } : { failed: gone });
}

describe("X5: E8", () => {
	it("x5-hidden P33 address says of a hidden name that it has none, outside only", () => {
		const index = indexOf([hosted("example.net.", {}), routed("lan.example.com.", "forward", { hidden: true }), routed("pub.lan.example.com.", "forward"), hosted("home.arpa.", {}, { hidden: true })]);
		const names = ["h.lan.example.com.", "lan.example.com.", "x.pub.lan.example.com.", "www.example.net.", "example.org.", "home.arpa.", "h.home.arpa."];
		const none = { addresses: [] };
		expect(names.map((name) => address(index, outside(), name, HIDDEN))).toEqual([none, none, null, null, null, null, none]);
		expect(names.map((name) => address(index, client(), name, HIDDEN))).toEqual(names.map(() => null));
		const stats = zeroStats();
		expect([address({ ...index, zones: null }, outside(), "www.example.net.", HIDDEN, stats), stats.fault]).toEqual([none, 1]);
	});

	it("x5-hidden P34 outside, a private zone on, off or failed gives the same octets and is never asked about", async () => {
		const different = [];
		let cases = 0;
		let blocked = 0;
		for (const below of [false, true]) {
			for (const name of [`host.${PRIVATE}`, PRIVATE, "www.example.org."]) {
				for (const type of [1, 16, 43]) {
					const seen = [];
					for (const state of ["on", "off", "failed"]) {
						const stand = rules({ aliases: { "www.example.org.": `host.${PRIVATE}` } });
						const api = await env({ index: world(state, below ? [FORWARD()] : []), answers: stand.answers });
						await once(api, { name, type }, out());
						seen.push(Buffer.from(api.channel.sent.at(-1).bytes).toString("hex"));
						expect([state, name, type, api.last().rcode]).toEqual([state, name, type, 2]);
						expect(stand.outside.filter((asked) => asked.endsWith(PRIVATE))).toEqual([]);
						blocked += stand.blocked.length;
					}
					cases++;
					if (new Set(seen).size !== 1) different.push(`${below} ${name} ${type}`);
				}
			}
		}
		expect([cases, different]).toEqual([18, []]);
		expect(blocked).toBeGreaterThanOrEqual(54);
	});

	it.each([false, true])("x5-hidden P34b on the LAN: the zone's answer when on, as if it were not there when off (forward above: %s)", async (below) => {
		const found = [];
		for (const state of ["on", "off"]) {
			const api = await env({ index: world(state, below ? [FORWARD()] : []), answers: rules().answers });
			found.push(await once(api, { name: `host.${PRIVATE}` }, lan()));
		}
		expect(found).toEqual(["0 [] 10.0.10.20", "0 [] 203.0.113.7"]);
	});

	it("x5-hidden P34c outside, a name of the visible forward zone above a private one is answered through the route", async () => {
		const stand = rules();
		const api = await env({ index: world("on", [FORWARD()]), answers: stand.answers });
		expect(await once(api, { name: "www.example.com." }, out())).toBe("0 [] 203.0.113.7");
		expect([stand.outside, api.calls[0].options.route.zone]).toEqual([["www.example.com."], "example.com."]);
	});

	it.each(["on", "off"])("x5-hidden P34e outside, a private forward zone for the root hides no public name (%s)", async (state) => {
		const index = state === "on" ? indexOf([private_(), routed(".", "forward", { hidden: true })]) : indexOf([private_()], { disabled: [{ zone: ".", hidden: true }] });
		const api = await env({ index, answers: rules().answers });
		expect([await once(api, { name: "www.example.net." }, out()), await once(api, { name: `host.${PRIVATE}` }, out())]).toEqual(["0 [] 203.0.113.7", "2 []"]);
		expect(api.calls[0].options.route).toBe(null);
	});

	it("x5-hidden P34d a private zone taken away: the same question is asked again at once", async () => {
		const api = await env({ index: world("on"), answers: rules().answers });
		const first = await once(api, { name: `host.${PRIVATE}` }, out());
		api.push(indexOf([]));
		expect([first, await once(api, { name: `host.${PRIVATE}` }, out()), api.calls.length]).toEqual(["2 []", "0 [] 203.0.113.7", 2]);
	});
});

/** Six places a zone can be, in two branches three deep. */
const PLACES = ["a.example.com.", "b.a.example.com.", "c.b.a.example.com.", "d.example.com.", "e.d.example.com.", "f.e.d.example.com."];
const atOrBelow = (name, zone) => name === zone || name.endsWith(`.${zone}`);

/** Whether a client outside may not learn of this name: worked out from the drawn list alone. */
function expectedHidden(zones, name) {
	const counting = zones.filter((zone) => atOrBelow(name, zone.name) && (zone.state !== "off" || zone.hidden));
	counting.sort((a, b) => b.name.length - a.name.length);
	return counting.length > 0 && counting[0].hidden;
}

/** One world and 30 questions from outside. */
async function run(seed, create) {
	const random = seeded(seed);
	const drawn = new Set();
	let draws = 0;
	const roll = () => {
		const value = random();
		drawn.add(value);
		draws++;
		return value;
	};
	const pick = (list) => list[Math.floor(roll() * list.length)];
	const zones = [];
	for (const name of PLACES) {
		if (roll() < 0.4) continue;
		zones.push({ name, kind: pick(["hosted", "forward", "stub"]), hidden: roll() < 0.5, state: pick(["on", "on", "off", "failed"]) });
	}
	const snapshot = (zone) => (zone.kind === "hosted" ? hosted(zone.name, {}, { hidden: zone.hidden }) : routed(zone.name, zone.kind, { hidden: zone.hidden }));
	const entries = (state) => zones.filter((zone) => zone.state === state).map((zone) => ({ zone: zone.name, hidden: zone.hidden }));
	const index = indexOf(zones.filter((zone) => zone.state === "on").map(snapshot), { disabled: entries("off"), failed: entries("failed") });
	const stand = rules();
	const api = await env({ index, answers: stand.answers, create });
	const result = { leaked: [], overBlocked: [], cases: [], asked: 0, repeats: 0 };
	for (let i = 0; i < 30; i++) {
		const name = `${pick(["", "host.", "x.y."])}${pick(PLACES)}`;
		const type = pick([1, 16, 43]);
		await once(api, { name, type }, out());
		if (expectedHidden(zones, name)) result.cases.push(JSON.stringify([zones.filter((zone) => atOrBelow(name, zone.name)), name, type]));
	}
	result.asked = stand.outside.length;
	result.leaked = stand.outside.filter((name) => expectedHidden(zones, name));
	result.overBlocked = stand.blocked.filter((name) => !expectedHidden(zones, name));
	result.repeats = draws - drawn.size;
	return result;
}

/** `createEngine` of a copy of the engine with one text of `zone.mjs` replaced. */
async function faulty(folder, [from, to]) {
	await cp(fileURLToPath(new URL("../../src/lib/engine/", import.meta.url)), folder, { recursive: true });
	const code = await readFile(`${folder}zone.mjs`, "utf8");
	if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
	await writeFile(`${folder}zone.mjs`, code.replace(from, () => to));
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}engine.mjs`).href)).createEngine;
}

const E8 = "hiddenAt(index, name, { root: false }) ? none() : null";
const FAULTS = {
	"switched-off zones are passed over": [E8, "findZone(index, name, { lan: true })?.hidden === true ? none() : null"],
	"only a zone's own name is hidden": [E8, "index.zones.get(name)?.hidden === true ? none() : null"]
};

describe("X5: random worlds", () => {
	it("x5-hidden random: no hidden name reaches outside, and no other is refused", async () => {
		const cases = new Set();
		const wrong = [];
		let asked = 0;
		let repeats = 0;
		for (let seed = 1; seed <= 200; seed++) {
			const one = await run(seed);
			for (const found of one.cases) cases.add(found);
			wrong.push(...one.leaked.map((name) => `${seed} leaked ${name}`), ...one.overBlocked.map((name) => `${seed} blocked ${name}`));
			asked += one.asked;
			repeats += one.repeats;
		}
		console.log("x5 random", JSON.stringify({ hidden: cases.size, asked, repeats, wrong: wrong.length }));
		expect(wrong.slice(0, 3)).toEqual([]);
		expect([repeats, cases.size >= 300, asked >= 300]).toEqual([0, true, true]);
	}, 600_000);

	it("x5-hidden random: the run finds each fault built into the engine", async () => {
		const found = {};
		for (const [n, [fault, edit]] of Object.entries({ "no fault": [E8, E8], ...FAULTS }).entries()) {
			const folder = fileURLToPath(new URL(`../../tmp/x5-fault-${process.pid}-${n}/`, import.meta.url));
			await mkdir(folder, { recursive: true });
			try {
				const create = await faulty(folder, edit);
				found[fault] = false;
				for (let seed = 1; seed <= (fault === "no fault" ? 10 : 60) && !found[fault]; seed++) found[fault] = (await run(seed, create)).leaked.length > 0;
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		}
		expect(found).toEqual({ "no fault": false, ...Object.fromEntries(Object.keys(FAULTS).map((fault) => [fault, true])) });
	}, 600_000);
});
