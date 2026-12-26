/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/status.mjs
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
 * @fileoverview Slothlet leaf, `ext.<app>.server.status`, the command `server.stats` (CLDMV/digby#13, section 12.4): the state of the
 * engine, and where its policy came from.
 */

import { policyReader } from "../../lib/policy-record.mjs";
import { ready } from "../../lib/running.mjs";
import { peek as upstreamOf } from "../../lib/upstream.mjs";

export function status() {
	const engine = ready();
	// The engine knows only that it has a way to ask; whether a resolver is at the other end of it, the way knows.
	return { ...engine.status(), resolver: upstreamOf()?.there() ?? false, policy: policyReader().state() };
}
