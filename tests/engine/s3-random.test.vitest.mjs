/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-random.test.vitest.mjs
 *	@Date: 2026-12-23T10:32:32-08:00 (1798050752)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:32:32-08:00 (1798050752)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview Row 3.31 (CLDMV/digby#13 slice S3): 2,000 random zones and queries against a slow, literal version of RFC 1034 section
 * 4.3.2 with the wildcard rules of RFC 4592, written here from the RFCs and sharing no code with the engine. The zones have wildcards,
 * cuts with and without glue, empty names in between, CNAME chains that loop, leave the zone or cross into a hidden zone, a `lan`
 * variant, private addresses that `stripped` drops, and a hidden zone between a visible zone and a name that is only above it. The
 * generator is mulberry32 from the fixtures. The run prints how many different cases it made, and two built-in faults in the reference
 * show that it finds a difference when there is one.
 */

import { describe, expect, it } from "vitest";
import { answer } from "../../src/lib/engine/answer.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { client, hosted, indexOf, options, outside } from "../helpers/s3-zones.mjs";

const APEX = "example.com.";
const HIDDEN = "p.q.example.com.";
const WORLDS = 2000;
const QUERIES = 8;
const LABELS = ["a", "b", "c"];
const NS = 2;
const CNAME = 5;
const A = 1;
const TXT = 16;

const parentOf = (name) => (name === "." ? null : name.slice(name.indexOf(".") + 1));
const under = (name, apex) => name === apex || name.endsWith(`.${apex}`);
const isPrivate = (rec) => rec.type === A && rec.data.address.startsWith("10.");

// ---- the generator ----

/** Records for one zone: [{ owner, type, data }]. */
function makeRecords(r, apex) {
	const pick = (list) => list[Math.floor(r() * list.length)];
	const state = new Map();
	const records = [];
	let counter = 0;
	const name = (depth, wild) => {
		const labels = Array.from({ length: depth }, () => pick(LABELS));
		if (wild) labels[0] = "*";
		return `${labels.join(".")}.${apex}`;
	};
	const target = () => {
		const x = r();
		if (x < 0.12) return pick(["x.example.net.", "com.", "example.net."]);
		if (x < 0.22) return `${Array.from({ length: Math.floor(r() * 3) }, () => pick(LABELS)).map((l) => `${l}.`).join("")}${HIDDEN}`;
		return Array.from({ length: Math.floor(r() * 4) }, () => `${pick(LABELS)}.`).join("") + (apex === HIDDEN && r() < 0.5 ? HIDDEN : APEX);
	};
	const count = 3 + Math.floor(r() * 7);
	for (let i = 0; i < count; i++) {
		const x = r();
		const depth = 1 + Math.floor(r() * 3);
		if (x < 0.55) {
			const owner = name(depth, r() < 0.25);
			if (state.get(owner) === "cname" || state.get(owner) === "ns") continue;
			state.set(owner, "other");
			const n = counter++;
			if (x < 0.45) records.push({ owner, type: A, data: { address: r() < 0.4 ? `10.0.10.${n % 250}` : `203.0.113.${n % 250}` } });
			else records.push({ owner, type: TXT, data: { text: `t${n}` } });
		} else if (x < 0.75) {
			const owner = name(depth, r() < 0.2);
			if (state.has(owner)) continue;
			state.set(owner, "cname");
			records.push({ owner, type: CNAME, data: { target: target() } });
		} else {
			const owner = name(depth, false);
			if (state.has(owner)) continue;
			state.set(owner, "ns");
			const inZone = r() < 0.7;
			const ns = inZone ? `ns.${owner}` : "ns1.example.net.";
			records.push({ owner, type: NS, data: { target: ns } });
			if (r() < 0.3) records.push({ owner, type: NS, data: { target: "ns2.example.net." } });
			if (inZone && r() < 0.6) records.push({ owner: ns, type: A, data: { address: r() < 0.5 ? "10.0.10.53" : "203.0.113.53" } });
		}
	}
	return records;
}

/** The nodes a compiler makes from records: every ancestor below the apex is there, empty if it has no record of its own. */
function compile(records, apex) {
	const nodes = {};
	const get = (n) => (nodes[n] ??= { ent: true, delegation: false, glue: false, rrsets: {} });
	for (const rec of records) {
		const node = get(rec.owner);
		node.ent = false;
		(node.rrsets[rec.type] ??= { ttl: 3600, records: [] }).records.push(rec.data);
		if (rec.type === NS) node.delegation = true;
		for (let n = parentOf(rec.owner); n !== null && n !== apex && under(n, apex); n = parentOf(n)) get(n);
	}
	return nodes;
}

/** A world: the visible zone, maybe a lan variant, the hidden zone. */
function makeWorld(seed) {
	const r = seeded(seed);
	const P = { apex: APEX, recs: makeRecords(r, APEX), override: [] };
	const H = r() < 0.6 ? { apex: HIDDEN, recs: makeRecords(r, HIDDEN) } : null;
	if (r() < 0.4) {
		const owners = [...new Set(P.recs.filter((x) => x.type === A || x.type === TXT).map((x) => x.owner))].filter((o) => !P.recs.some((x) => x.owner === o && (x.type === CNAME || x.type === NS)));
		for (const owner of owners.slice(0, 2)) P.override.push({ owner, type: A, data: { address: "10.0.20.9" } });
	}
	return { P, H, seed };
}

function snapshots(world) {
	const { P, H } = world;
	const all = compile(P.recs, APEX);
	const apexNode = hosted(APEX, {}).variants.all.nodes[APEX];
	const stripped = { all: { nodes: { [APEX]: apexNode, ...compile(P.recs.filter((x) => !isPrivate(x)), APEX) } } };
	const overridden = new Set(P.override.map((x) => x.owner));
	const variants = P.override.length === 0 ? {} : { lan: { nodes: Object.fromEntries([...overridden].map((o) => [o, { ent: false, delegation: false, glue: false, rrsets: { [A]: { ttl: 3600, records: [{ address: "10.0.20.9" }] } } }])) } };
	const zones = [hosted(APEX, all, { variants, stripped })];
	if (H !== null) zones.push(hosted(HIDDEN, compile(H.recs, HIDDEN), { hidden: true }));
	return zones;
}

// ---- the slow reference: RFC 1034 section 4.3.2 and RFC 4592, on plain record lists ----

function recsFor(world, zone, who, fault) {
	if (zone === world.H) return zone.recs;
	if (who.isLan) {
		const owners = new Set(zone.override.map((x) => x.owner));
		return zone.recs.filter((x) => !owners.has(x.owner)).concat(zone.override);
	}
	return fault === "no-strip" ? zone.recs : zone.recs.filter((x) => !isPrivate(x));
}

/** One name in one zone, by the steps of the RFC. */
function stepIn(apex, recs, name, type, fault) {
	const owners = new Set(recs.map((x) => x.owner));
	const exists = new Set([apex]);
	for (const owner of owners) for (let n = owner; n !== null && under(n, apex); n = parentOf(n)) exists.add(n);
	// step 3b: a cut between the apex and the name, the topmost one
	const chain = [];
	for (let n = name; n !== apex; n = parentOf(n)) chain.unshift(n);
	for (const n of chain) if (recs.some((x) => x.owner === n && x.type === NS)) return { kind: "cut", at: n, recs };
	const at = (owner) => {
		const here = recs.filter((x) => x.owner === owner);
		const typed = here.filter((x) => x.type === type);
		if (typed.length > 0) return { kind: "data", owner: name, found: typed };
		const alias = here.find((x) => x.type === CNAME);
		if (alias !== undefined && type !== CNAME) return { kind: "cname", owner: name, data: alias.data };
		return { kind: "nodata" };
	};
	// step 3a: the name is there
	if (exists.has(name)) return at(name);
	// step 3c and RFC 4592 section 3.3.1: the closest encloser's wildcard
	let encloser = parentOf(name);
	if (fault !== "parent-wildcard") while (!exists.has(encloser)) encloser = parentOf(encloser);
	const wild = `*.${encloser}`;
	if (owners.has(wild)) return at(wild);
	return { kind: "nxdomain" };
}

function reference(world, who, qname, qtype, fault = null) {
	const zoneFor = (name) => {
		let best = null;
		for (const z of [world.P, ...(who.isLan && world.H ? [world.H] : [])]) if (under(name, z.apex) && (best === null || z.apex.length > best.apex.length)) best = z;
		return best;
	};
	const json = (x) => JSON.stringify(x);
	const answers = [];
	const seen = new Set([qname]);
	let name = qname;
	let links = 0;
	let aa = null;
	for (;;) {
		const zone = zoneFor(name);
		if (zone === null) return { rcode: 0, aa: aa ?? false, answers, authorities: [], additionals: [] };
		const recs = recsFor(world, zone, who, fault);
		const step = stepIn(zone.apex, recs, name, qtype, fault);
		if (aa === null) aa = step.kind !== "cut";
		if (step.kind === "cname") {
			answers.push(`${step.owner} ${CNAME} ${json(step.data)}`);
			const next = step.data.target;
			if (links >= 16 || seen.has(next)) return { rcode: 2, aa: false, answers: [], authorities: [], additionals: [] };
			links++;
			seen.add(next);
			name = next;
			continue;
		}
		if (step.kind === "data") {
			for (const x of step.found) answers.push(`${step.owner} ${x.type} ${json(x.data)}`);
			return { rcode: 0, aa, answers, authorities: [], additionals: [] };
		}
		if (step.kind === "cut") {
			const nsrecs = recs.filter((x) => x.owner === step.at && x.type === NS);
			const authorities = nsrecs.map((x) => `${step.at} ${NS} ${json(x.data)}`);
			const additionals = [];
			const done = new Set();
			for (const x of nsrecs) {
				if (done.has(x.data.target)) continue;
				done.add(x.data.target);
				for (const g of recs.filter((y) => y.owner === x.data.target && y.type === A)) additionals.push(`${g.owner} ${A} ${json(g.data)}`);
			}
			return { rcode: 0, aa, answers, authorities, additionals };
		}
		const soa = [`${zone.apex} 6`];
		if (step.kind === "nxdomain") {
			// RFC 8020 section 2 and DESIGN 6.8: never NXDOMAIN for a name at or above a zone this client may see
			const visible = [APEX, ...(who.isLan && world.H ? [HIDDEN] : [])];
			if (visible.some((v) => under(v, name))) return { rcode: 0, aa, answers, authorities: soa, additionals: [] };
			return { rcode: 3, aa, answers, authorities: soa, additionals: [] };
		}
		return { rcode: 0, aa, answers, authorities: soa, additionals: [] };
	}
}

// ---- the run ----

const WHO = [
	["lan", client({ view: "lan" })],
	["out", outside()]
];

function engine(index, who, qname, qtype) {
	const r = answer({ zones: index }, who, { name: qname, type: qtype, class: 1 }, options({ recurse: false }));
	return {
		rcode: r.rcode,
		aa: r.aa,
		answers: r.answers.map((x) => `${x.name} ${x.type} ${JSON.stringify(x.data)}`),
		authorities: r.authorities.map((x) => (x.type === 6 ? `${x.name} 6` : `${x.name} ${x.type} ${JSON.stringify(x.data)}`)),
		additionals: r.additionals.map((x) => `${x.name} ${x.type} ${JSON.stringify(x.data)}`)
	};
}

function queriesOf(r) {
	const pick = (list) => list[Math.floor(r() * list.length)];
	return Array.from({ length: QUERIES }, () => {
		const base = pick([APEX, APEX, APEX, HIDDEN, `q.${APEX}`]);
		const name = Array.from({ length: Math.floor(r() * 4) }, () => `${pick([...LABELS, "*"])}.`).join("") + base;
		return [name, pick([A, A, TXT, CNAME, 99])];
	});
}

/** Run every world against `against`, which is the reference or a reference with a fault. Returns the first differences and the counts. */
function run(fault) {
	const distinct = new Set();
	const classes = new Map();
	const wrong = [];
	let cases = 0;
	for (let i = 0; i < WORLDS; i++) {
		const world = makeWorld(0x5eed0000 + i);
		const index = indexOf(snapshots(world));
		const r = seeded(0xc0ffee00 + i);
		for (const [name, type] of queriesOf(r)) {
			for (const [label, who] of WHO) {
				cases++;
				distinct.add(JSON.stringify([world.P.recs, world.P.override, world.H?.recs ?? null, name, type, label]));
				const got = engine(index, who, name, type);
				const want = reference(world, who, name, type, fault);
				const kind = `${want.rcode}${want.authorities.length > 0 && want.authorities[0].endsWith(" 6") ? "n" : ""}${want.additionals.length > 0 ? "g" : ""}${want.answers.length > 1 ? "c" : ""}${label}`;
				classes.set(kind, (classes.get(kind) ?? 0) + 1);
				if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ seed: world.seed, label, name, type, got, want });
			}
		}
	}
	return { cases, distinct: distinct.size, classes, wrong };
}

describe("3.31 2,000 random zones and queries against a slow, literal RFC 1034 4.3.2", () => {
	let memo = null;
	const good = () => (memo ??= run(null));
	it("the engine and the reference agree on every case", () => {
		expect(good().wrong.slice(0, 3)).toEqual([]);
		expect(good().cases).toBe(WORLDS * QUERIES * 2);
	});
	it("the generator doesn't repeat itself within the draws used, and the run says how many different cases it made", () => {
		console.info(`RANDOM CASES ${good().distinct} different of ${good().cases}`);
		expect(good().distinct / good().cases).toBeGreaterThan(0.95);
	});
	it("the cases cover NXDOMAIN, NODATA, wildcards, chains, referrals with glue, a loop, and each client", () => {
		const seen = [...good().classes.keys()];
		console.info(`RANDOM CLASSES ${[...good().classes].sort().map(([k, v]) => `${k}:${v}`).join(" ")}`);
		for (const want of ["3nlan", "3nout", "0nlan", "0nout", "0lan", "0gout"]) expect(seen, want).toContain(want);
		expect(seen.some((k) => k.startsWith("2"))).toBe(true);
		expect(seen.some((k) => k.includes("c"))).toBe(true);
	});
	it("fault 1: a reference that tries the wildcard of the name's parent, not of the closest encloser, is found out", () => {
		const bad = run("parent-wildcard");
		console.info(`RANDOM FAULT 1 found in ${bad.wrong.length} cases`);
		expect(bad.wrong.length).toBeGreaterThan(0);
	});
	it("fault 2: a reference that gives a client outside the private addresses is found out", () => {
		const bad = run("no-strip");
		console.info(`RANDOM FAULT 2 found in ${bad.wrong.length} cases`);
		expect(bad.wrong.length).toBeGreaterThan(0);
		expect(bad.wrong.every((x) => x.label === "out")).toBe(true);
	});
});
