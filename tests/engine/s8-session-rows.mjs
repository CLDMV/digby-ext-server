/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s8-session-rows.mjs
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
 * @fileoverview The rows of slice S8 (CLDMV/digby#13, design 7.7 and 13.2 rows 8.1 to 8.10, and the points of the build brief),
 * written as data: each row has a title that starts with its design number, a `run` that does what the row says and gives what a
 * client or a counter shows, and the value it must give. `s8-session.test.vitest.mjs` turns them into tests. The streams are
 * `stream.Duplex` objects, the time is the fake clock's, and every wait is for an event.
 */

import { bytesOf, edns, makeEnv } from "../helpers/engine-env.mjs";
import { Duplex } from "node:stream";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createSession } from "../../src/lib/engine/session.mjs";
import { big, bigZones, fast, framed, from, held, joined, peer, sessionEnv, settle, slow, TO, tick, until, withPrefix, wire } from "../helpers/session-env.mjs";

const OPEN = { rrl: { rate: 0 } };

export const rows = [];
const row = (title, run, expect, timeout = 30_000) => rows.push({ title, run, expect, timeout });

/** Whether every write is one whole message with its length in front. */
const oneEach = (far) => far.written.every((chunk) => chunk.length === 2 + ((chunk[0] << 8) | chunk[1]));
const many = (n, make) => joined(Array.from({ length: n }, (_, i) => withPrefix(make(i + 1))));

/** Work off a held resolver one call at a time until nothing is left; gives the most calls that were open at once. */
async function drain(h, s, until_) {
	let peak = 0;
	while (h.calls.length > 0 || !until_()) {
		peak = Math.max(peak, h.calls.length);
		if (!h.releaseOne()) {
			await tick();
			if (until_()) break;
			continue;
		}
		await tick();
		// a turn that has started 64 messages waits for its timer
		s.clock.advance(0);
		await tick();
	}
	return peak;
}

// ---- 8.1 to 8.10 ----

row("8.1 a query one octet at a time is answered; three in one chunk give three answers, each a write with its length", async () => {
	const s = await sessionEnv({ policy: OPEN });
	for (const octet of framed({ id: 1 })) {
		s.far.send([octet]);
		await tick();
	}
	await until(() => s.far.count() === 1);
	const first = s.far.ids();
	s.far.send(joined([framed({ id: 2 }), framed({ id: 3 }), framed({ id: 4 })]));
	await until(() => s.far.count() === 4);
	await settle();
	return { first, all: s.far.ids(), oneEach: oneEach(s.far), writes: s.far.state.writes, timers: s.clock.pending() };
}, { first: [1], all: [1, 2, 3, 4], oneEach: true, writes: 4, timers: 0 });

row("8.2 a slow question, then a fast one: the fast answer goes first", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(joined([framed({ id: 1, name: "slow.example.net." }), framed({ id: 2 })]));
	await until(() => s.far.count() === 1);
	const early = s.far.ids();
	h.releaseAll();
	await until(() => s.far.count() === 2);
	return { early, all: s.far.ids() };
}, { early: [2], all: [2, 1] });

row("8.3 200 queries in one chunk, the resolver held: 64 reach the engine, one more for each answer released, all 200 answered", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(many(200, slow));
	await until(() => h.calls.length === 64);
	await settle();
	const afterChunk = { calls: h.calls.length, queries: s.counters().queries.tcp, list: s.session.size().list };
	h.releaseOne();
	await settle();
	// an answer does not start more in the turn that has started 64: it waits for the next turn
	const heldBack = s.counters().queries.tcp;
	s.clock.advance(0);
	await until(() => s.counters().queries.tcp === 65);
	const afterOne = { calls: h.calls.length, queries: s.counters().queries.tcp, heldBack };
	const peak = await drain(h, s, () => s.far.count() === 200);
	const ids = new Set(s.far.ids());
	return { afterChunk, afterOne, peak, replies: s.far.count(), different: ids.size, oneEach: oneEach(s.far), queries: s.counters().queries.tcp, size: s.session.size().unanswered };
}, { afterChunk: { calls: 64, queries: 64, list: 136 }, afterOne: { calls: 64, queries: 65, heldBack: 64 }, peak: 64, replies: 200, different: 200, oneEach: true, queries: 200, size: 0 });

row("8.4 200 queries for large answers in one chunk, a client that never reads: replies stop after the first write that returns false, and after drain they go on, none lost", async () => {
	const s = await sessionEnv({ policy: OPEN, zones: bigZones(), peer: { hold: true } });
	s.far.send(many(200, big));
	await until(() => s.far.state.writes === 1);
	await settle();
	const stopped = { writes: s.far.state.writes, queries: s.counters().queries.tcp, replies: s.counters().replies.tcp };
	for (let i = 0; i < 4000 && s.far.count() < 200; i++) {
		s.far.release();
		await tick();
		// a drain no longer starts a turn: the next turn comes from its timer
		s.clock.advance(0);
	}
	s.far.release();
	const ids = new Set(s.far.ids());
	return { stopped, replies: s.far.count(), different: ids.size, dropped: s.counters().dropped.send, oneEach: oneEach(s.far), accepted: s.counters().replies.tcp };
}, { stopped: { writes: 1, queries: 1, replies: 1 }, replies: 200, different: 200, dropped: 0, oneEach: true, accepted: 200 });

row("8.5 the client ends with 100 queries in the list: all answered, then the stream is ended", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(many(100, slow));
	await until(() => h.calls.length === 64);
	s.far.end();
	await settle();
	const before = { ended: s.far.state.ended, calls: h.calls.length };
	await drain(h, s, () => s.far.state.ended);
	return { before, replies: s.far.count(), atEnd: s.far.state.atEnd, writes: s.far.state.writes, size: s.session.size() };
}, { before: { ended: false, calls: 64 }, replies: 100, atEnd: 100, writes: 100, size: { unanswered: 0, list: 0, timers: 0, stream: false } });

row("8.6 a destroyed stream, then late answers: send answers false, the list is dropped, nothing is started", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(many(200, slow));
	await until(() => h.calls.length === 64);
	s.far.stream.destroy();
	await until(() => s.far.state.closed);
	h.releaseAll();
	await settle();
	return { dropped: s.counters().dropped.send, queries: s.counters().queries.tcp, written: s.far.state.writes, calls: h.calls.length, size: s.session.size(), errors: s.far.state.errors };
}, { dropped: 64, queries: 64, written: 0, calls: 0, size: { unanswered: 0, list: 0, timers: 0, stream: false }, errors: 0 });

row("8.7 a partial message past tcp.idle: the stream is destroyed", async () => {
	const s = await sessionEnv({ policy: OPEN });
	s.far.send([0x00, 0x20, 0x12]);
	await settle();
	s.clock.advance(9999);
	await settle();
	const early = s.far.state.destroyed;
	s.clock.advance(1);
	await until(() => s.far.state.destroyed);
	return { early, late: s.far.state.destroyed, timers: s.clock.pending() };
}, { early: false, late: true, timers: 0 });

row("8.7 a partial message while the session has paused reading is not destroyed; the timer goes on with the rest of its time once reading starts again", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses, peer: { hold: true } });
	s.far.send(withPrefix(slow(1)));
	await until(() => h.calls.length === 1);
	s.far.send([0x00, 0x20, 0x12]);
	await settle();
	s.clock.advance(4000);
	h.releaseAll();
	await until(() => s.far.state.writes === 1);
	// the write returned false: the session has paused reading, the partial message is waiting
	s.clock.advance(60_000);
	await settle();
	const whilePaused = s.far.state.destroyed;
	s.far.release();
	await until(() => s.far.held() === 0);
	await settle();
	s.clock.advance(5999);
	await settle();
	const justBefore = s.far.state.destroyed;
	s.clock.advance(1);
	await until(() => s.far.state.destroyed);
	return { whilePaused, justBefore, destroyed: s.far.state.destroyed };
}, { whilePaused: false, justBefore: false, destroyed: true });

row("8.7 octets that trickle in cannot keep the message alive: tcp.idle counts from its first octet", async () => {
	const s = await sessionEnv({ policy: OPEN });
	s.far.send([0x01, 0x00]);
	await settle();
	let sent = 2;
	let at = 0;
	while (!s.far.state.destroyed && at < 30_000) {
		s.clock.advance(1000);
		at += 1000;
		await settle(3);
		if (!s.far.state.destroyed) {
			s.far.send([0x00]);
			sent++;
		}
	}
	return { at, sent, destroyed: s.far.state.destroyed };
}, { at: 10_000, sent: 11, destroyed: true });

row("8.7 a message that completes starts the time of the next partial one at zero", async () => {
	const s = await sessionEnv({ policy: OPEN });
	const first = framed({ id: 1 });
	s.far.send(first.subarray(0, 5));
	await settle();
	s.clock.advance(9000);
	await settle();
	s.far.send(joined([first.subarray(5), [0x00, 0x30, 0x01]]));
	await until(() => s.far.count() === 1);
	s.clock.advance(9000);
	await settle();
	const early = s.far.state.destroyed;
	s.clock.advance(1000);
	await until(() => s.far.state.destroyed);
	return { early, late: s.far.state.destroyed };
}, { early: false, late: true });

row("8.3 with the pipeline at 200 and 200 queries in one chunk: 64 start at once, and an answer does not start more until the next turn", async () => {
	const h = held();
	const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 200 } }, misses: h.misses });
	s.far.send(many(200, slow));
	await until(() => h.calls.length === 64);
	await settle();
	h.releaseOne();
	await settle();
	const afterAnswer = h.calls.length;
	const timers = s.clock.pending();
	s.clock.advance(0);
	await until(() => h.calls.length >= 199);
	return { afterAnswer, timers, queries: s.counters().queries.tcp };
}, { afterAnswer: 63, timers: 1, queries: 200 });

row("8.10 answers that settle at once, one after the other, do not start more than 64 in a turn", async () => {
	let starts = 0;
	const engine = { open: () => () => (starts++, Promise.resolve()) };
	const s = await sessionEnv({ policy: OPEN, fake: engine });
	s.far.send(many(1680, fast));
	await until(() => starts >= 64);
	await settle();
	const first = starts;
	const turns = [];
	for (let i = 0; i < 100 && starts < 1680; i++) {
		const before = starts;
		s.clock.advance(0);
		await settle(3);
		turns.push(starts - before);
	}
	return { first, perTurn: Math.max(...turns), total: starts };
}, { first: 64, perTurn: 64, total: 1680 });

row("8.7 a partial message while the pipeline is full is not destroyed, and its time starts when reading starts again", async () => {
	const h = held();
	const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 2 } }, misses: h.misses });
	s.far.send(joined([framed({ id: 1, name: "slow.example.net." }), framed({ id: 2, name: "slow.example.net." }), [0x00, 0x30, 0x01]]));
	await until(() => h.calls.length === 2);
	await settle();
	s.clock.advance(60_000);
	await settle();
	const whileFull = s.far.state.destroyed;
	h.releaseAll();
	await until(() => s.far.count() === 2);
	await settle();
	s.clock.advance(9999);
	await settle();
	const justBefore = s.far.state.destroyed;
	s.clock.advance(1);
	await until(() => s.far.state.destroyed);
	return { whileFull, justBefore, destroyed: s.far.state.destroyed };
}, { whileFull: false, justBefore: false, destroyed: true });

row("8.7 a reply that fills the stream stops the idle time at once, also when the answer settles later", async () => {
	let accept = null;
	const engine = { open: ({ send }) => { accept = send; return () => undefined; } };
	const s = await sessionEnv({ policy: OPEN, fake: engine, peer: { hold: true } });
	s.far.send([0x00, 0x30, 0x01]);
	await settle();
	s.clock.advance(3000);
	accept(wire.encode({ id: 5, flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
	s.clock.advance(60_000);
	await settle();
	const whileFull = s.far.state.destroyed;
	s.far.release();
	await until(() => s.far.held() === 0);
	await settle();
	s.clock.advance(6999);
	await settle();
	const justBefore = s.far.state.destroyed;
	s.clock.advance(1);
	await until(() => s.far.state.destroyed);
	return { whileFull, justBefore, destroyed: s.far.state.destroyed };
}, { whileFull: false, justBefore: false, destroyed: true });

row("P3 a stream that is destroyed but has not closed yet: nothing more is started, and everything is let go when it closes", async () => {
	const h = held();
	const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 2 } }, misses: h.misses, peer: { slowDestroy: true } });
	s.far.send(many(10, slow));
	await until(() => h.calls.length === 2);
	s.far.stream.destroy();
	await settle();
	h.releaseAll();
	await settle();
	const started = s.counters().queries.tcp;
	s.far.closeNow();
	await until(() => s.far.state.closed);
	return { started, calls: h.calls.length, size: s.session.size(), timers: s.clock.pending() };
}, { started: 2, calls: 0, size: { unanswered: 0, list: 0, timers: 0, stream: false }, timers: 0 });

row("P3 an error on a stream that does not destroy itself: the session lets go and destroys it", async () => {
	const s = await sessionEnv({ policy: OPEN, peer: { autoDestroy: false } });
	s.far.send([0x00, 0x30, 0x01]);
	await settle();
	s.far.stream.emit("error", new Error("reset"));
	await until(() => s.far.state.destroyed);
	return { destroyed: s.far.state.destroyed, size: s.session.size(), timers: s.clock.pending() };
}, { destroyed: true, size: { unanswered: 0, list: 0, timers: 0, stream: false }, timers: 0 });

/** Let the events that come on the next tick of the loop run, without letting the loop itself turn. */
const ticks = async (n = 4) => {
	for (let i = 0; i < n; i++) await new Promise((resolve) => process.nextTick(resolve));
};

row("8.10 several chunks of 60 messages that come before the loop turns: 64 start, then the timer", async () => {
	const s = await sessionEnv({ policy: OPEN });
	for (let i = 0; i < 4; i++) {
		s.far.send(many(60, fast));
		await ticks();
	}
	const first = { queries: s.counters().queries.tcp, timers: s.clock.pending() };
	let turns = 0;
	while (s.counters().queries.tcp < 240 && turns++ < 20) {
		s.clock.advance(0);
		await settle(3);
	}
	return { first, queries: s.counters().queries.tcp, replies: s.far.count() };
}, { first: { queries: 64, timers: 1 }, queries: 240, replies: 240 });

row("8.10 the same with drains instead of inputs: a stream that says false at every write and drains on the next tick", async () => {
	// the stand-in answers inside receive, so each reply is written (and refused) before the next query starts
	let starts = 0;
	const engine = {
		open: ({ send }) => (data) => {
			starts++;
			send(wire.encode({ id: (data[0] << 8) | data[1], flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
			return undefined;
		}
	};
	const s = await sessionEnv({ policy: OPEN, fake: engine, peer: { water: 1 } });
	s.far.send(many(200, fast));
	await ticks(300);
	const first = { queries: starts, timers: s.clock.pending() };
	let turns = 0;
	while (s.far.count() < 200 && turns++ < 50) {
		s.clock.advance(0);
		await ticks(300);
		await settle(3);
	}
	return { first, queries: starts, replies: s.far.count() };
}, { first: { queries: 64, timers: 1 }, queries: 200, replies: 200 });

row("8.10 a turn ends after 10 ms as well: an engine that takes 4 ms for each query gets 3 starts, then the timer, and a query long after is answered", async () => {
	const env = await makeEnv({ policy: OPEN });
	let starts = 0;
	const engine = {
		open: ({ send }) => (data) => {
			starts++;
			env.clock.advance(4);
			send(wire.encode({ id: (data[0] << 8) | data[1], flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
			return undefined;
		}
	};
	const s = await sessionEnv({ policy: OPEN, env, fake: engine });
	s.far.send(many(30, fast));
	await settle();
	const first = { starts, timers: s.clock.pending() };
	let turns = 0;
	// the stand-in moves the clock itself, so the loop gives the clock room for each timer
	while (starts < 30 && turns++ < 40) {
		s.clock.advance(100);
		await settle(3);
	}
	const all = { starts, replies: s.far.count() };
	env.clock.advance(5000);
	s.far.send(many(1, (i) => fast(100 + i)));
	await settle(3);
	// no timer hop: it is answered at once
	return { first, all, late: { replies: s.far.count(), timers: s.clock.pending() } };
}, { first: { starts: 3, timers: 1 }, all: { starts: 30, replies: 30 }, late: { replies: 31, timers: 0 } });

row("8.10 an engine that takes 12 ms for each query gets one start in a turn: its own time is not a quiet gap", async () => {
	const env = await makeEnv({ policy: OPEN });
	let starts = 0;
	// the number of starts at each moment the session arms its next-turn timer
	const marks = [];
	const set = env.clock.timers.set;
	env.clock.timers.set = (fn, ms) => {
		if (ms === 0) marks.push(starts);
		return set(fn, ms);
	};
	const engine = {
		open: ({ send }) => (data) => {
			starts++;
			env.clock.advance(12);
			send(wire.encode({ id: (data[0] << 8) | data[1], flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
			return undefined;
		}
	};
	const s = await sessionEnv({ policy: OPEN, env, fake: engine });
	s.far.send(many(10, fast));
	await settle();
	s.clock.advance(100);
	await settle(3);
	return { marks, starts, replies: s.far.count() };
}, { marks: [1, 2, 3, 4, 5, 6, 7, 8, 9], starts: 10, replies: 10 });

/** A session whose clock can move without its timers: `late.ms` is time that passed while the event loop did not turn. */
async function busy(engine, peerOptions = {}) {
	const env = await makeEnv({ policy: OPEN });
	const late = { ms: 0 };
	const far = peer(peerOptions);
	createSession({ stream: far.stream, from: from(50), to: TO, listener: "lan", engine: engine(late), wire, policy: () => readPolicy(OPEN), timers: env.clock.timers, clock: { now: () => env.clock.now() + late.ms } });
	return { far, clock: env.clock, late };
}

row("8.10 answers that take 12 ms each after receive returned are no quiet gap: four chunks of 60 come before the loop turns, only the first 60 start, then the timer", async () => {
	let starts = 0;
	const s = await busy((late) => ({ open: () => () => (starts++, Promise.resolve().then(() => { late.ms += 12; })) }));
	for (let i = 0; i < 4; i++) {
		s.far.send(many(60, fast));
		await ticks(300);
	}
	const first = { starts, timers: s.clock.pending() };
	for (let i = 0; i < 20 && starts < 240; i++) {
		s.clock.advance(0);
		await settle(3);
	}
	return { first, starts };
}, { first: { starts: 60, timers: 1 }, starts: 240 });

row("8.10 a drain is no new input: 12 ms of another connection's work before a drain begin no new turn: the second start is the turn's last, then the timer", async () => {
	let starts = 0;
	const engine = (late) => ({
		open: ({ send }) => (data) => {
			starts++;
			send(wire.encode({ id: (data[0] << 8) | data[1], flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
			process.nextTick(() => { late.ms += 12; });
			return undefined;
		}
	});
	const s = await busy(engine, { water: 1 });
	s.far.send(many(200, fast));
	await ticks(1000);
	return { starts, timers: s.clock.pending() };
}, { starts: 2, timers: 1 });

row("8.10 the time a start took is no quiet gap: four single queries of 12 ms before the loop turns, one start, then the timer", async () => {
	let starts = 0;
	const s = await busy((late) => ({ open: () => () => { starts++; late.ms += 12; } }));
	for (let i = 0; i < 4; i++) {
		s.far.send(many(1, fast));
		await ticks(20);
	}
	return { starts, timers: s.clock.pending() };
}, { starts: 1, timers: 1 });

row("8.10 the quiet gap is 10 ms: a query 9 ms after a full turn waits for the timer, one 10 ms after it starts at once", async () => {
	const after = async (ms) => {
		let starts = 0;
		const s = await busy(() => ({ open: () => () => void starts++ }));
		s.far.send(many(64, fast));
		await settle(3);
		s.late.ms += ms;
		s.far.send(many(1, fast));
		await settle(3);
		return { starts, timers: s.clock.pending() };
	};
	return { nine: await after(9), ten: await after(10) };
}, { nine: { starts: 64, timers: 1 }, ten: { starts: 65, timers: 0 } });

row("8.5 the client ends with a slow question open on a stream that is not half-open: the late answer arrives, then the stream ends", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses, peer: { allowHalfOpen: false } });
	s.far.send(many(1, slow));
	await until(() => h.calls.length === 1);
	s.far.end();
	await settle();
	const before = { ended: s.far.state.ended, destroyed: s.far.state.destroyed };
	await drain(h, s, () => s.far.state.ended);
	return { before, replies: s.far.count(), dropped: s.counters().dropped.send, atEnd: s.far.state.atEnd };
}, { before: { ended: false, destroyed: false }, replies: 1, dropped: 0, atEnd: 1 });

/** A session on a plain stream that has no listener of its own, over a real engine. */
async function bare(stream) {
	const env = await makeEnv({ policy: OPEN });
	const session = createSession({ stream, from: from(50), to: TO, listener: "lan", engine: env.engine, wire, policy: () => readPolicy(OPEN), timers: env.clock.timers, clock: env.clock });
	return { env, session };
}
const plain = () => new Duplex({ read() {}, write: (chunk, encoding, callback) => callback() });

row("P3 an error on the stream after the session let go is not an uncaught exception, also when the stream has no listener of its own", async () => {
	const stream = plain();
	const { session } = await bare(stream);
	const failures = [];
	const onException = (error) => failures.push(String(error));
	process.on("uncaughtException", onException);
	try {
		session.close();
		await settle();
		stream.emit("error", new Error("late"));
		await settle();
	} finally {
		process.off("uncaughtException", onException);
	}
	return { failures, size: session.size() };
}, { failures: [], size: { unanswered: 0, list: 0, timers: 0, stream: false } });

row("P3 a stream whose allowHalfOpen can't be set still gets a session that answers", async () => {
	const stream = plain();
	Object.defineProperty(stream, "allowHalfOpen", {
		get: () => false,
		set() {
			throw new Error("read only");
		}
	});
	const written = [];
	stream.write = (chunk) => (written.push(Buffer.from(chunk)), true);
	await bare(stream);
	stream.push(Buffer.from(framed({ id: 4, name: "www.example.com." })));
	await until(() => written.length === 1);
	return { replies: written.length, id: (written[0][2] << 8) | written[0][3] };
}, { replies: 1, id: 4 });

row("P3 a stream whose read() throws: the session does not throw out of the event, and a later close lets go", async () => {
	const stream = plain();
	const read = stream.read.bind(stream);
	// the stream's own read(0) goes through; the session's read() with no argument throws
	stream.read = (...args) => {
		if (args.length === 0) throw new Error("read failed");
		return read(...args);
	};
	const { session } = await bare(stream);
	const failures = [];
	const onException = (error) => failures.push(String(error));
	process.on("uncaughtException", onException);
	try {
		stream.push(Buffer.from(framed({ id: 4, name: "www.example.com." })));
		await settle();
		session.close();
		await settle();
	} finally {
		process.off("uncaughtException", onException);
	}
	return { failures, size: session.size() };
}, { failures: [], size: { unanswered: 0, list: 0, timers: 0, stream: false } });

row("P9 close() destroys the stream, drops the list and leaves nothing behind", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(many(100, slow));
	await until(() => h.calls.length === 64);
	s.session.close();
	await until(() => s.far.state.closed);
	h.releaseAll();
	await settle();
	return { destroyed: s.far.state.destroyed, size: s.session.size(), timers: s.clock.pending(), queries: s.counters().queries.tcp };
}, { destroyed: true, size: { unanswered: 0, list: 0, timers: 0, stream: false }, timers: 0, queries: 64 });

row("8.8 a keepalive option over TCP gets timeout 100 (10 s); over UDP the reply has no such option", async () => {
	const s = await sessionEnv({ policy: OPEN });
	const query = (id) => ({ id, edns: edns({ options: [{ code: 11, timeout: null }] }) });
	s.far.send(framed(query(1)));
	await until(() => s.far.count() === 1);
	const tcp = s.far.replies()[0].edns.options.map((o) => [o.code, o.timeout ?? null]);
	const reply = await s.env.udp().ask(wire.decode(bytesOf(query(2))), { address: "10.0.10.50", port: 40000 });
	return { tcp, udp: reply.edns.options.map((o) => o.code) };
}, { tcp: [[11, 100]], udp: [] });

row("8.9 a 60,000-octet answer arrives whole, TC=0", async () => {
	const s = await sessionEnv({ policy: OPEN, zones: bigZones() });
	s.far.send(framed({ id: 9, name: "big.example.com.", edns: edns() }));
	await until(() => s.far.count() === 1);
	const r = s.far.replies()[0];
	const octets = s.far.written[0].length - 2;
	return { tc: r.flags.tc, answers: r.answers.length, large: octets > 59_000 && octets <= 65_535, oneWrite: s.far.state.writes === 1 };
}, { tc: false, answers: 3750, large: true, oneWrite: true });

row("8.10 1,680 stored answers in one chunk: at most 64 per turn, and another session's query is answered in between", async () => {
	const order = [];
	const a = await sessionEnv({ policy: OPEN, peer: { mark: () => order.push("A") } });
	await a.env.udp().ask(wire.decode(bytesOf({ id: 1 })), { address: "10.0.10.50", port: 40000 });
	const b = await sessionEnv({ env: a.env, last: 51, peer: { mark: () => order.push("B") } });
	const marks = [];
	const set = a.clock.timers.set;
	a.clock.timers.set = (fn, ms) => {
		if (ms === 0) marks.push(a.far.count());
		return set.call(a.clock.timers, fn, ms);
	};
	a.far.send(many(1680, fast));
	await until(() => a.far.count() === 64);
	await settle();
	const first = a.far.count();
	b.far.send(framed({ id: 9000 }));
	await until(() => b.far.count() === 1);
	const sinceA = a.far.count();
	a.clock.advance(0);
	await settle();
	const all = [0, ...marks, a.far.count()];
	const perTurn = all.slice(1).map((n, i) => n - all[i]);
	return { first, bAt: order.indexOf("B"), sinceA, perTurn: Math.max(...perTurn), total: a.far.count(), turns: perTurn.length, different: new Set(a.far.ids()).size };
}, { first: 64, bAt: 64, sinceA: 64, perTurn: 64, total: 1680, turns: 27, different: 1680 });

// ---- the points of the brief ----

row("P1 the session reads from the stream only while its list is empty: octets sent while the list holds messages stay in the stream", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(many(100, slow));
	await until(() => h.calls.length === 64);
	await settle();
	const second = many(10, (i) => slow(1000 + i));
	s.far.send(second);
	await settle();
	const waiting = { list: s.session.size().list, stillInStream: s.far.stream.readableLength === second.length };
	await drain(h, s, () => s.far.count() === 110);
	return { waiting, replies: s.far.count(), different: new Set(s.far.ids()).size };
}, { waiting: { list: 36, stillInStream: true }, replies: 110, different: 110 });

const ends = [
	["the client ends with a full list", async (s, h) => {
		s.far.send(many(80, slow));
		await until(() => h.calls.length === 64);
		s.far.end();
		await drain(h, s, () => s.far.state.ended);
	}],
	["the client ends in the middle of a message", async (s) => {
		s.far.send(joined([framed({ id: 1 }), [0x00, 0x30, 0x01]]));
		await until(() => s.far.count() === 1);
		s.far.end();
		await until(() => s.far.state.ended);
	}],
	["the client ends while the session has paused for a drain", async (s, h) => {
		s.far.send(many(5, slow));
		await until(() => h.calls.length === 5);
		h.releaseAll();
		await until(() => s.far.state.writes >= 1);
		s.far.end();
		for (let i = 0; i < 200 && !s.far.state.ended; i++) {
			s.far.release();
			await tick();
		}
	}, { hold: true }],
	["the client ends before a late answer", async (s, h) => {
		s.far.send(many(3, slow));
		await until(() => h.calls.length === 3);
		s.far.end();
		await settle();
		h.releaseAll();
		await until(() => s.far.state.ended);
	}],
	["the stream is destroyed with a partial message", async (s) => {
		s.far.send([0x00, 0x30, 0x01]);
		await settle();
		s.far.stream.destroy();
		await until(() => s.far.state.closed);
	}],
	["the stream is destroyed with an error", async (s, h) => {
		s.far.send(many(10, slow));
		await until(() => h.calls.length === 10);
		s.far.stream.destroy(new Error("reset"));
		await until(() => s.far.state.closed);
		h.releaseAll();
		await settle();
	}],
	["the stream is destroyed while the turn timer is set", async (s) => {
		s.far.send(many(100, fast));
		await until(() => s.far.count() === 64);
		s.far.stream.destroy();
		await until(() => s.far.state.closed);
	}]
];
for (const [title, act, peerOptions = {}] of ends) {
	row(`P3 ${title}: no unhandled error, no timer left, no stream kept`, async () => {
		const failures = [];
		const onRejection = (reason) => failures.push(String(reason));
		const onException = (error) => failures.push(String(error));
		process.on("unhandledRejection", onRejection);
		process.on("uncaughtException", onException);
		try {
			const h = held();
			const s = await sessionEnv({ policy: OPEN, misses: h.misses, peer: peerOptions });
			await act(s, h);
			h.releaseAll();
			await settle();
			// what is left now, before any time passes: a timer that is still armed would fire later
			const left = s.clock.pending();
			s.clock.advance(120_000);
			await settle();
			return { failures, timers: left, size: s.session.size() };
		} finally {
			process.off("unhandledRejection", onRejection);
			process.off("uncaughtException", onException);
		}
	}, { failures: [], timers: 0, size: { unanswered: 0, list: 0, timers: 0, stream: false } });
}

row("P6 bad framing: the largest message and a length cut between two chunks reach the engine, and the connection goes on", async () => {
	const s = await sessionEnv({ policy: OPEN });
	const largest = new Uint8Array(65_535);
	s.far.send(framed({ id: 1 }));
	await until(() => s.far.count() === 1);
	s.far.send(joined([[0xff, 0xff], largest.subarray(0, 100)]));
	await settle();
	s.far.send(largest.subarray(100));
	await until(() => s.counters().queries.tcp === 2);
	s.far.send(framed({ id: 2 }).subarray(0, 1));
	await settle();
	s.far.send(framed({ id: 2 }).subarray(1));
	await until(() => s.far.ids().includes(2));
	return { queries: s.counters().queries.tcp, malformed: s.counters().dropped.malformed, answeredIds: s.far.ids().filter((id) => id === 1 || id === 2), destroyed: s.far.state.destroyed, size: s.session.size().list };
}, { queries: 3, malformed: 0, answeredIds: [1, 2], destroyed: false, size: 0 });

for (const [title, bytes] of [["length 0", [0, 0]], ["5 octets", [0, 5, 1, 2, 3, 4, 5]]]) {
	row(`P6 bad framing: a message of ${title} is counted malformed once, and the stream is destroyed with the list empty`, async () => {
		const h = held();
		const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 4 } }, misses: h.misses });
		// two slow queries are started; the next chunk has three more, the short message and a query: only the short one reaches the engine
		s.far.send(many(2, slow));
		await until(() => h.calls.length === 2);
		s.far.send(joined([many(3, slow), bytes, framed({ id: 9 })]));
		await until(() => s.far.state.destroyed);
		h.releaseAll();
		await settle();
		return { queries: s.counters().queries.tcp, malformed: s.counters().dropped.malformed, destroyed: s.far.state.destroyed, size: s.session.size(), ids: s.far.ids() };
	}, { queries: 3, malformed: 1, destroyed: true, size: { unanswered: 0, list: 0, timers: 0, stream: false }, ids: [] });
}

row("P6 a 64 KB chunk of zero-length messages behind 70 queries: one malformed counted, the stream destroyed, nothing is left on the list", async () => {
	const h = held();
	const s = await sessionEnv({ policy: OPEN, misses: h.misses });
	s.far.send(joined([many(70, slow), Buffer.alloc(65_520 - 8)]));
	await until(() => s.far.state.destroyed);
	await settle();
	return { malformed: s.counters().dropped.malformed, queries: s.counters().queries.tcp, destroyed: s.far.state.destroyed, list: s.session.size().list };
}, { malformed: 1, queries: 1, destroyed: true, list: 0 });

row("P7 a receive that throws, or rejects, gives its slot back and the connection goes on", async () => {
	const out = [];
	for (const mode of ["throw", "reject"]) {
		const sent = [];
		const engine = {
			open: ({ send }) => (data) => {
				const id = (data[0] << 8) | data[1];
				if (id === 1) {
					if (mode === "throw") throw new Error("bad");
					return Promise.reject(new Error("bad"));
				}
				send(wire.encode({ id, flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] }), null, null);
				sent.push(id);
				return undefined;
			}
		};
		const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 1 } }, fake: engine });
		s.far.send(many(3, (i) => bytesOf({ id: i })));
		await until(() => s.far.count() === 2);
		out.push({ mode, ids: s.far.ids(), unanswered: s.session.size().unanswered, destroyed: s.far.state.destroyed });
	}
	return out;
}, [{ mode: "throw", ids: [2, 3], unanswered: 0, destroyed: false }, { mode: "reject", ids: [2, 3], unanswered: 0, destroyed: false }]);

row("P8 the policy is read when it is needed: a changed pipeline takes effect on a session that is running", async () => {
	const h = held();
	const s = await sessionEnv({ policy: { rrl: { rate: 0 }, tcp: { pipeline: 2 } }, misses: h.misses });
	s.far.send(many(10, slow));
	await until(() => h.calls.length === 2);
	s.settings.current = readPolicy({ rrl: { rate: 0 }, tcp: { pipeline: 3 } });
	h.releaseOne();
	await until(() => h.calls.length === 3);
	return { calls: h.calls.length };
}, { calls: 3 });

row("P8 a changed idle time: the partial message is destroyed after the new time", async () => {
	const s = await sessionEnv({ policy: OPEN });
	s.settings.current = readPolicy({ rrl: { rate: 0 }, tcp: { idle: 2000 } });
	s.far.send([0x00, 0x30, 0x01]);
	await settle();
	s.clock.advance(1999);
	await settle();
	const early = s.far.state.destroyed;
	s.clock.advance(1);
	await until(() => s.far.state.destroyed);
	return { early, late: s.far.state.destroyed };
}, { early: false, late: true });

row("P5 send answers false once the stream is destroyed, and true when write() returned false", async () => {
	const sends = [];
	let accept = null;
	const engine = { open: ({ send }) => { accept = send; return () => undefined; } };
	const s = await sessionEnv({ policy: OPEN, fake: engine, peer: { hold: true } });
	const reply = wire.encode({ id: 5, flags: { qr: true, opcode: 0 }, rcode: 0, questions: [] });
	sends.push(accept(reply, null, null));
	sends.push(accept(reply, null, null));
	// a message the length prefix cannot hold is not sent
	sends.push(accept(new Uint8Array(65_536), null, null));
	s.far.stream.destroy();
	await until(() => s.far.state.closed);
	sends.push(accept(reply, null, null));
	return { sends, writes: s.far.state.writes };
}, { sends: [true, true, false, false], writes: 1 });
