/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/snapshot/zones/hold.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf — exposed at `ext.<app>.server.snapshot.zones.hold` (CLDMV/digby#13, sections 4.1 and 4.7): zones asks the
 * server to stop using a zone's old version before a change that affects privacy is written. Granted to `@cldmv/digby-ext-zones` alone.
 * When it is refused nothing is marked, and zones refuses the save that asked for it.
 */

import { place } from "../../../../lib/holds.mjs";
import { refusal } from "../../../../lib/refusal.mjs";

/**
 * @param {{ zone: string, activation: string, number: number, everyone: boolean }} args - `number` is new for every attempt
 * @returns {{ ok: true }}
 * @throws {Error&{code:"BAD_HOLD",field:string}} an argument is malformed, or the number is in use
 * @throws {Error&{code:"HOLD_ENDED",field:"number"|"activation"}} its release came first, or a push of another activation was accepted
 */
export default function hold(args) {
	try {
		place(args);
	} catch (err) {
		throw refusal(err);
	}
	return { ok: true };
}
