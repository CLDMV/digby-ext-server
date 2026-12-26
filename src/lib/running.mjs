/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/running.mjs
 *	@Date: 2026-12-25T19:38:10-08:00 (1798256290)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:38:10-08:00 (1798256290)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The running engine (CLDMV/digby#13, slice S10): made here and nowhere else under `src/`, one at a time, and held for
 * the leaves.
 */

import { askersNow } from "./askers-now.mjs";
import { createEngine } from "./engine/engine.mjs";
import { refusal } from "./refusal.mjs";
import { current } from "./state.mjs";

/** The clock of the engine and of what runs beside it. `now` is performance.now() because the resolver reads its deadline on that clock; `wall` is Unix seconds, for cookies. */
export const clock = Object.freeze({ now: () => performance.now(), wall: () => Date.now() / 1000 });

let live = null;

/**
 * Make the engine over the pushed snapshots. One that runs already is stopped first.
 * @param {{ wire: object, resolve?: Function|null, own?: Function|null }} options
 * @returns {object} the engine
 */
export function start({ wire, resolve = null, own = null }) {
	stop();
	const engine = createEngine({
		wire,
		resolve,
		own,
		snapshots: () => ({ views: current("views"), zones: current("zones") }),
		clock,
		random: (n) => crypto.getRandomValues(new Uint8Array(n)),
		askers: askersNow()
	});
	live = engine;
	return engine;
}

/** The engine, or null. */
export const running = () => live;

/**
 * The engine, for a leaf that needs one.
 * @returns {object}
 * @throws an answer `NOT_READY` when the server isn't running
 */
export function ready() {
	if (live === null) throw refusal(Object.assign(new Error("the server isn't running"), { code: "NOT_READY", field: "server" }));
	return live;
}

/** Close the engine. Twice is fine. */
export function stop() {
	live?.close();
	live = null;
}
