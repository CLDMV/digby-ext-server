/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s7a-env.mjs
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
 * @fileoverview What the rows of S7a (CLDMV/digby#13) share: an engine with a channel on each transport, a
 * misses object whose calls wait until a row lets them go, and builders for the queries the rows send, a name with a pointer in it
 * and a packet of 58,000 octets among them.
 */

import { createClock } from "./clock.mjs";
import { wire } from "./codec.mjs";
import { bytesOf, edns } from "./engine-env.mjs";
import { seeded } from "./reply-fixtures.mjs";
import { example } from "./s3-example.mjs";
import { indexOf } from "./s3-zones.mjs";
import { classifier } from "./snapshots.mjs";
import { createTransport } from "./transport.mjs";

/** No rate limiting, so a row about something else is never limited. */
export const OPEN = { rrl: { rate: 0 } };
export const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A misses object whose calls wait until the row lets them go. */
export function gate() {
	const calls = [];
	return {
		calls,
		misses: {
			fetch: (args) => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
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

/**
 * An engine with a channel on each transport.
 * @param {object} [args]
 * @param {Function|null} [args.create] - another `createEngine` than the one under `src`, for the proof's random run
 * @param {object} [args.misses]
 * @param {object} [args.policy]
 * @param {object} [args.surface] - a wire surface to give the engine in place of the real one
 * @param {number} [args.seed]
 * @returns {Promise<{ engine: object, transport: object, snap: object, clock: object }>}
 */
export async function engineOf({ create = null, misses, policy = OPEN, surface = wire, seed = 1 } = {}) {
	const createEngine = create ?? (await import("../../src/lib/engine/engine.mjs")).createEngine;
	const snap = { views: classifier(), zones: indexOf([example()]) };
	const clock = createClock();
	const random = seeded(seed);
	const engine = createEngine({ wire: surface, snapshots: () => snap, clock, random: (n) => Uint8Array.from({ length: n }, () => Math.floor(random() * 256)), policy, misses });
	return { engine, transport: createTransport(engine), snap, clock };
}

/**
 * A query whose question name has a pointer in it: the labels, then a pointer back to a zero octet of the header (the high octet of the question count). The
 * name is the labels, with their letter case as given.
 * @param {object} args
 * @param {string[]} args.labels
 * @param {number} [args.type]
 * @param {number} [args.id]
 * @param {boolean} [args.rd]
 * @param {object|null} [args.edns] - as `edns()` makes it
 * @returns {Uint8Array}
 */
export function pointerQuery({ labels, type = 1, id = 0x1234, rd = true, edns: opt = null }) {
	const name = labels.flatMap((label) => [label.length, ...Buffer.from(label, "latin1")]);
	const head = [id >> 8, id & 0xff, rd ? 1 : 0, 0, 0, 1, 0, 0, 0, 0, 0, opt === null ? 0 : 1];
	const first = Uint8Array.from([...head, ...name, 0xc0, 4, type >> 8, type & 0xff, 0, 1]);
	if (opt === null) return first;
	// the OPT record of a plain query of the same options follows the question
	const plain = bytesOf({ name: "a.", id, rd, edns: opt });
	const rest = plain.subarray(12 + 3 + 4);
	const out = new Uint8Array(first.length + rest.length);
	out.set(first);
	out.set(rest, first.length);
	return out;
}

/** A query with an EDNS padding option of `length` octets, so that the packet is about that long. */
export const bigQuery = (over, length = 58000) => bytesOf({ ...over, edns: edns({ options: [{ code: 12, length }] }) });
