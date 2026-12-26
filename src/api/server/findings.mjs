/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/findings.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf, `ext.<app>.server.findings` (CLDMV/digby#18): what is wrong with the DNS server, as a finished
 * list, from memory. It names addresses of devices: it is not in `public` and no command, and `callers` of the manifest is to
 * open it to `@cldmv/digby-ext-health` alone.
 */

import { findingsOf } from "../../lib/findings.mjs";
import { firstHeld } from "../../lib/first.mjs";
import { policyReader } from "../../lib/policy-record.mjs";
import { ready } from "../../lib/running.mjs";

/**
 * @returns {Promise<object[]>} the findings; an empty list when nothing is wrong
 * @throws an answer `NOT_READY` when the server isn't running: an empty list would say that all is well
 */
export async function findings() {
	const { askers } = ready().status();
	return findingsOf({ policy: policyReader().state(), strangers: askers.strangers, first: firstHeld() });
}
