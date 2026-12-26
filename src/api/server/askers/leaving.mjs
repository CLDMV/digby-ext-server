/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/askers/leaving.mjs
 *	@Date: 2026-12-25T21:36:51-08:00 (1798263411)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:36:51-08:00 (1798263411)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf, `ext.<app>.server.askers.leaving` (CLDMV/digby#113): which busy clients would stop being inside under
 * another views classifier. For the views extension, which builds the classifier of a change before it is saved.
 */

import { askersNow } from "../../../lib/askers-now.mjs";

/**
 * @param {(address: string, listener: string|null) => object} classify - of the views as they would be
 * @returns {{ address: string, listener: string|null, asked: number, before: object, after: object }[]}
 * @throws {TypeError} when `classify` isn't a function; and what it throws itself
 */
export function leaving(classify) {
	if (typeof classify !== "function") throw new TypeError("leaving needs a classify function");
	return askersNow().leaving(classify);
}
