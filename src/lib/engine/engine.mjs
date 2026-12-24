/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/engine.mjs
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
 * @fileoverview The engine (CLDMV/digby#13, slice S6): the octets of one query in, the octets of one reply out, and nothing else. It
 * joins the parts built before it: the snapshots' index, the zone lookup and answers, the reply encoder, the cache, the rate limiter,
 * the cookies and the counters. It opens no socket and starts no listener. A channel is `open({ listener, transport, send })`, which
 * answers a function `receive(data, from, to)`; `send` is called once for each reply, before `receive` returns when the answer needs
 * no call to a server (section 3.2).
 *
 * Misses are a stand-in in this slice: every question that has to leave the zones is answered SERVFAIL with extended error 14. The
 * stand-in has the shape of `miss.mjs` (section 8.2), so joining the real one changes only where `misses` comes from.
 */

import { parseAddress } from "./address.mjs";
import { answer, resume } from "./answer.mjs";
import { createBodies } from "./bodies.mjs";
import { cacheKey, createCache } from "./cache.mjs";
import { setWire } from "./codec.mjs";
import { createCookies } from "./cookie.mjs";
import { extendedText } from "./extended.mjs";
import { createLimiter } from "./limiter.mjs";
import { fold } from "./names.mjs";
import { readPolicy } from "./policy.mjs";
import { createReply } from "./reply.mjs";
import { copyStats, createStats } from "./stats.mjs";
import { address as zoneAddress, stops } from "./zone.mjs";

const NOERROR = 0;
const FORMERR = 1;
const SERVFAIL = 2;
const NOTIMP = 4;
const REFUSED = 5;
const NOTAUTH = 9;
const BADVERS = 16;
const BADCOOKIE = 23;
const CLASS_IN = 1;
const TYPE_OPT = 41;
const TYPE_TSIG = 250;
const TYPE_IXFR = 251;
const TYPE_AXFR = 252;
const TYPE_ANY = 255;
const OPTION_COOKIE = 10;
const OPTION_KEEPALIVE = 11;
const COOKIE_OCTETS = 24;
const MAX_CLIENTS = 4096;

/**
 * The text of a parsed address, so one address has one text: dotted decimal for 4 octets, eight lowercase hex groups for 16.
 * @param {Uint8Array} octets
 * @returns {string}
 */
function textOf(octets) {
	if (octets.length === 4) return octets.join(".");
	const groups = [];
	for (let i = 0; i < 16; i += 2) groups.push(((octets[i] << 8) | octets[i + 1]).toString(16));
	return groups.join(":");
}
const MAX_RESTARTS = 3;

/**
 * The octets of a query that a waiting query keeps: the header and the question, when the name of the question has no pointer in it
 * and lies inside the octets; else the header alone, and the reply encodes the question from the decoded one. It is a copy in an array of its own (`slice` of a Buffer is a view), so
 * the rest of the packet and the buffer it came in can go.
 * @param {Uint8Array} data - at least 12 octets
 * @returns {Uint8Array}
 */
function kept(data) {
	let at = 12;
	for (;;) {
		// a name that runs past the octets is one the decoder refused, so no waiting query has one; this only keeps a misread name from looping
		/* v8 ignore next */
		if (at >= data.length) return new Uint8Array(data.subarray(0, 12));
		const len = data[at];
		if (len === 0) return new Uint8Array(data.subarray(0, Math.min(data.length, at + 5)));
		if ((len & 0xc0) !== 0) return new Uint8Array(data.subarray(0, 12));
		at += len + 1;
	}
}

/** The types and classes no question can be about: TKEY, TSIG's neighbours MAILB and MAILA (row 13). */
const NOT_IMPLEMENTED = new Set([249, 250, 253, 254]);
const NOT_READY = Object.freeze({ code: 14 });
const ERROR_NAME = "";

/** What the misses stand-in answers: S5's shape for a call that could not be made. */
const NOT_READY_ANSWER = Object.freeze({ status: "failed", error: Object.freeze({ code: 14 }), reason: "not-ready", code: null, message: null, cached: null });

/**
 * The stand-in for `miss.mjs` until S7: every fetch fails with "not ready", and there is nothing to flush or close.
 * @returns {{ fetch: Function, flush: Function, configure: Function, size: Function, close: Function }}
 */
function standIn() {
	return {
		fetch: () => Promise.resolve(NOT_READY_ANSWER),
		flush: () => ({ displaced: 0 }),
		configure() {},
		size: () => ({ calls: 0, open: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0 }),
		close() {}
	};
}

/**
 * @param {string} message
 * @param {string} field
 * @returns {Error}
 */
function refuse(message, field) {
	return Object.assign(new TypeError(message), { code: "BAD_ARGUMENT", field });
}

/**
 * Make an engine.
 * @param {object} args
 * @param {object} args.wire - the wire extension's surface
 * @param {() => { views: object|null, zones: object|null }} args.snapshots - the current pointers; either may be null
 * @param {Function|null} [args.resolve] - the resolver seam (section 3.3); not used until S7
 * @param {object} [args.policy] - policy values, as `readPolicy` takes them
 * @param {{ now: () => number, wall: () => number }} args.clock
 * @param {{ set: Function, clear: Function }} [args.timers]
 * @param {(n: number) => Uint8Array} args.random
 * @param {object} [args.log]
 * @param {object} [args.misses] - replaces the stand-in, for tests
 * @param {(stats: object) => object} [args.bodies] - makes the store of bodies for a generation, for tests that watch it
 * @returns {{ open: Function, configure: Function, status: Function, cache: { flush: Function, dump: Function }, close: Function }}
 */
export function createEngine({ wire, snapshots, resolve = null, policy, clock, timers, random, log, misses: injected, bodies: makeBodies = (counters) => createBodies({ stats: counters }) } = {}) {
	if (wire === null || typeof wire !== "object") throw refuse("createEngine needs the wire surface", "wire");
	if (typeof snapshots !== "function") throw refuse("createEngine needs a snapshots function", "snapshots");
	if (typeof clock?.now !== "function" || typeof clock?.wall !== "function") throw refuse("createEngine needs a clock with now and wall", "clock");
	if (typeof random !== "function") throw refuse("createEngine needs a random function", "random");
	setWire(wire);

	let current = readPolicy(policy ?? {});
	const stats = createStats();
	const reply = createReply({ wire, stats });
	const limiter = createLimiter({ clock, policy: current });
	const cookies = createCookies({ random, clock });
	const cache = createCache({ clock, policy: current, reply, format: wire.record.format, stats });
	const misses = injected ?? standIn();
	void resolve;
	void timers;
	void log;

	let generation = null;
	let closed = false;

	/** What the limiter is handed, reused because it reads both at once and keeps neither. */
	const limitArg = { kind: "", name: "" };
	const takeArg = { address: null, limit: limitArg, internal: false, cookie: "none", transport: "udp" };

	/**
	 * The generation of now (section 4.4). Both pointers are read; if either differs from the generation's, a new one starts and the
	 * old store of bodies is dropped.
	 * @returns {{ views: object|null, zones: object|null, bodies: object, clients: Map<string, object> }}
	 */
	function now() {
		const pair = snapshots();
		const views = pair?.views ?? null;
		const zones = pair?.zones ?? null;
		let g = generation;
		if (g === null || g.views !== views || g.zones !== zones) {
			if (g !== null) g.bodies.drop();
			g = generation = { views, zones, bodies: makeBodies(stats), clients: new Map() };
		}
		return g;
	}

	/**
	 * Classify a client, once for each address and listener in a generation.
	 * @param {object} g
	 * @param {string} text
	 * @param {string|null} listener
	 * @returns {object} `{ view, recursion, internal, isLan }`
	 */
	function classify(g, text, listener) {
		const key = listener === null ? text : `${text}|${listener}`;
		let client = g.clients.get(key);
		if (client !== undefined) return client;
		client = g.views.classify(text, listener);
		if (client === null || typeof client !== "object" || typeof client.view !== "string") {
			throw Object.assign(new Error("classify gave no view"), { code: "BAD_CLASSIFY" });
		}
		if (g.clients.size >= MAX_CLIENTS) g.clients.delete(g.clients.keys().next().value);
		g.clients.set(key, client);
		return client;
	}

	/**
	 * Send one reply and count it.
	 * @param {object} q
	 * @param {Uint8Array} bytes
	 * @param {number} rcode - the whole rcode, extended bits included
	 * @param {string} source
	 * @param {boolean} counted - whether the rcode and source describe data that was sent (a slip's don't)
	 */
	function deliver(q, bytes, rcode, source, counted) {
		let sent;
		q.sent = true;
		if (closed) return;
		try {
			sent = q.channel.send(bytes, q.from, q.to);
		} catch {
			stats.fault++;
			sent = false;
		}
		if (sent === false) {
			stats.dropped.send++;
			return;
		}
		stats.replies[q.channel.transport]++;
		if (!counted) return;
		stats.rcode[rcode] = (stats.rcode[rcode] ?? 0) + 1;
		stats.source[source]++;
	}

	/**
	 * The limiter's word on a reply.
	 * @param {object} q
	 * @param {{ kind: string, name: string }} limit
	 * @param {boolean} internal
	 * @returns {"pass"|"drop"|"slip"}
	 */
	function limited(q, limit, internal) {
		if (q.channel.transport !== "udp") return "pass";
		limitArg.kind = limit.kind;
		limitArg.name = fold(limit.name ?? "");
		takeArg.address = q.addr;
		takeArg.internal = internal;
		takeArg.cookie = q.verdict;
		takeArg.transport = "udp";
		return limiter.take(takeArg);
	}

	/**
	 * The OPT record for a reply, or null when the query had none.
	 * @param {object} q
	 * @param {{ code: number, text?: string }|null} error
	 * @param {number} extended
	 * @returns {Uint8Array|null}
	 */
	function tailFor(q, error, extended) {
		if (q.edns === null) return null;
		// the one place a code gets its text; a code the table does not know keeps the text it came with
		if (error) error = { code: error.code, text: extendedText(error.code) ?? error.text ?? "" };
		return reply.tail({
			dnssec: q.dnssec,
			cookie: q.cookieOut !== null,
			keepalive: q.keepalive && q.channel.transport === "tcp" ? Math.floor(current.tcp.idle / 100) : null,
			error,
			extended,
			size: current.edns.size
		});
	}

	/** A reply with a header and an OPT record and no question (rows 6 to 8, with no question in the query). */
	function bareWithTail(q, rcode, flags, tail, tc) {
		const bare = reply.error({ query: q.data, header: q.header, question: null, rcode, flags, tc });
		const out = new Uint8Array(12 + tail.length);
		out.set(bare);
		out.set(tail, 12);
		out[11] = 1;
		if (q.cookieOut !== null) out.set(q.cookieOut, out.length - COOKIE_OCTETS);
		return out;
	}

	/**
	 * An error reply that carries no records: through the limiter as kind `error`, then built from the query's own octets.
	 * @param {object} q
	 * @param {number} rcode - the whole rcode
	 * @param {object} [how]
	 * @param {boolean} [how.question] - whether the question is echoed
	 * @param {boolean} [how.tail] - whether an OPT record goes with it (only when the query had one)
	 * @param {{ code: number, text?: string }|null} [how.error]
	 * @param {object|null} [how.client]
	 */
	function sendError(q, rcode, { question = true, tail = true, error = null, client = null } = {}) {
		const verdict = limited(q, { kind: "error", name: ERROR_NAME }, client?.internal === true);
		if (verdict === "drop") {
			stats.dropped.limited++;
			return;
		}
		const slip = verdict === "slip";
		const flags = { ra: client?.recursion === true };
		const echo = question ? (q.message?.questions[0] ?? null) : null;
		const opt = tail ? tailFor(q, error, rcode >> 4) : null;
		let bytes;
		if (echo === null && opt !== null) bytes = bareWithTail(q, rcode, flags, opt, slip);
		else bytes = reply.error({ query: q.data, header: q.header, question: echo, rcode, flags, tail: opt, cookie: q.cookieOut, tc: slip });
		if (slip) stats.truncated.limited++;
		deliver(q, bytes, rcode, "none", !slip);
	}

	/** SERVFAIL for a query that could not be answered, with extended error 14 when asked. */
	function servfail(q, client, error) {
		sendError(q, SERVFAIL, { error, client });
	}

	/**
	 * A body for an answer too large to encode, or one that could not be encoded: SERVFAIL, no records (section 7.3).
	 * @param {object} question
	 * @param {object} result
	 * @returns {object}
	 */
	function servfailBody(question, result) {
		return reply.body(question, {
			rcode: SERVFAIL,
			aa: false,
			ad: false,
			answers: [],
			authorities: [],
			additionals: [],
			error: null,
			limit: result.limit,
			source: "none"
		});
	}

	/**
	 * Put a made answer into octets, and keep it when the zones made all of it.
	 * @param {object} g
	 * @param {string} key
	 * @param {object} question
	 * @param {object} result
	 * @param {boolean} store
	 * @returns {object} the body
	 */
	function encodeBody(g, key, question, result, store) {
		let body;
		try {
			body = reply.body(question, result);
		} catch {
			stats.fault++;
			body = null;
		}
		if (body === null) body = servfailBody(question, result);
		if (store && result.keep) g.bodies.set(key, body, result.keep);
		return body;
	}

	const hasRecords = (result) => result.answers.length + result.authorities.length + result.additionals.length > 0;

	/**
	 * Limit, build and send the answer to a question, from a stored body or a result.
	 * @param {object} q
	 * @param {object} g
	 * @param {object} client
	 * @param {string} key
	 * @param {object} question - folded name
	 * @param {object|null} stored - a body found in the store
	 * @param {object|null} result - what `answer` made, when nothing was stored
	 * @param {boolean} store - whether a body made here may be kept
	 */
	function finish(q, g, client, key, question, stored, result, store) {
		const src = stored ?? result;
		const verdict = limited(q, src.limit, client.internal === true);
		if (verdict === "drop") {
			stats.dropped.limited++;
			return;
		}
		const flags = { ra: client.recursion === true, ad: false, cd: false };
		const first = q.message.questions[0];
		if (verdict === "slip") {
			stats.truncated.limited++;
			const bytes = reply.error({ query: q.data, header: q.header, question: first, rcode: src.rcode, flags, tail: tailFor(q, null, 0), cookie: q.cookieOut, tc: true });
			if (src.aa) bytes[2] |= 0x04;
			deliver(q, bytes, src.rcode, src.source, false);
			return;
		}
		let body = stored;
		if (body === null && !(!hasRecords(result) && (result.rcode === SERVFAIL || result.rcode === REFUSED))) body = encodeBody(g, key, question, result, store);
		const rcode = body === null ? result.rcode : body.rcode;
		const error = body === null ? result.error : body.error;
		const source = rcode === SERVFAIL ? "none" : src.source;
		const tail = tailFor(q, error && rcode !== REFUSED ? error : null, 0);
		let bytes;
		if (body === null) {
			bytes = reply.error({ query: q.data, header: q.header, question: first, rcode, flags, tail, cookie: q.cookieOut });
		} else {
			flags.ad = body.ad === true && (q.dnssec || q.adQuery);
			flags.cd = q.cdQuery && (source === "resolver" || source === "cache" || source === "stale");
			const limit = reply.limit({ transport: q.channel.transport, client: q.edns === null ? null : q.edns.udpSize, own: current.edns.size });
			bytes = reply.join({ query: q.data, header: q.header, body, tail, cookie: q.cookieOut, flags, limit }).bytes;
		}
		deliver(q, bytes, rcode, source, true);
	}

	/**
	 * The options `answer` and `resume` read.
	 * @param {object} q
	 * @returns {object}
	 */
	function optionsOf(q) {
		return {
			transport: q.channel.transport,
			recurse: q.header.rd,
			dnssec: { wanted: q.dnssec, unchecked: q.cdQuery },
			minimal: current.any.minimal,
			stats,
			failure: current.cache.failure
		};
	}

	/**
	 * What a waiting query keeps (section 3): the transport, `from` and `to`, the header, the EDNS version, size and DO, the keepalive
	 * and cookie, whether there was a TSIG record, the question and the deadline. `data` and the decoded message are dropped before the
	 * first wait; the header and question octets stay as a copy.
	 * @param {object} q
	 */
	function shrink(q) {
		const { message, edns } = q;
		if (message === null) return;
		const last = message.additionals.length === 0 ? null : message.additionals[message.additionals.length - 1];
		const first = message.questions[0];
		q.data = kept(q.data);
		q.edns = edns === null ? null : { version: edns.version, udpSize: edns.udpSize, dnssecOk: edns.dnssecOk, options: [] };
		q.message = {
			questions: first === undefined ? [] : [{ name: first.name, type: first.type, class: first.class }],
			additionals: last !== null && last.type === TYPE_TSIG ? [{ type: TYPE_TSIG }] : [],
			edns: q.edns
		};
	}

	/**
	 * A question that has to leave the zones. Without RD it is REFUSED here, and nothing is asked (section 5; the cache is S7's). With
	 * RD it goes to the misses, and what comes back is answered like any other result.
	 * @param {object} q
	 * @param {object} g
	 * @param {object} client
	 * @param {string} key
	 * @param {object} question
	 * @param {object} result - with `pending`
	 * @returns {Promise<void>|undefined}
	 */
	function leave(q, g, client, key, question, result, attempt) {
		if (q.header.rd !== true) {
			const refused = { ...result, rcode: REFUSED, ad: false, error: null, limit: { kind: "error", name: ERROR_NAME }, keep: null, pending: null };
			finish(q, g, client, key, question, null, refused, false);
			return undefined;
		}
		const { pending } = result;
		const options = optionsOf(q);
		const index = g.zones;
		shrink(q);
		return misses
			.fetch({
				key: cacheKey({ view: client.view, lan: client.isLan, route: pending.route?.id ?? null, dnssec: q.dnssec, unchecked: q.cdQuery, type: question.type, name: pending.question.name }),
				question: pending.question,
				route: pending.route,
				client: { view: client.view, isLan: client.isLan, internal: client.internal === true, address: textOf(q.addr) },
				strict: index.strict,
				zones: index,
				dnssec: options.dnssec,
				deadline: q.deadline ?? (q.deadline = clock.now() + current.pending.deadline),
				stop: (name) => stops(index, name, { lan: client.isLan, route: pending.route, type: question.type, stats }),
				address: (host, from) => zoneAddress(index, client, host, from, stats),
				isolated: false
			})
			.then((out) => {
				// a privacy change came in while this waited: the query starts again under the zones of now (section 4.4)
				const later = now();
				if (later !== g && (later.zones === null || later.views === null || later.zones.strict !== index.strict)) return route(q, later, attempt + 1);
				let made;
				if (out?.status === "failed") {
					if (pending.proof || pending.reply) made = resume(g, client, result, null, options);
					else made = { ...result, rcode: SERVFAIL, aa: false, ad: false, answers: [], authorities: [], additionals: [], error: out.error ? { code: out.error.code, text: out.error.text ?? "" } : null, limit: { kind: "error", name: ERROR_NAME }, keep: null, pending: null, source: "none" };
				} else {
					// S7 handles "ok", "stale" and "busy"; until then they are a fault in the stand-in
					stats.fault++;
					made = { ...result, rcode: SERVFAIL, aa: false, ad: false, answers: [], authorities: [], additionals: [], error: null, limit: { kind: "error", name: ERROR_NAME }, keep: null, pending: null, source: "none" };
				}
				if (made.pending) {
					stats.fault++;
					made = { ...made, rcode: SERVFAIL, aa: false, ad: false, answers: [], authorities: [], additionals: [], error: null, limit: { kind: "error", name: ERROR_NAME }, keep: null, pending: null, source: "none" };
				}
				finish(q, g, client, key, question, null, made, false);
				return undefined;
			});
	}

	/**
	 * Rows 4 to 14 of section 7.1, under one generation.
	 * @param {object} q
	 * @param {object} g
	 * @param {number} attempt - how many times the query has started again
	 * @returns {Promise<void>|undefined}
	 */
	function route(q, g, attempt) {
		const { message, edns } = q;
		q.client = null;
		if (g.views === null) return servfail(q, null, NOT_READY);
		let client;
		try {
			client = classify(g, q.from.address, q.channel.listener);
		} catch {
			stats.fault++;
			return servfail(q, null, g.zones === null ? NOT_READY : null);
		}
		q.client = client;
		if (g.zones === null || attempt > MAX_RESTARTS) return servfail(q, client, NOT_READY);
		if (edns !== null && edns.version > 0) return sendError(q, BADVERS, { client });
		const last = message.additionals.length === 0 ? null : message.additionals[message.additionals.length - 1];
		if (last !== null && last.type === TYPE_TSIG) return sendError(q, NOTAUTH, { client });
		const first = message.questions[0];
		if (first === undefined) {
			if (q.cookieOut !== null) {
				const rcode = q.verdict === "invalid" ? BADCOOKIE : NOERROR;
				const verdict = limited(q, { kind: "error", name: ERROR_NAME }, client.internal === true);
				if (verdict === "drop") {
					stats.dropped.limited++;
					return undefined;
				}
				const flags = { ra: client.recursion === true };
				const bytes = bareWithTail(q, rcode, flags, tailFor(q, null, rcode >> 4), verdict === "slip");
				if (verdict === "slip") stats.truncated.limited++;
				deliver(q, bytes, rcode, "none", verdict !== "slip");
				return undefined;
			}
			return sendError(q, FORMERR, { client });
		}
		if (first.class !== CLASS_IN) return sendError(q, REFUSED, { client });
		if (first.type === TYPE_AXFR || first.type === TYPE_IXFR) return sendError(q, REFUSED, { client });
		if (first.type === TYPE_OPT) return sendError(q, FORMERR, { client });
		if (NOT_IMPLEMENTED.has(first.type)) return sendError(q, NOTIMP, { client });

		const question = { name: fold(first.name), type: first.type, class: first.class };
		const rd = q.header.rd;
		const key = `${client.view}|${client.isLan ? 1 : 0}|${client.recursion === true && rd ? 1 : 0}|${q.dnssec ? 1 : 0}|${first.type}|${question.name}`;
		const stored = first.type === TYPE_ANY ? null : g.bodies.get(key);
		if (stored !== null) return finish(q, g, client, key, question, stored, null, false);
		const result = answer(g, client, question, optionsOf(q));
		if (result.pending !== null) return leave(q, g, client, key, question, result, attempt);
		return finish(q, g, client, key, question, null, result, true);
	}

	/**
	 * One query: rows 1 to 3 of section 7.1, the cookie, then the rows that need the snapshots.
	 * @param {object} q
	 * @returns {Promise<void>|undefined}
	 */
	function handle(q) {
		const { data, from } = q;
		stats.queries[q.channel.transport]++;
		if (!(data instanceof Uint8Array) || data.length < 12 || from === null || typeof from !== "object" || from.port === 0 || typeof from.address !== "string") {
			stats.dropped.malformed++;
			return undefined;
		}
		const word = (data[2] << 8) | data[3];
		if ((word & 0x8000) !== 0) {
			stats.dropped.response++;
			return undefined;
		}
		const addr = parseAddress(from.address);
		if (addr === null) {
			stats.dropped.malformed++;
			return undefined;
		}
		q.addr = addr;
		q.header = { id: (data[0] << 8) | data[1], opcode: (word >>> 11) & 0xf, rd: (word & 0x0100) !== 0 };
		if (q.header.opcode !== 0) return sendError(q, NOTIMP, { question: false, tail: false });
		let message;
		try {
			message = wire.decode(data);
		} catch (err) {
			if (wire.errors.is(err)) return sendError(q, FORMERR, { question: false, tail: false });
			throw err;
		}
		q.message = message;
		const edns = message.edns ?? null;
		q.edns = edns;
		q.dnssec = edns !== null && edns.dnssecOk === true;
		q.adQuery = message.flags.ad === true;
		q.cdQuery = message.flags.cd === true;
		if (edns !== null) {
			let option = null;
			for (const o of edns.options) {
				if (o.code === OPTION_COOKIE) option ??= o;
				else if (o.code === OPTION_KEEPALIVE) q.keepalive = true;
			}
			if (option !== null && current.cookie.enabled) {
				q.verdict = cookies.check({ client: option.client, server: option.server, address: addr });
				q.cookieOut = new Uint8Array(COOKIE_OCTETS);
				q.cookieOut.set(option.client, 0);
				q.cookieOut.set(cookies.make({ client: option.client, address: addr }), 8);
			}
		}
		if (current.cookie.enabled) stats.cookie[q.verdict]++;
		return route(q, now(), 0);
	}

	/** A query that threw: SERVFAIL with the header only, and a count. If that fails too, nothing is sent. */
	function failed(q) {
		stats.fault++;
		if (q.sent) return;
		try {
			const { data } = q;
			if (!(data instanceof Uint8Array) || data.length < 12 || (data[2] & 0x80) !== 0) return;
			const header = { id: (data[0] << 8) | data[1], opcode: (data[2] >>> 3) & 0xf, rd: (data[2] & 1) !== 0 };
			if (q.addr === null) return;
			const verdict = limited(q, { kind: "error", name: ERROR_NAME }, q.client?.internal === true);
			if (verdict === "drop") {
				stats.dropped.limited++;
				return;
			}
			const slip = verdict === "slip";
			if (slip) stats.truncated.limited++;
			deliver(q, reply.error({ query: data, header, question: null, rcode: SERVFAIL, flags: {}, tc: slip }), SERVFAIL, "none", !slip);
		} catch {
			// no reply can be made: the client asks again
		}
	}

	/**
	 * A channel: what the listener hands queries to (section 3.2).
	 * @param {object} args
	 * @param {string|null} args.listener
	 * @param {"udp"|"tcp"} args.transport
	 * @param {(bytes: Uint8Array, from: object, to: object) => boolean} args.send
	 * @returns {(data: Uint8Array, from: {address: string, port: number}, to: object) => Promise<void>|undefined}
	 */
	function open({ listener = null, transport, send } = {}) {
		if (transport !== "udp" && transport !== "tcp") throw refuse(`open needs a transport of "udp" or "tcp", got ${String(transport)}`, "transport");
		if (typeof send !== "function") throw refuse("open needs a send function", "send");
		const channel = { listener, transport, send };
		return function receive(data, from, to) {
			if (closed) return undefined;
			const q = { channel, data, from, to, sent: false, addr: null, client: null, header: null, message: null, edns: null, dnssec: false, adQuery: false, cdQuery: false, keepalive: false, verdict: "none", cookieOut: null, deadline: null };
			try {
				const out = handle(q);
				if (out === undefined) return undefined;
				return out.catch(() => failed(q));
			} catch {
				failed(q);
				return undefined;
			}
		};
	}

	/** Zone names that are failed or held, from the index. */
	function namesOf(index, what) {
		const out = [];
		if (index === null) return out;
		for (const [name, prepared] of index.zones) {
			if (what === "failed" ? prepared.closed === "failed" : prepared.held) out.push(name);
		}
		return out;
	}

	return {
		open,

		/**
		 * Replace the policy. It applies from the next query.
		 * @param {object} next - policy values
		 */
		configure(next) {
			const read = readPolicy(next ?? {});
			if (read.cookie.enabled !== current.cookie.enabled) cookies.reset();
			limiter.configure(read);
			cache.configure(read);
			misses.configure(read);
			current = read;
		},

		/** @returns {object} the state of the engine (section 12.4) */
		status() {
			const pair = snapshots();
			const views = pair?.views ?? null;
			const zones = pair?.zones ?? null;
			const bodies = (generation === null ? createBodies({ stats }) : generation.bodies).size();
			const open = misses.size();
			return {
				ready: views !== null && zones !== null,
				snapshots: {
					views: views === null ? null : { version: views.version ?? null },
					zones: zones === null ? null : { version: zones.version, count: zones.count.zones, disabled: zones.count.disabled, failed: namesOf(zones, "failed"), held: namesOf(zones, "held"), older: zones.older }
				},
				resolver: false,
				cache: { ...cache.size(), limit: current.cache.size },
				bodies,
				pending: { total: open.waiting, limit: current.pending.total },
				counters: copyStats(stats),
				listeners: []
			};
		},

		cache: {
			/** The calls in flight lose their place first, then the entries go (section 21.6). */
			flush(what = {}) {
				const { displaced } = misses.flush(what);
				const { removed } = cache.flush(what);
				return { removed, displaced };
			},
			dump: (page) => cache.dump(page)
		},

		/** Stop for good: nothing more is answered, and nothing is left held. */
		close() {
			closed = true;
			misses.close();
			cache.close();
			if (generation !== null) generation.bodies.drop();
		}
	};
}
