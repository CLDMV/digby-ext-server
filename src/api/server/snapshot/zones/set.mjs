/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/snapshot/zones/set.mjs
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
 * @fileoverview Slothlet leaf — exposed at `ext.<app>.server.snapshot.zones.set` (CLDMV/digby#13, section 4.1): the one door the compiled
 * zones arrive through. The manifest opens it to `@cldmv/digby-ext-zones` alone, and it is not in `public`. It is separate from
 * `snapshot.set` because `callers` grants per leaf: with one leaf for both kinds, views could push zones and the other way round.
 *
 * A push is validated and indexed first; only then does it end the holds it names and put the new index in place. A refused push
 * settles nothing and leaves the previous index in use.
 */

import { buildIndex } from "../../../../lib/engine/intake.mjs";
import { settle } from "../../../../lib/holds.mjs";
import { refusal } from "../../../../lib/refusal.mjs";

/**
 * @param {object} container - `{ version, activation, zones, failed, disabled, older, settled }`, frozen (section 4.1)
 * @returns {{ ok: true, version: number, zones: number }}
 * @throws {Error&{code:"BAD_SNAPSHOT",field:"snapshot"}} the container breaks a check of section 4.2
 */
export default function set(container) {
	let index;
	try {
		index = buildIndex(container);
	} catch (err) {
		throw refusal(err);
	}
	settle({ activation: container.activation, settled: container.settled, index });
	return { ok: true, version: index.version, zones: index.count.zones };
}
