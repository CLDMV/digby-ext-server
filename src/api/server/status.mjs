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
 * engine, and where its policy came from. `askers` holds addresses of devices, so it is told to administrators only, those with a
 * read-only key included (CLDMV/digby#113).
 */

import { self } from "@cldmv/rummage/runtime";
import { policyReader } from "../../lib/policy-record.mjs";
import { ready } from "../../lib/running.mjs";
import { peek as upstreamOf } from "../../lib/upstream.mjs";

export async function status() {
	const { askers, ...state } = ready().status();
	const admin = (await self.host.admin.allowed()) === true;
	// The engine knows only that it has a way to ask; whether a resolver is at the other end of it, the way knows.
	return { ...state, resolver: upstreamOf()?.there() ?? false, policy: policyReader().state(), ...(admin ? { askers } : {}) };
}
