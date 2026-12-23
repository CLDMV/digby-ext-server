/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/transport.mjs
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
 * @fileoverview The transport stand-in for the engine suites (CLDMV/digby#13, slice S6, design 3.5): a channel on an engine with no
 * socket. `ask` encodes a message, hands it to `receive`, awaits what `receive` returned and gives the decoded reply, or null when no
 * reply was sent. Nothing sleeps. `full(true)` makes `send` answer false, as a transport with no room does.
 */

import { wire } from "./codec.mjs";

const TO = Object.freeze({ address: "10.0.10.11", port: 53 });

/** A source given as text becomes `{ address, port }`. */
const source = (from) => (typeof from === "string" ? { address: from, port: 40000 } : from);

/**
 * @param {{ open: Function }} engine
 * @returns {{ udp: Function, tcp: Function }}
 */
export function createTransport(engine) {
	const make = (transport) => ({ listener = null } = {}) => {
		const sent = [];
		let full = false;
		let calls = 0;
		const receive = engine.open({
			listener,
			transport,
			send: (bytes, from, to) => {
				calls++;
				if (full) return false;
				sent.push({ bytes, from, to });
				return true;
			}
		});
		const channel = {
			sent,
			/** @param {boolean} value */
			full(value) {
				full = value;
			},
			/** How many times `send` was called, the refused calls included. */
			calls: () => calls,
			/** Hand over octets; gives what `receive` returned. */
			raw: (bytes, from, to = TO) => receive(bytes, source(from), to),
			/** Encode a message, hand it over, wait, and give the decoded reply (null when none was sent). */
			async ask(message, from, to = TO) {
				const before = sent.length;
				const bytes = message instanceof Uint8Array ? message : wire.encode(message);
				await receive(bytes, source(from), to);
				return sent.length > before ? wire.decode(sent[sent.length - 1].bytes) : null;
			}
		};
		return channel;
	};
	return { udp: make("udp"), tcp: make("tcp") };
}
