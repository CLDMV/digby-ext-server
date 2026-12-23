/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-privacy-rows.mjs
 *	@Date: 2026-12-23T12:25:13-08:00 (1798057513)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:25:13-08:00 (1798057513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row 6.9 of the design (CLDMV/digby#13, slice S6): no client gets the answer that belongs to another view, and none
 * learns that a zone hidden from it exists. Written as data like `s6-engine-rows.mjs`. Two kinds of rows. The first asks the same
 * questions from two clients in two views (and from two in one view, one of them outside the LAN) through one engine with a warm
 * store of bodies, and holds each reply against the one a fresh engine gives. The second is a random run of that same comparison:
 * many clients in different views ask the same names, with the same flags and in a random order, and every reply must equal the one
 * from a fresh engine. The generator is mulberry32. The run prints how many different cases it made, and three faults built in front of
 * the engine (a store keyed without the view, a store keyed without inside or outside the LAN, a store keyed without the DO bit) show that it finds a difference when
 * there is one.
 */

import { bytesOf, classifyBy, cookie, edns, GUEST, LAN, makeEnv, OFFICE, CORE, seen, wire } from "../helpers/engine-env.mjs";
import { thawedIndexOf } from "../helpers/engine-index.mjs";
import { alias, cut, host, hosted, node, rr, T } from "../helpers/s3-zones.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";

const OPEN = { rrl: { rate: 0 } };
const GUEST2 = Object.freeze({ view: "guest2", recursion: true, internal: false, isLan: false });
const MIXED_IN = Object.freeze({ view: "mixed", recursion: false, internal: false, isLan: true });
const MIXED_OUT = Object.freeze({ view: "mixed", recursion: false, internal: false, isLan: false });

/** Who is who: two clients in the `lan` view, one in each of the others, and the one view that holds clients inside and outside the LAN. */
export const CLIENTS = Object.freeze({
	"10.0.10.50": LAN,
	"10.0.10.51": LAN,
	"10.0.10.60": OFFICE,
	"203.0.113.50": GUEST,
	"203.0.113.51": GUEST,
	"198.51.100.7": GUEST2,
	"10.0.10.70": CORE,
	"10.0.10.80": MIXED_IN,
	"203.0.113.80": MIXED_OUT
});
const ADDRESSES = Object.keys(CLIENTS);

/** A cut with a DS record: the DS digest is hex text here and becomes octets in `thawedIndexOf`. */
function signedCut() {
	const base = cut("ns.sub.example.com.");
	return { ...base, rrsets: { ...base.rrsets, 43: { ttl: 3600, records: [{ keyTag: 1, algorithm: 13, digestType: 2, digest: "0102" }] } } };
}

/** The zones: the same names answer differently by view, by inside or outside the LAN, and one zone is hidden from the outside. */
function world({ failedHidden = false } = {}) {
	const apex = hosted("example.com.", {}).variants.all.nodes["example.com."];
	const nodes = {
		"www.example.com.": host("10.0.10.20"),
		"pub.example.com.": host("203.0.113.5"),
		"out.example.com.": alias("www.example.net."),
		"mixed.example.com.": host("10.0.10.99", "203.0.113.99"),
		"sub.example.com.": signedCut()
	};
	const stripped = { all: { nodes: { "example.com.": apex, "pub.example.com.": host("203.0.113.5"), "out.example.com.": alias("www.example.net."), "mixed.example.com.": host("203.0.113.99"), "sub.example.com.": signedCut() } } };
	const main = hosted("example.com.", nodes, {
		variants: {
			lan: { nodes: { "www.example.com.": host("10.0.10.21"), "lanonly.example.com.": host("10.0.10.22") } },
			mixed: { nodes: { "www.example.com.": host("10.0.10.23") } }
		},
		stripped
	});
	const secret = hosted("secret.example.com.", { "a.secret.example.com.": host("10.0.10.31"), "txt.secret.example.com.": node(rr(T.TXT, 300, { strings: [new Uint8Array(0)] })) }, { hidden: true });
	return thawedIndexOf([main, secret], failedHidden ? { failed: [{ zone: "broken.example.com.", hidden: true }] } : {});
}

export const NAMES = ["www.example.com.", "WwW.Example.COM.", "lanonly.example.com.", "pub.example.com.", "mixed.example.com.", "out.example.com.", "example.com.", "nope.example.com.", "a.nope.example.com.", "secret.example.com.", "a.secret.example.com.", "txt.secret.example.com.", "b.a.secret.example.com.", "broken.example.com.", "x.broken.example.com.", "example.org.", "example.net.", "sub.example.com.", "www.sub.example.com."];
export const TYPES = [1, 28, 16, 6, 2, 15, 255, 99];

/** One query as a case the rows draw: who, what, and the flags. */
function draw(r) {
	const pick = (list) => list[Math.floor(r() * list.length)];
	const size = pick([null, 512, 1232, 4096]);
	return {
		address: pick(ADDRESSES),
		name: pick(NAMES),
		type: pick(TYPES),
		rd: r() < 0.8,
		dnssec: r() < 0.3,
		size,
		transport: pick(["udp", "udp", "tcp"]),
		id: Math.floor(r() * 65536)
	};
}

const bytesFor = (c) => bytesOf({ name: c.name, type: c.type, rd: c.rd, id: c.id, edns: c.size === null ? null : edns({ size: c.size, dnssecOk: c.dnssec }) });
const keyOf = (c) => [c.address, c.name, c.type, c.rd, c.dnssec, c.size, c.transport].join("|");
const hex = (bytes) => Buffer.from(bytes).toString("hex");

/** A channel that asks one query and gives the octets of the reply, or null. */
async function askOnce(env, c) {
	const t = env.transport[c.transport]({ listener: "lan" });
	const before = t.sent.length;
	await t.raw(bytesFor(c), { address: c.address, port: 40000 });
	return t.sent.length > before ? hex(t.sent[t.sent.length - 1].bytes) : null;
}

/** What a fresh engine answers, the same snapshots, nothing stored. */
async function fresh(c, options) {
	const env = await makeEnv({ index: world(options), views: classifyBy(CLIENTS), policy: OPEN });
	return askOnce(env, c);
}

/**
 * A fault: a store of whole replies in front of the engine, keyed by less than it should be.
 * @param {object} env
 * @param {(c: object, client: object) => string} keyFor
 * @returns {(c: object) => Promise<string|null>}
 */
function faulty(env, keyFor) {
	const kept = new Map();
	return async (c) => {
		const key = keyFor(c, CLIENTS[c.address]);
		const found = kept.get(key);
		if (found !== undefined) {
			// the id and the case of the question are the asker's own: write them in
			const bytes = Buffer.from(found, "hex");
			const q = bytesFor(c);
			bytes[0] = q[0];
			bytes[1] = q[1];
			return bytes.toString("hex");
		}
		const out = await askOnce(env, c);
		kept.set(key, out);
		return out;
	};
}

/** The comparison: every case through one warm engine (or a fault in front of it) against the fresh engine's reply. */
async function compare(run, cases, options) {
	let different = 0;
	const first = [];
	for (const c of cases) {
		const got = await run(c);
		const want = await fresh(c, options);
		if (got !== want) {
			different++;
			if (first.length < 3) first.push(keyOf(c));
		}
	}
	return { different, first };
}

export const rows = [];
const row = (title, run, expect, timeout = 20_000) => rows.push({ title, run, expect, timeout });

// ---- 6.9 two clients, two views ----

row("6.9 the same query from two clients in two views, a warm store between them: two different answers, neither from the other's body", async () => {
	const env = await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN });
	const t = env.udp();
	const ask = async (address, name = "www.example.com.", type = 1) => {
		const r = await t.ask(bytesOf({ name, type }), { address, port: 5 });
		return r.answers.map((a) => a.data.address);
	};
	const lan1 = await ask("10.0.10.50");
	const guest1 = await ask("203.0.113.50");
	const lan2 = await ask("10.0.10.51");
	const guest2 = await ask("203.0.113.51");
	const office = await ask("10.0.10.60");
	const sameFlagsOtherView = await ask("10.0.10.80");
	const lanOnlyGuest = (await t.ask(bytesOf({ name: "lanonly.example.com." }), { address: "203.0.113.50", port: 5 })).rcode;
	const lanOnlyLan = await ask("10.0.10.50", "lanonly.example.com.");
	return { lan: [lan1, lan2], guest: [guest1, guest2], office, sameFlagsOtherView, lanOnly: [lanOnlyGuest, lanOnlyLan], hits: env.counters().bodies.hit };
}, { lan: [["10.0.10.21"], ["10.0.10.21"]], guest: [[], []], office: ["10.0.10.20"], sameFlagsOtherView: ["10.0.10.23"], lanOnly: [3, ["10.0.10.22"]], hits: 2 });

row("6.9 two clients in one view, one inside the LAN and one outside: two different answers, neither from the other's body", async () => {
	const env = await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN });
	const t = env.udp();
	const ask = async (address, name) => (await t.ask(bytesOf({ name }), { address, port: 5 })).answers.map((a) => a.data.address);
	const order = [["10.0.10.80", "mixed.example.com."], ["203.0.113.80", "mixed.example.com."], ["10.0.10.80", "mixed.example.com."], ["203.0.113.80", "mixed.example.com."], ["203.0.113.80", "www.example.com."], ["10.0.10.80", "www.example.com."]];
	const out = [];
	for (const [address, name] of order) out.push(await ask(address, name));
	return out;
}, [["10.0.10.99", "203.0.113.99"], ["203.0.113.99"], ["10.0.10.99", "203.0.113.99"], ["203.0.113.99"], [], ["10.0.10.23"]]);

row("6.9 a zone hidden from a client: the client sees what it would see if the name were not there, before and after a client that can see it has filled the store", async () => {
	const env = await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN });
	const t = env.udp();
	const shape = async (address, name, type = 1) => {
		const r = await t.ask(bytesOf({ name, type, edns: edns({ dnssecOk: true }) }), { address, port: 5 });
		return [r.rcode, r.flags.aa, r.answers.length, r.authorities.map((a) => [a.name, a.type]), r.edns.options.length];
	};
	const hidden = ["secret.example.com.", "a.secret.example.com.", "txt.secret.example.com.", "b.a.secret.example.com."];
	const missing = ["nope.example.com.", "a.nope.example.com.", "x.nope.example.com.", "y.x.nope.example.com."];
	const before = [];
	for (const name of hidden) before.push(await shape("203.0.113.50", name, name.startsWith("txt") ? 16 : 1));
	const lan = [];
	for (const name of hidden) lan.push(await shape("10.0.10.50", name, name.startsWith("txt") ? 16 : 1));
	const after = [];
	for (const name of hidden) after.push(await shape("203.0.113.50", name, name.startsWith("txt") ? 16 : 1));
	const plain = [];
	for (const name of missing) plain.push(await shape("203.0.113.50", name, 1));
	return { sameBeforeAndAfter: JSON.stringify(before) === JSON.stringify(after), likeAMissingName: before.every((s) => JSON.stringify(s) === JSON.stringify(plain[0])), lanSeesIt: lan.map((s) => s[0]), first: before[0] };
}, { sameBeforeAndAfter: true, likeAMissingName: true, lanSeesIt: [0, 0, 0, 3], first: [3, true, 0, [["example.com.", 6]], 0] });

row("6.9 a hidden zone that failed to compile: the LAN gets SERVFAIL, a client outside the LAN gets what a missing name gets", async () => {
	const env = await makeEnv({ index: world({ failedHidden: true }), views: classifyBy(CLIENTS), policy: OPEN });
	const t = env.udp();
	const lan = await t.ask(bytesOf({ name: "x.broken.example.com.", edns: edns() }), { address: "10.0.10.50", port: 5 });
	const guest = await t.ask(bytesOf({ name: "x.broken.example.com.", edns: edns() }), { address: "203.0.113.50", port: 5 });
	const missing = await t.ask(bytesOf({ name: "x.nope.example.com.", edns: edns() }), { address: "203.0.113.50", port: 5 });
	return { lan: seen(lan), guest: [guest.rcode, guest.authorities.length, guest.edns.options.length], missing: [missing.rcode, missing.authorities.length, missing.edns.options.length] };
}, { lan: { rcode: 2, aa: false, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["x.broken.example.com."], answers: 0, authorities: 0, additionals: 0, opt: [["error", 14]] }, guest: [3, 1, 0], missing: [3, 1, 0] });

// ---- 6.9 the random comparison ----

row("6.9 random: many clients in different views ask the same names through one warm engine, and each reply equals the one from a fresh engine", async () => {
	const draws = 4000;
	const r = seeded(0x69);
	// the generator doesn't repeat within the draws
	const probe = seeded(0x69);
	const seenDraws = new Set();
	for (let i = 0; i < draws * 8; i++) seenDraws.add(Math.floor(probe() * 2 ** 32));
	const cases = Array.from({ length: draws }, () => draw(r));
	const different = new Set(cases.map(keyOf)).size;
	const views = new Set(cases.map((c) => CLIENTS[c.address].view + "/" + CLIENTS[c.address].isLan)).size;
	const env = await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN });
	const warm = await compare((c) => askOnce(env, c), cases);
	const hits = env.counters().bodies.hit;
	// the second world: a hidden zone that failed
	const casesB = cases.slice(0, 1500);
	const envB = await makeEnv({ index: world({ failedHidden: true }), views: classifyBy(CLIENTS), policy: OPEN });
	const warmB = await compare((c) => askOnce(envB, c), casesB, { failedHidden: true });
	const noView = await compare(faulty(await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN }), (c, who) => [who.isLan, who.recursion, c.name, c.type, c.rd, c.dnssec, c.size, c.transport].join("|")), cases);
	const noLan = await compare(faulty(await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN }), (c, who) => [who.view, who.recursion, c.name, c.type, c.rd, c.dnssec, c.size, c.transport].join("|")), cases);
	const noDnssec = await compare(faulty(await makeEnv({ index: world(), views: classifyBy(CLIENTS), policy: OPEN }), (c, who) => [who.view, who.isLan, who.recursion, c.name, c.type, c.rd, c.size, c.transport].join("|")), cases);
	console.log(`6.9 random: ${draws} queries, ${different} different cases, ${views} kinds of client, ${new Set(cases.map((c) => c.name + c.type)).size} different questions, ${hits} answered from the store; faults found: no view ${noView.different}, no inside/outside ${noLan.different}, no DO ${noDnssec.different}`);
	return {
		generatorRepeats: seenDraws.size !== draws * 8,
		manyCases: different >= 2500,
		manyViews: views,
		warmDifferent: warm.different,
		warmDifferentFailedZone: warmB.different,
		hitsUsed: hits > draws / 3,
		faultNoView: noView.different > 0,
		faultNoLan: noLan.different > 0,
		faultNoDo: noDnssec.different > 0
	};
}, { generatorRepeats: false, manyCases: true, manyViews: 7, warmDifferent: 0, warmDifferentFailedZone: 0, hitsUsed: true, faultNoView: true, faultNoLan: true, faultNoDo: true }, 600_000);
