/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/e1-env.mjs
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
 * @fileoverview What the rows of slice E1 (CLDMV/digby#115) have in common: a channel over any of the four transports, the
 * options a device sends, the zones asked about, and a reply as a row compares it. `transport.mjs` knows two transports only.
 */

import { wire } from "./codec.mjs";
import { from, TO } from "./engine-env.mjs";
import { example } from "./s3-example.mjs";
import { host, indexOf, node, rr, T } from "./s3-zones.mjs";

export const TRANSPORTS = Object.freeze(["udp", "tcp", "tls", "https"]);

export const padding = (length = 0) => ({ code: 12, length });
export const keepalive = Object.freeze({ code: 11, timeout: null });

/** `count` addresses in 10.0.x.x. */
const addresses = (count) => Array.from({ length: count }, (_, i) => `10.0.${20 + (i >> 8)}.${i & 255}`);

/** The example zone, with a name whose answer passes 1,232 octets, a longer one, and a name with two types. */
export const zones = () =>
	example({
		"big.example.com.": host(...addresses(100)),
		"huge.example.com.": host(...addresses(300)),
		"multi.example.com.": node(rr(T.A, 3600, { address: "10.0.10.21" }), rr(T.AAAA, 3600, { address: "2001:db8::21" }))
	});

/** Those zones, and `bad.example.com.` failed: its names are SERVFAIL with an extended error. */
export const index = () => indexOf([zones()], { failed: [{ zone: "bad.example.com.", hidden: false }] });

/** A channel on an engine, over any transport. */
export function channelOf(engine, transport, { listener = "lan" } = {}) {
	const sent = [];
	const receive = engine.open({
		listener,
		transport,
		send: (bytes) => {
			sent.push(bytes);
			return true;
		}
	});
	return {
		sent,
		/** Hand over octets; gives what `receive` returned. */
		raw: (bytes, source = from()) => receive(bytes, source, TO),
		/** Hand over octets, wait, and give the reply's octets (null when none was sent). */
		async octets(bytes, source = from()) {
			const before = sent.length;
			await receive(bytes, source, TO);
			return sent.length > before ? sent[sent.length - 1] : null;
		}
	};
}

/** The options of the decoded message, by code. */
export const optionsOf = (message, code) => (message.edns?.options ?? []).filter((o) => o.code === code);

/** The decoded reply without its padding, how many padding options it had, or why it can't be decoded. */
export function opened(bytes) {
	let message;
	try {
		message = wire.decode(bytes);
	} catch (error) {
		return { undecodable: error.code ?? error.message };
	}
	const count = optionsOf(message, 12).length;
	if (message.edns) message = { ...message, edns: { ...message.edns, options: message.edns.options.filter((o) => o.code !== 12) } };
	return { padding: count, message };
}

/** A reply in one line: the rcode and whether it is padded, or that it is a bare header. */
export function summary(bytes) {
	if (bytes === null) return "no reply";
	let message;
	try {
		message = wire.decode(bytes);
	} catch (error) {
		return `undecodable ${error.code ?? error.message}`;
	}
	if (bytes.length === 12) return `${message.rcode} 12 octets`;
	if (optionsOf(message, 12).length === 0) return `${message.rcode} plain`;
	return `${message.rcode} padded${bytes.length % 468 === 0 ? "" : ` to ${bytes.length}`}`;
}

export const hex = (bytes) => (bytes === null ? null : Buffer.from(bytes).toString("hex"));
