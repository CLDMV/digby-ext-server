/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/session-env.mjs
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
 * @fileoverview What the suites of slice S8 (CLDMV/digby#13, the TCP session) have in common: the peer end of a stream, a held
 * resolver that lets calls go one at a time, a session over a real engine with the fake clock's timers, and the waits. A wait
 * yields the event loop until a condition holds, so a row waits on what happened and never on a fixed time.
 */

import { Duplex } from "node:stream";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { bytesOf, from, makeEnv, TO, wire } from "./engine-env.mjs";
import { example } from "./s3-example.mjs";
import { host } from "./s3-zones.mjs";

export { from, TO, wire };

/** One turn of the event loop. */
export const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Yield until `condition()` is true; throws after `turns` turns so a row that never gets there fails by itself. */
export async function until(condition, turns = 400) {
	for (let i = 0; i < turns; i++) {
		if (condition()) return;
		await tick();
	}
	throw new Error(`until: still false after ${turns} turns: ${String(condition)}`);
}

/** Yield a few turns, for what is not going to happen. */
export async function settle(turns = 8) {
	for (let i = 0; i < turns; i++) await tick();
}

/** A query with its TCP length in front. */
export const framed = (over) => wire.tcp.frame(bytesOf(over));

/** The octets of some chunks one after the other. */
export const joined = (chunks) => Buffer.concat(chunks.map((c) => Buffer.from(c)));

/**
 * The far end of a stream: what the client does. `stream` is the session's end. `hold: true` makes the stream refuse room
 * (`write()` returns false) until `release()` lets the held writes finish, as a client that does not read does.
 * @param {{ hold?: boolean, mark?: Function }} [options]
 */
export function peer({ hold = false, mark = null, autoDestroy = true, slowDestroy = false, allowHalfOpen = true, water = null } = {}) {
	const written = [];
	const held = [];
	const closing = [];
	const state = { destroyed: false, ended: false, errors: 0, closed: false, writes: 0, atEnd: null };
	const stream = new Duplex({
		readableHighWaterMark: 1 << 16,
		autoDestroy,
		allowHalfOpen,
		// `water` gives a stream whose every write answers false and whose 'drain' comes on the next tick, without holding any write
		writableHighWaterMark: hold || water !== null ? (water ?? 1) : 1 << 20,
		read() {},
		write(chunk, encoding, callback) {
			state.writes++;
			written.push(Buffer.from(chunk));
			if (mark !== null) mark(chunk);
			if (hold) held.push(callback);
			else if (water !== null) process.nextTick(callback);
			else callback();
		},
		final(callback) {
			state.ended = true;
			state.atEnd = written.length;
			callback();
		},
		destroy(error, callback) {
			state.destroyed = true;
			// a stream whose close is slow: 'close' comes when the row lets it
			if (slowDestroy) closing.push(() => callback(error));
			else callback(error);
		}
	});
	stream.on("close", () => {
		state.closed = true;
	});
	stream.on("error", () => {
		state.errors++;
	});
	return {
		stream,
		state,
		written,
		/** The client sends octets. */
		send: (bytes) => stream.push(Buffer.from(bytes)),
		/** The client ends its side. */
		end: () => stream.push(null),
		/** Let every held write finish. */
		release() {
			for (const callback of held.splice(0)) callback();
		},
		held: () => held.length,
		/** Let a slow destroy finish. */
		closeNow() {
			for (const finish of closing.splice(0)) finish();
		},
		/** The messages written so far, split by their length prefixes and decoded. */
		replies() {
			const framer = wire.framer.create();
			return framer.push(Buffer.concat(written)).map((m) => wire.decode(m));
		},
		/** The number of whole messages written so far. */
		count() {
			return wire.framer.create().push(Buffer.concat(written)).length;
		},
		/** The ids of the messages written so far, in order. */
		ids() {
			return wire.framer.create().push(Buffer.concat(written)).map((m) => (m[0] << 8) | m[1]);
		}
	};
}

/** A resolver stand-in whose calls wait; `releaseOne` lets the oldest go, `releaseAll` every one. */
export function held() {
	const calls = [];
	const answer = { status: "failed", error: { code: 14 }, reason: "not-ready", code: null, message: null, cached: null };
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
		releaseOne() {
			const call = calls.shift();
			if (call !== undefined) call.resolve(answer);
			return call !== undefined;
		},
		releaseAll() {
			for (const call of calls.splice(0)) call.resolve(answer);
		}
	};
}

/** A query for a name the resolver has to answer (outside every zone), with an id. */
export const slow = (id) => bytesOf({ id, name: "slow.example.net." });
/** A query the zones answer at once. */
export const fast = (id) => bytesOf({ id, name: "www.example.com." });
/** A query with its prefix. */
export const withPrefix = (bytes) => wire.tcp.frame(bytes);

/** A zone with a name whose answer has 3,750 A records, about 60,000 octets. */
export function bigZones(count = 3750) {
	const addresses = Array.from({ length: count }, (_, i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
	return [example({ "big.example.com.": host(...addresses) })];
}
/** A query for that name. */
export const big = (id) => bytesOf({ id, name: "big.example.com." });

/**
 * A session over a real engine. `load(module)` makes the session with a given module (a faulty copy, for example).
 * @param {object} [options]
 * @param {object} [options.policy] - the settings, as `readPolicy` takes them; the session reads `settings.current` when it needs a value, so a row can change it
 * @param {object} [options.misses]
 * @param {object[]} [options.zones] - snapshots for the engine
 * @param {{ open: Function }} [options.fake] - a stand-in for the engine, for rows that need an engine that misbehaves
 * @param {object} [options.peer] - options for `peer`
 * @param {object} [options.env] - an environment from a first call, to put a second session on the same engine and clock
 * @param {{ createSession: Function }} [options.module]
 * @param {number} [options.last] - the last octet of the client's address
 */
export async function sessionEnv({ policy = { rrl: { rate: 0 } }, misses, peer: peerOptions = {}, env = null, module = null, last = 50, listener = "lan", seed = 1, zones, fake = null } = {}) {
	const shared = env ?? (await makeEnv({ policy, misses, seed, ...(zones === undefined ? {} : { zones }) }));
	const { createSession } = module ?? (await import("../../src/lib/engine/session.mjs"));
	const far = peer(peerOptions);
	const settings = { current: readPolicy(policy) };
	const session = createSession({
		stream: far.stream,
		from: from(last),
		to: TO,
		listener,
		engine: fake ?? shared.engine,
		wire,
		policy: () => settings.current,
		timers: shared.clock.timers,
		clock: shared.clock
	});
	return { env: shared, clock: shared.clock, engine: shared.engine, far, session, settings, counters: shared.counters };
}
