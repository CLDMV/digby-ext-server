/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-engine-rows.mjs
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
 * @fileoverview The rows of slice S6 (CLDMV/digby#13, design 13.2 rows 6.1 to 6.8 and 6.10 to 6.14, and the review points of
 * REPORT-r8 that the engine needs rows for), written as data: each row has a title that starts with its design number, a `run` that
 * does what the row says and gives what a client or a counter shows, and the value it must give. `s6-engine.test.vitest.mjs` turns
 * them into tests. Row 6.9, the privacy rows, are in `s6-privacy-rows.mjs`.
 */

import { readFileSync } from "node:fs";
import { createBodies } from "../../src/lib/engine/bodies.mjs";
import { readHeader } from "../../src/lib/engine/header.mjs";
import { appendTsig, bytesOf, classifyBy, CORE, cookie, edns, from, GUEST, LAN, makeEnv, message, noQuestion, OFFICE, seen, TO, withTsig, wire } from "../helpers/engine-env.mjs";
import { classifier } from "../helpers/snapshots.mjs";
import { example } from "../helpers/s3-example.mjs";
import { alias, host, hosted, indexOf, routed } from "../helpers/s3-zones.mjs";

/** No rate limiting, so a row about something else is never limited. */
const OPEN = { rrl: { rate: 0 } };
const WWW = (over = {}) => bytesOf({ name: "www.example.com.", ...over });
const header = (bytes) => ({ ...readHeader(bytes), counts: undefined });
const octets = (n, fill = 0) => new Uint8Array(n).fill(fill);

/** The reply to each of some queries, as a client sees it. */
async function each(env, list, source = from()) {
	const t = env.udp();
	const out = [];
	for (const q of list) out.push(seen(await t.ask(q, source)));
	return out;
}

/** A misses object whose calls wait until the row lets them go. */
export function gate() {
	const calls = [];
	return {
		calls,
		misses: {
			fetch(args) {
				return new Promise((resolve) => calls.push({ args, resolve }));
			},
			flush: () => ({ displaced: 0 }),
			configure() {},
			size: () => ({ open: calls.length }),
			close() {}
		},
		release(out = { status: "failed", error: { code: 14 }, reason: "not-ready", code: null, message: null, cached: null }) {
			for (const call of calls.splice(0)) call.resolve(out);
		}
	};
}

/** A wire surface that counts the messages `encode` is given: with a question (a body) and without (a tail). */
export function spyWire() {
	const seenBy = { body: 0, tail: 0 };
	const spy = Object.create(wire, {
		encode: {
			value: (value, ...rest) => {
				if (value.questions && value.questions.length > 0) seenBy.body++;
				else seenBy.tail++;
				return wire.encode(value, ...rest);
			}
		}
	});
	return { wire: spy, seenBy };
}

const SERVER_COOKIE = (r) => Array.from(r.edns.options.find((o) => o.code === 10).server);

export const rows = [];
const row = (title, run, expect, timeout = 20_000) => rows.push({ title, run, expect, timeout });

// ---- 6.1 each row of 7.1 ----

row("6.1 row 1: under 12 octets gives no reply and counts dropped.malformed", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const returned = [0, 5, 11].map((n) => t.raw(octets(n), from()));
	const c = env.counters();
	return { returned, sent: t.sent.length, malformed: c.dropped.malformed, queries: c.queries.udp, replies: c.replies.udp, fault: c.fault };
}, { returned: [undefined, undefined, undefined], sent: 0, malformed: 3, queries: 3, replies: 0, fault: 0 });

row("6.1 row 1: source port 0 gives no reply and counts dropped.malformed", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	t.raw(WWW(), { address: "10.0.10.50", port: 0 });
	return { sent: t.sent.length, malformed: env.counters().dropped.malformed };
}, { sent: 0, malformed: 1 });

row("6.1 row 1: QR=1 gives no reply and counts dropped.response, before anything else is read", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const response = WWW();
	response[2] |= 0x80;
	const notify = WWW({ opcode: 4 });
	notify[2] |= 0x80;
	const garbage = new Uint8Array(12).fill(0xff);
	t.raw(response, from());
	t.raw(response, { address: "not an address", port: 5 });
	t.raw(notify, from());
	t.raw(garbage, from());
	const cookied = bytesOf({ edns: edns({ options: [cookie()] }) });
	cookied[2] |= 0x80;
	t.raw(cookied, from());
	const c = env.counters();
	return { sent: t.sent.length, response: c.dropped.response, malformed: c.dropped.malformed, cookie: c.cookie };
}, { sent: 0, response: 5, malformed: 0, cookie: { valid: 0, invalid: 0, none: 0 } });

row("6.1 nothing a client sends throws out of receive: data and sources of the wrong kind", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const thrown = [];
	for (const data of [null, undefined, "text", 42, {}, [1, 2, 3], new ArrayBuffer(20), new Uint16Array(20)]) {
		try {
			t.raw(data, from());
		} catch (err) {
			thrown.push(String(err));
		}
	}
	for (const source of [null, undefined, {}, { port: 1 }, { address: 5, port: 1 }, { address: "10.0.10.50" }]) {
		try {
			t.raw(WWW(), source);
		} catch (err) {
			thrown.push(String(err));
		}
	}
	const c = env.counters();
	return { thrown, sent: t.sent.length, queries: c.queries.udp, dropped: c.dropped.malformed + c.dropped.response };
}, { thrown: [], sent: 1, queries: 14, dropped: 13 });

row("6.1 row 2: an opcode other than 0 gives NOTIMP, 12 octets, the opcode and RD echoed", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const out = [];
	for (const opcode of [1, 2, 4, 5]) {
		for (const rd of [true, false]) {
			await t.ask(bytesOf({ opcode, rd, id: 0x4242 }), from());
			const bytes = t.sent[t.sent.length - 1].bytes;
			const h = readHeader(bytes);
			out.push([bytes.length, h.id, h.qr, h.opcode, h.rd, h.rcode, h.counts.question + h.counts.answer + h.counts.authority + h.counts.additional]);
		}
	}
	// the body is never read: a garbage one is NOTIMP too, not FORMERR
	const garbage = new Uint8Array(30).fill(0xee);
	garbage[2] = 5 << 3;
	garbage[3] = 0;
	await t.ask(garbage, from());
	const g = readHeader(t.sent[t.sent.length - 1].bytes);
	return { out, garbage: [g.opcode, g.rcode], replies: env.counters().rcode };
}, {
	out: [1, 2, 4, 5].flatMap((op) => [true, false].map((rd) => [12, 0x4242, true, op, rd, 4, 0])),
	garbage: [5, 4],
	replies: { 4: 9 }
});

row("6.1 row 3: a message the codec refuses gives FORMERR, the header only", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const good = WWW({ id: 0x0101 });
	const two = wire.encode({ id: 0x0101, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name: "a.example.com.", type: 1, class: 1 }, { name: "b.example.com.", type: 1, class: 1 }] });
	const hollow = good.slice(0, 12);
	const cases = { trailing: new Uint8Array([...good, 1, 2, 3]), truncated: good.slice(0, good.length - 3), twoQuestions: two, hollow };
	const out = {};
	for (const [name, bytes] of Object.entries(cases)) {
		await t.ask(bytes, from());
		const sent = t.sent[t.sent.length - 1].bytes;
		const h = readHeader(sent);
		out[name] = [sent.length, h.id, h.qr, h.rd, h.rcode];
	}
	return out;
}, { trailing: [12, 0x0101, true, true, 1], truncated: [12, 0x0101, true, true, 1], twoQuestions: [12, 0x0101, true, true, 1], hollow: [12, 0x0101, true, true, 1] });

row("6.1 row 3: a cookie option of 7, 9, 15 or 41 octets gives FORMERR, header only, over UDP and TCP (review point 3)", async () => {
	const env = await makeEnv({ policy: OPEN });
	const out = [];
	for (const transport of ["udp", "tcp"]) {
		const t = transport === "udp" ? env.udp() : env.tcp();
		for (const n of [7, 9, 15, 41]) {
			await t.ask(bytesOf({ id: 9, edns: edns({ options: [{ code: 10, data: octets(n, 3) }] }) }), from());
			const bytes = t.sent[t.sent.length - 1].bytes;
			out.push([transport, n, bytes.length, readHeader(bytes).rcode]);
		}
	}
	return { out, cookie: env.counters().cookie };
}, {
	out: ["udp", "tcp"].flatMap((transport) => [7, 9, 15, 41].map((n) => [transport, n, 12, 1])),
	cookie: { valid: 0, invalid: 0, none: 0 }
});

row("6.1 row 3 comes before row 4 and row 2 before row 3: a broken message with no snapshots is FORMERR, a NOTIMP is NOTIMP", async () => {
	const env = await makeEnv({ views: null, index: null, policy: OPEN });
	const t = env.udp();
	const good = WWW();
	await t.ask(good.slice(0, good.length - 2), from());
	await t.ask(bytesOf({ opcode: 4 }), from());
	return t.sent.map((s) => readHeader(s.bytes).rcode);
}, [1, 4]);

row("6.1 row 6: EDNS version above 0 gives BADVERS (16) with our version 0, the question and the DO bit", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const r = await t.ask(message({ edns: edns({ version: 1, dnssecOk: true, size: 4096 }) }), from());
	return { ...seen(r), version: r.edns.version, size: r.edns.udpSize, dnssecOk: r.edns.dnssecOk };
}, { rcode: 16, aa: false, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["www.example.com."], answers: 0, authorities: 0, additionals: 0, opt: [], version: 0, size: 1232, dnssecOk: true });

row("6.1 row 6 comes before rows 7, 10, 11: BADVERS with a TSIG, class CH, AXFR, or no question", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const e = edns({ version: 1 });
	const list = [appendTsig(bytesOf({ edns: e })), bytesOf({ cls: 3, edns: e }), bytesOf({ type: 252, edns: e }), noQuestion({ edns: e })];
	return (await each(env, list)).map((r) => [r.rcode, r.questions.length]);
}, [[16, 1], [16, 1], [16, 1], [16, 0]]);

row("6.1 row 7: a TSIG record gives NOTAUTH, before the rows after it", async () => {
	const env = await makeEnv({ policy: OPEN });
	const list = [withTsig(), withTsig({ cls: 3 }), withTsig({ type: 252 }), appendTsig(noQuestion()), withTsig({ edns: edns() })];
	return (await each(env, list)).map((r) => [r.rcode, r.questions.length, r.opt]);
}, [[9, 1, null], [9, 1, null], [9, 1, null], [9, 0, null], [9, 1, []]]);

row("6.1 row 8: no question and a client cookie gives NOERROR with a server cookie; a wrong server cookie gives BADCOOKIE; a good one is accepted", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const client = octets(8, 7);
	const first = await t.ask(noQuestion({ edns: edns({ options: [cookie(client)] }) }), from());
	const server = SERVER_COOKIE(first);
	const second = await t.ask(noQuestion({ edns: edns({ options: [cookie(client, Uint8Array.from(server))] }) }), from());
	const wrong = Uint8Array.from(server);
	wrong[15] ^= 1;
	const third = await t.ask(noQuestion({ edns: edns({ options: [cookie(client, wrong)] }) }), from());
	return {
		first: [first.rcode, first.questions.length, Array.from(first.edns.options.find((o) => o.code === 10).client), server.length],
		second: [second.rcode, SERVER_COOKIE(second).length],
		third: [third.rcode, SERVER_COOKIE(third).length, SERVER_COOKIE(third).join() === wrong.join()],
		cookie: env.counters().cookie,
		rcode: env.counters().rcode
	};
}, { first: [0, 0, [7, 7, 7, 7, 7, 7, 7, 7], 16], second: [0, 16], third: [23, 16, false], cookie: { valid: 1, invalid: 1, none: 1 }, rcode: { 0: 2, 23: 1 } });

row("6.1 row 9: no question without a valid client cookie gives FORMERR, header only, also with cookies off", async () => {
	const env = await makeEnv({ policy: OPEN });
	const off = await makeEnv({ policy: { ...OPEN, cookie: { enabled: false } } });
	const a = await each(env, [noQuestion(), noQuestion({ edns: edns() })]);
	const b = await each(off, [noQuestion({ edns: edns({ options: [cookie()] }) })]);
	return [...a, ...b].map((r) => [r.rcode, r.questions.length, r.opt]);
}, [[1, 0, null], [1, 0, null], [1, 0, null]]);

row("6.1 rows 10 and 11: class not IN, AXFR and IXFR give REFUSED with the question; an OPT as a question is FORMERR with no OPT; types 249, 250, 253, 254 are NOTIMP", async () => {
	const env = await makeEnv({ policy: OPEN });
	const e = edns();
	const list = [
		bytesOf({ cls: 3, edns: e }),
		bytesOf({ cls: 255, type: 252 }),
		bytesOf({ type: 252, edns: e }),
		bytesOf({ type: 251 }),
		bytesOf({ type: 41, edns: e }),
		bytesOf({ type: 41, cls: 3, edns: e }),
		...[249, 250, 253, 254].map((type) => bytesOf({ type, edns: e })),
		bytesOf({ type: 254 })
	];
	return (await each(env, list)).map((r) => [r.rcode, r.questions.length, r.answers, r.opt]);
}, [
	[5, 1, 0, []],
	[5, 1, 0, null],
	[5, 1, 0, []],
	[5, 1, 0, null],
	[1, 1, 0, null],
	[5, 1, 0, []],
	[4, 1, 0, []],
	[4, 1, 0, []],
	[4, 1, 0, []],
	[4, 1, 0, []],
	[4, 1, 0, null]
]);

row("6.1 row 14: any other question is answered from the zones, with the client's own case in the question", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const r = await t.ask(bytesOf({ name: "WwW.ExAmPlE.CoM.", id: 0x2a2a }), from());
	const bytes = t.sent[0].bytes;
	return { ...seen(r), id: r.id, caseKept: new TextDecoder().decode(bytes.subarray(13, 16)), address: r.answers[0].data.address, ttl: r.answers[0].ttl };
}, { rcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["WwW.ExAmPlE.CoM."], answers: 1, authorities: 0, additionals: 0, opt: null, id: 0x2a2a, caseKept: "WwW", address: "10.0.10.20", ttl: 3600 });

row("6.1 every reply is counted: queries, replies, rcode and source, a mix of all the rows", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const tcp = env.tcp();
	await t.ask(WWW(), from());
	await t.ask(bytesOf({ name: "nope.example.com." }), from());
	await t.ask(bytesOf({ opcode: 4 }), from());
	await t.ask(bytesOf({ cls: 3 }), from());
	await tcp.ask(WWW(), from());
	t.raw(octets(3), from());
	const c = env.counters();
	return { queries: c.queries, replies: c.replies, rcode: c.rcode, source: c.source, dropped: c.dropped };
}, { queries: { udp: 5, tcp: 1 }, replies: { udp: 4, tcp: 1 }, rcode: { 0: 2, 3: 1, 4: 1, 5: 1 }, source: { zone: 3, cache: 0, stale: 0, resolver: 0, none: 2 }, dropped: { malformed: 1, response: 0, limited: 0, send: 0 } });

row("6.1 60,000 broken packets, over UDP and TCP: nothing throws out of receive, no fault, every packet is a reply or a count, and every reply decodes", async () => {
	const env = await makeEnv({ policy: OPEN });
	const r = env.seeded(0x60);
	const pick = (n) => Math.floor(r() * n);
	const good = WWW({ edns: edns({ options: [cookie()] }) });
	const udp = env.udp();
	const tcp = env.tcp();
	let thrown = 0;
	let undecodable = 0;
	let replies = 0;
	for (let i = 0; i < 60_000; i++) {
		const k = pick(6);
		let b;
		if (k === 0) b = Uint8Array.from({ length: pick(60) }, () => pick(256));
		else if (k === 1) {
			b = good.slice();
			for (let j = 1 + pick(4); j > 0; j--) b[pick(b.length)] = pick(256);
		} else if (k === 2) b = good.slice(0, pick(good.length + 1));
		else if (k === 3) {
			const l = 1 + pick(5);
			b = Uint8Array.from([pick(256), pick(256), 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, l, ...Array.from({ length: l }, () => 97 + pick(26)), 0xc0, pick(20), 0, 1, 0, 1]);
		} else if (k === 4) {
			b = new Uint8Array(12 + pick(500)).fill(pick(64));
			b.set(good.subarray(0, 12));
		} else {
			const n = 1 + pick(3);
			b = Uint8Array.from([1, 2, 0x81, 0, 0, n, 0, 0, 0, 0, 0, 0, ...Array.from({ length: n }, () => [...good.subarray(12)]).flat()]);
		}
		const channel = i % 3 === 0 ? tcp : udp;
		try {
			await channel.raw(b, from(1 + pick(200), 1 + pick(60000)));
		} catch {
			thrown++;
		}
		if (udp.sent.length + tcp.sent.length >= 2000) {
			for (const s of [...udp.sent, ...tcp.sent]) {
				replies++;
				try {
					wire.decode(s.bytes);
				} catch {
					undecodable++;
				}
			}
			udp.sent.length = 0;
			tcp.sent.length = 0;
		}
	}
	for (const s of [...udp.sent, ...tcp.sent]) {
		replies++;
		try {
			wire.decode(s.bytes);
		} catch {
			undecodable++;
		}
	}
	const c = env.counters();
	const queries = c.queries.udp + c.queries.tcp;
	const answered = c.replies.udp + c.replies.tcp;
	return { thrown, undecodable, fault: c.fault, queries, accounted: answered + c.dropped.malformed + c.dropped.response + c.dropped.limited + c.dropped.send, repliesSeen: replies === answered };
}, { thrown: 0, undecodable: 0, fault: 0, queries: 60_000, accounted: 60_000, repliesSeen: true }, 300_000);

// ---- 6.2 snapshots missing ----

row("6.2 views missing, zones missing, both: every valid query gets SERVFAIL with extended error 14, never REFUSED or NXDOMAIN", async () => {
	const out = {};
	for (const [name, args] of [["views", { views: null }], ["zones", { index: null }], ["both", { views: null, index: null }]]) {
		const env = await makeEnv({ policy: OPEN, ...args });
		const list = [bytesOf({ edns: edns() }), bytesOf({ name: "nope.example.com.", edns: edns() }), bytesOf({ name: "example.org." }), bytesOf({ type: 255, edns: edns() })];
		out[name] = (await each(env, list)).map((r) => [r.rcode, r.questions.length, r.answers, r.opt]);
	}
	return out;
}, Object.fromEntries(["views", "zones", "both"].map((k) => [k, [[2, 1, 0, [["error", 14]]], [2, 1, 0, [["error", 14]]], [2, 1, 0, null], [2, 1, 0, [["error", 14]]]]])));

row("6.2 the first push ends it: the same engine answers as soon as both snapshots are there, and the count of SERVFAIL stays", async () => {
	const env = await makeEnv({ policy: OPEN, views: null });
	const t = env.udp();
	const before = seen(await t.ask(WWW(), from()));
	env.snap.views = classifier();
	const after = seen(await t.ask(WWW(), from()));
	return { before: before.rcode, after: [after.rcode, after.answers], rcode: env.counters().rcode, ready: env.engine.status().ready };
}, { before: 2, after: [0, 1], rcode: { 0: 1, 2: 1 }, ready: true });

// ---- 6.3 flags ----

row("6.3 flags of 7.4, one query each: QR, opcode, RD, AA, RA, AD, CD, Z", async () => {
	const env = await makeEnv({ policy: OPEN, views: classifyBy({ "10.0.10.60": OFFICE }, LAN) });
	const flags = async (over, source = from()) => {
		const r = await env.udp().ask(bytesOf(over), source);
		return Object.entries(r.flags).filter(([, v]) => v === true).map(([k]) => k);
	};
	return {
		plain: await flags({}),
		noRd: await flags({ rd: false }),
		viewWithoutRecursion: await flags({}, from(60)),
		nxdomain: await flags({ name: "nope.example.com." }),
		refused: await flags({ name: "example.org." }, from(60)),
		doAdCd: await flags({ ad: true, cd: true, edns: edns({ dnssecOk: true }) }),
		adOnly: await flags({ ad: true }),
		cdOnly: await flags({ cd: true })
	};
}, {
	plain: ["qr", "aa", "rd", "ra"],
	noRd: ["qr", "aa", "ra"],
	viewWithoutRecursion: ["qr", "aa", "rd"],
	nxdomain: ["qr", "aa", "rd", "ra"],
	refused: ["qr", "rd"],
	doAdCd: ["qr", "aa", "rd", "ra"],
	adOnly: ["qr", "aa", "rd", "ra"],
	cdOnly: ["qr", "aa", "rd", "ra"]
});

// ---- 6.4 a stored answer ----

row("6.4 a stored answer asked 10 times: send runs before receive returns, the body is encoded once, answer() runs once", async () => {
	const { wire: spy, seenBy } = spyWire();
	const env = await makeEnv({ policy: OPEN, wire: spy });
	let reads = 0;
	const index = env.snap.zones;
	env.snap.zones = new Proxy(index, {
		get(target, key) {
			if (key === "zones") reads++;
			return target[key];
		}
	});
	const t = env.udp();
	const during = [];
	const ids = [];
	let readsAfterFirst = 0;
	for (let i = 1; i <= 10; i++) {
		const returned = t.raw(WWW({ id: i }), from());
		during.push([returned === undefined, t.sent.length]);
		ids.push(readHeader(t.sent[t.sent.length - 1].bytes).id);
		if (i === 1) readsAfterFirst = reads;
	}
	const readsAtEnd = reads;
	const c = env.counters();
	return { during, ids, bodyEncodes: seenBy.body, answerRan: readsAfterFirst > 0, answerRanAgain: readsAtEnd !== readsAfterFirst, hit: c.bodies.hit, miss: c.bodies.miss };
}, { during: Array.from({ length: 10 }, (_, i) => [true, i + 1]), ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], bodyEncodes: 1, answerRan: true, answerRanAgain: false, hit: 9, miss: 1 });

row("6.4 with EDNS and a cookie, the tail of one shape is encoded once and every client gets a cookie of its own", async () => {
	const { wire: spy, seenBy } = spyWire();
	const env = await makeEnv({ policy: OPEN, wire: spy });
	const t = env.udp();
	const cookies = [];
	for (let i = 0; i < 10; i++) {
		const r = await t.ask(bytesOf({ id: i, edns: edns({ options: [cookie(octets(8, i + 1))] }) }), from(50 + (i % 3)));
		cookies.push(SERVER_COOKIE(r).join());
	}
	return { bodyEncodes: seenBy.body, tailEncodes: seenBy.tail, distinct: new Set(cookies).size > 1 };
}, { bodyEncodes: 1, tailEncodes: 1, distinct: true });

// ---- 6.5 a swap ----

row("6.5 zones swap between two queries: the second sees the new data, and the old body is never served", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const first = await t.ask(WWW(), from());
	env.snap.zones = indexOf([example({ "www.example.com.": host("10.0.10.99") })]);
	const second = await t.ask(WWW(), from());
	const third = await t.ask(WWW(), from());
	const c = env.counters();
	return { addresses: [first, second, third].map((r) => r.answers[0].data.address), hit: c.bodies.hit, miss: c.bodies.miss, entries: env.engine.status().bodies.entries };
}, { addresses: ["10.0.10.20", "10.0.10.99", "10.0.10.99"], hit: 1, miss: 2, entries: 1 });

row("6.5 views swap: the same client in the same query gets the answer of its new view", async () => {
	const zone = hosted("example.com.", { "www.example.com.": host("10.0.10.20") }, { variants: { lan: { nodes: { "www.example.com.": host("10.0.10.21") } } } });
	const env = await makeEnv({ policy: OPEN, zones: [zone] });
	const t = env.udp();
	const first = await t.ask(WWW(), from());
	env.snap.views = classifier({ version: 2, result: GUEST });
	const second = await t.ask(WWW(), from());
	return [first, second].map((r) => r.answers[0].data.address);
}, ["10.0.10.21", "10.0.10.20"]);

row("6.5 a new object from snapshots() with the same pointers is no swap, and an equal copy of the zones is one (review point 9)", async () => {
	const env = await makeEnv({ policy: OPEN });
	const { views, zones } = env.snap;
	const same = { views, zones };
	const engine = (await import("../../src/lib/engine/engine.mjs")).createEngine;
	const e2 = engine({ wire, snapshots: () => ({ views: same.views, zones: same.zones }), clock: env.clock, random: (n) => new Uint8Array(n), policy: OPEN });
	const t = (await import("../helpers/transport.mjs")).createTransport(e2).udp({ listener: "lan" });
	await t.ask(WWW(), from());
	await t.ask(WWW(), from());
	const sameHits = e2.status().counters.bodies;
	same.zones = indexOf([example()]);
	await t.ask(WWW(), from());
	const afterCopy = e2.status().counters.bodies;
	return { sameHits, afterCopy };
}, { sameHits: { hit: 1, miss: 1 }, afterCopy: { hit: 1, miss: 2 } });

// ---- 6.6 send fails ----

row("6.6 send returns false: counted dropped.send, nothing thrown, the next query is answered", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	t.full(true);
	const returned = t.raw(WWW(), from());
	const during = env.counters();
	t.full(false);
	const after = await t.ask(WWW(), from());
	return { returned, send: during.dropped.send, replies: during.replies.udp, fault: during.fault, after: after.rcode, calls: t.calls() };
}, { returned: undefined, send: 1, replies: 0, fault: 0, after: 0, calls: 2 });

row("6.6 send throws: it counts as false and as a fault, and nothing comes out of receive, over UDP, TCP and a waiting query", async () => {
	const out = {};
	for (const transport of ["udp", "tcp"]) {
		const env = await makeEnv({ policy: OPEN });
		const receive = env.engine.open({ listener: "lan", transport, send: () => { throw new Error("socket closed"); } });
		let thrown = null;
		try {
			await receive(WWW(), from(), TO);
		} catch (err) {
			thrown = String(err);
		}
		const c = env.counters();
		out[transport] = { thrown, send: c.dropped.send, fault: c.fault, replies: c.replies[transport] };
	}
	const held = gate();
	const env = await makeEnv({ policy: OPEN, misses: held.misses });
	let seenCalls = 0;
	const receive = env.engine.open({ listener: "lan", transport: "udp", send: () => { seenCalls++; throw new Error("gone"); } });
	const waiting = receive(bytesOf({ name: "example.org." }), from(), TO);
	held.release();
	let thrown = null;
	try {
		await waiting;
	} catch (err) {
		thrown = String(err);
	}
	const c = env.counters();
	out.waiting = { thrown, seenCalls, send: c.dropped.send, fault: c.fault };
	return out;
}, { udp: { thrown: null, send: 1, fault: 1, replies: 0 }, tcp: { thrown: null, send: 1, fault: 1, replies: 0 }, waiting: { thrown: null, seenCalls: 1, send: 1, fault: 1 } });

row("6.6 send returns false for a waiting query: the promise settles, dropped.send is 1", async () => {
	const held = gate();
	const env = await makeEnv({ policy: OPEN, misses: held.misses });
	const t = env.udp();
	t.full(true);
	const waiting = t.raw(bytesOf({ name: "example.org." }), from());
	const isPromise = typeof waiting?.then === "function";
	const early = t.calls();
	held.release();
	await waiting;
	return { isPromise, early, calls: t.calls(), send: env.counters().dropped.send };
}, { isPromise: true, early: 0, calls: 1, send: 1 });

row("6.6 close: nothing more is answered, and a waiting query that ends after it sends nothing", async () => {
	const held = gate();
	const env = await makeEnv({ policy: OPEN, misses: held.misses });
	const t = env.udp();
	const waiting = t.raw(bytesOf({ name: "example.org." }), from());
	env.engine.close();
	held.release();
	await waiting;
	const afterClose = t.raw(WWW(), from());
	return { sent: t.sent.length, afterClose };
}, { sent: 0, afterClose: undefined });

// ---- 6.7 classify fails ----

row("6.7 classify throws, answers null, answers no view, or gives a view that is not text: SERVFAIL and a fault each time, and nothing is remembered", async () => {
	let mode = "throw";
	const views = Object.freeze({
		version: 1,
		classify: () => {
			if (mode === "throw") throw new Error("classifier broke");
			if (mode === "null") return null;
			if (mode === "empty") return {};
			if (mode === "number") return { view: 5, recursion: true, internal: false, isLan: true };
			return LAN;
		}
	});
	const env = await makeEnv({ policy: OPEN, views });
	const t = env.udp();
	const out = [];
	for (const m of ["throw", "null", "empty", "number", "ok"]) {
		mode = m;
		const r = await t.ask(bytesOf({ edns: edns() }), from());
		out.push([m, r.rcode, r.questions.length, env.counters().fault]);
	}
	return out;
}, [["throw", 2, 1, 1], ["null", 2, 1, 2], ["empty", 2, 1, 3], ["number", 2, 1, 4], ["ok", 0, 1, 4]]);

// ---- 6.8 a flood from spoofed sources ----

row("6.8 10,000 UDP queries from one spoofed network, refused: the octets out are fewer than the octets in", async () => {
	const env = await makeEnv({ views: classifier({ result: GUEST }) });
	const t = env.udp();
	let received = 0;
	for (let i = 0; i < 10000; i++) {
		const q = bytesOf({ name: `n${i}.example.org.`, id: i, edns: edns({ options: [cookie()] }) });
		received += q.length;
		t.raw(q, { address: `203.0.113.${i % 250}`, port: 5000 });
	}
	const sent = t.sent.reduce((n, s) => n + s.bytes.length, 0);
	const c = env.counters();
	const slipped = t.sent.filter((s) => (s.bytes[2] & 0x02) !== 0).length;
	return { fewer: sent < received, sent: t.sent.length, slipped, limited: c.dropped.limited, truncated: c.truncated.limited, refused: c.rcode[5] };
}, { fewer: true, sent: 5010, slipped: 4990, limited: 4990, truncated: 4990, refused: 20 });

row("6.8 another network has a bucket of its own, and the same network keeps one for each kind of reply", async () => {
	const env = await makeEnv({ views: classifier({ result: GUEST }), policy: { rrl: { rate: 3, slip: 0 } } });
	const t = env.udp();
	const ask = (name, source) => t.raw(bytesOf({ name }), source);
	for (let i = 0; i < 6; i++) ask(`a${i}.example.org.`, { address: "203.0.113.5", port: 1 });
	for (let i = 0; i < 6; i++) ask(`b${i}.example.org.`, { address: "198.51.100.5", port: 1 });
	for (let i = 0; i < 6; i++) ask("www.example.com.", { address: "203.0.113.9", port: 1 });
	return { sent: t.sent.length, limited: env.counters().dropped.limited };
}, { sent: 9 + 0, limited: 9 });

// ---- 6.10 random names ----

row("6.10 100,000 random names and types: bodies stay under both limits, and an exact name stored before is still a hit", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const random = env.seeded(10);
	const hex = () => Math.floor(random() * 2 ** 32).toString(16);
	await t.ask(WWW(), from());
	let nameless = 0;
	for (let i = 0; i < 100_000; i++) {
		const q = i % 2 === 0 ? bytesOf({ name: `${hex()}.example.com.`, id: i & 0xffff }) : bytesOf({ type: 1 + Math.floor(random() * 60000) + 256, id: i & 0xffff });
		t.raw(q, from());
		if (t.sent.length > 1000) t.sent.length = 0;
		nameless++;
	}
	const before = env.counters().bodies.hit;
	const again = await t.ask(WWW(), from());
	const bodies = env.engine.status().bodies;
	return { asked: nameless, volatileUnder: bodies.volatile.size <= 8 * 1024 * 1024, fixedUnder: bodies.fixed.size <= 32 * 1024 * 1024, volatileFull: bodies.volatile.size > 4 * 1024 * 1024, fixedEntries: bodies.fixed.entries, hit: env.counters().bodies.hit - before, answer: again.answers[0].data.address };
}, { asked: 100_000, volatileUnder: true, fixedUnder: true, volatileFull: true, fixedEntries: 1, hit: 1, answer: "10.0.10.20" }, 300_000);

// ---- 6.11 swaps while a query waits ----

row("6.11 16 swaps while a query waits on the old generation: every old store is dropped and empty, and the waiting query stores nothing", async () => {
	const held = gate();
	const stores = [];
	const env = await makeEnv({
		policy: OPEN,
		misses: held.misses,
		bodies: (stats) => {
			const inner = createBodies({ stats });
			const entry = { dropped: false, store: inner };
			stores.push(entry);
			return { get: (k) => inner.get(k), set: (k, b, keep) => inner.set(k, b, keep), drop: () => { entry.dropped = true; inner.drop(); }, size: () => inner.size() };
		}
	});
	const t = env.udp();
	await t.ask(WWW(), from());
	const waiting = t.raw(bytesOf({ name: "example.org.", id: 77 }), from());
	for (let i = 0; i < 16; i++) {
		env.snap.zones = indexOf([example()]);
		await t.ask(WWW({ id: i }), from());
	}
	const beforeRelease = stores.map((s) => [s.dropped, s.store.size().entries]);
	held.release();
	await waiting;
	const waitingReply = readHeader(t.sent[t.sent.length - 1].bytes);
	const after = stores.map((s) => [s.dropped, s.store.size().entries]);
	return { count: stores.length, oldOnesDropped: after.slice(0, 16).every(([d, n]) => d && n === 0), beforeRelease: beforeRelease.slice(0, 16).every(([d, n]) => d && n === 0), current: after[16], waiting: [waitingReply.id, waitingReply.rcode] };
}, { count: 17, oldOnesDropped: true, beforeRelease: true, current: [false, 1], waiting: [77, 2] });

// ---- 6.12 a stored NXDOMAIN ----

row("6.12 a stored NXDOMAIN is a hit until the limiter acts: counted under rcode 3 and source zone, and limited in the apex's bucket", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 5, slip: 0 } } });
	const t = env.udp();
	const asked = [];
	for (let i = 0; i < 5; i++) asked.push((await t.ask(bytesOf({ name: "a.example.com." }), from())).rcode);
	const c = env.counters();
	const passed = { rcode: c.rcode, source: c.source.zone, hit: c.bodies.hit, miss: c.bodies.miss };
	const sixth = await t.ask(bytesOf({ name: "a.example.com." }), from());
	const otherName = await t.ask(bytesOf({ name: "b.example.com." }), from());
	const existing = await t.ask(bytesOf({ name: "www.example.com." }), from());
	const otherNet = await t.ask(bytesOf({ name: "a.example.com." }), { address: "10.0.11.50", port: 1 });
	return { asked, passed, sixth: seen(sixth), otherName: seen(otherName), existing: existing.rcode, otherNet: otherNet.rcode, limited: env.counters().dropped.limited };
}, { asked: [3, 3, 3, 3, 3], passed: { rcode: { 3: 5 }, source: 5, hit: 4, miss: 1 }, sixth: null, otherName: null, existing: 0, otherNet: 3, limited: 2 });

// ---- 6.13 broken packets from an internal client ----

row("6.13 an internal client sending broken packets over the rate: FORMERR is limited; with its address in rrl.exempt it is not", async () => {
	const out = {};
	for (const [name, policy] of [["limited", {}], ["exempt", { rrl: { exempt: ["10.0.10.50/32"] } }]]) {
		const env = await makeEnv({ views: classifyBy({ "10.0.10.50": CORE }), policy });
		const t = env.udp();
		const broken = WWW().slice(0, 15);
		for (let i = 0; i < 30; i++) t.raw(broken, from());
		const c = env.counters();
		out[name] = { sent: t.sent.length, truncated: t.sent.filter((s) => (s.bytes[2] & 0x02) !== 0).length, dropped: c.dropped.limited, formerr: c.rcode[1] ?? 0 };
	}
	return out;
}, { limited: { sent: 25, truncated: 5, dropped: 5, formerr: 20 }, exempt: { sent: 30, truncated: 0, dropped: 0, formerr: 30 } });

row("6.13 the same internal client's valid queries are never limited, and a NOTIMP or a QR=1 packet follows the same rules as rows 2 and 3", async () => {
	const env = await makeEnv({ views: classifyBy({ "10.0.10.50": CORE }) });
	const t = env.udp();
	for (let i = 0; i < 100; i++) t.raw(WWW({ id: i }), from());
	const valid = t.sent.length;
	for (let i = 0; i < 30; i++) t.raw(bytesOf({ opcode: 4 }), from());
	return { valid, notimp: t.sent.length - valid, limited: env.counters().dropped.limited };
}, { valid: 100, notimp: 25, limited: 5 });

// ---- 6.14 an answer too large ----

row("6.14 a hosted name with 5,000 A records asked 10 times, then a push with 5 records: SERVFAIL each time, one encode, oversize 1, then the answer", async () => {
	const { wire: spy, seenBy } = spyWire();
	const big = hosted("example.com.", { "big.example.com.": host(...Array.from({ length: 5000 }, (_, i) => `10.${(i >> 8) & 255}.${i & 255}.1`)) });
	const env = await makeEnv({ policy: OPEN, zones: [big], wire: spy });
	const tcp = env.tcp();
	const udp = env.udp();
	const rcodes = [];
	for (let i = 0; i < 10; i++) rcodes.push(seen(await (i % 2 === 0 ? tcp : udp).ask(bytesOf({ name: "big.example.com.", id: i, edns: i % 3 === 0 ? edns() : null }), from())).rcode);
	const encodes = seenBy.body;
	const c = env.counters();
	const bodies = env.engine.status().bodies;
	env.snap.zones = indexOf([hosted("example.com.", { "big.example.com.": host("10.0.10.1", "10.0.10.2", "10.0.10.3", "10.0.10.4", "10.0.10.5") })]);
	const after = await tcp.ask(bytesOf({ name: "big.example.com." }), from());
	return { rcodes, encodes, oversize: c.oversize, fixed: bodies.fixed.entries, volatile: bodies.volatile.entries, after: [after.rcode, after.answers.length], rcode: c.rcode, source: { ...c.source } };
}, { rcodes: Array(10).fill(2), encodes: 2, oversize: 1, fixed: 1, volatile: 0, after: [0, 5], rcode: { 2: 10 }, source: { zone: 0, cache: 0, stale: 0, resolver: 0, none: 10 } });

row("6.14 (7.3) an answer the codec cannot encode is SERVFAIL and a fault, once: the SERVFAIL body is stored where the answer's would have gone", async () => {
	const broken = hosted("example.com.", { "bad.example.com.": { ent: false, delegation: false, glue: false, rrsets: { 16: { ttl: 300, records: [{ strings: ["x"] }] } } } });
	const env = await makeEnv({ policy: OPEN, zones: [broken] });
	const t = env.udp();
	const rcodes = [];
	for (let i = 0; i < 4; i++) rcodes.push((await t.ask(bytesOf({ name: "bad.example.com.", type: 16, id: i }), from())).rcode);
	const c = env.counters();
	return { rcodes, fault: c.fault, oversize: c.oversize, hit: c.bodies.hit, entries: env.engine.status().bodies.entries };
}, { rcodes: [2, 2, 2, 2], fault: 1, oversize: 0, hit: 3, entries: 1 });

// ---- the review points ----

row("review 1: an address that parseAddress refuses gives no reply and no throw, before the limiter and the cookies", async () => {
	const env = await makeEnv();
	const t = env.udp();
	const q = bytesOf({ edns: edns({ options: [cookie()] }) });
	for (const address of ["", "not-an-ip", "10.0.10", "1.2.3.4.5", "::g", "10.0.10.50/24", " 10.0.10.50", "10.0.10.256"]) t.raw(q, { address, port: 53 });
	const c = env.counters();
	return { sent: t.sent.length, malformed: c.dropped.malformed, cookie: c.cookie, limited: c.dropped.limited };
}, { sent: 0, malformed: 8, cookie: { valid: 0, invalid: 0, none: 0 }, limited: 0 });

row("review 2: limit.name is folded before the limiter, so spellings that differ in case share one bucket", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 4, slip: 0 } } });
	const spell = (key) => {
		const index = indexOf([example()]);
		const zone = index.zones.get("example.com.");
		index.zones.set("example.com.", Object.freeze({ ...zone, key }));
		return index;
	};
	const t = env.udp();
	const sent = [];
	for (const key of ["Example.COM.", "EXAMPLE.com.", "example.com."]) {
		env.snap.zones = spell(key);
		for (let i = 0; i < 2; i++) sent.push((await t.ask(bytesOf({ name: `n${i}.example.com.`, id: i }), from())) === null ? "dropped" : "answered");
	}
	return { sent, limited: env.counters().dropped.limited };
}, { sent: ["answered", "answered", "answered", "answered", "dropped", "dropped"], limited: 2 });

row("review 4: a REFUSED that carries a CNAME chain keeps it, encoded as an answer and never stored; without RD or recursion the CNAME alone is NOERROR and is stored", async () => {
	const zone = hosted("example.com.", { "out.example.com.": alias("www.example.net."), "closed.example.com.": alias("h.closed.example.net.") });
	const forward = routed("closed.example.net.", "forward", { views: ["guest"] });
	const env = await makeEnv({ policy: OPEN, zones: [zone, forward], views: classifyBy({ "10.0.10.60": OFFICE }) });
	const ask = async (over, at = 50) => {
		const r = await env.udp().ask(bytesOf(over), from(at));
		return [r.rcode, r.flags.aa, r.questions.length, r.answers.map((x) => x.type), r.authorities.length];
	};
	return {
		closedForward: await ask({ name: "closed.example.com." }),
		closedForwardNoRd: await ask({ name: "closed.example.com.", rd: false }),
		outsideNoRd: await ask({ name: "out.example.com.", rd: false }),
		outsideNoRecursion: await ask({ name: "out.example.com." }, 60),
		stored: env.engine.status().bodies.entries
	};
}, {
	closedForward: [5, true, 1, [5], 0],
	closedForwardNoRd: [0, true, 1, [5], 0],
	outsideNoRd: [0, true, 1, [5], 0],
	outsideNoRecursion: [0, true, 1, [5], 0],
	stored: 3
});

row("review 6: the tail the reply part keeps is never written to by the engine", async () => {
	const source = readFileSync(new URL("../../src/lib/engine/engine.mjs", import.meta.url), "utf8");
	const writes = source.split("\n").filter((line) => /\b(tail|opt)\b\s*(\[[^\]]*\]\s*=[^=]|\.(set|fill|copyWithin|reverse|sort)\()/.test(line));
	return writes;
}, []);

row("review 8: a failed proof fetch gives the zone's own NODATA with a short TTL, never SERVFAIL (resume gets the result with its chain name)", async () => {
	const env = await makeEnv({ policy: OPEN, zones: [hosted("home.arpa.", {})] });
	const r = await env.udp().ask(bytesOf({ name: "home.arpa.", type: 43, edns: edns({ dnssecOk: true }) }), from());
	return { ...seen(r), ttlShort: r.authorities.every((x) => x.ttl <= 5), type: r.authorities.map((x) => x.type), pendingFault: env.counters().fault };
}, { rcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["home.arpa."], answers: 0, authorities: 1, additionals: 0, opt: [], ttlShort: true, type: [6], pendingFault: 0 });

// ---- 7.3 and 7.5 as row 14 shows them ----

row("6.1 row 14 (7.3): an answer over the limit is a TC reply with the header, the question and the tail only; TCP gets it whole", async () => {
	const many = (n) => host(...Array.from({ length: n }, (_, i) => `10.0.${i >> 8}.${i & 255}`));
	const env = await makeEnv({ policy: OPEN, zones: [hosted("example.com.", { "big.example.com.": many(40), "huge.example.com.": many(100) })] });
	const udp = env.udp();
	const tcp = env.tcp();
	const kinds = {
		udpNoEdns: seen(await udp.ask(bytesOf({ name: "big.example.com." }), from())),
		udpEdns4096: seen(await udp.ask(bytesOf({ name: "big.example.com.", edns: edns({ size: 4096 }) }), from())),
		udpHugeEdns4096: seen(await udp.ask(bytesOf({ name: "huge.example.com.", edns: edns({ size: 4096 }) }), from())),
		udpEdns512: seen(await udp.ask(bytesOf({ name: "big.example.com.", edns: edns({ size: 512 }) }), from())),
		tcpHuge: seen(await tcp.ask(bytesOf({ name: "huge.example.com." }), from()))
	};
	return { kinds, truncated: env.counters().truncated.size };
}, {
	kinds: {
		udpNoEdns: { rcode: 0, aa: true, tc: true, rd: true, ra: true, ad: false, cd: false, questions: ["big.example.com."], answers: 0, authorities: 0, additionals: 0, opt: null },
		udpEdns4096: { rcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["big.example.com."], answers: 40, authorities: 0, additionals: 0, opt: [] },
		udpHugeEdns4096: { rcode: 0, aa: true, tc: true, rd: true, ra: true, ad: false, cd: false, questions: ["huge.example.com."], answers: 0, authorities: 0, additionals: 0, opt: [] },
		udpEdns512: { rcode: 0, aa: true, tc: true, rd: true, ra: true, ad: false, cd: false, questions: ["big.example.com."], answers: 0, authorities: 0, additionals: 0, opt: [] },
		tcpHuge: { rcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, questions: ["huge.example.com."], answers: 100, authorities: 0, additionals: 0, opt: null }
	},
	truncated: 3
});

row("6.1 row 14 (7.5): the OPT record is ours (version 0, size 1232, DO copied); tcp-keepalive only over TCP and only when asked; the cookie is last", async () => {
	const env = await makeEnv({ policy: OPEN });
	const q = (over) => bytesOf({ edns: edns({ options: [{ code: 11 }, cookie()], dnssecOk: true, size: 4000, ...over }) });
	const udp = await env.udp().ask(q({}), from());
	const tcp = await env.tcp().ask(q({}), from());
	const plain = await env.tcp().ask(bytesOf({ edns: edns() }), from());
	return {
		udp: [udp.edns.version, udp.edns.udpSize, udp.edns.dnssecOk, udp.edns.options.map((o) => o.code)],
		tcp: [tcp.edns.udpSize, tcp.edns.options.map((o) => o.code), tcp.edns.options.find((o) => o.code === 11).timeout],
		plain: plain.edns.options.map((o) => o.code)
	};
}, { udp: [0, 1232, true, [10]], tcp: [1232, [11, 10], 100], plain: [] });

row("6.1 policy: edns.size is the size we advertise and the ceiling of a UDP reply; cookie.enabled false ignores a well-formed option", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 0 }, edns: { size: 1400 }, cookie: { enabled: false } } });
	const r = await env.udp().ask(bytesOf({ edns: edns({ options: [cookie()] }) }), from());
	return { size: r.edns.udpSize, options: r.edns.options.length, cookie: env.counters().cookie };
}, { size: 1400, options: 0, cookie: { valid: 0, invalid: 0, none: 0 } });

row("6.1 configure: a new policy applies from the next query, and status, cache.flush and cache.dump answer", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 1, slip: 0 } } });
	const t = env.udp();
	const q = () => t.ask(bytesOf({ name: "nope.example.com." }), from());
	await q();
	const limited = (await q()) === null;
	env.engine.configure({ rrl: { rate: 0 } });
	const after = (await q()) !== null;
	const status = env.engine.status();
	return { limited, after, ready: status.ready, zones: status.snapshots.zones.count, flush: env.engine.cache.flush({}), dump: env.engine.cache.dump({}), resolver: status.resolver, listeners: status.listeners };
}, { limited: true, after: true, ready: true, zones: 1, flush: { removed: 0, displaced: 0 }, dump: { entries: [], next: null }, resolver: false, listeners: [] });

// ---- the seam to the misses, what stays unlimited, slips, the unexpected, and what a swap or a configure changes ----

const tick = () => new Promise((resolve) => setImmediate(resolve));
const countOpen = (label) => ({ fetch: () => Promise.reject(new Error(label)), flush: () => ({ displaced: 0 }), configure() {}, size: () => ({ open: 0 }), close() {} });

row("6.1 row 14: a question that leaves the zones reaches the misses with its key, question, route, client, strict, zones, DO and one deadline, and stop and address", async () => {
	const held = gate();
	const index = indexOf([example(), routed("corp.example.net.", "forward", { to: ["10.0.10.1"] })]);
	const env = await makeEnv({ index, misses: held.misses, policy: OPEN });
	const waiting = env.udp().raw(bytesOf({ name: "a.corp.example.net.", edns: edns({ dnssecOk: true }) }), from(51));
	const args = held.calls[0].args;
	const route = args.route;
	const out = {
		keys: Object.keys(args).sort(),
		question: args.question,
		routeId: typeof route?.id,
		key: typeof route?.id === "string" && args.key === `lan|1|${route.id}|1|0|1|a.corp.example.net.`,
		client: args.client,
		strict: args.strict,
		zones: args.zones === index,
		dnssec: args.dnssec,
		deadline: args.deadline - env.clock.now(),
		functions: [typeof args.stop, typeof args.address],
		isolated: args.isolated
	};
	held.release();
	await waiting;
	return out;
}, {
	keys: ["address", "client", "deadline", "dnssec", "isolated", "key", "question", "route", "stop", "strict", "zones"],
	key: true,
	question: { name: "a.corp.example.net.", type: 1, class: 1 },
	routeId: "string",
	client: { view: "lan", isLan: true, internal: false, address: "10.0.10.51" },
	strict: 0,
	zones: true,
	dnssec: { wanted: true, unchecked: false },
	deadline: 4000,
	functions: ["function", "function"],
	isolated: false
});

row("6.1 row 14: a question without RD that leaves the zones is REFUSED for a client with recursion, at once, and the misses are not asked", async () => {
	const held = gate();
	const env = await makeEnv({ misses: held.misses, policy: OPEN });
	const t = env.udp();
	const returned = t.raw(bytesOf({ name: "example.org.", rd: false }), from());
	return { sent: t.sent.length, rcode: t.sent.length === 1 ? readHeader(t.sent[0].bytes).rcode : null, returnedAtOnce: returned === undefined, asked: held.calls.length };
}, { sent: 1, rcode: 5, returnedAtOnce: true, asked: 0 });

row("6.1 row 14: what a waiting query hands the misses is the client's own: the key (view, inside or outside the LAN, CD), stop and address answer for that client", async () => {
	const index = indexOf([example(), routed("corp.example.net.", "forward"), hosted("hidden.example.net.", { "ns.hidden.example.net.": host("10.0.10.31") }, { hidden: true })]);
	const OUTSIDE = Object.freeze({ view: "guest", recursion: true, internal: false, isLan: false });
	const out = [];
	for (const address of ["10.0.10.50", "203.0.113.50"]) {
		const held = gate();
		const env = await makeEnv({ index, misses: held.misses, views: classifyBy({ "10.0.10.50": LAN, "203.0.113.50": OUTSIDE }), policy: OPEN });
		const waiting = env.udp().raw(bytesOf({ name: "a.corp.example.net.", cd: true }), { address, port: 5 });
		const args = held.calls[0].args;
		out.push({
			key: args.key.replace(/#a+\|/, "#|"),
			client: args.client,
			dnssec: args.dnssec,
			stopsAtAHiddenZone: args.stop("a.hidden.example.net."),
			stopsAtAnotherName: args.stop("x.example.org."),
			hiddenHost: args.address("ns.hidden.example.net.", null),
			visibleHost: args.address("www.example.com.", null)
		});
		held.release();
		await waiting;
	}
	return out;
}, [
	{ key: "lan|1|corp.example.net.#|0|1|1|a.corp.example.net.", client: { view: "lan", isLan: true, internal: false, address: "10.0.10.50" }, dnssec: { wanted: false, unchecked: true }, stopsAtAHiddenZone: true, stopsAtAnotherName: false, hiddenHost: { addresses: ["10.0.10.31"] }, visibleHost: { addresses: ["10.0.10.20"] } },
	{ key: "guest|0|corp.example.net.#|0|1|1|a.corp.example.net.", client: { view: "guest", isLan: false, internal: false, address: "203.0.113.50" }, dnssec: { wanted: false, unchecked: true }, stopsAtAHiddenZone: false, stopsAtAnotherName: false, hiddenHost: null, visibleHost: { addresses: ["10.0.10.20"] } }
]);

row("6.11 a query that waits while a privacy change comes in starts again under the new zones, keeps its first deadline, and after 3 restarts is SERVFAIL with extended error 14", async () => {
	const held = gate();
	const env = await makeEnv({ misses: held.misses, policy: OPEN });
	const t = env.udp();
	const waiting = t.raw(bytesOf({ name: "example.org.", id: 9, edns: edns() }), from());
	const first = held.calls[0].args.deadline;
	env.clock.advance(1000);
	const rounds = [];
	for (let strict = 1; strict <= 4; strict++) {
		env.snap.zones = { ...indexOf([example()]), strict };
		held.release();
		await tick();
		rounds.push([held.calls.length, t.sent.length, held.calls[0]?.args.strict ?? null, held.calls[0] === undefined ? null : held.calls[0].args.deadline - first]);
	}
	held.release();
	await tick();
	const last = t.sent.length === 0 ? null : seen(wire.decode(t.sent[t.sent.length - 1].bytes));
	return { rounds, rcode: last?.rcode ?? null, error: last?.opt ?? null, sent: t.sent.length, settled: waiting === undefined };
}, { rounds: [[1, 0, 1, 0], [1, 0, 2, 0], [1, 0, 3, 0], [0, 1, null, null]], rcode: 2, error: [["error", 14]], sent: 1, settled: false });

row("6.11 a snapshot that goes missing, or a strict counter that goes down, while a query waits: the query starts again, under the new zones, and never gets the answer of the old ones (SERVFAIL 14 when a snapshot is missing)", async () => {
	const out = [];
	for (const change of ["views gone", "zones gone", "strict lower"]) {
		const held = gate();
		const env = await makeEnv({ misses: held.misses, policy: OPEN, index: { ...indexOf([example()]), strict: 3 } });
		const t = env.udp();
		t.raw(bytesOf({ name: "example.org.", edns: edns() }), from());
		if (change === "views gone") env.snap.views = null;
		else if (change === "zones gone") env.snap.zones = null;
		else env.snap.zones = { ...indexOf([example()]), strict: 0 };
		held.release({ status: "failed", error: { code: 22 }, reason: "x", code: null, message: null, cached: null });
		await tick();
		const last = t.sent.length === 0 ? null : seen(wire.decode(t.sent[0].bytes));
		out.push([change, last?.rcode ?? null, last?.opt ?? null, held.calls.length]);
	}
	return out;
}, [["views gone", 2, [["error", 14]], 0], ["zones gone", 2, [["error", 14]], 0], ["strict lower", null, null, 1]]);

row("5 spellings of one name that differ in case share one stored body, and each reply keeps its own spelling", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const spelled = [];
	for (const name of ["www.example.com.", "WWW.Example.COM.", "wWw.eXaMpLe.CoM."]) spelled.push((await t.ask(bytesOf({ name }), from())).questions[0].name);
	const c = env.counters();
	return { spelled, hit: c.bodies.hit, miss: c.bodies.miss };
}, { spelled: ["www.example.com.", "WWW.Example.COM.", "wWw.eXaMpLe.CoM."], hit: 2, miss: 1 });

row("7.4 an error reply to a client without recursion has RA=0, and to one with recursion RA=1, on every row that sends one", async () => {
	const env = await makeEnv({ views: classifyBy({ "10.0.10.60": OFFICE, "10.0.10.50": LAN }), policy: OPEN });
	const t = env.udp();
	const ra = [];
	for (const last of [60, 50]) {
		const row = [];
		for (const over of [{ cls: 3 }, { type: 252 }, { edns: edns({ version: 1 }) }, { name: "example.org.", rd: false }]) row.push((await t.ask(bytesOf(over), from(last))).flags.ra);
		ra.push(row);
	}
	return ra;
}, [[false, false, false, false], [true, true, true, true]]);

row("6.7 something that throws inside the engine: a misses object that throws, one that rejects, a store that throws: SERVFAIL with the header only, a fault each time, nothing thrown out of receive", async () => {
	const out = [];
	const stores = { get() { throw new Error("store"); }, set() {}, drop() {}, size: () => ({ entries: 0, octets: 0 }) };
	for (const make of [() => makeEnv({ misses: { ...countOpen("sync"), fetch() { throw new Error("sync"); } }, policy: OPEN }), () => makeEnv({ misses: countOpen("reject"), policy: OPEN }), () => makeEnv({ bodies: () => stores, policy: OPEN })]) {
		const env = await make();
		let thrown = false;
		let r = null;
		try {
			r = await env.udp().ask(bytesOf({ name: out.length === 2 ? "www.example.com." : "example.org." }), from());
		} catch {
			thrown = true;
		}
		out.push([thrown, r?.rcode, r?.questions.length, r?.edns ?? null, env.counters().fault, [r?.id, r?.flags.rd]]);
	}
	return out;
}, [[false, 2, 0, null, 1, [0x1234, true]], [false, 2, 0, null, 1, [0x1234, true]], [false, 2, 0, null, 1, [0x1234, true]]]);

row("6.8 a limited error reply that slips is TC=1 with the header and question only, counted under replies and truncated.limited and not under rcode or source", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 2, slip: 2 } } });
	const t = env.udp();
	for (let i = 0; i < 20; i++) t.raw(bytesOf({ id: i, opcode: 4 }), { address: "203.0.113.5", port: 5 });
	const c = env.counters();
	const slips = t.sent.filter((s) => (s.bytes[2] & 2) !== 0);
	return { sent: t.sent.length, slips: slips.length, headerOnly: slips.every((s) => s.bytes.length === 12), replies: c.replies.udp, truncated: c.truncated.limited, dropped: c.dropped.limited, rcode: c.rcode, source: c.source.none };
}, { sent: 11, slips: 9, headerOnly: true, replies: 11, truncated: 9, dropped: 9, rcode: { 4: 2 }, source: 2 });

row("6.8 a no-question cookie reply that slips counts the same way: replies and truncated.limited, and the rcode only for the two that went out whole", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 2, slip: 2 } } });
	const t = env.udp();
	for (let i = 0; i < 20; i++) t.raw(noQuestion({ id: i, edns: edns({ options: [cookie()] }) }), { address: "203.0.113.5", port: 5 });
	const c = env.counters();
	return { sent: t.sent.length, slips: t.sent.filter((s) => (s.bytes[2] & 2) !== 0).length, replies: c.replies.udp, truncated: c.truncated.limited, dropped: c.dropped.limited, rcode: c.rcode };
}, { sent: 11, slips: 9, replies: 11, truncated: 9, dropped: 9, rcode: { 0: 2 } });

row("6.13 an internal client is not limited on the errors of rows 6 to 13 either, and a client outside the LAN is, at the same rate", async () => {
	const env = await makeEnv({ views: classifyBy({ "10.0.10.70": CORE, "203.0.113.5": GUEST, "198.51.100.6": GUEST, "10.0.20.7": GUEST }), policy: { rrl: { rate: 2, slip: 0 } } });
	const t = env.udp();
	const run = (address, over) => {
		for (let i = 0; i < 20; i++) t.raw(bytesOf({ id: i, ...over }), { address, port: 5 });
		const n = t.sent.length;
		t.sent.length = 0;
		return n;
	};
	return [
		[run("10.0.10.70", { cls: 3 }), run("203.0.113.5", { cls: 3 })],
		[run("10.0.10.70", { type: 252 }), run("198.51.100.6", { type: 252 })],
		[run("10.0.10.70", { edns: edns({ version: 1 }) }), run("10.0.20.7", { edns: edns({ version: 1 }) })]
	];
}, [[20, 2], [20, 2], [20, 2]]);

row("6.13 a query with a valid server cookie is not limited, and the same flood without one is", async () => {
	const env = await makeEnv({ views: classifier({ result: GUEST }), policy: { rrl: { rate: 2, slip: 0 } } });
	const t = env.udp();
	const source = { address: "203.0.113.5", port: 5 };
	const first = await t.ask(bytesOf({ name: "n0.example.org.", edns: edns({ options: [cookie()] }) }), source);
	const server = first.edns.options.find((o) => o.code === 10).server;
	const before = t.sent.length;
	for (let i = 0; i < 30; i++) t.raw(bytesOf({ id: i, name: `n${i}.example.org.`, edns: edns({ options: [cookie(undefined, server)] }) }), source);
	const withCookie = t.sent.length - before;
	const mark = t.sent.length;
	for (let i = 0; i < 30; i++) t.raw(bytesOf({ id: i, name: `m${i}.example.org.`, edns: edns({ options: [cookie()] }) }), { address: "203.0.113.9", port: 5 });
	return { withCookie, withoutCookie: t.sent.length - mark, valid: env.counters().cookie.valid };
}, { withCookie: 30, withoutCookie: 1, valid: 30 });

row("6.1 configure: turning cookies off and on makes a new secret, so a server cookie from before is no longer valid", async () => {
	const env = await makeEnv({ policy: OPEN });
	const t = env.udp();
	const first = await t.ask(bytesOf({ edns: edns({ options: [cookie()] }) }), from());
	const server = first.edns.options.find((o) => o.code === 10).server;
	await t.ask(bytesOf({ edns: edns({ options: [cookie(undefined, server)] }) }), from());
	const before = { ...env.counters().cookie };
	env.engine.configure({ ...OPEN, cookie: { enabled: false } });
	env.engine.configure({ ...OPEN, cookie: { enabled: true } });
	await t.ask(bytesOf({ edns: edns({ options: [cookie(undefined, server)] }) }), from());
	const after = env.counters().cookie;
	return { before, validAfter: after.valid - before.valid, invalidAfter: after.invalid - before.invalid };
}, { before: { valid: 1, invalid: 0, none: 1 }, validAfter: 0, invalidAfter: 1 });

row("6.1 status: pending.total is the queries waiting (S5's `waiting`), not the calls open", async () => {
	const misses = { ...countOpen("none"), fetch: () => new Promise(() => {}), size: () => ({ open: 1, waiting: 2 }) };
	const env = await makeEnv({ misses, policy: OPEN });
	return env.engine.status().pending;
}, { total: 2, limit: 2000 });

row("5 the listener is part of what a client is: the same address on two listeners is classified twice, and a listener named null is not the same as none", async () => {
	const asked = [];
	const views = Object.freeze({ version: 1, classify: (address, listener) => (asked.push(listener), listener === "guest" ? { view: "guest", recursion: false, internal: false, isLan: false } : LAN) });
	const env = await makeEnv({ views, policy: OPEN });
	const names = ["guest", "lan", "null", null];
	const out = [];
	for (const listener of names) {
		const t = env.transport.udp({ listener });
		out.push((await t.ask(bytesOf({ name: "lanonly.example.com." }), from())).rcode);
	}
	return { out, asked };
}, { out: [3, 3, 3, 3], asked: ["guest", "lan", "null", null] });

row("6.1 configure: the misses are given the new policy too", async () => {
	const seenBy = [];
	const misses = { ...countOpen("none"), fetch: () => new Promise(() => {}), configure: (policy) => seenBy.push(policy.pending.deadline) };
	const env = await makeEnv({ misses, policy: OPEN });
	env.engine.configure({ ...OPEN, pending: { deadline: 1234 } });
	return seenBy;
}, [1234]);

row("6.13 over TCP nothing is limited: 20 broken queries from one network, rate 2, are all answered", async () => {
	const env = await makeEnv({ policy: { rrl: { rate: 2, slip: 0 } } });
	const t = env.tcp();
	for (let i = 0; i < 20; i++) t.raw(bytesOf({ id: i, opcode: 4 }), { address: "203.0.113.5", port: 5 });
	return { sent: t.sent.length, limited: env.counters().dropped.limited };
}, { sent: 20, limited: 0 });

row("6.6 close stops the misses, and cache.flush asks the misses and gives back both counts", async () => {
	const order = [];
	const misses = { ...countOpen("none"), fetch: () => new Promise(() => {}), flush: (what) => (order.push(["misses.flush", what]), { displaced: 3 }), close: () => order.push("misses.close") };
	const env = await makeEnv({ misses, policy: OPEN });
	const flushed = env.engine.cache.flush({ view: "lan" });
	env.engine.close();
	return { order, flushed };
}, { order: [["misses.flush", { view: "lan" }], "misses.close"], flushed: { removed: 0, displaced: 3 } });
