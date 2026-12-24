/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-random-rows.mjs
 *	@Date: 2026-12-23T20:00:00-08:00 (1798084800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T20:00:00-08:00 (1798084800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row 7.56 of the query engine (CLDMV/digby#13, slice S7b), the main proof: many clients ask ONE engine, which
 * shares one cache and one set of running calls between them, while the zones and views change. Every reply is compared, at the
 * moment it is sent, with what a fresh engine under the snapshots of that moment answers, TTLs and extended errors aside. The
 * first of its two seeds is then run again with each of five faults built into a copy of the engine, up to the first wrong reply,
 * and each fault has to be noticed. Two of them ("a check without stop" and "the LAN not in the key") have a scenario of their own
 * for when the random worlds miss them, judged by one expected record or response code and not by a fresh engine.
 *
 * A SERVFAIL where the fresh engine answers is not counted as a wrong reply: it is listed by its extended error, and only 22 (the
 * time-out) is accepted.
 *
 * Two things are kept out of the comparison, both by decision: a stored failure (the stand-in server never fails), and an answer
 * from a server that public DNS named and a zone later covers (the one server the resolver asks `address` about is always in a
 * hosted zone).
 *
 * The random worlds have no DS question, no DO or CD bit, no query without RD, no failing call and no name server inside a stub
 * zone. The numbered rows of the other files cover those.
 */

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { env, follow, hosted, settle, text, wire } from "../helpers/s7b-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { alias, heldIndex, host, indexOf, part, recA, recCname, recSoa, routed } from "../helpers/s3-zones.mjs";

export const rows = [];
const row = (title, run, expect, timeout) => rows.push({ title, run, expect, timeout });

const NAMES = ["a", "b", "c", "d"].flatMap((label) => [`${label}.example.com.`, `${label}.lan.example.com.`, `${label}.example.net.`, `${label}.corp.example.net.`]);
const VIEWS = [
	{ view: "lan", recursion: true, internal: false, isLan: true },
	{ view: "guest", recursion: true, internal: false, isLan: false },
	{ view: "guest", recursion: false, internal: false, isLan: false },
	// the LAN's own view from outside: only the LAN part of a key tells the two apart
	{ view: "lan", recursion: true, internal: false, isLan: false },
	{ view: "office", recursion: true, internal: true, isLan: true }
];

/** The random world of one seed: zones, views, what public DNS and the servers say. */
function worlds(seed) {
	const random = seeded(seed);
	const pick = (list) => list[Math.floor(random() * list.length)];
	const yes = (chance) => random() < chance;
	let strict = 0;

	const nodesOf = (apex) => {
		const nodes = {};
		for (const name of NAMES) {
			if (!name.endsWith(`.${apex}`) || !yes(0.7)) continue;
			nodes[name] = yes(0.35) ? host(`10.0.10.${1 + Math.floor(random() * 200)}`) : alias(pick(NAMES.filter((other) => other !== name)));
		}
		return nodes;
	};
	const zones = () => {
		const list = [hosted("infra.example.org.", { "ns.infra.example.org.": host(`10.0.11.${Math.floor(random() * 3)}`) })];
		if (yes(0.95)) list.push(hosted("example.com.", nodesOf("example.com."), { variants: yes(0.5) ? { lan: { nodes: nodesOf("example.com.") } } : {} }));
		if (yes(0.6)) list.push(hosted("lan.example.com.", nodesOf("lan.example.com."), { hidden: yes(0.6) }));
		if (yes(0.6)) list.push(routed("corp.example.net.", pick(["forward", "stub"]), { views: yes(0.6) ? "*" : ["lan"], hidden: yes(0.4), fingerprint: String(Math.floor(random() * 3)).padStart(64, "0") }));
		const index = indexOf(list);
		if (yes(0.15) && list.length > 1) return heldIndex(index, [{ zone: pick(["example.com.", "infra.example.org."]), everyone: yes(0.5) }], ++strict);
		return Object.freeze({ ...index, strict });
	};
	const views = () => {
		const map = {};
		for (let i = 1; i <= 8; i++) map[`10.0.10.${i}`] = pick(VIEWS);
		return Object.freeze({ version: 1, classify: (address) => map[address] });
	};

	const table = {};
	NAMES.forEach((name, i) => {
		table[name] = yes(0.5) && i < NAMES.length - 1 ? { to: pick(NAMES.slice(i + 1)) } : yes(0.2) ? { nx: true } : { a: 1 + Math.floor(random() * 200) };
	});
	const hash = (value) => [...value].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7);
	const ttl = (name) => [0, 1, 300][name.charCodeAt(0) % 3];
	/** What the resolver says: by name, by the route it was told to use and, for some names, by where our zones say their server is. */
	const answers = (question, options) => {
		const route = options.route?.id ?? "";
		const records = [];
		let name = question.name;
		const none = () => part({ rcode: table[name] === undefined || table[name].nx ? 3 : 0, answers: records, authorities: [recSoa("net.", 60)] });
		for (;;) {
			const entry = table[name] ?? { nx: true };
			if (entry.nx) return none();
			if (entry.a !== undefined) {
				if (question.type === 28) return none();
				const said = name[0] === "a" || name[0] === "c" ? JSON.stringify(options.address("ns.infra.example.org.", null)) : "";
				return part({ answers: [...records, recA(name, `203.0.113.${(entry.a + hash(route + said)) % 250}`, ttl(name))] });
			}
			records.push(recCname(name, entry.to, ttl(name)));
			if (options.stop(entry.to)) return part({ answers: records, next: entry.to });
			name = entry.to;
		}
	};
	return { random, pick, yes, zones, views, answers };
}

/** A reply without its TTLs and its extended error, and the extended error apart. */
function compared(bytes) {
	const reply = wire.decode(bytes);
	const lines = (records) => records.map((record) => text({ ...record, ttl: 0 }));
	return {
		id: reply.id,
		rcode: reply.rcode,
		all: JSON.stringify([reply.rcode, reply.flags.aa, reply.flags.ra, reply.flags.ad, lines(reply.answers), lines(reply.authorities), lines(reply.additionals)]),
		errors: (reply.edns?.options ?? []).filter((option) => option.code === 15).map((option) => option.infoCode)
	};
}

/**
 * Run `count` worlds of one seed.
 * @param {object} args
 * @param {number} args.seed
 * @param {number} args.count
 * @param {Function} [args.create] - the engine under test, when it isn't the one under `src`
 * @param {boolean} [args.first] - stop at the first wrong reply
 */
async function compare({ seed, count, create = null, first = false }) {
	const world = worlds(seed);
	const { pick, yes, answers } = world;
	const result = { replies: 0, waited: 0, wrong: [], unanswered: 0, same: {}, instead: {}, calls: 0, early: 0 };
	const byCause = (into, errors) => {
		const cause = errors.join(",") || "none";
		into[cause] = (into[cause] ?? 0) + 1;
	};
	for (let k = 0; k < count && !(first && result.wrong.length > 0); k++) {
		const api = await env({ index: world.zones(), views: world.views(), transport: "tcp", answers, create });
		const asked = new Map();
		const sent = [];
		const push = api.channel.sent.push.bind(api.channel.sent);
		api.channel.sent.push = (reply) => {
			sent.push({ reply, zones: api.snap.zones, views: api.snap.views, waited: api.calls.length, at: api.clock.now() });
			return push(reply);
		};
		let id = 0;
		for (let step = 0; step < 40; step++) {
			for (let j = 0; j < 3; j++) {
				if (step >= 30 || !yes(0.6)) continue;
				const over = { name: pick(NAMES), type: pick([1, 1, 1, 28]), id: ++id };
				const source = { address: `10.0.10.${1 + Math.floor(world.random() * 8)}`, port: 40000 };
				asked.set(over.id, { over, source, calls: api.calls.length, at: api.clock.now() });
				api.ask(over, source);
			}
			if (step < 30 && yes(0.4)) api.push(world.zones());
			if (step < 30 && yes(0.15)) api.views(world.views());
			await api.release(() => step >= 30 || yes(0.5));
			api.clock.advance(yes(0.2) ? 700 : 50);
			await settle();
		}
		await api.pump();
		result.unanswered += id - sent.length;
		result.calls += api.calls.length;
		for (const { reply, zones, views, waited, at } of sent) {
			const got = compared(reply.bytes);
			const { over, source, calls, at: began } = asked.get(got.id);
			const fresh = await env({ index: zones, views, transport: "tcp", answers });
			await fresh.answer(over, source);
			const want = compared(fresh.channel.sent[0].bytes);
			result.replies++;
			if (waited > calls) result.waited++;
			if (got.all === want.all) {
				if (got.rcode === 2) byCause(result.same, got.errors);
			} else if (got.rcode === 2) {
				byCause(result.instead, got.errors);
				// reported, not asserted: a query that joined a running call gets that call's time-out, which can be before its own 4 s
				if (at - began < 4000) result.early++;
			}
			else result.wrong.push({ world: k, over, source: source.address, got: got.all, want: want.all });
		}
	}
	return result;
}

row(
	"7.56 many clients in one engine, zones and views changing: every reply is what a fresh engine answers at that moment",
	async () => {
		const total = { replies: 0, waited: 0, wrong: [], unanswered: 0, same: {}, instead: {}, calls: 0, early: 0 };
		for (const seed of [3, 11]) {
			const one = await compare({ seed, count: 60 });
			total.replies += one.replies;
			total.waited += one.waited;
			total.calls += one.calls;
			total.unanswered += one.unanswered;
			total.early += one.early;
			total.wrong.push(...one.wrong);
			for (const key of ["same", "instead"]) for (const [cause, n] of Object.entries(one[key])) total[key][cause] = (total[key][cause] ?? 0) + n;
		}
		console.log("7.56", JSON.stringify({ replies: total.replies, waited: total.waited, calls: total.calls, wrong: total.wrong.length, unanswered: total.unanswered, servfailAsFresh: total.same, servfailInstead: total.instead, insteadBefore4s: total.early }));
		return {
			wrong: total.wrong.slice(0, 5),
			unanswered: total.unanswered,
			// a SERVFAIL where the fresh engine answers is right only when the query's 4 s were up
			otherCauses: Object.keys(total.instead).filter((cause) => cause !== "22"),
			enough: total.replies > 3000 && total.waited > 300
		};
	},
	{ wrong: [], unanswered: 0, otherCauses: [], enough: true },
	600_000
);

/** Each fault: texts of `engine.mjs`, each there exactly once, and what takes their place. */
const FAULTS = {
	"finishing on the generation the query began with": [
		["stats.cookie[q.verdict]++;\n\t\treturn route(q, now());", "stats.cookie[q.verdict]++;\n\t\treturn route(q, (q.began = now()));"],
		["return route(q, now());\n\t\t});", "return route(q, q.began);\n\t\t});"]
	],
	"a check without stop": [["partFor(parts, name, { zones: index, address, stop })", "partFor(parts, name, { zones: index, address })"]],
	"a part used without a check": [["if (part !== null && !cache.check(part, query)) {", "if (part !== null && !query) {"]],
	"the LAN not in the key": [["lan: client.isLan, route: pending.route?.id", "lan: true, route: pending.route?.id"]],
	"the client not classified again": [["client = classify(g, q.from.address, q.channel.listener);", "client = q.who ??= classify(g, q.from.address, q.channel.listener);"]]
};

/** `createEngine` of a copy of the engine with a fault in it. The copy is in a folder of its own under `tmp`, removed by the row. */
async function faulty(folder, edits) {
	const source = fileURLToPath(new URL("../../src/lib/engine/", import.meta.url));
	await cp(source, folder, { recursive: true });
	let code = await readFile(`${folder}engine.mjs`, "utf8");
	for (const [from, to] of edits) {
		if (code.split(from).length !== 2) throw new Error(`the fault's text is not there exactly once: ${from}`);
		code = code.replace(from, () => to);
	}
	await writeFile(`${folder}engine.mjs`, code);
	return (await import(/* @vite-ignore */ pathToFileURL(`${folder}engine.mjs`).href)).createEngine;
}

/**
 * The one fault the random worlds meet too seldom to be relied on, made to happen: a first part cut at a zone that goes while the
 * second is waited for. Without `stop` the part is kept and its target asked alone; else the first name is asked again whole.
 */
async function cutGone(create) {
	const [first, target] = ["www.example.net.", "host.corp.example.com."];
	const answers = (question, options) => (question.name === first ? follow(options, first, target) : part({ answers: [recA(question.name, "203.0.113.9")] }));
	const api = await env({ zones: [routed("corp.example.com.")], answers, create });
	api.ask({ name: first });
	await api.release();
	api.push(indexOf([]));
	await api.pump();
	return api.last().answers.at(-1) !== `${target} 300 A 203.0.113.7`;
}

/**
 * The second fault the random worlds may not meet, their public DNS being the same from inside and outside: a client leaves the LAN,
 * in the same view, with a part in hand that only the LAN could have got. With the LAN out of the key the part is used.
 */
async function leftTheLan(create) {
	const [first, target, ns] = ["www.example.net.", "host.corp.example.com.", "ns1.lan.example.com."];
	const answers = (question, options) => {
		if (question.name !== first) return part({ answers: [recA(question.name, "10.0.10.31")] });
		if (options.address(ns, null) === null) throw Object.assign(new Error("unreachable"), { code: "unreachable" });
		return follow(options, first, target);
	};
	const zones = [hosted("lan.example.com.", { [ns]: host("10.0.10.53") }, { hidden: true }), routed("corp.example.com.")];
	const sideOf = (client, version) => Object.freeze({ version, classify: () => client });
	const api = await env({ zones, views: sideOf(VIEWS[0], 1), answers, create });
	api.ask({ name: first });
	await api.release();
	api.views(sideOf(VIEWS[3], 2));
	await api.pump();
	return api.last().rcode !== 2;
}

row(
	"7.56 the comparison notices each of five faults built into the engine",
	async () => {
		const noticed = {};
		let n = 0;
		for (const [fault, edits] of Object.entries(FAULTS)) {
			const folder = fileURLToPath(new URL(`../../tmp/s7b-fault-${process.pid}-${++n}/`, import.meta.url));
			await mkdir(folder, { recursive: true });
			try {
				const create = await faulty(folder, edits);
				const result = await compare({ seed: 3, count: 60, create, first: true });
				noticed[fault] = result.wrong.length > 0;
				if (fault === "a check without stop") {
					console.log("7.56 a check without stop: noticed by the random worlds alone:", noticed[fault]);
					noticed[fault] ||= await cutGone(create);
				}
				if (fault === "the LAN not in the key") {
					console.log("7.56 the LAN not in the key: noticed by the random worlds alone:", noticed[fault]);
					noticed[fault] ||= await leftTheLan(create);
				}
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		}
		return noticed;
	},
	{
		"finishing on the generation the query began with": true,
		"a check without stop": true,
		"a part used without a check": true,
		"the LAN not in the key": true,
		"the client not classified again": true
	},
	600_000
);
