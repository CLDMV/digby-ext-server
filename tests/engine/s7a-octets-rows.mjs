/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7a-octets-rows.mjs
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
 * @fileoverview Replies to questions that waited, octet for octet (CLDMV/digby#13, slice S7a, row 7.50). The octets in `s7a-octets.json`
 * were recorded from the engine of `dev` before S7a (320e20c), which kept the whole packet while a question waited, so they don't come
 * from the code they check. No row depends on the stand-in for the misses: a call fails, rejects, or the zones change while it waits.
 */

import { bytesOf, cookie, edns } from "../helpers/engine-env.mjs";
import { host, hosted, indexOf } from "../helpers/s3-zones.mjs";
import { pointerQuery } from "../helpers/s7a-env.mjs";

const NAME = "wWw.ExAmPlE.oRg.";
const LABELS = ["wWw", "ExAmPlE", "oRg"];
const client = new Uint8Array(8).fill(7);
const plain = (over = {}) => bytesOf({ name: NAME, id: 0xbeef, ...over });
const pointer = (over = {}) => pointerQuery({ labels: LABELS, id: 0xbeef, ...over });

/** Set or clear bits of one octet, for what the builders have no field for. */
const patched = (data, at, bits) => {
	const out = Uint8Array.from(data);
	out[at] |= bits;
	return out;
};

/** A query with one record in its answer section, a pointer to the question name. */
const withAnswer = (data) => {
	const out = new Uint8Array([...data, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 9, 0, 4, 10, 0, 0, 1]);
	out[7] = 1;
	return out;
};

/** The zones after a push that hides more: `example.org.` is ours now, with 60 addresses, about 1,000 octets. */
const ours = () => ({ ...indexOf([hosted("example.org.", { "www.example.org.": host(...Array.from({ length: 60 }, (_, i) => `10.0.11.${i + 1}`)) })]), strict: 1 });

/** `[title, { data, transport, policy, flood, how }]`: `flood` is how many refused queries of the same client come first, so that the limiter has a word; `how` is what becomes of the call. */
export const ROWS = [
	["a plain query without EDNS", { data: plain() }],
	["EDNS without DO, AD and CD set, and the Z bit", { data: patched(plain({ ad: true, cd: true, edns: edns({ size: 1232 }) }), 3, 0x40) }],
	["EDNS with DO and a padding option of 3,000 octets", { data: plain({ edns: edns({ size: 4096, dnssecOk: true, options: [{ code: 12, length: 3000 }] }) }) }],
	["a new cookie, after an option the engine does not know", { data: plain({ edns: edns({ options: [{ code: 65001, data: new Uint8Array(9).fill(1) }, cookie(client)] }) }) }],
	["a server cookie that is not ours", { data: plain({ edns: edns({ options: [cookie(client, new Uint8Array(16).fill(9))] }) }) }],
	["keepalive over TCP, with a cookie", { transport: "tcp", data: plain({ edns: edns({ options: [{ code: 11, timeout: null }, cookie(client)] }) }) }],
	["keepalive over UDP is not answered", { data: plain({ edns: edns({ options: [{ code: 11, timeout: null }] }) }) }],
	["a pointer in the question name, without EDNS", { data: pointer() }],
	["a pointer in the question name, with EDNS and a cookie, over TCP", { transport: "tcp", data: pointer({ type: 28, edns: edns({ dnssecOk: true, options: [cookie(client)] }) }) }],
	["a type with no name", { data: plain({ type: 65534, edns: edns() }) }],
	["a label of octets that are no letters", { data: bytesOf({ name: "a\\000\\046\\255Z.ExAmPlE.oRg.", id: 3, edns: edns() }) }],
	["an answer in the query", { data: withAnswer(plain()) }],
	["a call that rejects: the header alone", { data: plain({ edns: edns() }), how: "reject" }],
	["a call that rejects, with a pointer in the question name", { data: pointer({ edns: edns() }), how: "reject" }],
	["the limiter slips a reply after the wait", { policy: { rrl: { rate: 1, slip: 1 } }, flood: 40, data: plain({ edns: edns({ options: [cookie(client)] }) }) }],
	["the limiter slips a reply after the wait, with a pointer", { policy: { rrl: { rate: 1, slip: 1 } }, flood: 40, data: pointer({ edns: edns() }) }],
	["ours after a push, EDNS size 1232: the whole answer in the client's letter case", { data: plain({ edns: edns({ size: 1232, options: [{ code: 12, length: 2000 }] }) }), how: "ours" }],
	["ours after a push, EDNS size 600: cut for size", { data: plain({ edns: edns({ size: 600 }) }), how: "ours" }],
	["ours after a push, no EDNS: cut at 512", { data: plain(), how: "ours" }],
	["ours after a push, a pointer in the question name", { data: pointer({ edns: edns({ size: 1232, dnssecOk: true }) }), how: "ours" }]
];

/**
 * Run one row.
 * @param {{ engine: object, transport: object, snap: object }} env - its misses are `held`'s
 * @param {{ calls: object[] }} held - calls with `resolve` and `reject`
 * @param {object} row
 * @param {boolean} [reuse] - overwrite the packet's buffer once the engine has it; the engine before S7a read it again after the wait
 * @returns {Promise<{ calls: number, sent: string[] }>} how many calls waited, and the replies in hex
 */
export async function run(env, held, { data, transport = "udp", flood = 0, how = "fails" }, reuse = true) {
	const t = env.transport[transport]({ listener: "lan" });
	const from = { address: "10.0.10.50", port: 40000 };
	for (let i = 0; i < flood; i++) t.raw(bytesOf({ name: ".", cls: 3, id: i }), from);
	const before = t.sent.length;
	// the packet is a view into a larger buffer, which is written over as soon as the engine has it
	const store = Buffer.alloc(data.length + 20, 0xff);
	store.set(data, 10);
	const waited = t.raw(store.subarray(10, 10 + data.length), from);
	if (reuse) store.fill(0x3f);
	const calls = held.calls.length;
	if (how === "ours") env.snap.zones = ours();
	for (const call of held.calls.splice(0)) {
		if (how === "reject") call.reject(new Error("the call is gone"));
		else call.resolve({ status: "failed", error: { code: 14, text: "Not Ready" }, reason: "not-ready", code: null, message: null, cached: null });
	}
	await waited;
	return { calls, sent: t.sent.slice(before).map((s) => Buffer.from(s.bytes).toString("hex")) };
}
