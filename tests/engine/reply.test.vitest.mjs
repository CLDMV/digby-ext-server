/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/reply.test.vitest.mjs
 *	@Date: 2026-12-22T23:00:00-08:00 (1797922800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:00-08:00 (1797922800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview S2 rows 2.1 to 2.13, 2.19 and 2.20: making stored bodies and OPT tails, joining them into replies and
 * writing error replies, all against the real codec and with the engine counters written out.
 */

import { describe, expect, it, vi } from "vitest";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { readHeader } from "../../src/lib/engine/header.mjs";
import { wire } from "../helpers/codec.mjs";
import { TYPE, CLASS, a, soa, makeQuery, makeResult, seeded, u32, zeroStats } from "../helpers/reply-fixtures.mjs";

const NAME = "www.example.com.";
const question = { name: NAME, type: TYPE.A, class: CLASS.IN };
const flags = { ra: true, ad: false, cd: false };
const COOKIE = Uint8Array.from({ length: 24 }, (_, i) => i + 1);

function setup() {
	const stats = zeroStats();
	return { stats, reply: createReply({ wire, stats }) };
}

function join(reply, query, body, over = {}) {
	return reply.join({ query, header: readHeader(query), body, tail: null, cookie: null, flags, ttl: null, limit: 65535, ...over });
}

/** The same message through the codec directly. */
function direct(over) {
	return wire.decode(
		wire.encode({ id: 0x1234, flags: { qr: true, aa: true, rd: true, ra: true }, rcode: 0, questions: [question], answers: [], authorities: [], additionals: [], edns: null, ...over })
	);
}

describe("S2 reply: bodies and joining", () => {
	it("2.1 a result with 1 A, joined, decodes to what the codec encodes directly", () => {
		const { reply, stats } = setup();
		const record = a(NAME, "10.0.10.20");
		const body = reply.body(question, makeResult({ answers: [record] }));
		const joined = join(reply, makeQuery(), body);
		expect(joined.truncated).toBe(false);
		expect(wire.decode(joined.bytes)).toEqual(direct({ answers: [record] }));
		expect(stats).toEqual(zeroStats());
	});

	it("2.1 the stored body carries counts, offsets and the record counts", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")], authorities: [soa("example.com.")] }));
		expect(body.nameEnd).toBe(12 + 17);
		expect(body.questionEnd).toBe(12 + 17 + 4);
		expect(body.records).toEqual({ answers: 1, authorities: 1, additionals: 0 });
		expect(body.ttls).toHaveLength(2);
		expect(readHeader(body.bytes).counts).toEqual({ question: 1, answer: 1, authority: 1, additional: 0 });
	});

	it("2.2 a query name in mixed case shows in the question and the answer owner", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const joined = join(reply, makeQuery({ name: "wWw.ExAmPlE.cOm." }), body);
		const decoded = wire.decode(joined.bytes);
		expect(decoded.questions[0].name).toBe("wWw.ExAmPlE.cOm.");
		expect(decoded.answers[0].name).toBe("wWw.ExAmPlE.cOm.");
		expect(body.bytes.subarray(12, body.nameEnd)).toEqual(new TextEncoder().encode("\u0003www\u0007example\u0003com\u0000"));
	});

	it("2.3 EDNS with a cookie, an extended error and DO decodes to exactly those options, cookie last", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const error = { code: 14, text: "no snapshot" };
		const tail = reply.tail({ dnssec: true, cookie: true, keepalive: null, error, extended: 0, size: 1232 });
		const joined = join(reply, makeQuery(), body, { tail, cookie: COOKIE });
		const decoded = wire.decode(joined.bytes);
		expect(decoded.edns.udpSize).toBe(1232);
		expect(decoded.edns.version).toBe(0);
		expect(decoded.edns.dnssecOk).toBe(true);
		expect(decoded.edns.options).toEqual([
			{ code: 15, infoCode: 14, extraText: "no snapshot" },
			{ code: 10, client: COOKIE.subarray(0, 8), server: COOKIE.subarray(8) }
		]);
		expect(decoded.additionals).toEqual([]);
		expect(readHeader(joined.bytes).counts).toEqual({ question: 1, answer: 1, authority: 0, additional: 1 });
		expect(readHeader(body.bytes).counts.additional).toBe(0);
	});

	it("2.3 the keepalive option sits between the error and the cookie, in units of 100 ms", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: 100, error: { code: 3, text: "stale" }, extended: 0, size: 1232 });
		const decoded = wire.decode(join(reply, makeQuery(), body, { tail, cookie: COOKIE }).bytes);
		expect(decoded.edns.dnssecOk).toBe(false);
		expect(decoded.edns.options.map((o) => o.code)).toEqual([15, 11, 10]);
		expect(decoded.edns.options[1].timeout).toBe(100);
	});

	it("2.3 a tail without a cookie option leaves the options without one, and a tail is the same octets per shape", () => {
		const { reply } = setup();
		const shape = { dnssec: false, cookie: false, keepalive: null, error: null, extended: 0, size: 1232 };
		const tail = reply.tail(shape);
		expect(reply.tail({ ...shape })).toBe(tail);
		expect(reply.tail({ ...shape, dnssec: true })).not.toBe(tail);
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const joined = join(reply, makeQuery(), body, { tail, cookie: COOKIE });
		const decoded = wire.decode(joined.bytes);
		expect(decoded.edns.options).toEqual([]);
		expect(decoded.answers).toEqual([a(NAME, "10.0.10.20")]);
		expect(joined.bytes.subarray(12, body.bytes.length)).toEqual(body.bytes.subarray(12));
	});

	it("2.3 a missing extended in a tail shape is the same shape as extended 0", () => {
		const { reply } = setup();
		const shape = { dnssec: false, cookie: false, keepalive: null, error: null, size: 1232 };
		expect(reply.tail(shape)).toBe(reply.tail({ ...shape, extended: 0 }));
	});

	it("2.3 the cookie is written into the reply only: the stored tail is unchanged and each reply carries its own", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: null, error: null, extended: 0, size: 1232 });
		const before = tail.slice();
		const other = Uint8Array.from({ length: 24 }, (_, i) => 100 + i);
		const one = join(reply, makeQuery(), body, { tail, cookie: COOKIE });
		const two = join(reply, makeQuery(), body, { tail, cookie: other });
		expect(tail).toEqual(before);
		expect(wire.decode(one.bytes).edns.options[0].server).toEqual(COOKIE.subarray(8));
		expect(wire.decode(two.bytes).edns.options[0].server).toEqual(other.subarray(8));
	});

	it("2.3 joining a tail onto a body that has additional records adds to ARCOUNT", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")], additionals: [a("ns1.example.com.", "10.0.10.2"), a("ns2.example.com.", "10.0.10.3")] }));
		const tail = reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, extended: 0, size: 1232 });
		const joined = join(reply, makeQuery(), body, { tail });
		expect(readHeader(joined.bytes).counts.additional).toBe(3);
		const decoded = wire.decode(joined.bytes);
		expect(decoded.additionals).toHaveLength(2);
		expect(decoded.edns.udpSize).toBe(1232);
		const cut = join(reply, makeQuery(), body, { tail, limit: body.bytes.length });
		expect(cut.truncated).toBe(true);
		expect(readHeader(cut.bytes).counts).toEqual({ question: 1, answer: 0, authority: 0, additional: 1 });
	});

	it("a tail made with a cookie option needs a cookie of 24 octets, and the longest legal tail fits the room a body leaves", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const tail = reply.tail({ dnssec: true, cookie: true, keepalive: 100, error: { code: 14, text: "x".repeat(77) }, extended: 1, size: 1232 });
		expect(tail.length).toBe(128);
		for (const bad of [null, COOKIE.subarray(0, 23), new Uint8Array(25)]) {
			expect(() => join(reply, makeQuery(), body, { tail, cookie: bad })).toThrow(expect.objectContaining({ code: "BAD_COOKIE" }));
			expect(() => reply.error({ query: makeQuery(), header: readHeader(makeQuery()), question, rcode: 2, flags, tail, cookie: bad })).toThrow(expect.objectContaining({ code: "BAD_COOKIE" }));
		}
		expect(() => reply.tail({ dnssec: false, cookie: false, keepalive: null, error: { code: 14, text: "x".repeat(200) }, extended: 0, size: 1232 })).toThrow(
			expect.objectContaining({ code: "TAIL_TOO_LARGE" })
		);
	});

	it("2.4 a body stored with ttl 300: age 100 gives 200 on every record, SOA included; age 400 gives 0; fixed 30 gives 30", () => {
		const { reply } = setup();
		const body = reply.body(
			question,
			makeResult({ answers: [a(NAME, "10.0.10.20")], authorities: [soa("example.com.")], additionals: [a("ns1.example.com.", "10.0.10.2")] })
		);
		const ttls = (ttl) => {
			const d = wire.decode(join(reply, makeQuery(), body, { ttl }).bytes);
			return [...d.answers, ...d.authorities, ...d.additionals].map((r) => r.ttl);
		};
		expect(ttls({ age: 100 })).toEqual([200, 200, 200]);
		expect(ttls({ age: 400 })).toEqual([0, 0, 0]);
		expect(ttls({ fixed: 30 })).toEqual([30, 30, 30]);
		expect(ttls(null)).toEqual([300, 300, 300]);
	});

	it("2.4 the TTL of the OPT record is not rewritten", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const tail = reply.tail({ dnssec: true, cookie: false, keepalive: null, error: null, extended: 0, size: 1232 });
		const decoded = wire.decode(join(reply, makeQuery(), body, { tail, ttl: { age: 100 } }).bytes);
		expect(decoded.edns.dnssecOk).toBe(true);
		expect(decoded.answers[0].ttl).toBe(200);
	});

	it("2.4 a TTL with the high bit set is rewritten as an unsigned value", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20", 0x7fffffff)] }));
		const ttl = (rule) => wire.decode(join(reply, makeQuery(), body, { ttl: rule }).bytes).answers[0].ttl;
		expect(ttl({ age: 1 })).toBe(0x7ffffffe);
		expect(ttl({ age: 0x7fffffff })).toBe(0);
		expect(ttl({ fixed: 0x7fffffff })).toBe(0x7fffffff);
		expect(ttl(null)).toBe(0x7fffffff);
	});

	it("2.8 the opcode of the query is the opcode of the reply", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		expect(readHeader(join(reply, makeQuery({ opcode: 4 }), body).bytes).opcode).toBe(4);
	});

	it("2.8 a join without flags writes RA, AD and CD as 0", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const query = makeQuery();
		const header = readHeader(reply.join({ query, header: readHeader(query), body, tail: null, cookie: null, ttl: null, limit: 65535 }).bytes);
		expect(header).toMatchObject({ ra: false, ad: false, cd: false, aa: true });
	});

	function bigBody(reply, count = 80) {
		const answers = [];
		for (let i = 0; i < count; i++) answers.push(a(NAME, `10.0.${i >> 8}.${i & 255}`));
		return reply.body(question, makeResult({ answers }));
	}

	it("2.5 a 1,300-octet answer: TC with empty sections for UDP without EDNS, client 4096 and client 1232; whole over TCP", () => {
		const { reply, stats } = setup();
		const body = bigBody(reply);
		expect(body.bytes.length).toBeGreaterThan(1232);
		expect(body.bytes.length).toBeLessThan(1500);
		const query = makeQuery();
		const limits = [
			reply.limit({ transport: "udp", client: null, own: 1232 }),
			reply.limit({ transport: "udp", client: 4096, own: 1232 }),
			reply.limit({ transport: "udp", client: 1232, own: 1232 })
		];
		for (const limit of limits) {
			const joined = join(reply, query, body, { limit });
			expect(joined.truncated).toBe(true);
			const decoded = wire.decode(joined.bytes);
			expect(decoded.flags.tc).toBe(true);
			expect(decoded.questions).toEqual([question]);
			expect(decoded.answers).toEqual([]);
			expect(decoded.authorities).toEqual([]);
			expect(decoded.additionals).toEqual([]);
			expect(decoded.id).toBe(0x1234);
			expect(joined.bytes.length).toBeLessThan(100);
		}
		expect(stats.truncated).toEqual({ size: 3, limited: 0 });
		const whole = join(reply, query, body, { limit: reply.limit({ transport: "tcp", client: null, own: 1232 }) });
		expect(whole.truncated).toBe(false);
		const decoded = wire.decode(whole.bytes);
		expect(decoded.flags.tc).toBe(false);
		expect(decoded.answers).toHaveLength(80);
		expect(stats).toEqual({ ...zeroStats(), truncated: { size: 3, limited: 0 } });
	});

	it("2.5 a truncated reply keeps the OPT record, and the cookie in it", () => {
		const { reply } = setup();
		const body = bigBody(reply);
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: null, error: null, extended: 0, size: 1232 });
		const joined = join(reply, makeQuery(), body, { tail, cookie: COOKIE, limit: 512 });
		expect(joined.truncated).toBe(true);
		const decoded = wire.decode(joined.bytes);
		expect(decoded.flags.tc).toBe(true);
		expect(decoded.edns.options).toEqual([{ code: 10, client: COOKIE.subarray(0, 8), server: COOKIE.subarray(8) }]);
	});

	it("2.6 body and tail at exactly the limit are whole; one over is TC", () => {
		const { reply, stats } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: null, error: null, extended: 0, size: 1232 });
		const exact = body.bytes.length + tail.length;
		const at = join(reply, makeQuery(), body, { tail, cookie: COOKIE, limit: exact });
		expect(at.truncated).toBe(false);
		expect(at.bytes.length).toBe(exact);
		expect(stats.truncated.size).toBe(0);
		const over = join(reply, makeQuery(), body, { tail, cookie: COOKIE, limit: exact - 1 });
		expect(over.truncated).toBe(true);
		expect(wire.decode(over.bytes).flags.tc).toBe(true);
		expect(stats.truncated.size).toBe(1);
	});

	it("2.7 a client size of 100 is treated as 512, and the other limits", () => {
		const { reply } = setup();
		expect(reply.limit({ transport: "udp", client: 100, own: 1232 })).toBe(512);
		expect(reply.limit({ transport: "udp", client: null, own: 1232 })).toBe(512);
		expect(reply.limit({ transport: "udp", client: 700, own: 1232 })).toBe(700);
		expect(reply.limit({ transport: "udp", client: 4096, own: 1232 })).toBe(1232);
		expect(reply.limit({ transport: "udp", client: 4096, own: 4096 })).toBe(4096);
		expect(reply.limit({ transport: "tcp", client: null, own: 1232 })).toBe(65535);
		expect(reply.limit({ transport: "tcp", client: 100, own: 1232 })).toBe(65535);
	});

	it("2.8 two joins from one body are two separate arrays; changing one leaves the other", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const before = body.bytes.slice();
		const first = join(reply, makeQuery(), body);
		const second = join(reply, makeQuery(), body);
		expect(first.bytes).not.toBe(second.bytes);
		expect(first.bytes.buffer).not.toBe(second.bytes.buffer);
		expect(first.bytes).toEqual(second.bytes);
		first.bytes.fill(0);
		expect(wire.decode(second.bytes).answers).toHaveLength(1);
		expect(body.bytes).toEqual(before);
	});

	it("2.8 the id and the RD, opcode and CD flags are the query's, the RA and AD flags the caller's", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const query = makeQuery({ id: 0xbeef, rd: false });
		const header = readHeader(join(reply, query, body, { flags: { ra: false, ad: true, cd: true } }).bytes);
		expect(header).toMatchObject({ id: 0xbeef, qr: true, opcode: 0, aa: true, tc: false, rd: false, ra: false, ad: true, cd: true, rcode: 0 });
		const other = readHeader(join(reply, makeQuery({ id: 1, rd: true }), body).bytes);
		expect(other).toMatchObject({ id: 1, rd: true, ra: true, ad: false, cd: false });
	});

	it("2.9 a question holding a compression pointer gives a valid reply with the folded name and reads nothing out of range", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const withPointer = (nameOctets) => {
			const bytes = new Uint8Array(12 + nameOctets.length + 4);
			bytes.set([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]);
			bytes.set(nameOctets, 12);
			bytes.set([0, 1, 0, 1], 12 + nameOctets.length);
			return bytes;
		};
		const queries = [
			withPointer([0xc0, 0x0c]),
			withPointer([3, 0x57, 0x57, 0x57, 0xc0, 0xff]),
			withPointer([3, 0x57, 0x57]),
			new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 3, 0x57]),
			new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0])
		];
		for (const query of queries) {
			const joined = join(reply, query, body);
			const decoded = wire.decode(joined.bytes);
			expect(decoded.questions[0].name).toBe(NAME);
			expect(decoded.answers[0].name).toBe(NAME);
		}
	});

	it("2.9 a query whose name differs by more than case keeps the folded name", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const decoded = wire.decode(join(reply, makeQuery({ name: "wwx.example.com." }), body).bytes);
		expect(decoded.questions[0].name).toBe(NAME);
	});

	it("2.9 a query with mixed case and then a pointer keeps the folded name", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const query = new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 3, 0x57, 0x77, 0x57, 0xc0, 0x0c, 0, 1, 0, 1]);
		const decoded = wire.decode(join(reply, query, body).bytes);
		expect(decoded.questions[0].name).toBe(NAME);
		expect(decoded.answers[0].name).toBe(NAME);
	});

	it("2.1 the body keeps its own copy of the error and the limit", () => {
		const { reply } = setup();
		const result = makeResult({ rcode: 2, error: { code: 14, text: "no snapshot" }, limit: { kind: "error", name: "." } });
		const body = reply.body(question, result);
		result.error.code = 0;
		result.error.text = "changed";
		result.limit.kind = "answer";
		expect(body.error).toEqual({ code: 14, text: "no snapshot" });
		expect(body.limit).toEqual({ kind: "error", name: "." });
		expect(reply.body(question, makeResult({ error: null })).error).toBeNull();
	});

	it("2.2 a query that is only a name, with no type or class, still gets its case copied", () => {
		const { reply } = setup();
		const body = reply.body({ name: "www.", type: TYPE.A, class: CLASS.IN }, makeResult({ answers: [a("www.", "10.0.10.20")] }));
		const query = new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 3, 0x57, 0x57, 0x57, 0]);
		const decoded = wire.decode(join(reply, query, body).bytes);
		expect(decoded.questions[0].name).toBe("WWW.");
		expect(decoded.answers[0].name).toBe("WWW.");
	});

	it("2.10 500 random record sets: the TTL offsets match a decode of the same octets", () => {
		const { reply } = setup();
		const rand = seeded(20261222);
		const pick = (n) => Math.floor(rand() * n);
		const label = () => Array.from({ length: 1 + pick(8) }, () => String.fromCharCode(97 + pick(26))).join("");
		const name = () => `${label()}.${rand() < 0.5 ? "example.com." : "example.net."}`;
		const record = () => {
			const ttl = pick(0x7fffffff);
			switch (pick(5)) {
				case 0:
					return a(name(), `10.0.${pick(256)}.${pick(256)}`, ttl);
				case 1:
					return { name: name(), type: TYPE.AAAA, class: CLASS.IN, ttl, data: { address: `2001:db8::${(pick(0xffff) + 1).toString(16)}` } };
				case 2:
					return { name: name(), type: TYPE.MX, class: CLASS.IN, ttl, data: { preference: pick(100), exchange: name() } };
				case 3:
					return { name: name(), type: TYPE.NS, class: CLASS.IN, ttl, data: { target: name() } };
				default:
					return soa(name(), ttl);
			}
		};
		for (let i = 0; i < 500; i++) {
			const sections = { answers: [], authorities: [], additionals: [] };
			for (const key of Object.keys(sections)) for (let n = pick(7); n > 0; n--) sections[key].push(record());
			const asked = { name: name(), type: TYPE.A, class: CLASS.IN };
			const body = reply.body(asked, makeResult(sections));
			const decoded = wire.decode(body.bytes);
			const all = [...decoded.answers, ...decoded.authorities, ...decoded.additionals];
			expect(body.ttls).toHaveLength(all.length);
			expect(body.ttls.map((at) => u32(body.bytes, at))).toEqual(all.map((r) => r.ttl));
			expect(body.records).toEqual({ answers: sections.answers.length, authorities: sections.authorities.length, additionals: sections.additionals.length });
			expect(body.nameEnd).toBe(12 + wire.encode({ id: 0, questions: [asked] }).length - 12 - 4);
		}
	});

	it("2.12 a body from an NXDOMAIN result with AA, AD, an error and a limit carries all of them; the joined header has rcode 3 and AA", () => {
		const { reply } = setup();
		const result = makeResult({
			rcode: 3,
			aa: true,
			ad: true,
			authorities: [soa("example.com.")],
			error: { code: 21, text: "not here" },
			limit: { kind: "nxdomain", name: "example.com." },
			source: "zone"
		});
		const body = reply.body(question, result);
		expect(body.rcode).toBe(3);
		expect(body.aa).toBe(true);
		expect(body.ad).toBe(true);
		expect(body.error).toEqual({ code: 21, text: "not here" });
		expect(body.limit).toEqual({ kind: "nxdomain", name: "example.com." });
		expect(body.source).toBe("zone");
		const header = readHeader(join(reply, makeQuery(), body, { flags: { ra: true, ad: true, cd: false } }).bytes);
		expect(header).toMatchObject({ rcode: 3, aa: true, ad: true });
		expect(readHeader(body.bytes).rcode).toBe(3);
	});

	it("2.13 rcode 16 (BADVERS) has low bits 0 in the header and 1 in the OPT record", () => {
		const { reply } = setup();
		const body = reply.body({ name: ".", type: TYPE.A, class: CLASS.IN }, makeResult({ rcode: 16, aa: false }));
		expect(body.rcode).toBe(16);
		expect(readHeader(body.bytes).rcode).toBe(0);
		const tail = reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, extended: 1, size: 1232 });
		const joined = join(reply, makeQuery({ name: "." }), body, { tail });
		expect(readHeader(joined.bytes).rcode).toBe(0);
		expect(tail[0]).toBe(0);
		expect(tail[5]).toBe(1);
		expect(wire.decode(joined.bytes).rcode).toBe(16);
	});

	it("a body that leaves no room for the biggest tail inside 65,535 octets is null and counts oversize; a smaller one is kept", () => {
		const { reply, stats } = setup();
		const many = (count) => Array.from({ length: count }, () => a(NAME, "10.0.10.20"));
		const fits = reply.body(question, makeResult({ answers: many(4085) }));
		expect(fits.bytes.length).toBe(65393);
		expect(stats.oversize).toBe(0);
		expect(reply.body(question, makeResult({ answers: many(4086) }))).toBeNull();
		expect(stats.oversize).toBe(1);
	});

	/** A body of exactly this many octets: the question, then one record of rdata nobody decodes. */
	function bodyOfLength(reply, length) {
		const record = { name: NAME, type: 65280, class: CLASS.IN, ttl: 1, data: { data: new Uint8Array(length - 33 - 12) } };
		return reply.body(question, makeResult({ answers: [record] }));
	}

	it("L1 a body of 65,407 octets just fits, and goes out whole over TCP with the longest tail; one octet more is null", () => {
		const { reply, stats } = setup();
		const body = bodyOfLength(reply, 65407);
		expect(body.bytes.length).toBe(65407);
		const tail = reply.tail({ dnssec: true, cookie: true, keepalive: 100, error: { code: 14, text: "x".repeat(77) }, extended: 1, size: 1232 });
		const joined = join(reply, makeQuery(), body, { tail, cookie: COOKIE, limit: 65535 });
		expect(joined.truncated).toBe(false);
		expect(joined.bytes.length).toBe(65535);
		expect(wire.decode(joined.bytes).additionals).toHaveLength(0);
		expect(readHeader(joined.bytes).counts).toMatchObject({ answer: 1, additional: 1 });
		expect(stats.oversize).toBe(0);
		expect(bodyOfLength(reply, 65408)).toBeNull();
		expect(stats.oversize).toBe(1);
	});

	it("L1 the longest error text that fits a tail is 77 characters; 78 is TAIL_TOO_LARGE", () => {
		const { reply } = setup();
		const shape = (length) => ({ dnssec: true, cookie: true, keepalive: 100, error: { code: 14, text: "x".repeat(length) }, extended: 1, size: 1232 });
		expect(reply.tail(shape(77))).toHaveLength(128);
		expect(() => reply.tail(shape(78))).toThrow(expect.objectContaining({ code: "TAIL_TOO_LARGE" }));
	});

	it("a body over 65,535 octets is null and counts oversize; another codec refusal is thrown", () => {
		const { reply, stats } = setup();
		const answers = [];
		for (let i = 0; i < 5000; i++) answers.push(a(NAME, "10.0.10.20"));
		expect(reply.body(question, makeResult({ answers }))).toBeNull();
		expect(stats).toEqual({ ...zeroStats(), oversize: 1 });
		expect(() => reply.body(question, makeResult({ answers: [{ name: NAME, type: TYPE.A, class: CLASS.IN, ttl: 1, data: { address: "not an address" } }] }))).toThrow();
		expect(stats.oversize).toBe(1);
	});
});

describe("S2 reply: error replies", () => {
	const errorArgs = (reply, over = {}) => {
		const query = over.query ?? makeQuery({ name: "wWw.ExAmPlE.cOm." });
		return { query, header: readHeader(query), question, rcode: 5, flags, tail: null, cookie: null, ...over };
	};

	it("an error reply has the question in the client's case, the query's id, opcode and RD, AA 0 and no records", () => {
		const { reply, stats } = setup();
		const bytes = reply.error(errorArgs(reply));
		const decoded = wire.decode(bytes);
		expect(decoded).toMatchObject({ id: 0x1234, rcode: 5, edns: null, answers: [], authorities: [], additionals: [] });
		expect(decoded.flags).toMatchObject({ qr: true, opcode: 0, aa: false, tc: false, rd: true, ra: true, ad: false, cd: false });
		expect(decoded.questions[0].name).toBe("wWw.ExAmPlE.cOm.");
		expect(stats).toEqual(zeroStats());
	});

	it("a null question gives the bare 12-octet header, with opcode and RD echoed", () => {
		const { reply } = setup();
		const query = makeQuery({ opcode: 4, rd: true });
		const bytes = reply.error({ query, header: readHeader(query), question: null, rcode: 4, flags: { ra: false, ad: false, cd: false }, tail: null, cookie: null });
		expect(bytes.length).toBe(12);
		expect(readHeader(bytes)).toMatchObject({ id: 0x1234, qr: true, opcode: 4, rd: true, ra: false, rcode: 4, counts: { question: 0, answer: 0, authority: 0, additional: 0 } });
	});

	it("an error reply carries the tail and the cookie it is given", () => {
		const { reply } = setup();
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: null, error: { code: 14, text: "no snapshot" }, extended: 0, size: 1232 });
		const decoded = wire.decode(reply.error(errorArgs(reply, { rcode: 2, tail, cookie: COOKIE })));
		expect(decoded.rcode).toBe(2);
		expect(decoded.edns.options).toEqual([
			{ code: 15, infoCode: 14, extraText: "no snapshot" },
			{ code: 10, client: COOKIE.subarray(0, 8), server: COOKIE.subarray(8) }
		]);
	});

	it("an extended rcode puts its upper bits in the OPT record", () => {
		const { reply } = setup();
		const tail = reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, extended: 1, size: 1232 });
		const bytes = reply.error(errorArgs(reply, { rcode: 16, tail }));
		expect(readHeader(bytes).rcode).toBe(0);
		expect(wire.decode(bytes).rcode).toBe(16);
	});

	it("2.9 a query whose name leaves no room for type and class has its question encoded instead", () => {
		const { reply } = setup();
		const query = new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 3, 0x77, 0x77, 0x77, 0]);
		const bytes = reply.error({ query, header: readHeader(query), question, rcode: 5, flags, tail: null, cookie: null });
		expect(wire.decode(bytes).questions).toEqual([question]);
	});

	it("2.11 an error reply twice never calls wire.encode; a question with a pointer encodes once and then not again", () => {
		const spy = vi.fn(wire.encode);
		const spied = { decode: wire.decode, encode: spy, errors: wire.errors, constants: wire.constants };
		const stats = zeroStats();
		const reply = createReply({ wire: spied, stats });
		const tail = reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, extended: 0, size: 1232 });
		spy.mockClear();
		const args = errorArgs(reply, { tail });
		const first = reply.error(args);
		const second = reply.error(args);
		expect(spy).not.toHaveBeenCalled();
		expect(first).toEqual(second);
		const pointer = new Uint8Array([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 0x0c, 0, 1, 0, 1]);
		const withPointer = { ...args, query: pointer, header: readHeader(pointer) };
		const one = reply.error(withPointer);
		expect(spy).toHaveBeenCalledTimes(1);
		const two = reply.error(withPointer);
		expect(spy).toHaveBeenCalledTimes(1);
		expect(one).toEqual(two);
		expect(wire.decode(one).questions).toEqual([question]);
		expect(wire.decode(one).rcode).toBe(5);
	});

	it("2.19 a tc error is the question, TC=1 and empty sections, and raises no counter", () => {
		const { reply, stats } = setup();
		const bytes = reply.error(errorArgs(reply, { rcode: 0, tc: true }));
		const decoded = wire.decode(bytes);
		expect(decoded.flags.tc).toBe(true);
		expect(decoded.questions[0].name).toBe("wWw.ExAmPlE.cOm.");
		expect(decoded.answers).toEqual([]);
		expect(decoded.authorities).toEqual([]);
		expect(decoded.additionals).toEqual([]);
		expect(stats.truncated.size).toBe(0);
		expect(stats).toEqual(zeroStats());
		const plain = wire.decode(reply.error(errorArgs(reply)));
		expect(plain.flags.tc).toBe(false);
	});

	it("2.19 and 2.20 the bare header form is TC=1 with tc, and AA=0 either way", () => {
		const { reply, stats } = setup();
		const query = makeQuery();
		const bare = (extra) => readHeader(reply.error({ query, header: readHeader(query), question: null, rcode: 1, flags: { ra: true, ad: false, cd: false, aa: true }, tail: null, cookie: null, ...extra }));
		expect(bare({ tc: true })).toMatchObject({ tc: true, aa: false, rcode: 1, counts: { question: 0, answer: 0, authority: 0, additional: 0 } });
		expect(bare({})).toMatchObject({ tc: false, aa: false });
		expect(stats).toEqual(zeroStats());
	});

	it("a truncated join with a bad cookie throws and does not count a truncation", () => {
		const { reply, stats } = setup();
		const answers = Array.from({ length: 80 }, (_, i) => a(NAME, `10.0.0.${i + 1}`));
		const body = reply.body(question, makeResult({ answers }));
		const tail = reply.tail({ dnssec: false, cookie: true, keepalive: null, error: null, extended: 0, size: 1232 });
		expect(() => join(reply, makeQuery(), body, { tail, cookie: null, limit: 512 })).toThrow(expect.objectContaining({ code: "BAD_COOKIE" }));
		expect(stats.truncated.size).toBe(0);
		expect(join(reply, makeQuery(), body, { tail, cookie: COOKIE, limit: 512 }).truncated).toBe(true);
		expect(stats.truncated.size).toBe(1);
	});

	it("2.20 an error reply always has AA=0", () => {
		const { reply } = setup();
		for (const extra of [{}, { flags: { ra: true, ad: false, cd: false, aa: true } }, { tc: true }]) {
			const header = readHeader(reply.error(errorArgs(reply, extra)));
			expect(header.aa).toBe(false);
		}
	});

	it("2.4 an age past the TTL writes 0 in the octets of the reply", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		expect(u32(join(reply, makeQuery(), body, { ttl: { age: 400 } }).bytes, body.ttls[0])).toBe(0);
		expect(u32(join(reply, makeQuery(), body, { ttl: { age: 300 } }).bytes, body.ttls[0])).toBe(0);
		expect(u32(join(reply, makeQuery(), body, { ttl: { age: 299 } }).bytes, body.ttls[0])).toBe(1);
	});

	it("2.13 an rcode over 15 leaves CD and the other flags alone, in a join and in an error reply", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ rcode: 16, aa: false }));
		expect(readHeader(join(reply, makeQuery(), body).bytes)).toMatchObject({ rcode: 0, cd: false });
		expect(readHeader(reply.error(errorArgs(reply, { rcode: 16 })))).toMatchObject({ rcode: 0, cd: false });
	});

	it("2.3 each field of a tail shape makes a tail of its own", () => {
		const { reply } = setup();
		const base = { dnssec: false, cookie: false, keepalive: null, error: { code: 14, text: "one" }, extended: 0, size: 1232 };
		const shapes = [
			base,
			{ ...base, dnssec: true },
			{ ...base, cookie: true },
			{ ...base, keepalive: 0 },
			{ ...base, keepalive: 9 },
			{ ...base, error: null },
			{ ...base, error: { code: 3, text: "one" } },
			{ ...base, error: { code: 14, text: "two" } },
			{ ...base, extended: 1 },
			{ ...base, size: 4096 }
		];
		const tails = shapes.map((shape) => reply.tail(shape));
		expect(new Set(tails.map((tail) => tail.join())).size).toBe(shapes.length);
	});

	it("2.10 a record with rdata of over 255 octets: the TTL of the next record is found", () => {
		const { reply } = setup();
		const big = { name: NAME, type: 65280, class: CLASS.IN, ttl: 1, data: { data: new Uint8Array(700) } };
		const body = reply.body(question, makeResult({ answers: [big, a(NAME, "10.0.10.20", 77)] }));
		expect(body.ttls.map((at) => u32(body.bytes, at))).toEqual([1, 77]);
	});

	it("2.9 a pointer question with octets after it is encoded, not copied", () => {
		const encode = vi.fn(wire.encode);
		const reply = createReply({ wire: { decode: wire.decode, encode, errors: wire.errors, constants: wire.constants }, stats: zeroStats() });
		const query = makeQuery({ name: ".", edns: { udpSize: 1232, version: 0, dnssecOk: false, z: 0, options: [{ code: 12, length: 400 }] } });
		const padded = new Uint8Array(query.length + 1);
		padded.set(query.subarray(0, 12));
		padded.set([0xc0, 4], 12);
		padded.set(query.subarray(13), 14);
		expect(wire.decode(padded).questions[0].name).toBe(".");
		const bytes = reply.error({ query: padded, header: readHeader(padded), question: { ...question, name: "." }, rcode: 5, flags, tail: null, cookie: null });
		expect(bytes.length).toBe(17);
		expect(encode).toHaveBeenCalledTimes(1);
	});

	it("2.3 a body with 256 additional records and a tail has an ARCOUNT of 257", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ additionals: Array.from({ length: 256 }, () => a(NAME, "10.0.10.20")) }));
		const tail = reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, extended: 0, size: 1232 });
		expect(readHeader(join(reply, makeQuery(), body, { tail }).bytes).counts.additional).toBe(257);
	});

	it("2.11 the tail map and the question map are emptied at 1,024 entries, and the question map keeps the type apart", () => {
		const encode = vi.fn(wire.encode);
		const reply = createReply({ wire: { decode: wire.decode, encode, errors: wire.errors, constants: wire.constants }, stats: zeroStats() });
		const first = reply.tail({ size: 512 });
		for (let i = 1; i <= 1024; i++) reply.tail({ size: 512 + i });
		expect(reply.tail({ size: 512 })).not.toBe(first);
		const pointer = new Uint8Array([1, 2, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 4, 0, 1, 0, 1]);
		const err = (name, type = 1) => reply.error({ query: pointer, header: readHeader(pointer), question: { name, type, class: 1 }, rcode: 5, flags, tail: null, cookie: null });
		expect(wire.decode(err("a.", 1)).questions[0].type).toBe(1);
		expect(wire.decode(err("a.", 28)).questions[0].type).toBe(28);
		for (let i = 0; i < 1024; i++) err(`n${i}.`);
		encode.mockClear();
		err("a.");
		expect(encode).toHaveBeenCalledTimes(1);
	});

	it("L4 a join and an error reply accept flags of null", () => {
		const { reply } = setup();
		const body = reply.body(question, makeResult({ answers: [a(NAME, "10.0.10.20")] }));
		const joined = join(reply, makeQuery(), body, { flags: null });
		expect(readHeader(joined.bytes)).toMatchObject({ ra: false, ad: false, cd: false });
		expect(readHeader(reply.error(errorArgs(reply, { flags: null })))).toMatchObject({ ra: false, ad: false, cd: false });
	});
});
