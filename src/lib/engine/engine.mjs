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
 * Digby's own packets can come back to it. `own(bytes, from)` says of each query, before anything is done with it, whether it is
 * one of them: `true` drops it, and `"back"` (it came back over another server) is answered SERVFAIL, whatever it asks.
 *
 * A question that has to leave the zones goes to the cache and to `miss.mjs` (slice S7b). After every wait it runs again from the top,
 * with the snapshots, the client and the walk through the zones of that moment. A waiting query keeps only answers from outside, and
 * each is checked with `cache.check` and the zones of now before every use. So a reply is the one a new question would get at that
 * moment if the cache held those answers, and it is never made from two versions of the zones. There is no `await` between the start of a
 * run and the `send` or `fetch` that ends it.
 *
 * `lookup` (slice S10) is an administrator's question of what a device would be answered. It runs the same way as a packet, and
 * differs in what the query carries: `look` (whose eyes), counters and a reply maker whose numbers nobody reads, and `told`, which
 * takes what a packet would be sent. It leaves nothing behind: no limit, no count, no use of the memory, no call anybody joins.
 */

import { clientKey, listenerKey, parseAddress, textOf } from "./address.mjs";
import { answer, handedOut, resume, whole } from "./answer.mjs";
import { createAskers } from "./askers.mjs";
import { createBodies } from "./bodies.mjs";
import { cacheKey, createCache } from "./cache.mjs";
import { classified } from "./classified.mjs";
import { setWire } from "./codec.mjs";
import { createCookies } from "./cookie.mjs";
import { extended, extendedText } from "./extended.mjs";
import { createLimiter } from "./limiter.mjs";
import { createMiss } from "./miss.mjs";
import { fold } from "./names.mjs";
import { createNear } from "./near.mjs";
import { readPolicy } from "./policy.mjs";
import { createReply } from "./reply.mjs";
import { copyStats, createStats } from "./stats.mjs";
import { SHORTEST, TRANSPORTS } from "./transport.mjs";
import { address as zoneAddress, stops } from "./zone.mjs";

const NOERROR = 0;
const FORMERR = 1;
const SERVFAIL = 2;
const NXDOMAIN = 3;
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
/** The most the outside answers one query holds may count together (`entry.base`, section 3) before it asks for another. */
const MAX_PARTS_SIZE = 65_536;
/** The TTL of every record of a stale answer (section 8.3). */
const STALE_TTL = 30;
/** The timers of a running server. */
const TIMERS = Object.freeze({ set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) });

/**
 * The octets of a query that a waiting query keeps: the header and the question, when the name of the question has no pointer in it
 * and lies inside the octets; else the header alone, and the reply encodes the question from the decoded one. It is a copy in an
 * array of its own (`slice` of a Buffer is a view), so the rest of the packet and the buffer it came in can go.
 * @param {Uint8Array} data - at least 12 octets
 * @returns {Uint8Array}
 */
function kept(data) {
	let at = 12;
	for (;;) {
		// a query that starts again and waits a second time has only its header left when its name had a pointer in it
		if (at >= data.length) return new Uint8Array(data.subarray(0, 12));
		const len = data[at];
		if (len === 0) return new Uint8Array(data.subarray(0, Math.min(data.length, at + 5)));
		if ((len & 0xc0) !== 0) return new Uint8Array(data.subarray(0, 12));
		at += len + 1;
	}
}

/** The types and classes no question can be about: TKEY, TSIG's neighbours MAILB and MAILA (row 13). */
const NOT_IMPLEMENTED = new Set([249, 250, 253, 254]);

/** The rcode that refuses a question for a type which is not one to ask a server, or null. */
function refusedType(type) {
	if (type === TYPE_AXFR || type === TYPE_IXFR) return REFUSED;
	if (type === TYPE_OPT) return FORMERR;
	return NOT_IMPLEMENTED.has(type) ? NOTIMP : null;
}

/** The header of a query, from its octets. */
const headerOf = (data) => ({ id: (data[0] << 8) | data[1], opcode: (data[2] >>> 3) & 0xf, rd: (data[2] & 1) !== 0 });

/** The one place a code gets its text; a code the table does not know keeps the text it came with. */
const worded = (error) => ({ code: error.code, text: extendedText(error.code) ?? error.text ?? "" });

/** The header flags of a reply, by name, in the order they are usually written. */
const FLAGS = Object.freeze([["qr", 2, 0x80], ["aa", 2, 0x04], ["tc", 2, 0x02], ["rd", 2, 0x01], ["ra", 3, 0x80], ["ad", 3, 0x20], ["cd", 3, 0x10]]);
const flagsIn = (bytes) => FLAGS.filter(([, at, bit]) => (bytes[at] & bit) !== 0).map(([name]) => name);

/** A refusal of `lookup`: the leaf makes the answer of it. */
const lookupError = (code, message, more = {}) => Object.assign(new Error(message), { code, ...more });
/** What a lookup is told when its call failed because nothing may be sent, or null for any other failure. */
const unsent = (out) => (out?.code === "read-only" ? lookupError("READ_ONLY", out.message ?? "nothing may be sent", { cached: out.cached ?? null }) : null);
const notReady = () => lookupError("NOT_READY", "the server isn't running, or has no views and zones yet", { field: "server" });

/**
 * Put into a query what its decoded message says.
 * @param {object} q
 * @param {object} message
 */
function read(q, message) {
	q.message = message;
	const edns = message.edns ?? null;
	q.edns = edns;
	q.dnssec = edns !== null && edns.dnssecOk === true;
	q.adQuery = message.flags.ad === true;
	q.cdQuery = message.flags.cd === true;
}
const NOT_READY = Object.freeze({ code: 14 });
const ERROR_NAME = "";

/**
 * The zones index a part was last checked against, held only weakly, as the cache's own entries hold it: a waiting query keeps no old
 * index alive. `cache.check` reads and writes `checked`.
 */
const PART = {
	get checked() {
		return this.ref === null ? null : (this.ref.deref() ?? null);
	},
	set checked(zones) {
		if (zones === this.checked) return;
		this.ref = zones !== null && typeof zones === "object" ? new WeakRef(zones) : null;
	}
};

/**
 * What a waiting query keeps of an outside answer (section 3): new lists of its records and plain values, never the entry or its
 * `answer`. `next` and `asked` are what `cache.check` needs beside `checked`: without `next` an answer cut at a zone of ours would
 * never be checked against the zones again.
 * @param {object} entry - of the cache
 * @param {boolean} stale
 * @param {boolean} fetched - it came from a call, not from the cache
 * @returns {object}
 */
function partOf(entry, stale, fetched) {
	const { answer: said } = entry;
	const part = Object.assign(Object.create(PART), {
		rcode: said.rcode,
		answers: [...said.answers],
		authorities: [...said.authorities],
		authenticated: said.authenticated === true,
		next: said.next ?? null,
		unchecked: said.unchecked,
		born: entry.born,
		stored: entry.stored,
		asked: entry.asked,
		size: entry.base,
		stale,
		fetched,
		used: false,
		ref: null
	});
	part.checked = entry.checked;
	return part;
}

/** The whole seconds since an answer was stored, rounded up, so that a client never keeps a record past the end of the entry. */
const ageOf = (stored, now) => Math.ceil((now - stored) / 1000);

/**
 * A part as `resume` takes it, its records new objects with the TTLs of this moment: what is left, the age rounded up, so that a
 * client never keeps a record past the end of the entry. A stale part has 30 in every record and no AD.
 * @param {object} part
 * @param {number} now - on the engine's clock
 * @returns {{ rcode: number, answers: object[], authorities: object[], authenticated: boolean, next: string|null }}
 */
function aged(part, now) {
	const age = ageOf(part.stored, now);
	const copy = (records) => records.map((record) => ({ ...record, ttl: part.stale ? STALE_TTL : Math.max(0, record.ttl - age) }));
	return { rcode: part.rcode, answers: copy(part.answers), authorities: copy(part.authorities), authenticated: part.authenticated && !part.stale, next: part.next };
}

/**
 * A result that can carry nothing: SERVFAIL or REFUSED with no records.
 * @param {object} result
 * @param {number} rcode
 * @param {{ code: number, text?: string }|null} error
 * @returns {object}
 */
function bare(result, rcode, error) {
	return { ...result, rcode, aa: false, ad: false, answers: [], authorities: [], additionals: [], error, limit: { kind: "error", name: ERROR_NAME }, keep: null, pending: null, source: "none" };
}

/**
 * Whether the parts of a query leave room for one more call. Only when they count too much are parts that this run didn't use let go,
 * the oldest first.
 * @param {Map<string, object>} parts
 * @returns {boolean}
 */
function roomIn(parts) {
	let sum = 0;
	for (const part of parts.values()) sum += part.size;
	for (const [key, part] of parts) {
		if (sum <= MAX_PARTS_SIZE) break;
		if (part.used) continue;
		parts.delete(key);
		sum -= part.size;
	}
	return sum <= MAX_PARTS_SIZE;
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
 * @param {Function|null} [args.resolve] - the resolver seam (section 3.3), or null while there is no resolver: then every question
 *   that has to leave the zones and isn't cached is SERVFAIL with extended error 14
 * @param {((bytes: Uint8Array, from: { address: string, port: number }) => boolean|"back")|null} [args.own] - synchronous; asked once
 *   for each query, with the query's octets and `from` as `receive` got them
 * @param {object} [args.policy] - policy values, as `readPolicy` takes them
 * @param {{ now: () => number, wall: () => number }} args.clock
 * @param {{ set: Function, clear: Function }} [args.timers] - those of the process when none are given
 * @param {(n: number) => Uint8Array} args.random
 * @param {object} [args.log]
 * @param {object} [args.misses] - replaces the misses, for tests
 * @param {(stats: object) => object} [args.bodies] - makes the store of bodies for a generation, for tests that watch it
 * @param {object} [args.askers] - the list of who asks (`createAskers`); its `views` has to give the snapshot the engine has. Without
 *   one the engine makes its own, which knows no networks of this machine
 * @returns {{ open: Function, lookup: Function, configure: Function, status: Function, cache: { flush: Function, dump: Function }, close: Function }}
 */
export function createEngine({ wire, snapshots, resolve = null, own = null, policy, clock, timers, random, log, misses: injected, bodies: makeBodies = (counters) => createBodies({ stats: counters }), askers: held } = {}) {
	if (wire === null || typeof wire !== "object") throw refuse("createEngine needs the wire surface", "wire");
	if (typeof snapshots !== "function") throw refuse("createEngine needs a snapshots function", "snapshots");
	if (typeof clock?.now !== "function" || typeof clock?.wall !== "function") throw refuse("createEngine needs a clock with now and wall", "clock");
	if (typeof random !== "function") throw refuse("createEngine needs a random function", "random");
	setWire(wire);

	let current = readPolicy(policy ?? {});
	const stats = createStats();
	const reply = createReply({ wire, stats });
	// what a lookup counts, and what it makes its octets with: counters nobody reads
	const spare = createStats();
	const spareReply = createReply({ wire, stats: spare });
	const limiter = createLimiter({ clock, policy: current });
	const OPTION_PADDING = wire.constants.edns.option().PADDING;
	const cookies = createCookies({ random, clock });
	const cache = createCache({ clock, policy: current, reply, format: wire.record.format, stats });
	// the resolver's `from` is cut to the two fields `address` reads, before the misses note what it was asked (section 2)
	const resolver =
		resolve === null
			? null
			: (question, options) =>
					resolve(question, { ...options, address: (host, from) => options.address(host, from === null || from === undefined ? null : { kind: from.kind, zone: from.zone }) });
	const misses = injected ?? createMiss({ stats, clock, timers: timers ?? TIMERS, policy: current, cache, resolve: resolver, network: clientKey });
	void log;
	// who asks, for the devices that are in no internal view (CLDMV/digby#113)
	const askers =
		held ?? createAskers({ near: createNear({ standard: (octets) => wire.address.standard(octets), own: () => [], clock }), views: () => snapshots()?.views ?? null, clock });

	let generation = null;
	let closed = false;

	/** What the limiter is handed, reused because it reads both at once and keeps neither. */
	const limitArg = { kind: "", name: "" };
	const takeArg = { address: null, limit: limitArg, internal: false, cookie: "none", transport: "" };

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
		const key = listenerKey(text, listener);
		let client = g.clients.get(key);
		if (client !== undefined) return client;
		client = classified(g.views, text, listener);
		if (g.clients.size >= MAX_CLIENTS) g.clients.delete(g.clients.keys().next().value);
		g.clients.set(key, client);
		return client;
	}

	/**
	 * Send one reply and count it. This is where a reply is padded, and nowhere else: a message signed after it was made (zone
	 * copies, later) must not be padded afterwards, so it hands no tail in here.
	 * @param {object} q
	 * @param {Uint8Array} bytes - finished
	 * @param {Uint8Array|null} tail - the OPT record at the end of `bytes`, or null when the reply has none
	 * @param {number} rcode - the whole rcode, extended bits included
	 * @param {string} source
	 * @param {boolean} counted - whether the rcode and source describe data that was sent (a slip's don't)
	 */
	function deliver(q, bytes, tail, rcode, source, counted) {
		// before `sent` is set: after a throw from here `failed` still answers
		if (q.padding && tail !== null && q.channel.facts.padded) bytes = reply.pad(bytes, tail);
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
		// not in `createStats`: the counter appears with the first such reply
		if (q.builtin) stats.builtin = (stats.builtin ?? 0) + 1;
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
		limitArg.kind = limit.kind;
		limitArg.name = fold(limit.name ?? "");
		takeArg.address = q.addr;
		takeArg.internal = internal;
		takeArg.cookie = q.verdict;
		takeArg.transport = q.channel.transport;
		const verdict = limiter.take(takeArg);
		if (verdict !== "pass" && q.client && !q.back) askers.turned(q.addr, q.channel.listener);
		return verdict;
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
		if (error) error = worded(error);
		return q.reply.tail({
			dnssec: q.dnssec,
			cookie: q.cookieOut !== null,
			keepalive: q.keepalive && q.channel.facts.keepalive ? Math.floor(current.tcp.idle / 100) : null,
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
		deliver(q, bytes, opt, rcode, "none", !slip);
	}

	/** SERVFAIL for a query that could not be answered, with extended error 14 when asked. */
	function servfail(q, client, error) {
		sendError(q, SERVFAIL, { error, client });
	}

	/**
	 * A body for an answer too large to encode, or one that could not be encoded: SERVFAIL, no records (section 7.3).
	 * @param {object} q
	 * @param {object} question
	 * @param {object} result
	 * @returns {object}
	 */
	function servfailBody(q, question, result) {
		return q.reply.body(question, {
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
	 * @param {object} q
	 * @param {object} g
	 * @param {string} key
	 * @param {object} question
	 * @param {object} result
	 * @param {boolean} store
	 * @returns {object} the body
	 */
	function encodeBody(q, g, key, question, result, store) {
		let body;
		try {
			body = q.reply.body(question, result);
		} catch {
			q.stats.fault++;
			body = null;
		}
		if (body === null) body = servfailBody(q, question, result);
		if (store && result.keep) g.bodies.set(key, body, result.keep);
		return body;
	}

	const hasRecords = (result) => result.answers.length + result.authorities.length + result.additionals.length > 0;

	/**
	 * The octets of the answer to a question, from a stored body or a result: everything between the body and `join`. No limit is
	 * asked and nothing is sent.
	 * @param {object} q
	 * @param {object} g
	 * @param {object} client
	 * @param {string} key
	 * @param {object} question - folded name
	 * @param {object|null} stored - a body found in the store
	 * @param {object|null} result - what `answer` made, when nothing was stored
	 * @param {boolean} store - whether a body made here may be kept
	 * @param {{ age: number }|null} [ttl] - for a stored body of the cache: by how much its TTLs are lowered
	 * @returns {{ bytes: Uint8Array, tail: Uint8Array|null, body: object|null, rcode: number, source: string, error: object|null, truncated: boolean }}
	 */
	function made(q, g, client, key, question, stored, result, store, ttl = null) {
		const src = stored ?? result;
		const flags = { ra: client.recursion === true, ad: false, cd: false };
		const first = q.message.questions[0];
		let body = stored;
		if (body === null && !(!hasRecords(result) && (result.rcode === SERVFAIL || result.rcode === REFUSED))) body = encodeBody(q, g, key, question, result, store);
		const rcode = body === null ? result.rcode : body.rcode;
		const source = rcode === SERVFAIL ? "none" : src.source;
		const error = (rcode !== REFUSED && (body === null ? result.error : body.error)) || null;
		const tail = tailFor(q, error, 0);
		q.builtin = src.builtin === true;
		let bytes;
		let truncated = false;
		if (body === null) {
			bytes = q.reply.error({ query: q.data, header: q.header, question: first, rcode, flags, tail, cookie: q.cookieOut });
		} else {
			flags.ad = body.ad === true && (q.dnssec || q.adQuery);
			flags.cd = q.cdQuery && (source === "resolver" || source === "cache" || source === "stale");
			const limit = q.reply.limit({ transport: q.channel.transport, client: q.edns === null ? null : q.edns.udpSize, own: current.edns.size });
			({ bytes, truncated } = q.reply.join({ query: q.data, header: q.header, body, tail, cookie: q.cookieOut, flags, ttl, limit }));
		}
		return { bytes, tail, body, rcode, source, error, truncated };
	}

	/**
	 * What `lookup` answers, from what a packet would be sent.
	 * @param {object} client
	 * @param {object} question
	 * @param {object} result
	 * @param {object} out - of `made`
	 * @returns {object}
	 */
	function toldOf(client, question, result, out) {
		// a body that carries no records stands for a result whose records could not be put into octets
		const { records } = out.body ?? {};
		const shown = records !== undefined && records.answers + records.authorities + records.additionals > 0;
		const section = (name) => (shown ? [...result[name]] : []);
		return {
			question: { name: question.name, type: question.type },
			view: client.view,
			lan: client.isLan === true,
			recursion: client.recursion === true,
			rcode: out.rcode,
			flags: flagsIn(out.bytes),
			answers: section("answers"),
			authorities: section("authorities"),
			additionals: section("additionals"),
			source: out.source,
			zone: result.zone,
			steps: result.steps.map((step) => ({ ...step })),
			error: out.error === null ? null : worded(out.error),
			size: out.bytes.length,
			truncated: out.truncated
		};
	}

	/**
	 * Limit, build and send the answer to a question; for a lookup, only build it. The arguments are those of `made`.
	 */
	function finish(q, g, client, key, question, stored, result, store, ttl = null) {
		if (q.look !== null) {
			q.told = toldOf(client, question, result, made(q, g, client, key, question, stored, result, store, ttl));
			return;
		}
		const src = stored ?? result;
		const verdict = limited(q, src.limit, client.internal === true);
		if (verdict === "drop") {
			stats.dropped.limited++;
			return;
		}
		if (verdict === "slip") {
			stats.truncated.limited++;
			const tail = tailFor(q, null, 0);
			const flags = { ra: client.recursion === true, ad: false, cd: false };
			const bytes = reply.error({ query: q.data, header: q.header, question: q.message.questions[0], rcode: src.rcode, flags, tail, cookie: q.cookieOut, tc: true });
			if (src.aa) bytes[2] |= 0x04;
			deliver(q, bytes, tail, src.rcode, src.source, false);
			return;
		}
		const out = made(q, g, client, key, question, stored, result, store, ttl);
		// a slip is noted by `limited`. An error that says nothing about names (`sendError`) is no refusal of them
		if (out.rcode === REFUSED) askers.turned(q.addr, q.channel.listener);
		deliver(q, out.bytes, out.tail, out.rcode, out.source, true);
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
			stats: q.stats,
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
	 * The part a query has, or gets from the cache, for one question that leaves the zones (steps 10 and 11 of section 2), checked against
	 * the zones of this run. A stale part gives way to a fresh entry.
	 * @param {boolean} touch - false for a lookup: the entry is not marked as just used, and nothing is written into it
	 * @param {Map<string, object>} parts
	 * @param {string} key - the cache key
	 * @param {{ zones: object, address: Function, stop: Function }} query - this run's own
	 * @returns {object|null}
	 */
	function partOver(touch, parts, key, query) {
		let part = parts.get(key) ?? null;
		if (part !== null && !cache.check(part, query)) {
			parts.delete(key);
			part = null;
		}
		if (part !== null && !part.stale) return part;
		const entry = cache.fresh(key, touch ? query : { ...query, touch });
		if (entry === null) return part;
		part = partOf(entry, false, false);
		parts.set(key, part);
		return part;
	}

	/**
	 * A part the cache had fresh answers a client's own question: is its entry due to be asked again (CLDMV/digby#112)? A
	 * question counts once for each key, however often it runs. The caller leaves out what the query fetched itself.
	 * @param {object} q
	 * @param {string} key - the cache key
	 * @returns {boolean}
	 */
	function due(q, key) {
		const first = q.counted?.has(key) !== true;
		(q.counted ??= new Set()).add(key);
		try {
			return cache.hit(key, first);
		} catch {
			stats.fault++;
			return false;
		}
	}

	/**
	 * Wait for a call, put what it brought into the query, and run the query again from the top. Nothing else happens here.
	 * @param {object} q
	 * @param {string} key
	 * @param {number} strict - the counter of the zones the call was made under
	 * @param {Promise<object>} call - what `miss.fetch` returned
	 * @returns {Promise<void>}
	 */
	function wait(q, key, strict, call) {
		return call.then((out) => {
			if (closed) {
				if (q.look !== null) throw notReady();
				return undefined;
			}
			// about the lookups themselves: a device's call would have gone out, so nothing can be said of what it gets
			if (q.look !== null && out?.status === "busy") throw lookupError("BUSY", "too many lookups are asking servers already");
			if (out?.status === "ok" || out?.status === "stale") q.parts.set(key, partOf(out.entry, out.status === "stale", true));
			else q.failure = { key, strict, zones: out?.zones ?? null, error: out?.error ?? null, refusal: q.look === null ? null : unsent(out) };
			return route(q, now());
		});
	}

	/**
	 * A question that has to leave the zones (steps 9 to 14 of section 2): from the parts the query holds and the cache, as far as they
	 * go, and then either a reply or one call. Every value used here comes from the one generation of this run.
	 * @param {object} q
	 * @param {object} g
	 * @param {object} client
	 * @param {string} key - of the store of bodies
	 * @param {object} question
	 * @param {object} first - what `answer` made, with `pending`
	 * @returns {Promise<void>|undefined}
	 */
	function leave(q, g, client, key, question, first) {
		const index = g.zones;
		const options = optionsOf(q);
		const parts = (q.parts ??= new Map());
		for (const part of parts.values()) part.used = false;
		const address = (host, from) => zoneAddress(index, client, host, from, q.stats);
		const partFor = (held, name, how) => partOver(q.look === null, held, name, how);
		let result = first;
		let last = null;
		let stale = false;
		let fetched = false;
		// what this run asks the cache to have asked again, once the reply is out
		const again = [];
		// what a call needs of this query and this run, the same for one that is waited for and one that is not
		const asking = (name, pending, stop) => ({
			key: name,
			question: pending.question,
			route: handedOut(index, client, pending.route),
			client: { view: client.view, isLan: client.isLan, internal: client.internal === true, address: q.addr === null ? null : textOf(q.addr) },
			strict: index.strict,
			zones: index,
			dnssec: options.dnssec,
			stop,
			address,
			isolated: q.look !== null
		});
		// the cache had a fresh answer and it is used: count that, and note a refresh that is due. Without RD nothing is ever asked
		const used = (name, pending, stop) => {
			if (q.look === null && q.header.rd === true && due(q, name)) again.push(asking(name, pending, stop));
		};
		// only once the reply has been handed over (`sent` is set before the send, so a send that fails counts too)
		const refresh = () => {
			if (!q.sent) return;
			for (const args of again) {
				try {
					misses.refresh(args);
				} catch {
					stats.fault++;
				}
			}
		};
		while (result.pending !== null) {
			const { pending } = result;
			const name = cacheKey({ view: client.view, lan: client.isLan, route: pending.route?.id ?? null, dnssec: q.dnssec, unchecked: q.cdQuery, type: question.type, name: pending.question.name });
			const stop = (target) => stops(index, target, { lan: client.isLan, route: pending.route, type: question.type, stats: q.stats });
			// the question's own name, on the first run: where the reply would be the cache's answer whole, its octets are sent as stored.
			// Not for a lookup: it says the steps, and making those octets counts and can push entries out
			if (result === first && !q.waited && q.look === null) {
				const entry = cache.fresh(name, { zones: index, address, stop });
				if (entry !== null && whole(g, client, first, entry.answer, stop)) {
					used(name, pending, stop);
					finish(q, g, client, key, question, cache.body(entry), null, false, { age: ageOf(entry.stored, clock.now()) });
					refresh();
					return undefined;
				}
			}
			const part = partFor(parts, name, { zones: index, address, stop });
			if (part !== null) {
				part.used = true;
				last = part;
				stale ||= part.stale;
				fetched ||= part.fetched;
				if (!part.fetched) used(name, pending, stop);
				result = resume(g, client, result, aged(part, clock.now()), options);
				continue;
			}
			// without RD nothing is asked: a DS question that was to be asked again is answered with what the first reply said
			if (q.header.rd !== true) {
				result = pending.reply ? resume(g, client, result, null, options) : bare(result, REFUSED, null);
				continue;
			}
			// the call just made has failed: for this very question under these zones, or for any once the time is up
			const failure = q.failure;
			const sameZones = failure !== null && failure.key === name && failure.strict === index.strict && (failure.zones === null || failure.zones === index);
			if (failure !== null && (sameZones || clock.now() >= q.deadline)) {
				// a lookup that may send nothing is told so. Not where a device gets an answer without the call, unless an expired one is
				// kept: the device would be given that
				const { refusal } = failure;
				if ((pending.proof || pending.reply) && (refusal === null || refusal.cached === null)) {
					result = resume(g, client, result, null, options);
					continue;
				}
				if (refusal !== null) throw refusal;
				result = bare(result, SERVFAIL, failure.error ? { code: failure.error.code, text: failure.error.text ?? "" } : null);
				break;
			}
			if (!roomIn(parts)) {
				// not `fault`, which is a mistake of ours; the counter appears with the first such answer
				(q.stats.parts ??= { large: 0 }).large++;
				result = bare(result, SERVFAIL, null);
				break;
			}
			q.failure = null;
			q.waited = true;
			shrink(q);
			return wait(
				q,
				name,
				index.strict,
				misses.fetch({ ...asking(name, pending, stop), deadline: q.deadline ?? (q.deadline = clock.now() + current.pending.deadline) })
			);
		}
		// the extended error and the source, once, when the reply is known (section 5)
		if (result.rcode !== SERVFAIL && result.rcode !== REFUSED) {
			if (stale) result.error = extended(last.stale && last.rcode === NXDOMAIN && result.rcode === NXDOMAIN && result.source === "resolver" ? 19 : 3);
			if (result.source === "resolver") result.source = stale ? "stale" : fetched ? "resolver" : "cache";
		}
		finish(q, g, client, key, question, null, result, false);
		refresh();
		return undefined;
	}

	/**
	 * Rows 4 to 14 of section 7.1, under one generation.
	 * This is one run: the first, and every one after a wait.
	 * @param {object} q
	 * @param {object} g
	 * @returns {Promise<void>|undefined}
	 */
	function route(q, g) {
		if (q.look !== null) return look(q, g);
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
		// a question that waited runs through here again, and counts once. One of our own that came back is no question of its sender
		if (!q.waited && !q.back) askers.asked(q.addr, q.channel.listener, client);
		// here and not in `handle`: the limit for errors has to know the client, and many devices share a router's address
		if (q.back) return servfail(q, client, null);
		if (g.zones === null) return servfail(q, client, NOT_READY);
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
				const tail = tailFor(q, null, rcode >> 4);
				const bytes = bareWithTail(q, rcode, flags, tail, verdict === "slip");
				if (verdict === "slip") stats.truncated.limited++;
				deliver(q, bytes, tail, rcode, "none", verdict !== "slip");
				return undefined;
			}
			return sendError(q, FORMERR, { client });
		}
		if (first.class !== CLASS_IN) return sendError(q, REFUSED, { client });
		const refused = refusedType(first.type);
		if (refused !== null) return sendError(q, refused, { client });

		const question = { name: fold(first.name), type: first.type, class: first.class };
		const rd = q.header.rd;
		// recursion and RD apart: a built-in zone answers a client that has recursion with RD off, and refuses one without
		const recursion = client.recursion !== true ? 0 : rd ? 2 : 1;
		const key = `${client.view}|${client.isLan ? 1 : 0}|${recursion}|${q.dnssec ? 1 : 0}|${first.type}|${question.name}`;
		// the store is looked in on the first run only, so that a query is counted there once. It holds no answer of the resolver:
		// those are looked for in `leave`, where the cache says whether they still count
		const stored = first.type === TYPE_ANY || q.waited ? null : g.bodies.get(key);
		if (stored !== null) return finish(q, g, client, key, question, stored, null, false);
		const result = answer(g, client, question, optionsOf(q));
		if (result.pending !== null) return leave(q, g, client, key, question, result);
		return finish(q, g, client, key, question, null, result, true);
	}

	/**
	 * Whose eyes a lookup looks through: a named view, or what the client it names classifies as. With both, the view is the named
	 * one and `isLan` the client's. Nothing is kept of it.
	 * @param {object} q
	 * @param {object} g
	 * @returns {object} `{ view, recursion, internal, isLan }`
	 */
	function eyes(q, g) {
		const { view, client } = q.look;
		let seen = null;
		if (client !== undefined) {
			try {
				seen = classified(g.views, client, q.channel.listener);
			} catch (err) {
				if (err?.code !== "BAD_ADDRESS") throw err;
				throw lookupError("BAD_REQUEST", "client isn't an address", { field: "client" });
			}
		}
		if (view === undefined) return seen;
		const all = g.views.views ?? {};
		if (!Object.hasOwn(all, view)) throw lookupError("UNKNOWN_VIEW", `there is no view ${String(view)}`, { field: "view" });
		const { recursion, internal } = all[view];
		return { view, recursion, internal, isLan: seen === null ? internal : seen.isLan };
	}

	/**
	 * A lookup's run, the first and every one after a wait, in the place of `route`.
	 * @param {object} q
	 * @param {object} g
	 * @returns {Promise<void>|undefined}
	 */
	function look(q, g) {
		if (g.views === null || g.zones === null) throw notReady();
		const client = eyes(q, g);
		const [first] = q.message.questions;
		const question = { name: fold(first.name), type: first.type, class: first.class };
		// no key: nothing of a lookup is looked for in the store of bodies, or put there
		const result = answer(g, client, question, optionsOf(q));
		if (result.pending !== null) {
			// the one place that keeps a lookup inside our own zones. It is before the memory and before any server, so the refusal is
			// the same whether the name was looked up lately or not. `answer` decides it, not the name: a CNAME, a delegation and a
			// forward zone lead out of our zones too
			if (!q.look.outside) throw lookupError("PERMISSION_DENIED", "only an administrator may look up what your own zones don't answer by themselves");
			return leave(q, g, client, "", question, result);
		}
		return finish(q, g, client, "", question, null, result, false);
	}

	/**
	 * What `own` says of a query. A throw or any other answer is a fault and counts as `false`: `own` never stops the service.
	 * @param {Uint8Array} data
	 * @param {object} from
	 * @returns {boolean|"back"}
	 */
	function askOwn(data, from) {
		try {
			const said = own(data, from);
			if (said === true || said === false || said === "back") return said;
			// a promise that rejects must not end the process
			if (typeof said?.then === "function") said.then(undefined, () => {});
		} catch {
			// counted below
		}
		stats.fault++;
		return false;
	}

	/**
	 * One query: rows 1 to 3 of section 7.1, the cookie, then the rows that need the snapshots.
	 * @param {object} q
	 * @returns {Promise<void>|undefined}
	 */
	function handle(q) {
		const { data, from } = q;
		const { transport } = q.channel;
		// not in `createStats` for every transport: a pair of counters appears with the first question over it
		if (stats.queries[transport] === undefined) {
			stats.queries[transport] = 0;
			stats.replies[transport] = 0;
		}
		stats.queries[transport]++;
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
		q.header = headerOf(data);
		if (q.header.opcode !== 0) return sendError(q, NOTIMP, { question: false, tail: false });
		let message;
		try {
			message = wire.decode(data);
		} catch (err) {
			if (wire.errors.is(err)) return sendError(q, FORMERR, { question: false, tail: false });
			throw err;
		}
		read(q, message);
		const { edns } = q;
		if (edns !== null) {
			let option = null;
			for (const o of edns.options) {
				if (o.code === OPTION_COOKIE) option ??= o;
				else if (o.code === OPTION_KEEPALIVE) q.keepalive = true;
				// kept as a flag: `shrink` drops the options before a wait
				else if (o.code === OPTION_PADDING) q.padding = true;
			}
			if (option !== null && current.cookie.enabled) {
				q.verdict = cookies.check({ client: option.client, server: option.server, address: addr });
				q.cookieOut = new Uint8Array(COOKIE_OCTETS);
				q.cookieOut.set(option.client, 0);
				q.cookieOut.set(cookies.make({ client: option.client, address: addr }), 8);
			}
		}
		if (own !== null) {
			const said = askOwn(data, from);
			if (said === true) {
				// not in `createStats`: the counter appears with the first one
				stats.dropped.own = (stats.dropped.own ?? 0) + 1;
				return undefined;
			}
			q.back = said === "back";
		}
		if (current.cookie.enabled) stats.cookie[q.verdict]++;
		return route(q, now());
	}

	/** A query that threw: SERVFAIL with the header only, and a count. If that fails too, nothing is sent. */
	function failed(q) {
		stats.fault++;
		if (q.sent) return;
		try {
			const { data } = q;
			if (!(data instanceof Uint8Array) || data.length < 12 || (data[2] & 0x80) !== 0) return;
			const header = headerOf(data);
			if (q.addr === null) return;
			const verdict = limited(q, { kind: "error", name: ERROR_NAME }, q.client?.internal === true);
			if (verdict === "drop") {
				stats.dropped.limited++;
				return;
			}
			const slip = verdict === "slip";
			if (slip) stats.truncated.limited++;
			deliver(q, reply.error({ query: data, header, question: null, rcode: SERVFAIL, flags: {}, tc: slip }), null, SERVFAIL, "none", !slip);
		} catch {
			// no reply can be made: the client asks again
		}
	}

	/**
	 * A query as `handle` takes it: a packet's, until `lookup` says otherwise.
	 */
	function queryOf(channel, data, from, to) {
		return { channel, data, from, to, sent: false, addr: null, client: null, header: null, message: null, edns: null, dnssec: false, adQuery: false, cdQuery: false, keepalive: false, padding: false, verdict: "none", back: false, cookieOut: null, deadline: null, waited: false, parts: null, counted: null, failure: null, builtin: false, look: null, stats, reply, told: null };
	}

	/**
	 * What a client, or a view, would be answered now (section 12.3), with no trace of the question left behind.
	 * @param {object} args
	 * @param {string} args.name - canonical
	 * @param {number} args.type
	 * @param {string} [args.client] - an address
	 * @param {string|null} [args.listener] - that the client asks on
	 * @param {string} [args.view] - instead of the client's
	 * @param {boolean} [args.recurse] - the RD bit
	 * @param {boolean} [args.dnssec] - the DO bit
	 * @param {string} [args.transport] - a name in `TRANSPORTS`, for what is truncated
	 * @param {boolean} [args.outside] - false: only what our own zones answer by themselves, for who may not see what is in the memory
	 * @returns {Promise<object>} the reply, its records as the codec decodes them
	 * @throws {Error} with `code`: `BAD_REQUEST` (field `client`), `UNKNOWN_VIEW`, `BAD_TYPE`, `NOT_READY`, `PERMISSION_DENIED`, `BUSY`, `READ_ONLY`
	 */
	async function lookup({ name, type, client, listener = null, view, recurse = true, dnssec = false, transport = SHORTEST, outside = true } = {}) {
		if (closed) throw notReady();
		if (client === undefined && view === undefined) throw lookupError("BAD_REQUEST", "lookup needs a client or a view", { field: "client" });
		const addr = client === undefined ? null : parseAddress(client);
		if (client !== undefined && addr === null) throw lookupError("BAD_REQUEST", "client isn't an address", { field: "client" });
		const unasked = () => lookupError("BAD_TYPE", "that type can't be looked up", { field: "type" });
		if (refusedType(type) !== null) throw unasked();
		// the client a lookup plays has EDNS and our own size, so that it can carry an extended error and isn't cut at 512 octets
		let data;
		try {
			data = wire.encode({
				id: 0,
				flags: { qr: false, opcode: 0, rd: recurse },
				rcode: 0,
				questions: [{ name, type, class: CLASS_IN }],
				edns: { udpSize: current.edns.size, version: 0, dnssecOk: dnssec, z: 0, options: [] }
			});
		} catch (err) {
			// the name is canonical already: what the codec won't write is a reserved type
			if (!wire.errors.is(err)) throw err;
			throw unasked();
		}
		const q = queryOf({ listener, transport, facts: TRANSPORTS[transport], send: null }, data, { address: client }, null);
		q.addr = addr;
		q.header = headerOf(data);
		read(q, wire.decode(data));
		q.look = { view, client, outside };
		q.stats = spare;
		q.reply = spareReply;
		await route(q, now());
		return q.told;
	}

	/**
	 * A channel: what the listener hands queries to (section 3.2).
	 * @param {object} args
	 * @param {string|null} args.listener
	 * @param {string} args.transport - a name in `TRANSPORTS`
	 * @param {(bytes: Uint8Array, from: object, to: object) => boolean} args.send
	 * @returns {(data: Uint8Array, from: {address: string, port: number}, to: object) => Promise<void>|undefined}
	 */
	function open({ listener = null, transport, send } = {}) {
		// the type first: a property lookup turns a list of one name into that name
		if (typeof transport !== "string" || TRANSPORTS[transport] === undefined) {
			const names = Object.keys(TRANSPORTS).map((name) => `"${name}"`);
			throw refuse(`open needs a transport of ${names.join(", ")}, got ${String(transport)}`, "transport");
		}
		if (typeof send !== "function") throw refuse("open needs a send function", "send");
		const channel = { listener, transport, facts: TRANSPORTS[transport], send };
		return function receive(data, from, to) {
			if (closed) return undefined;
			const q = queryOf(channel, data, from, to);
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
		lookup,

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
				resolver: resolve !== null,
				cache: { ...cache.size(), limit: current.cache.size },
				bodies,
				pending: { total: open.waiting, limit: current.pending.total },
				counters: copyStats(stats),
				listeners: [],
				askers: { strangers: askers.strangers(), ...askers.size() }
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

		/**
		 * The checks of these domains were switched off or on (CLDMV/digby#16): what was kept from before goes. That is everything
		 * at or below each name, and every answer for which its check was left out, wherever it is kept. `null`: nobody can say
		 * which domains, so every answer for which a check was left out. The failures go too: an alias elsewhere may have failed at
		 * one of these domains. `all` (CLDMV/digby#166): everything goes, since answers from a time without checking have no mark.
		 * @param {string[] | null} names
		 * @param {boolean} [all]
		 */
		forget(names, all = false) {
			const flush = (what) => {
				misses.flush(what);
				cache.flush(what);
			};
			if (all) return flush({ all: true });
			if (names === null) return flush({ unchecked: true });
			for (const name of names) {
				flush({ name, below: true });
				flush({ unchecked: name });
			}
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
