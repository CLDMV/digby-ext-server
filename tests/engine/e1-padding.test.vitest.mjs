/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e1-padding.test.vitest.mjs
 *	@Date: 2026-12-25T11:52:00-08:00 (1798228320)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T11:52:00-08:00 (1798228320)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Padding (CLDMV/digby#115, slice E1; RFC 7830 and RFC 8467 section 4.1): a reply over tls or https to a query that
 * asked is padded to a multiple of 468 octets, and nothing else changes, over udp and tcp not even that.
 */

import { describe, expect, it } from "vitest";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { wire } from "../helpers/codec.mjs";
import { appendTsig, bytesOf, cookie, edns, from, makeEnv, noQuestion } from "../helpers/engine-env.mjs";
import { channelOf, hex, index, keepalive, opened, optionsOf, padding, summary } from "../helpers/e1-env.mjs";
import { a, makeQuery, makeResult, zeroStats } from "../helpers/reply-fixtures.mjs";
import { env as waiting, lan, settle } from "../helpers/s7b-env.mjs";

const OPEN = { rrl: { rate: 0 } };
const env = (args = {}) => makeEnv({ index: index(), policy: OPEN, ...args });
const maker = () => createReply({ wire, stats: zeroStats() });
const COOKIE = new Uint8Array(24).fill(9);

/** The tails of a reply: without options, with each of the three, and with all of them. */
function shapes(reply) {
	const error = { code: 14, text: "Not Ready" };
	const of = (over) => reply.tail({ dnssec: false, cookie: false, keepalive: null, error: null, size: 1232, ...over });
	return { nothing: of({}), cookie: of({ cookie: true }), keepalive: of({ keepalive: 100 }), error: of({ error }), all: of({ cookie: true, keepalive: 100, error }) };
}

/** A reply of `length` octets: filler, and the tail at the end. */
function shaped(length, tail) {
	const bytes = new Uint8Array(length).fill(0x5a);
	bytes.set(tail, length - tail.length);
	return bytes;
}

const u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];

/** What is wrong with `out` as `bytes` with padding up to where 65,535 allows; null when nothing is. */
function wrong(bytes, tail, out) {
	const added = out.length - bytes.length;
	if (added < 4) return `only ${added} octets added`;
	const at = bytes.length - tail.length + 9;
	if (u16(out, at) !== u16(bytes, at) + added) return `the OPT record says ${u16(out, at)}`;
	if (u16(out, bytes.length) !== 12 || u16(out, bytes.length + 2) !== added - 4) return `the option is ${u16(out, bytes.length)} of ${u16(out, bytes.length + 2)}`;
	if (out.subarray(bytes.length + 4).some((octet) => octet !== 0)) return "a padding octet is not 0";
	const before = Uint8Array.from(out.subarray(0, bytes.length));
	before.set(bytes.subarray(at, at + 2), at);
	return Buffer.from(before).equals(Buffer.from(bytes)) ? null : "an octet of the reply changed";
}

/** The questions the engine rows ask, and what each brings into the reply besides padding. */
const CASES = {
	nothing: {},
	big: { name: "big.example.com." },
	cookie: { options: [cookie()] },
	keepalive: { options: [keepalive] },
	error: { name: "x.bad.example.com." },
	all: { name: "x.bad.example.com.", options: [cookie(), keepalive] },
	missing: { name: "missing.example.com." }
};

const query = ({ name, options = [] }, pad) => bytesOf({ name, edns: edns({ options: pad ? [...options, padding()] : options }) });

/** The replies of one new engine over a transport to every case, asked with or without padding. */
async function replies(transport, pad) {
	const channel = channelOf((await env()).engine, transport);
	const out = {};
	for (const [label, one] of Object.entries(CASES)) out[label] = await channel.octets(query(one, pad));
	return out;
}

describe("E1 padding: the size", () => {
	it("E1 lengths: a reply of every length gets a multiple of 468, with each tail", () => {
		const reply = maker();
		const bad = [];
		let checked = 0;
		for (const [shape, tail] of Object.entries(shapes(reply))) {
			for (let body = 1; body <= 1500; body++) {
				const bytes = shaped(body + tail.length, tail);
				const out = reply.pad(bytes, tail);
				checked++;
				const why = out.length % 468 !== 0 ? `${out.length} octets` : out.length >= bytes.length + 4 + 468 ? `a block too many: ${out.length}` : wrong(bytes, tail, out);
				if (why !== null) bad.push(`${shape} ${bytes.length}: ${why}`);
			}
		}
		expect({ checked, count: bad.length, first: bad.slice(0, 5) }).toEqual({ checked: 7500, count: 0, first: [] });
	});

	it("E1 edge: 464 goes to 468, and 465 to 468 go to 936", () => {
		const reply = maker();
		const { nothing } = shapes(reply);
		const seen = Object.fromEntries([464, 465, 466, 467, 468].map((length) => [length, reply.pad(shaped(length, nothing), nothing).length]));
		expect(seen).toEqual({ 464: 468, 465: 936, 466: 936, 467: 936, 468: 936 });
	});

	it("E1 limit: padding stops at 65,535, and a reply with under 4 octets left goes as it is", () => {
		const reply = maker();
		const { nothing } = shapes(reply);
		const seen = {};
		const bad = [];
		for (const length of [65516, 65517, 65531, 65532, 65533, 65534, 65535]) {
			const bytes = shaped(length, nothing);
			const out = reply.pad(bytes, nothing);
			seen[length] = out.length;
			const why = length > 65531 ? (Buffer.from(out).equals(Buffer.from(bytes)) ? null : "changed") : wrong(bytes, nothing, out);
			if (why !== null) bad.push(`${length}: ${why}`);
		}
		expect(seen).toEqual({ 65516: 65520, 65517: 65535, 65531: 65535, 65532: 65532, 65533: 65533, 65534: 65534, 65535: 65535 });
		expect(bad).toEqual([]);
	});

	it("E1 untouched: the reply, the kept tail and the kept body are not written to", () => {
		const reply = maker();
		const data = makeQuery();
		const body = reply.body(wire.decode(data).questions[0], makeResult({ answers: [a("www.example.com.", "10.0.10.20")] }));
		const { cookie: tail } = shapes(reply);
		const { bytes } = reply.join({ query: data, header: { id: 1, opcode: 0, rd: true }, body, tail, cookie: COOKIE, flags: {}, limit: 65535 });
		const before = [hex(bytes), hex(tail), hex(body.bytes)];
		const out = reply.pad(bytes, tail);
		expect({ after: [hex(bytes), hex(tail), hex(body.bytes)], another: out !== bytes, length: out.length }).toEqual({ after: before, another: true, length: 468 });
	});
});

describe("E1 padding: the engine", () => {
	it("E1 decoded: a padded reply without its padding option is the unpadded one", async () => {
		for (const transport of ["tls", "https"]) {
			const plain = await replies(transport, false);
			const padded = await replies(transport, true);
			const seen = {};
			const expected = {};
			for (const label of Object.keys(CASES)) {
				const { padding: count, message, undecodable } = opened(padded[label]);
				seen[label] = { undecodable, count, multiple: padded[label].length % 468, message };
				expected[label] = { undecodable: undefined, count: 1, multiple: 0, message: opened(plain[label]).message };
			}
			expect(seen, transport).toEqual(expected);
		}
	});

	it("E1 cookie: the cookie of a padded reply is where the codec looks for it, and is accepted when sent back", async () => {
		const { engine, counters } = await env();
		const channel = channelOf(engine, "tls");
		const ask = (options) => channel.octets(bytesOf({ edns: edns({ options }) }));
		const plain = wire.decode(await ask([cookie()]));
		const bytes = await ask([cookie(), padding()]);
		const [found] = optionsOf(wire.decode(bytes), 10);
		await ask([cookie(found.client, found.server), padding()]);
		const [want] = optionsOf(plain, 10);
		expect({ same: hex(found.server) === hex(want.server), padded: summary(bytes), valid: counters().cookie.valid }).toEqual({ same: true, padded: "0 padded", valid: 1 });
	});

	it("E1 again: padded, unpadded and padded give the same octets as without the padding before", async () => {
		const stored = [];
		const spy = (counters) => {
			const map = new Map();
			return {
				get: (key) => (counters.bodies[map.has(key) ? "hit" : "miss"]++, map.get(key) ?? null),
				set: (key, body) => {
					stored.push({ body, then: hex(body.bytes) });
					map.set(key, body);
				},
				drop: () => map.clear(),
				size: () => ({ entries: map.size })
			};
		};
		const data = (pad) => query({ options: [cookie()] }, pad);
		const fresh = hex(await channelOf((await env()).engine, "tls").octets(data(false)));
		const channel = channelOf((await env({ bodies: spy })).engine, "tls");
		const first = hex(await channel.octets(data(true)));
		const between = hex(await channel.octets(data(false)));
		const last = hex(await channel.octets(data(true)));
		expect({ unpadded: between === fresh, padded: first === last, bodies: stored.length, kept: stored.every((one) => hex(one.body.bytes) === one.then) }).toEqual({ unpadded: true, padded: true, bodies: 1, kept: true });
	});

	it("E1 waited: a reply is padded after a wait, from the resolver, stale, and SERVFAIL at the deadline", async () => {
		const run = async (steps) => {
			const api = await waiting();
			const channel = channelOf(api.engine, "tls");
			const ask = () => channel.raw(bytesOf({ name: "www.example.net.", edns: edns({ options: [padding()] }) }), lan());
			await steps(api, ask);
			const bytes = channel.sent[channel.sent.length - 1] ?? null;
			return { reply: summary(bytes), error: bytes === null ? [] : optionsOf(wire.decode(bytes), 15).map((o) => o.infoCode) };
		};
		const seen = {
			waited: await run(async (api, ask) => {
				ask();
				await api.pump();
			}),
			stale: await run(async (api, ask) => {
				ask();
				await api.pump();
				api.clock.advance(301_000);
				ask();
				await api.fail();
			}),
			deadline: await run(async (api, ask) => {
				ask();
				api.clock.advance(4_000);
				await settle();
			})
		};
		expect(seen).toEqual({
			waited: { reply: "0 padded", error: [] },
			stale: { reply: "0 padded", error: [3] },
			deadline: { reply: "2 padded", error: expect.any(Array) }
		});
	});

	it("E1 kinds: every reply with an OPT record is padded, and the three without one are the 12 octets of before", async () => {
		const options = [padding()];
		const opt = edns({ options });
		const { engine } = await env();
		const channel = channelOf(engine, "tls");
		const send = async (data) => summary(await channel.octets(data));
		const seen = {
			"answer": await send(bytesOf({ edns: opt })),
			"stored answer": await send(bytesOf({ edns: opt })),
			"NXDOMAIN": await send(bytesOf({ name: "missing.example.com.", edns: opt })),
			"empty": await send(bytesOf({ type: 16, edns: opt })),
			"REFUSED": await send(bytesOf({ cls: 3, edns: opt })),
			"BADVERS": await send(bytesOf({ edns: edns({ version: 1, options }) })),
			"NOTAUTH": await send(appendTsig(bytesOf({ edns: opt }))),
			"FORMERR, no question": await send(noQuestion({ edns: opt })),
			"NOERROR, no question, a cookie": await send(noQuestion({ edns: edns({ options: [cookie(), padding()] }) })),
			"NOTIMP, a question type": await send(bytesOf({ type: 253, edns: opt })),
			"FORMERR, unreadable": await send(bytesOf({ edns: opt }).slice(0, -2)),
			"NOTIMP, another opcode": await send(bytesOf({ opcode: 2, edns: opt }))
		};
		const broken = await env();
		Object.defineProperty(broken.snap, "views", {
			get() {
				throw new Error("no snapshot");
			}
		});
		seen["SERVFAIL after an exception"] = summary(await channelOf(broken.engine, "tls").octets(bytesOf({ edns: opt })));
		expect(seen).toEqual({
			"answer": "0 padded",
			"stored answer": "0 padded",
			"NXDOMAIN": "3 padded",
			"empty": "0 padded",
			"REFUSED": "5 padded",
			"BADVERS": "16 padded",
			"NOTAUTH": "9 padded",
			"FORMERR, no question": "1 padded",
			"NOERROR, no question, a cookie": "0 padded",
			"NOTIMP, a question type": "4 padded",
			"FORMERR, unreadable": "1 12 octets",
			"NOTIMP, another opcode": "4 12 octets",
			"SERVFAIL after an exception": "2 12 octets"
		});
	});

	it("E1 asked: no OPT record gets none, and padding of length 0 or 1,000 gets a padded reply", async () => {
		const channel = channelOf((await env()).engine, "https");
		const send = async (over) => summary(await channel.octets(bytesOf(over), from()));
		expect({ without: await send({}), empty: await send({ edns: edns({ options: [padding(0)] }) }), long: await send({ edns: edns({ options: [padding(1000)] }) }) }).toEqual({
			without: "0 plain",
			empty: "0 padded",
			long: "0 padded"
		});
	});

	it("E1 udp and tcp: padding asked for changes no octet of any reply", async () => {
		const differing = {};
		for (const transport of ["udp", "tcp", "tls"]) {
			const plain = await replies(transport, false);
			const padded = await replies(transport, true);
			differing[transport] = Object.keys(CASES).filter((label) => hex(plain[label]) !== hex(padded[label]));
		}
		// tls, as the control: the comparison sees padding where there is some
		expect(differing).toEqual({ udp: [], tcp: [], tls: Object.keys(CASES) });
	});

	it("E1 udp and tcp cache: padding asked for changes nothing that is kept", async () => {
		const kept = async (transport, pad) => {
			const api = await waiting({ transport });
			const options = pad ? [padding()] : [];
			for (const name of ["www.example.net.", "other.example.net.", "www.example.net."]) {
				api.ask({ name, edns: edns({ options }) });
				await api.pump();
			}
			const { cache, bodies } = api.engine.status();
			return { dump: api.engine.cache.dump(), cache, bodies, replies: api.channel.sent.map((one) => hex(one.bytes)), calls: api.calls.length };
		};
		for (const transport of ["udp", "tcp"]) {
			const plain = await kept(transport, false);
			expect([plain.calls, plain.dump.entries.length, plain.replies.length], transport).toEqual([2, 2, 3]);
			expect(await kept(transport, true), transport).toEqual(plain);
		}
	});
});
