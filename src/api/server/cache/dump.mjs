/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/cache/dump.mjs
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
 * @fileoverview Slothlet leaf, `ext.<app>.server.cache.dump` (CLDMV/digby#13, slice S10): one page of what is kept, `{ after, limit }`.
 * For administrators, a read-only one included: it shows what clients looked up and changes nothing.
 */

import { self } from "@cldmv/rummage/runtime";
import { refusal } from "../../../lib/refusal.mjs";
import { ready } from "../../../lib/running.mjs";

export async function dump(page) {
	await self.host.admin.require("server.cache.dump");
	const engine = ready();
	try {
		return engine.cache.dump(page ?? {});
	} catch (err) {
		throw refusal(err);
	}
}
