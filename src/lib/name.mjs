/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/name.mjs
 *	@Date: 2026-12-25T19:52:05-08:00 (1798257125)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:52:05-08:00 (1798257125)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A domain name a caller gives (CLDMV/digby#13, slice S10), in the form the engine keeps names in.
 */

import { wire } from "./engine/codec.mjs";
import { fold } from "./engine/names.mjs";
import { refusal } from "./refusal.mjs";

/**
 * @param {string} given a name in presentation form, with or without the last dot
 * @returns {string} canonical, with the last dot, folded
 * @throws an answer `BAD_NAME`
 */
export function givenName(given) {
	const { domain } = wire();
	try {
		return fold(domain.canonical(given, "."));
	} catch (err) {
		throw refusal(Object.assign(new Error(`name: ${err.message}`), { code: "BAD_NAME", field: "name" }));
	}
}
