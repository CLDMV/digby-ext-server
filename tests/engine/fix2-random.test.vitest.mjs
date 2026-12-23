/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/fix2-random.test.vitest.mjs
 *	@Date: 2026-12-23T12:00:00-08:00 (1798056000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:00:00-08:00 (1798056000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview S5 follow-up, point 3 (CLDMV/digby#13): 6,000 random parts, in and out of order, through the real misses, compared with
 * a reference that is written apart from `miss.mjs` and works by position instead of by walking. The run prints how many different
 * shapes it drew and how many the engine refused, and two faults built into the reference show that a difference is found.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, a, ask, fill, make } from "../helpers/miss-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";

const CASES = 6000;
const POOL = [NAME, "a.example.net.", "b.example.net.", "c.example.net.", "d.example.org.", "host.example.net."];
const cname = (name, target) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl: 3600, data: { target } });
const other = (name, type) => ({ name, type, class: CLASS.IN, ttl: 3600, data: {} });

/** One random part and its question: a symbolic shape (no TTLs or addresses), and the part itself. */
function draw(random) {
	const pick = (list) => list[Math.floor(random() * list.length)];
	const type = pick([TYPE.A, TYPE.A, TYPE.A, 28, 15, TYPE.CNAME, TYPE.ANY]);
	const length = Math.floor(random() * 5);
	const names = [NAME, ...POOL.slice(1).sort(() => random() - 0.5)].slice(0, length + 1);
	const links = [];
	for (let i = 0; i < length; i++) links.push([names[i], names[i + 1]]);
	const end = names[length];
	// what is done to the chain: up to two of these
	for (let n = Math.floor(random() * 3); n > 0 && links.length > 0; n--) {
		const kind = Math.floor(random() * 6);
		const i = Math.floor(random() * links.length);
		if (kind === 0 && links.length > 1) [links[i], links[(i + 1) % links.length]] = [links[(i + 1) % links.length], links[i]];
		else if (kind === 1) links.splice(i, 0, [links[i][0], pick(POOL)]);
		else if (kind === 2) links.push([pick(POOL), pick(POOL)]);
		else if (kind === 3) links[links.length - 1] = [links[links.length - 1][0], pick(names)];
		else if (kind === 4) links.reverse();
		else links.splice(i, 1);
	}
	const recase = random() < 0.2;
	const shape = [type, links.map(([from, to]) => `${from}>${to}`).join(","), recase];
	const answers = links.map(([from, to]) => cname(recase ? from.toUpperCase() : from, recase ? to.toLowerCase() : to));
	const where = pick(["end", "end", "end", "start", "other", "none", "none"]);
	if (where !== "none") {
		const owner = where === "end" ? end : where === "start" ? NAME : "host.example.net.";
		const record = random() < 0.8 ? a(recase ? owner.toUpperCase() : owner, "10.0.10.7", 1 + Math.floor(random() * 9)) : other(owner, 16);
		answers.splice(Math.floor(random() * (answers.length + 1)), 0, record);
	}
	shape.push(where);
	if (random() < 0.25) {
		const covered = random() < 0.5 ? 39 : 1;
		answers.splice(Math.floor(random() * (answers.length + 1)), 0, { ...other(pick([...names, ...names, "example.net.", "net.", pick(POOL)]), 46), data: { typeCovered: covered } });
		shape.push(`rrsig${covered}`);
	}
	if (random() < 0.15) {
		const owner = pick(["example.net.", "example.net.", "example.net.", "net.", ".", "example.org."]);
		answers.splice(0, 0, other(owner, 39));
		shape.push(`dname ${owner}`);
	}
	const lastTarget = links.length > 0 ? links[links.length - 1][1] : null;
	const next = pick([null, null, lastTarget, end, pick(POOL)]);
	shape.push(next);
	const rcode = pick([0, 0, 3, 2]);
	shape.push(rcode);
	return { type, shape: JSON.stringify(shape), part: { rcode, answers, authorities: [], authenticated: false, next } };
}

/**
 * The reference: written apart from the source, by position. The CNAMEs listed, in their order, must be exactly the links one after
 * the other from the question's name; then `next`, or, with none, the records that are not CNAME, RRSIG or DNAME, must be at the end
 * (the question's name when there is no chain). A CNAME or ANY question has no `next` and every record at its name. An error rcode is a
 * failure that raises no counter, whatever the records are.
 * @param {number} type
 * @param {object} part
 * @param {string | null} fault - a fault built into the reference, to show that the run finds a difference
 * @returns {"ok" | "refused" | "failure"} what the engine does with the part
 */
function reference(type, part, fault) {
	if (part.rcode !== 0 && part.rcode !== 3) return "failure";
	return wellFormed(type, part, fault) ? "ok" : "refused";
}

/** `name` is a strict descendant of `top` (the pool has no escapes, so a dot before `top` marks a label boundary). */
const below = (name, top) => (top === "." ? name !== "." : name.endsWith(`.${top}`));

function wellFormed(type, part, fault) {
	const lower = (name) => name.toLowerCase();
	const listed = part.answers.filter((record) => record.type === TYPE.CNAME);
	if (type === TYPE.CNAME || type === TYPE.ANY) {
		if (part.next !== null) return false;
		const own = lower(NAME);
		// a DNAME at a strict ancestor of the name asked, and an RRSIG over type DNAME at such an owner, with the CNAME at the name itself
		const owners = part.answers.filter((record) => record.type === 39 && lower(record.name) !== own && below(own, lower(record.name))).map((record) => lower(record.name));
		if (owners.length > 0 && !part.answers.some((record) => record.type === TYPE.CNAME && lower(record.name) === own)) return false;
		return part.answers.every((record) => lower(record.name) === own || (owners.includes(lower(record.name)) && (record.type === 39 || (record.type === 46 && record.data.typeCovered === 39))));
	}
	const route = [lower(NAME)];
	for (const record of listed) route.push(lower(record.data.target));
	for (let i = 0; i < listed.length; i++) {
		// the i-th CNAME listed is owned by the i-th name of the route, unless the fault lets the order go
		if (fault !== "order" && lower(listed[i].name) !== route[i]) return false;
		if (fault === "order" && !route.includes(lower(listed[i].name))) return false;
	}
	if (new Set(route).size !== route.length) return false;
	const end = route[route.length - 1];
	// a DNAME at a strict ancestor of a name of the chain (or at the end, for a DNAME question), and an RRSIG at a name of the chain or such a DNAME
	const dnames = part.answers.filter((record) => record.type === 39).map((record) => lower(record.name));
	if (!dnames.every((owner) => (type === 39 && owner === end) || route.some((name) => below(name, owner)))) return false;
	if (!part.answers.every((record) => record.type !== 46 || route.includes(lower(record.name)) || dnames.includes(lower(record.name)))) return false;
	if (part.next !== null) return listed.length > 0 && lower(part.next) === end && part.answers.every((record) => [TYPE.CNAME, 46, 39].includes(record.type));
	if (fault === "owner") return true;
	return part.answers.every((record) => [TYPE.CNAME, 46, 39].includes(record.type) || lower(record.name) === end);
}

let memo = null;
async function run() {
	if (memo !== null) return memo;
	const next = seeded(0xf1d20000);
	// the generator must not repeat: every window of three draws in a row is different
	let last = [0, 0];
	let draws = 0;
	const windows = new Set();
	const random = () => {
		const v = next();
		draws++;
		windows.add(`${last[0]}|${last[1]}|${v}`);
		last = [last[1], v];
		return v;
	};
	const cases = [];
	const shapes = new Set();
	let refused = 0;
	let accepted = 0;
	let dnames = 0;
	let faults = 0;
	for (let i = 0; i < CASES; i++) {
		const { type, shape, part } = draw(random);
		shapes.add(shape);
		const env = make();
		const result = await fill(env, part, { type, lan: false, from: "203.0.113.9" });
		const engine = result.status === "ok" ? "ok" : env.stats.fault > 0 ? "refused" : "failure";
		if (engine === "refused") refused++;
		if (engine === "ok") {
			accepted++;
			if (part.answers.some((record) => record.type === 39)) dnames++;
		}
		faults += env.stats.fault;
		cases.push({ type, shape, part, engine });
	}
	return (memo = { cases, shapes: shapes.size, refused, accepted, dnames, faults, draws, windows: windows.size });
}
const differ = (data, fault) => data.cases.filter((one) => reference(one.type, one.part, fault) !== one.engine);

describe("S5 fix2 point 3: 6,000 random parts against a reference written apart", () => {
	it("fix2.3.7 the engine and the reference agree on every part, and each refusal is a fault", async () => {
		const data = await run();
		expect(differ(data, null).slice(0, 3).map((one) => one.shape)).toEqual([]);
		expect(data.faults).toBe(data.refused);
	});
	it("fix2.3.8 the run draws many different shapes, and both refused and accepted parts are many", async () => {
		const data = await run();
		console.info(`RANDOM CASES ${data.shapes} different of ${CASES}, refused ${data.refused}`);
		console.info(`RANDOM DNAME accepted ${data.dnames} of ${data.accepted} accepted parts`);
		console.info(`RANDOM DRAWS ${data.draws}, different windows of three ${data.windows}`);
		expect(data.windows).toBe(data.draws);
		expect(data.shapes).toBeGreaterThan(500);
		expect(data.refused).toBeGreaterThan(CASES * 0.1);
		expect(data.accepted).toBeGreaterThan(CASES * 0.1);
		expect(data.dnames).toBeGreaterThan(20);
	});
	it("fix2.3.9 fault 1: a reference that lets the order of the CNAMEs go is found out", async () => {
		const found = differ(await run(), "order");
		console.info(`RANDOM FAULT 1 found in ${found.length} cases`);
		expect(found.length).toBeGreaterThan(0);
	});
	it("fix2.3.10 fault 2: a reference that doesn't look at who owns the records is found out", async () => {
		const found = differ(await run(), "owner");
		console.info(`RANDOM FAULT 2 found in ${found.length} cases`);
		expect(found.length).toBeGreaterThan(0);
	});
});
