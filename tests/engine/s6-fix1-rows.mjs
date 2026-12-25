/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-fix1-rows.mjs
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
 * @fileoverview The rows of the fix round after the review of S6 (CLDMV/digby#13): an internal client while the zones are missing,
 * the unexpected-throw reply through the limiter, AA in a slip, the DS record of a cut against the DO bit, the cap of 4,096 clients,
 * the shared tail, and the address text handed to the misses. Written as data like `s6-engine-rows.mjs`; `s6-fix1.test.vitest.mjs`
 * turns them into tests.
 */

import { bytesOf, classifyBy, CORE, cookie, edns, from, GUEST, LAN, makeEnv, noQuestion, OFFICE, seen } from "../helpers/engine-env.mjs";
import { thawedIndexOf } from "../helpers/engine-index.mjs";
import { example } from "../helpers/s3-example.mjs";
import { cut, glue, host, hosted, rr, T } from "../helpers/s3-zones.mjs";
import { gate } from "./s6-engine-rows.mjs";

const OPEN = { rrl: { rate: 0 } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

export const rows = [];
const row = (title, run, expect, timeout = 20_000) => rows.push({ title, run, expect, timeout });

/** A client outside the LAN that has recursion, so its queries for outside names go to the misses. */
const OUTSIDE = Object.freeze({ view: "guest", recursion: true, internal: false, isLan: false });

/** The octets of every reply a channel sent, and which of them are whole (TC=0). */
const tally = (t) => ({ sent: t.sent.length, whole: t.sent.filter((s) => (s.bytes[2] & 0x02) === 0).length });

// ---- 7.1 row 4 and the cap: an internal client is recognised before the SERVFAIL goes out ----

row("6.2 while the zones are missing, 200 valid queries at once from an internal client are all answered; from a client outside the LAN they are limited; with the views missing nobody is exempt", async () => {
	const views = classifyBy({ "10.0.10.70": CORE, "203.0.113.5": GUEST });
	const flood = async (address, { zones, withViews }) => {
		const env = await makeEnv({ index: zones ? undefined : null, views: withViews ? views : null });
		const t = env.udp();
		for (let i = 0; i < 200; i++) t.raw(bytesOf({ id: i, name: "www.example.com.", edns: edns() }), { address, port: 5 });
		const first = t.sent.length === 0 ? null : seen((await import("../helpers/engine-env.mjs")).wire.decode(t.sent[0].bytes));
		return { ...tally(t), ra: first?.ra ?? null, dropped: env.counters().dropped.limited };
	};
	return {
		internal: await flood("10.0.10.70", { zones: false, withViews: true }),
		outside: await flood("203.0.113.5", { zones: false, withViews: true }),
		internalNoViews: await flood("10.0.10.70", { zones: true, withViews: false }),
		internalBoth: await flood("10.0.10.70", { zones: true, withViews: true })
	};
}, {
	internal: { sent: 200, whole: 200, ra: true, dropped: 0 },
	outside: { sent: 110, whole: 20, ra: false, dropped: 90 },
	internalNoViews: { sent: 110, whole: 20, ra: false, dropped: 90 },
	internalBoth: { sent: 200, whole: 200, ra: true, dropped: 0 }
});

row("6.11 the SERVFAIL of a failed call is not limited for an internal client, and is for one outside the LAN", async () => {
	const views = classifyBy({ "10.0.10.70": CORE, "203.0.113.5": OUTSIDE });
	const out = {};
	for (const [who, address] of [["internal", "10.0.10.70"], ["outside", "203.0.113.5"]]) {
		const held = gate();
		const env = await makeEnv({ misses: held.misses, views });
		const t = env.udp();
		for (let i = 0; i < 100; i++) t.raw(bytesOf({ id: i, name: "example.org.", edns: edns() }), { address, port: 5 });
		// the zones change 4 times while the queries wait, a higher strict counter each time; the SERVFAIL comes when a call fails
		for (let strict = 1; strict <= 4; strict++) {
			env.snap.zones = { ...env.snap.zones, strict };
			held.release();
			await tick();
		}
		held.release();
		await tick();
		out[who] = tally(t);
	}
	return out;
}, { internal: { sent: 100, whole: 100 }, outside: { sent: 60, whole: 20 } });

// ---- 7.1 and 9.1: the reply of an unexpected throw ----

row("6.7 the reply after an unexpected throw goes through the limiter as an error reply: 100 queries from one address get 2 (rate 2, slip 0), an internal client gets all 100, an unreadable source gets none", async () => {
	const throwing = { fetch() { throw new Error("misses"); }, flush: () => ({ displaced: 0 }), configure() {}, size: () => ({ open: 0, waiting: 0 }), close() {} };
	const views = classifyBy({ "10.0.10.70": CORE, "203.0.113.5": OUTSIDE });
	const out = {};
	for (const [who, address] of [["outside", "203.0.113.5"], ["internal", "10.0.10.70"]]) {
		const env = await makeEnv({ misses: throwing, views, policy: { rrl: { rate: 2, slip: 0 } } });
		const t = env.udp();
		for (let i = 0; i < 100; i++) await t.raw(bytesOf({ id: i, name: "example.org." }), { address, port: 5 });
		out[who] = { sent: t.sent.length, fault: env.counters().fault, dropped: env.counters().dropped.limited };
	}
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	let thrown = false;
	try {
		await t.raw(bytesOf(), null);
		await t.raw(bytesOf(), { address: "not an address", port: 5 });
	} catch {
		thrown = true;
	}
	out.unreadable = { sent: t.sent.length, thrown };
	return out;
}, {
	outside: { sent: 2, fault: 100, dropped: 98 },
	internal: { sent: 100, fault: 100, dropped: 0 },
	unreadable: { sent: 0, thrown: false }
});

row("6.7 a source whose address cannot be read when the engine fails: no reply, the fault is counted, nothing is thrown", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const source = { port: 5, get address() { throw new Error("no address"); } };
	let thrown = false;
	try {
		await t.raw(bytesOf({ name: "www.example.com." }), source);
	} catch {
		thrown = true;
	}
	return { sent: t.sent.length, fault: env.counters().fault, thrown };
}, { sent: 0, fault: 1, thrown: false });

// ---- 7.3 and 9.1: a slip keeps AA ----

row("6.8 the slip of a zone answer and of the zone's NXDOMAIN keeps AA, and the slip of a REFUSED has none", async () => {
	const out = {};
	for (const [what, name] of [["answer", "www.example.com."], ["nxdomain", "nope.example.com."], ["refused", "example.org."]]) {
		const env = await makeEnv({ views: classifyBy({}, OFFICE), policy: { rrl: { rate: 2, slip: 2 } } });
		const t = env.udp();
		for (let i = 0; i < 20; i++) t.raw(bytesOf({ id: i, name }), from());
		const slips = t.sent.filter((s) => (s.bytes[2] & 0x02) !== 0);
		out[what] = { slips: slips.length, aa: slips.map((s) => (s.bytes[2] & 0x04) !== 0).every((aa) => aa), rcode: slips[0].bytes[3] & 0x0f, empty: slips.every((s) => s.bytes.subarray(6, 12).every((octet) => octet === 0)) };
	}
	return out;
}, {
	answer: { slips: 9, aa: true, rcode: 0, empty: true },
	nxdomain: { slips: 9, aa: true, rcode: 3, empty: true },
	refused: { slips: 9, aa: false, rcode: 5, empty: true }
});

// ---- 8.1: DO is part of the stored key ----

const DS = { keyTag: 1, algorithm: 13, digestType: 2, digest: "0102" };
const withCut = () => {
	const base = cut("ns.sub.example.com.");
	const sub = { ...base, rrsets: { ...base.rrsets, 43: { ttl: 3600, records: [DS] } } };
	return hosted("example.com.", { "www.example.com.": host("10.0.10.20"), "sub.example.com.": sub, "ns.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) });
};

row("6.9 a cut with a DS record, asked warm without DO, with DO and again without: the authority has the types [2], [2, 43], [2]", async () => {
	const env = await makeEnv({ index: thawedIndexOf([withCut()]), views: classifyBy({}, OFFICE), policy: OPEN });
	const t = env.udp();
	const types = [];
	for (const dnssecOk of [false, true, false]) {
		const r = await t.ask(bytesOf({ name: "www.sub.example.com.", edns: edns({ dnssecOk }) }), from());
		types.push(r.authorities.map((a) => a.type));
	}
	const c = env.counters();
	return { types, hit: c.bodies.hit, miss: c.bodies.miss, fault: c.fault };
}, { types: [[2], [2, 43], [2]], hit: 1, miss: 2, fault: 0 });

// ---- 4.4: 4,096 clients ----

row("5 the engine keeps 4,096 classified clients: the first asked again is not classified again, and one more address throws the first out", async () => {
	let calls = 0;
	const views = Object.freeze({ version: 1, classify: () => ((calls += 1), LAN) });
	const env = await makeEnv({ views, policy: OPEN });
	const t = env.udp();
	const ask = (n) => t.raw(bytesOf({ id: n & 0xffff }), { address: `10.1.${(n >> 8) & 255}.${n & 255}`, port: 5 });
	const out = [];
	for (let n = 0; n < 4096; n++) ask(n);
	out.push(calls);
	ask(0);
	out.push(calls);
	ask(4096);
	out.push(calls);
	ask(0);
	out.push(calls);
	return out;
}, [4096, 4096, 4097, 4098]);

// ---- 7.5, 7.6: the tail the reply part keeps is not written to ----

row("review 6: clients with different cookies share one stored tail: A, B, A give the same octets for A, B's own cookie, and nothing of A's in B's reply", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const a = cookie(new Uint8Array(8).fill(1));
	const b = cookie(new Uint8Array(8).fill(2));
	const ask = (c, last) => t.raw(noQuestion({ id: 7, edns: edns({ options: [c] }) }), from(last));
	ask(a, 50);
	ask(b, 51);
	ask(a, 50);
	const [a1, b1, a2] = t.sent.map((s) => Buffer.from(s.bytes));
	const cookieOf = (reply) => reply.subarray(reply.length - 24);
	return {
		sameForA: a1.equals(a2),
		aEchoesA: cookieOf(a1).subarray(0, 8).equals(Buffer.from(a.client)),
		bEchoesB: cookieOf(b1).subarray(0, 8).equals(Buffer.from(b.client)),
		bSecretIsItsOwn: !cookieOf(b1).subarray(8).equals(cookieOf(a1).subarray(8)),
		restEqual: a1.subarray(0, a1.length - 24).equals(b1.subarray(0, b1.length - 24))
	};
}, { sameForA: true, aEchoesA: true, bEchoesB: true, bSecretIsItsOwn: true, restEqual: true });

row("6.4 with a question: clients with different cookies share one stored body and tail; A, B, A give the same octets for A and B's own cookie", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const a = cookie(new Uint8Array(8).fill(1));
	const b = cookie(new Uint8Array(8).fill(2));
	const ask = (c, last) => t.raw(bytesOf({ id: 7, edns: edns({ options: [c] }) }), from(last));
	ask(a, 50);
	ask(b, 51);
	ask(a, 50);
	const [a1, b1, a2] = t.sent.map((s) => Buffer.from(s.bytes));
	const cookieOf = (reply) => reply.subarray(reply.length - 24);
	return {
		sameForA: a1.equals(a2),
		bEchoesB: cookieOf(b1).subarray(0, 8).equals(Buffer.from(b.client)),
		bSecretIsItsOwn: !cookieOf(b1).subarray(8).equals(cookieOf(a1).subarray(8)),
		restEqual: a1.subarray(0, a1.length - 24).equals(b1.subarray(0, b1.length - 24)),
		hits: env.counters().bodies.hit
	};
}, { sameForA: true, bEchoesB: true, bSecretIsItsOwn: true, restEqual: true, hits: 2 });

// ---- 21.9: the address text of a waiting query ----

row("6.1 row 14: the address text handed to the misses is built from the parsed octets: the plain and the mapped form of one IPv4 address give one text, and so do the spellings of one IPv6 address", async () => {
	const spellings = ["10.0.10.50", "::ffff:10.0.10.50", "::ffff:a00:a32", "2001:db8::1", "2001:DB8:0:0:0:0:0:1", "2001:db8::1%eth0"];
	const out = [];
	for (const address of spellings) {
		const held = gate();
		const env = await makeEnv({ misses: held.misses, policy: OPEN });
		const waiting = env.udp().raw(bytesOf({ name: "example.org." }), { address, port: 5 });
		out.push(held.calls[0].args.client.address);
		held.release();
		await waiting;
	}
	return out;
}, ["10.0.10.50", "10.0.10.50", "10.0.10.50", "2001:db8:0:0:0:0:0:1", "2001:db8:0:0:0:0:0:1", "2001:db8:0:0:0:0:0:1"]);

// ---- 7.5: FORMERR of rows 9 and 12 carries the OPT and the cookie ----

row("7.5 a FORMERR of row 9 or 12 carries the OPT of a query that had one, and a fresh server cookie when the client sent a cookie; the FORMERR of row 3 carries neither", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const list = [
		noQuestion({ edns: edns() }),
		bytesOf({ type: 41, edns: edns({ options: [cookie()] }) }),
		bytesOf({ type: 41, edns: edns() }),
		bytesOf({ edns: edns({ options: [{ code: 10, data: new Uint8Array(7).fill(3) }] }) })
	];
	const out = [];
	for (const q of list) {
		const r = await t.ask(q, from());
		out.push(r === null ? null : [r.rcode, r.questions.length, r.opt ?? (r.edns ? r.edns.options.map((o) => o.code) : null)]);
	}
	return out;
}, [[1, 0, []], [1, 1, [10]], [1, 1, []], [1, 0, null]]);
