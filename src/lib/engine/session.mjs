/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/session.mjs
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
 * @fileoverview DNS over one stream, plain TCP or TLS (CLDMV/digby#13, section 7.7; CLDMV/digby#115). `createSession` runs a Node `Duplex` against an engine
 * channel: the stream's octets go through one framer, the messages wait in a list, and each is started only while fewer than
 * `tcp.pipeline` are unanswered and the last `write()` did not return false. The stream is read only while that list is empty,
 * so a connection holds one chunk of input and at most `tcp.pipeline` queries in flight. Replies are written as they finish,
 * each in one write with its 2-octet length. No socket, no `node:` import: the stream, the wire surface, the timers and the
 * clock are given.
 *
 * The session is told its transport and hands it to `engine.open`, which checks the name; the session never looks at it, and never
 * reads it off the port.
 *
 * Short messages: the first message under 12 octets (no DNS message is that short) goes to the engine, which counts it as malformed,
 * and then the stream is destroyed; queries still on the list go with it. What follows such a message can't be trusted, and a list of
 * empty messages would cost about 100 times their size.
 */

/** Messages started in one turn, answers included; the rest wait for `timers.set(next, 0)`. */
const TURN = 64;
/** The most milliseconds one turn may start messages for: 64 costly answers must not hold the thread. */
const SPAN = 10;
/** A DNS header. Nothing shorter is a message, so a stream that sends one is not speaking DNS. */
const HEADER = 12;
/** Used only when the policy has no `tcp` setting. */
const PIPELINE = 64;
const IDLE = 10_000;

/**
 * @param {object} args
 * @param {import("node:stream").Duplex} args.stream
 * @param {{ address: string, port: number }} args.from - the client
 * @param {{ address: string, port: number }} args.to - the listener's own address
 * @param {string|null} args.listener
 * @param {{ open: Function }} args.engine
 * @param {{ framer: { create: Function }, tcp: { frame: Function } }} args.wire
 * @param {object|(() => object)} args.policy - the policy, or a function that gives the current one; `tcp.pipeline` and `tcp.idle` are read each time they are needed
 * @param {{ set: Function, clear: Function }} args.timers
 * @param {{ now: () => number }} [args.clock] - for the time a partial message has used; `performance.now()` by default
 * @param {string} [args.transport] - what the engine counts and answers this connection as, a name `engine.open` knows; `"tcp"` by default, `"tls"` behind a TLS greeting
 * @returns {{ close: () => void, size: () => { unanswered: number, list: number, timers: number, stream: boolean } }}
 */
export function createSession({ stream, from, to, listener, engine, wire, policy, timers, clock = null, transport = "tcp" }) {
	const now = clock === null ? () => performance.now() : () => clock.now();
	const framer = wire.framer.create();
	const tcp = () => {
		const value = typeof policy === "function" ? policy() : policy;
		return value?.tcp ?? {};
	};
	const pipeline = () => tcp().pipeline ?? PIPELINE;
	const idle = () => tcp().idle ?? IDLE;

	/** @type {Uint8Array[]} */
	let list = [];
	let head = 0;
	let unanswered = 0;
	let blocked = false;
	let ended = false;
	let dead = false;
	let finished = false;
	let pumping = false;
	// messages started since the next-turn timer last ran; nothing else resets it, since several inputs or drains can come in one turn of the event loop
	let turn = 0;
	let turnStarted = 0;
	// when this session last did anything: a start ended (after `receive` returned) or an answer settled, so the time either took is not a
	// quiet gap. Only new input that finds the connection quiet for SPAN begins a turn without the timer; an answer or a drain never does.
	let lastStart = 0;
	let again = false;
	let nextTimer = null;
	// the partial message: octets received that no framed message has used yet
	let received = 0;
	let consumed = 0;
	let partial = false;
	let spent = 0;
	let since = null;
	let idleTimer = null;

	const receive = engine.open({ listener, transport, send });

	/** One reply: framed, one write. True when accepted, also when `write()` says the stream is full. */
	function send(bytes) {
		if (dead || stream === null) return false;
		try {
			if (stream.destroyed || !stream.writable) return false;
			const ok = stream.write(wire.tcp.frame(bytes));
			if (ok === false) {
				blocked = true;
				// reading has paused: the idle time of a partial message stands still from here
				syncTimer();
			}
			return true;
		} catch {
			return false;
		}
	}

	const listLength = () => list.length - head;
	const canStart = () => unanswered < pipeline() && !blocked;
	const reading = () => !ended && !dead && listLength() === 0 && canStart();

	/** The idle timer runs only while a partial message waits and the session reads. */
	function syncTimer() {
		const run = partial && reading();
		if (run && since === null) {
			since = now();
			idleTimer = timers.set(expire, Math.max(0, idle() - spent));
		} else if (!run && since !== null) {
			spent += now() - since;
			since = null;
			timers.clear(idleTimer);
			idleTimer = null;
		}
	}

	function expire() {
		idleTimer = null;
		since = null;
		const target = stream;
		teardown();
		if (target !== null) target.destroy();
	}

	/** Frame a chunk and put its messages on the list. */
	function ingest(chunk) {
		received += chunk.length;
		const frames = framer.push(chunk);
		for (const frame of frames) consumed += 2 + frame.length;
		const wasPartial = partial;
		partial = received - consumed > 0;
		// the time this message has used so far; a new message starts at zero
		if (since !== null) {
			spent += now() - since;
			timers.clear(idleTimer);
			idleTimer = null;
			since = null;
		}
		if (frames.length > 0 || !wasPartial) spent = 0;
		if (head > 0 && head === list.length) {
			list = [];
			head = 0;
		}
		for (const frame of frames) {
			if (frame.length < HEADER) {
				// the engine counts it as malformed; the rest of the stream can't be trusted. This one start ignores the pipeline and the turn: the stream is destroyed right after
				start(frame);
				return false;
			}
			list.push(frame);
		}
		return true;
	}

	function start(message) {
		unanswered++;
		let out;
		try {
			out = receive(message, from, to);
		} catch {
			out = undefined;
		}
		if (out !== undefined && out !== null && typeof out.then === "function") {
			out.then(settled, settled);
			return;
		}
		unanswered--;
	}

	function settled() {
		unanswered--;
		lastStart = now();
		if (!dead) pump();
	}

	function pump() {
		if (dead) return;
		// a stream that was destroyed starts nothing, whether or not its 'close' has come yet
		if (stream.destroyed) {
			teardown();
			return;
		}
		if (pumping) {
			again = true;
			return;
		}
		pumping = true;
		try {
			do {
				again = false;
				work();
			} while (again && !dead);
		} finally {
			pumping = false;
		}
		if (!dead) {
			syncTimer();
			if (ended && listLength() === 0 && unanswered === 0) finish();
		}
	}

	function work() {
		while (!dead) {
			if (listLength() > 0) {
				if (nextTimer !== null || !canStart()) break;
				if (turn === 0) turnStarted = now();
				if (turn >= TURN || (turn > 0 && now() - turnStarted >= SPAN)) {
					nextTimer = timers.set(() => {
						nextTimer = null;
						turn = 0;
						pump();
					}, 0);
					break;
				}
				const message = list[head];
				list[head++] = undefined;
				if (head === list.length) {
					list = [];
					head = 0;
				}
				turn++;
				start(message);
				lastStart = now();
				continue;
			}
			if (ended || !canStart()) break;
			let chunk;
			try {
				chunk = stream.read();
			} catch {
				chunk = null;
			}
			if (chunk === null) break;
			if (!ingest(chunk)) expire();
		}
	}

	function onReadable() {
		if (nextTimer === null && now() - lastStart >= SPAN) turn = 0;
		pump();
	}

	function onEnd() {
		ended = true;
		partial = false;
		pump();
	}

	function onDrain() {
		blocked = false;
		pump();
	}

	function onClose() {
		teardown();
	}

	/** An error: let go, and destroy the stream too, which a stream that does not destroy itself would not. */
	function onError() {
		const target = stream;
		teardown();
		if (target !== null) target.destroy();
	}

	/** The end of a session that was answered in full: end the stream and let go of it. */
	function finish() {
		if (finished) return;
		finished = true;
		const target = stream;
		teardown();
		try {
			if (target !== null && !target.destroyed && target.writable) target.end();
		} catch {
			// a stream that cannot end is already gone
		}
	}

	/** Let go of everything: the list, the timers, the listeners and the stream. */
	function teardown() {
		if (dead) return;
		dead = true;
		list = [];
		head = 0;
		if (nextTimer !== null) timers.clear(nextTimer);
		if (idleTimer !== null) timers.clear(idleTimer);
		nextTimer = null;
		idleTimer = null;
		since = null;
		const target = stream;
		stream = null;
		if (target !== null) {
			target.off("readable", onReadable);
			target.off("end", onEnd);
			target.off("drain", onDrain);
			target.off("close", onClose);
			target.off("error", onError);
			// an error after we let go is the stream's business, not an unhandled one
			if (target.listenerCount("error") === 0) target.on("error", noop);
		}
	}

	// the client may end its side first: its answers still go out (a socket that is not half-open would drop them)
	try {
		stream.allowHalfOpen = true;
	} catch {
		// a stream whose allowHalfOpen can't be set keeps its own setting; the transport is told to open sockets half-open
	}
	stream.on("readable", onReadable);
	stream.on("end", onEnd);
	stream.on("drain", onDrain);
	stream.on("close", onClose);
	stream.on("error", onError);
	pump();

	return {
		close() {
			const target = stream;
			teardown();
			if (target !== null) target.destroy();
		},
		size: () => ({ unanswered, list: listLength(), timers: (nextTimer === null ? 0 : 1) + (idleTimer === null ? 0 : 1), stream: stream !== null })
	};
}

function noop() {}
