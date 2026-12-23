/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/cookie.mjs
 *	@Date: 2026-12-22T23:00:06-08:00 (1798009206)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:06-08:00 (1798009206)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview DNS server cookies (CLDMV/digby#13, section 7.6): RFC 7873 with the RFC 9018 format. A server cookie is 16
 * octets: version 1, three reserved octets (zero when made here, not enforced on check, RFC 9018 section 4.2), the time in
 * seconds (big-endian), then SipHash-2-4 over the client cookie, those 8 octets and the client address. Nothing here raises a
 * counter: `check` returns a verdict and the engine counts it.
 */

import { siphash } from "./siphash.mjs";

const SECRET_LIFE = 24 * 60 * 60;
const PREVIOUS_LIFE = 60 * 60;
const MAX_AGE = 60 * 60;
const MAX_AHEAD = 5 * 60;

/**
 * Create the cookie maker and checker.
 * @param {{ random: (n: number) => Uint8Array, clock: { wall: () => number } }} deps `wall()` is Unix seconds
 * @returns {{
 *   check: (args: { client?: Uint8Array|null, server?: Uint8Array|null, address: Uint8Array }) => "valid"|"invalid"|"none",
 *   make: (args: { client: Uint8Array, address: Uint8Array }) => Uint8Array,
 *   reset: () => void
 * }}
 */
export function createCookies({ random, clock }) {
	let current = null; // { key, since }
	let previous = null; // { key }

	const newKey = () => {
		const key = random(16);
		if (!(key instanceof Uint8Array) || key.length !== 16) throw Object.assign(new Error("cookie: random(16) must return 16 octets"), { code: "BAD_RANDOM", field: "random" });
		return key;
	};

	/** Replace the secret on the first use after it is 24 hours from its time, either way, so a clock that was off is no trap. No timer. */
	const secrets = () => {
		const now = Math.floor(clock.wall());
		if (current === null) current = { key: newKey(), since: now };
		else if (Math.abs(now - current.since) >= SECRET_LIFE) {
			previous = { key: current.key };
			current = { key: newKey(), since: now };
		}
		// Measured from the replacement time either way, so a clock stepped back does not keep the old secret for up to 25 hours.
		if (previous !== null && Math.abs(now - current.since) > PREVIOUS_LIFE) previous = null;
		return now;
	};

	/** The hash over the client cookie, the first 8 octets of the server cookie as received, and the address. */
	const hash = (key, client, head, address) => {
		const input = new Uint8Array(16 + address.length);
		input.set(client, 0);
		input.set(head, 8);
		input.set(address, 16);
		return siphash(key, input);
	};

	return {
		check({ client, server, address }) {
			if (!client || !server) return "none";
			if (client.length !== 8) return "invalid";
			const now = secrets();
			if (server.length !== 16 || server[0] !== 1) return "invalid";
			const stamp = ((server[4] << 24) | (server[5] << 16) | (server[6] << 8) | server[7]) >>> 0;
			// Serial arithmetic (RFC 1982) on 32 bits, so a clock that wraps past 2^32 still works.
			const age = ((now >>> 0) - stamp) >>> 0;
			if (age < 0x80000000 ? age > MAX_AGE : 0x100000000 - age > MAX_AHEAD) return "invalid";
			const head = server.subarray(0, 8);
			const keys = previous === null ? [current.key] : [current.key, previous.key];
			let match = 0;
			for (const key of keys) {
				const expected = hash(key, client, head, address);
				let diff = 0;
				for (let i = 0; i < 8; i++) diff |= expected[i] ^ server[8 + i];
				if (diff === 0) match = 1;
			}
			return match === 1 ? "valid" : "invalid";
		},

		make({ client, address }) {
			if (!(client instanceof Uint8Array) || client.length !== 8) {
				throw Object.assign(new Error("cookie: the client cookie must be 8 octets"), { code: "BAD_COOKIE", field: "client" });
			}
			const now = secrets();
			const out = new Uint8Array(16);
			const stamp = now >>> 0;
			out[0] = 1;
			out[4] = stamp >>> 24;
			out[5] = (stamp >>> 16) & 0xff;
			out[6] = (stamp >>> 8) & 0xff;
			out[7] = stamp & 0xff;
			out.set(hash(current.key, client, out.subarray(0, 8), address), 8);
			return out;
		},

		reset() {
			current = null;
			previous = null;
		}
	};
}
