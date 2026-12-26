/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/names/kept.mjs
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
 * @fileoverview Slothlet leaf, `ext.<app>.server.names.kept` (CLDMV/digby#13, slice S10): whether a name is one that is answered here
 * and never asked in public. It needs no engine.
 */

import { builtinZone } from "../../../lib/engine/builtin.mjs";
import { wire } from "../../../lib/engine/codec.mjs";
import { fold } from "../../../lib/engine/names.mjs";
import { refusal } from "../../../lib/refusal.mjs";

/**
 * @param {{ name: string }} args a name in presentation form, with or without the last dot
 * @returns {boolean}
 * @throws an answer `BAD_NAME`
 */
export function kept(args) {
	const { domain } = wire();
	let name;
	try {
		name = domain.canonical(args?.name, ".");
	} catch (err) {
		throw refusal(Object.assign(new Error(`name: ${err.message}`), { code: "BAD_NAME", field: "name" }));
	}
	return builtinZone(fold(name)) !== null;
}
