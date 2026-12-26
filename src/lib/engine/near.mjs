/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/near.mjs
 *	@Date: 2026-12-25T21:36:27-08:00 (1798263387)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:36:27-08:00 (1798263387)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Whether an address is near (CLDMV/digby#113): in a private range, or in one of this machine's own networks. No
 * `node:` import: the caller says what the machine's networks are.
 */

import { inRange, parseRange } from "./address.mjs";

/** How long one reading of the machine's networks counts, in ms. An address can change. */
const FRESH = 60_000;

/**
 * @param {object} args
 * @param {(octets: Uint8Array) => boolean} args.standard - the codec's `address.standard`: the one table of private ranges
 * @param {() => { address: string, prefix: number }[]} args.own - this machine's networks now
 * @param {{ now: () => number }} args.clock - ms
 * @returns {(octets: Uint8Array) => boolean}
 */
export function createNear({ standard, own, clock }) {
	let networks = [];
	let read = -Infinity;

	/** The networks of the last reading. A reading that fails leaves the one before it, and an entry that can't be read is left out. */
	function current() {
		const now = clock.now();
		if (now - read > FRESH) {
			read = now;
			try {
				networks = own()
					.map((entry) => parseRange(`${entry.address}/${entry.prefix}`))
					.filter((range) => range !== null);
			} catch {
				// counting a question must not cost its reply
			}
		}
		return networks;
	}

	return (octets) => standard(octets) || current().some((range) => inRange(octets, range));
}
