/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/askers-now.mjs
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
 * @fileoverview The running list of askers (CLDMV/digby#113): made at activate, read by the engine and by `server.askers.leaving`.
 * One at a time, in memory only.
 */

import { networkInterfaces } from "node:os";

let live;

/** This machine's own networks as they are now, as `createNear` takes them. */
export function machineNetworks() {
	return Object.values(networkInterfaces())
		.flat()
		.map((entry) => {
			const [address, prefix] = String(entry.cidr).split("/");
			return { address, prefix };
		});
}

/**
 * Hold a list, in the place of the one before it.
 * @param {object} [askers] - of `createAskers`; none lets go of the one held
 */
export function startAskers(askers) {
	live = askers;
}

/** The list, or undefined. */
export const askersNow = () => live;
