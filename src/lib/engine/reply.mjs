/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/reply.mjs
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
 * @fileoverview Making and joining replies. A reply is a header the engine writes per
 * reply, a body (question and sections, no EDNS) that is encoded once and kept, and a tail (the OPT record) kept per
 * shape. Joining copies the stored octets and patches them; the codec is called only to make a body or a tail.
 */

/** The most tails, and the most re-encoded questions, kept. A full map is emptied. */
const MAP_LIMIT = 1024;

/** Where the cookie sits at the end of a tail: 8 client octets and 16 server octets. A cookie handed to join or error is exactly this long. */
const COOKIE_OCTETS = 24;

/**
 * The room a body leaves for the biggest tail (OPT record, extended error, keepalive, cookie), so that body and tail still
 * fit the 65,535 octets of a TCP reply. A body over the rest is counted `oversize` like one the codec refuses. The biggest
 * tail is 51 octets plus the extended error text, so 128 leaves room for a text of 77 octets.
 */
const TAIL_ROOM = 128;

/**
 * Skip a name in encoded octets: labels to the zero octet, or a pointer.
 * @param {Uint8Array} bytes
 * @param {number} at
 * @returns {number} the offset after the name
 */
function skipName(bytes, at) {
	while (at < bytes.length) {
		const len = bytes[at];
		if (len === 0) return at + 1;
		if ((len & 0xc0) === 0xc0) return at + 2;
		at += len + 1;
	}
	return bytes.length;
}

/**
 * The end of the question name in a query, or -1 when it holds a pointer or runs past the octets.
 * @param {Uint8Array} query
 * @returns {number} the offset after the zero octet
 */
function plainNameEnd(query) {
	let at = 12;
	for (;;) {
		if (at >= query.length) return -1;
		const len = query[at];
		if (len === 0) return at + 1;
		if ((len & 0xc0) !== 0) return -1;
		at += len + 1;
	}
}

/**
 * Write the id and flags of a reply.
 * @param {Uint8Array} out
 * @param {number} id
 * @param {number} opcode
 * @param {boolean} rd
 * @param {object} flags - `{ ra, ad, cd }`
 * @param {boolean} aa
 * @param {boolean} tc
 * @param {number} rcode - only the low four bits are written
 */
function putFlags(out, id, opcode, rd, flags, aa, tc, rcode) {
	const word =
		0x8000 |
		((opcode & 0xf) << 11) |
		(aa ? 0x0400 : 0) |
		(tc ? 0x0200 : 0) |
		(rd ? 0x0100 : 0) |
		(flags.ra ? 0x0080 : 0) |
		(flags.ad ? 0x0020 : 0) |
		(flags.cd ? 0x0010 : 0) |
		(rcode & 0xf);
	out[0] = id >>> 8;
	out[1] = id & 0xff;
	out[2] = word >>> 8;
	out[3] = word & 0xff;
}

/**
 * Copy the client's own letter case over the question name, when the two are the same name apart from case (0x20).
 * Anything else, a pointer included, leaves the folded name.
 * @param {Uint8Array} out
 * @param {Uint8Array} query
 * @param {number} nameEnd - the offset after the name in `out`
 */
function applyCase(out, query, nameEnd) {
	if (plainNameEnd(query) !== nameEnd) return;
	for (let i = 12; i < nameEnd; i++) {
		let q = query[i];
		let b = out[i];
		if (q >= 65 && q <= 90) q += 32;
		if (b >= 65 && b <= 90) b += 32;
		if (q !== b) return;
	}
	out.set(query.subarray(12, nameEnd), 12);
}

/**
 * Make the reply makers.
 * @param {object} options
 * @param {object} options.wire - the captured wire surface
 * @param {object} options.stats - the engine counters; `oversize` and `truncated.size` are raised here
 * @returns {object} `body`, `tail`, `limit`, `join`, `error`
 */
export function createReply({ wire, stats }) {
	const encode = wire.encode;
	const isWireError = wire.errors.is;
	const option = wire.constants.edns.option();
	const tails = new Map();
	// the tails made with a cookie option: only those have 24 octets at the end to write a cookie into
	const cookieTails = new WeakSet();
	const questions = new Map();

	function bodyOf(question, result) {
		let bytes;
		try {
			bytes = encode(
				{
					id: 0,
					flags: { qr: true, aa: result.aa },
					rcode: result.rcode & 0xf,
					questions: [question],
					answers: result.answers,
					authorities: result.authorities,
					additionals: result.additionals
				},
				{ maxSize: 65535 - TAIL_ROOM }
			);
		} catch (err) {
			if (isWireError(err) && err.code === "MESSAGE_TOO_LARGE") {
				stats.oversize++;
				return null;
			}
			throw err;
		}
		const nameEnd = skipName(bytes, 12);
		const questionEnd = nameEnd + 4;
		const count = result.answers.length + result.authorities.length + result.additionals.length;
		const ttls = new Array(count);
		let at = questionEnd;
		for (let i = 0; i < count && at < bytes.length; i++) {
			at = skipName(bytes, at);
			ttls[i] = at + 4;
			at += 10 + ((bytes[at + 8] << 8) | bytes[at + 9]);
		}
		return {
			bytes,
			nameEnd,
			questionEnd,
			ttls,
			records: { answers: result.answers.length, authorities: result.authorities.length, additionals: result.additionals.length },
			rcode: result.rcode,
			aa: result.aa,
			ad: result.ad,
			error: result.error && { ...result.error },
			limit: { ...result.limit },
			source: result.source,
			...(result.builtin === true && { builtin: true })
		};
	}

	/**
	 * The tail for one shape, kept: the same array comes back for the same shape. Hand that array, not a copy of it, to
	 * `join` and `error`; a copy is not known to hold a cookie option.
	 */
	function tailOf({ dnssec, cookie, keepalive, error, extended, size }) {
		extended ??= 0;
		// NUL between the fields, so no text can run one field into the next
		const key = `${dnssec ? 1 : 0}\0${cookie ? 1 : 0}\0${keepalive ?? ""}\0${error ? `${error.code}\0${error.text ?? ""}` : ""}\0${extended}\0${size}`;
		let tail = tails.get(key);
		if (tail !== undefined) return tail;
		const options = [];
		if (error) options.push({ code: option.EXTENDED_ERROR, infoCode: error.code, extraText: error.text ?? "" });
		if (keepalive !== null && keepalive !== undefined) options.push({ code: option.TCP_KEEPALIVE, timeout: keepalive });
		if (cookie) options.push({ code: option.COOKIE, client: new Uint8Array(8), server: new Uint8Array(COOKIE_OCTETS - 8) });
		const bytes = encode({
			id: 0,
			flags: { qr: true },
			rcode: extended << 4,
			edns: { udpSize: size, version: 0, dnssecOk: Boolean(dnssec), z: 0, options }
		});
		tail = bytes.slice(12);
		if (tail.length > TAIL_ROOM) {
			const err = new Error(`a tail is ${tail.length} octets, more than the ${TAIL_ROOM} a body leaves room for`);
			err.code = "TAIL_TOO_LARGE";
			throw err;
		}
		if (cookie) cookieTails.add(tail);
		if (tails.size >= MAP_LIMIT) tails.clear();
		tails.set(key, tail);
		return tail;
	}

	function limitOf({ transport, client, own }) {
		if (transport === "tcp") return 65535;
		if (client === null || client === undefined) return 512;
		return Math.min(Math.max(512, client), own);
	}

	/** Write the cookie into a reply's copy of a tail made with a cookie option. */
	function putCookie(out, tail, cookie) {
		if (!tail || !cookieTails.has(tail)) return;
		if (!cookie || cookie.length !== COOKIE_OCTETS) {
			const err = new Error(`a tail with a cookie option needs a cookie of ${COOKIE_OCTETS} octets`);
			err.code = "BAD_COOKIE";
			throw err;
		}
		out.set(cookie, out.length - COOKIE_OCTETS);
	}

	function joinOf({ query, header, body, tail, cookie, flags, ttl, limit }) {
		const bodyLength = body.bytes.length;
		const tailLength = tail ? tail.length : 0;
		const truncated = bodyLength + tailLength > limit;
		let out;
		if (truncated) {
			// the header, the question and the tail; the sections are empty (RFC 2181 section 9)
			out = new Uint8Array(body.questionEnd + tailLength);
			out.set(body.bytes.subarray(0, body.questionEnd));
			out.fill(0, 6, 11);
			out[11] = tail ? 1 : 0;
			if (tail) out.set(tail, body.questionEnd);
		} else {
			out = new Uint8Array(bodyLength + tailLength);
			out.set(body.bytes);
			if (tail) {
				out.set(tail, bodyLength);
				const additional = ((out[10] << 8) | out[11]) + 1;
				out[10] = additional >>> 8;
				out[11] = additional & 0xff;
			}
			if (ttl) {
				const offsets = body.ttls;
				if (ttl.fixed !== undefined) {
					const v = ttl.fixed;
					for (let i = 0; i < offsets.length; i++) {
						const at = offsets[i];
						out[at] = v >>> 24;
						out[at + 1] = (v >>> 16) & 0xff;
						out[at + 2] = (v >>> 8) & 0xff;
						out[at + 3] = v & 0xff;
					}
				} else {
					for (let i = 0; i < offsets.length; i++) {
						const at = offsets[i];
						const old = ((out[at] << 24) | (out[at + 1] << 16) | (out[at + 2] << 8) | out[at + 3]) >>> 0;
						const age = ttl.age ?? 0;
						const v = old > age ? old - age : 0;
						out[at] = v >>> 24;
						out[at + 1] = (v >>> 16) & 0xff;
						out[at + 2] = (v >>> 8) & 0xff;
						out[at + 3] = v & 0xff;
					}
				}
			}
		}
		putFlags(out, header.id, header.opcode, header.rd, flags ?? {}, body.aa, truncated, body.rcode);
		applyCase(out, query, body.nameEnd);
		putCookie(out, tail, cookie);
		if (truncated) stats.truncated.size++;
		return { bytes: out, truncated };
	}

	/** The question's octets: the query's own when they are plain, else the question encoded (and kept). */
	function questionOctets(query, question) {
		const end = plainNameEnd(query);
		if (end !== -1 && end + 4 <= query.length) return query.subarray(12, end + 4);
		const key = `${question.type}|${question.class}|${question.name}`;
		let octets = questions.get(key);
		if (octets === undefined) {
			octets = encode({ id: 0, questions: [question] }).slice(12);
			if (questions.size >= MAP_LIMIT) questions.clear();
			questions.set(key, octets);
		}
		return octets;
	}

	function errorOf({ query, header, question, rcode, flags, tail, cookie, tc }) {
		const f = flags ?? {};
		if (question === null || question === undefined) {
			const bare = new Uint8Array(12);
			putFlags(bare, header.id, header.opcode, header.rd, f, false, Boolean(tc), rcode);
			return bare;
		}
		const octets = questionOctets(query, question);
		const tailLength = tail ? tail.length : 0;
		const out = new Uint8Array(12 + octets.length + tailLength);
		out[5] = 1;
		out[11] = tail ? 1 : 0;
		out.set(octets, 12);
		if (tail) out.set(tail, 12 + octets.length);
		putFlags(out, header.id, header.opcode, header.rd, f, false, Boolean(tc), rcode);
		putCookie(out, tail, cookie);
		return out;
	}

	return { body: bodyOf, tail: tailOf, limit: limitOf, join: joinOf, error: errorOf };
}
