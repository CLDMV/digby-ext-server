/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/askers-env.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The rows of who asks (CLDMV/digby#113): the clients of the views stand-in, and a list of askers on a fake clock. The
 * imports of `src/` are made at the call, so a missing file fails the rows that need it and not the whole suite.
 */

import { createClock } from "./clock.mjs";

export const HOME = Object.freeze({ view: "home", recursion: true, internal: true, isLan: true });
export const PUBLIC = Object.freeze({ view: "public", recursion: true, internal: false, isLan: false });
export const SHUT = Object.freeze({ view: "public", recursion: false, internal: false, isLan: false });
export const NOREC = Object.freeze({ view: "cameras", recursion: false, internal: true, isLan: true });

export const MINUTE = 60_000;

/** A views snapshot: `pick(address, listener)` says which client it is. */
export const viewsOf = (pick, version = 1) => Object.freeze({ version, classify: (address, listener) => pick(address, listener) });

/** A list of askers for which every `10.x` address is near. */
export async function askersEnv({ views = viewsOf(() => HOME), near = (octets) => octets.length === 4 && octets[0] === 10 } = {}) {
	const { createAskers } = await import("../../src/lib/engine/askers.mjs");
	const { parseAddress } = await import("../../src/lib/engine/address.mjs");
	const clock = createClock();
	const held = { views };
	const askers = createAskers({ near, views: () => held.views, clock });
	/** `times` questions, each classified by the snapshot of now. */
	const ask = (address, times = 1, listener = "lan") => {
		for (let i = 0; i < times; i++) askers.asked(parseAddress(address), listener, held.views?.classify(address, listener) ?? HOME);
	};
	const turn = (address, listener = "lan") => askers.turned(parseAddress(address), listener);
	const named = () => askers.strangers().map((one) => one.address);
	return { askers, clock, held, ask, turn, named };
}
