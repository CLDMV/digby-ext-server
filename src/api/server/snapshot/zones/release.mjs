/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/snapshot/zones/release.mjs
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
 * @fileoverview Slothlet leaf — exposed at `ext.<app>.server.snapshot.zones.release` (CLDMV/digby#13, sections 4.1 and 4.7): ends a hold
 * after a rollback. Granted to `@cldmv/digby-ext-zones` alone. It also answers `{ ok: true }` when the hold is gone already; a release
 * the server doesn't know yet is remembered, because it can overtake its hold.
 */

import { release as end } from "../../../../lib/holds.mjs";
import { refusal } from "../../../../lib/refusal.mjs";

/**
 * @param {{ activation: string, number: number }} args
 * @returns {{ ok: true }}
 * @throws {Error&{code:"BAD_HOLD",field:string}} the arguments aren't an activation and a number
 */
export default function release(args) {
	try {
		end(args);
	} catch (err) {
		throw refusal(err);
	}
	return { ok: true };
}
