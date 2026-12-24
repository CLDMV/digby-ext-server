/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7a-keeps.test.vitest.mjs
 *	@Date: 2026-12-24T08:00:00-08:00 (1798128000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T08:00:00-08:00 (1798128000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Rows 7.50 and 7.60 of CLDMV/digby#13, slice S7a, as far as they can be run with the stand-in for the misses: what a
 * waiting query keeps (design section 3), and the one table from extended error code to text (section 5). The other half of 7.50, the
 * one that needs the parts of a chain (as in 21.8), and the half of 7.60 that needs stale answers, wait for S7b, which brings `miss.mjs`.
 */

import v8 from "node:v8";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { wire } from "../helpers/codec.mjs";
import { bytesOf, edns, from } from "../helpers/engine-env.mjs";
import { engineOf, gate, pointerQuery, tick } from "../helpers/s7a-env.mjs";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");

/** Collect garbage after the events that are due have run, so that a weak reference tells what is still reachable. */
async function collect() {
	for (let i = 0; i < 4; i++) {
		await tick();
		gc();
	}
}

/** A wire surface that keeps a weak reference to every message `decode` gives. */
function watched(kept) {
	const messages = [];
	const surface = Object.create(wire, {
		decode: {
			value: (data) => {
				const message = wire.decode(data);
				messages.push(new WeakRef(message));
				kept?.push(message);
				return message;
			}
		}
	});
	return { surface, messages };
}

/** The control: what a waiting query would hold if the engine kept it all. */
const KEEP = Object.freeze({ keep: true });

const alive = (refs) => refs.filter((ref) => ref.deref() !== undefined).length;

/**
 * Send `count` queries that wait, each in a packet of about 58,000 octets, let go of every one of them, and say what is still
 * reachable from the engine. With `keep` this function holds on to each packet and message itself, as the engine did before S7a.
 */
async function waiting(make, count, transport, { keep = false } = {}) {
	const held = gate();
	const kept = keep ? [] : null;
	const watch = watched(kept);
	const env = await engineOf({ misses: held.misses, surface: watch.surface });
	const t = env.transport[transport]();
	const buffers = [];
	const returned = [];
	// each packet is made and handed over in a function of its own, so that nothing here still holds it afterwards
	const send = (i) => {
		const data = make(i);
		buffers.push(new WeakRef(data.buffer));
		kept?.push(data);
		returned.push(t.raw(data, from(1 + (i % 200), 40000 + i)));
	};
	for (let i = 0; i < count; i++) send(i);
	await collect();
	const result = { calls: held.calls.length, buffers: alive(buffers), messages: alive(watch.messages), sent: t.sent.length };
	held.release();
	await Promise.all(returned);
	if (kept !== null) kept.length = 0;
	return { ...result, sentAfter: t.sent.length, replies: t.sent.map((s) => s.bytes), t };
}

const big = (i) => bytesOf({ name: "ExAmPlE.oRg.", id: 1000 + i, edns: edns({ options: [{ code: 12, length: 58000 }] }) });
/** The packet as `dgram` and `net` hand it over: a Buffer, whose `slice` is a view. */
const bigBuffer = (i) => {
	const query = big(i);
	const buffer = Buffer.alloc(query.length);
	buffer.set(query);
	return buffer;
};
const bigPointer = (i) => pointerQuery({ labels: ["WwW", "ExAmPlE", "oRg"], id: 1000 + i, edns: edns({ options: [{ code: 12, length: 58000 }] }) });

describe("7.50 what a waiting query keeps", () => {
	for (const [title, make] of [
		["a plain name", big],
		["a plain name in a Buffer", bigBuffer],
		["a name with a pointer in it", bigPointer]
	]) {
		for (const transport of ["udp", "tcp"]) {
			it(`${title}, ${transport}: 500 waiting queries of 58,000 octets keep no packet and no decoded message, and all 500 are answered`, { timeout: 120000 }, async () => {
				// the control: what is held is seen as alive, so the weak references can tell
				const control = await waiting(make, 40, transport, KEEP);
				expect([control.calls, control.buffers, control.messages]).toEqual([40, 40, 40]);
				const now = await waiting(make, 500, transport);
				expect([now.calls, now.buffers, now.messages, now.sent]).toEqual([500, 0, 0, 0]);
				expect(now.sentAfter).toBe(500);
				expect(now.replies.every((bytes) => bytes.length < 400)).toBe(true);
			});
		}
	}

	it("the reply of a waiting query carries the client's id, question and letter case, and goes to the `from` and `to` it came from", async () => {
		for (const make of [big, bigPointer]) {
			const held = gate();
			const env = await engineOf({ misses: held.misses });
			const t = env.transport.udp();
			const source = from(77, 41000);
			const to = { address: "10.0.10.12", port: 5353 };
			const data = make(7);
			const waited = t.raw(data, source, to);
			held.release();
			await waited;
			expect(t.sent).toHaveLength(1);
			const [{ bytes, from: sentFrom, to: sentTo }] = t.sent;
			expect(sentFrom).toBe(source);
			expect(sentTo).toBe(to);
			const reply = wire.decode(bytes);
			expect([reply.id, reply.questions[0].name, reply.flags.rd, reply.rcode]).toEqual([1007, make === big ? "ExAmPlE.oRg." : "WwW.ExAmPlE.oRg.", true, 2]);
			if (make === big) expect(Array.from(bytes.subarray(12, 12 + 14))).toEqual(Array.from(data.subarray(12, 12 + 14)));
		}
	});

	it("a query that waits while privacy changes come in starts again from what it kept, each time, with a pointer in its name too", async () => {
		const held = gate();
		const env = await engineOf({ misses: held.misses });
		const t = env.transport.udp();
		const waited = t.raw(pointerQuery({ labels: ["ExAmPlE", "oRg"], id: 9, edns: edns({ size: 900, dnssecOk: true }) }), from());
		for (let strict = 1; strict <= 2; strict++) {
			env.snap.zones = { ...env.snap.zones, strict };
			held.release();
			await tick();
			expect([held.calls.length, t.sent.length]).toEqual([1, 0]);
			expect(held.calls[0].args.question).toEqual({ name: "example.org.", type: 1, class: 1 });
		}
		held.release();
		await waited;
		const reply = wire.decode(t.sent[0].bytes);
		expect([t.sent.length, reply.id, reply.questions, reply.edns.dnssecOk]).toEqual([1, 9, [{ name: "ExAmPlE.oRg.", type: 1, class: 1 }], true]);
	});
});

describe("7.60 the table from extended error code to text", () => {
	const TABLE = { 3: "Stale Answer", 6: "DNSSEC Bogus", 14: "Not Ready", 19: "Stale NXDOMAIN Answer", 22: "No Reachable Authority", 23: "Network Error" };

	for (const [code, text] of Object.entries(TABLE)) {
		it(`a call that fails with code ${code} makes SERVFAIL with extended error ${code}, and the engine puts the text "${text}" in it`, async () => {
			const held = gate();
			const env = await engineOf({ misses: held.misses });
			const t = env.transport.udp();
			const waited = t.raw(bytesOf({ name: "example.org.", edns: edns() }), from());
			held.release({ status: "failed", error: { code: Number(code) }, reason: "x", code: null, message: null, cached: null });
			await waited;
			const reply = wire.decode(t.sent[0].bytes);
			const option = reply.edns.options.find((o) => o.code === 15);
			expect([reply.rcode, option.infoCode, option.extraText]).toEqual([2, Number(code), text]);
		});
	}

	it("a code that is not in the table keeps the text it came with, and a call with no code gives no extended error", async () => {
		const out = [];
		for (const error of [{ code: 99, text: "kept" }, { code: 99 }, null]) {
			const held = gate();
			const env = await engineOf({ misses: held.misses });
			const t = env.transport.udp();
			const waited = t.raw(bytesOf({ name: "example.org.", edns: edns() }), from());
			held.release({ status: "failed", error, reason: "x", code: null, message: null, cached: null });
			await waited;
			const option = wire.decode(t.sent[0].bytes).edns.options.find((o) => o.code === 15);
			out.push(option === undefined ? null : [option.infoCode, option.extraText]);
		}
		expect(out).toEqual([[99, "kept"], [99, ""], null]);
	});

	it("the text of a code comes from the table whatever a call says: one place", async () => {
		const held = gate();
		const env = await engineOf({ misses: held.misses });
		const t = env.transport.udp();
		const waited = t.raw(bytesOf({ name: "example.org.", edns: edns() }), from());
		held.release({ status: "failed", error: { code: 23, text: "something else" }, reason: "x", code: null, message: null, cached: null });
		await waited;
		expect(wire.decode(t.sent[0].bytes).edns.options.find((o) => o.code === 15).extraText).toBe("Network Error");
	});
});
