/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/refusal.mjs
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
 * @fileoverview Turns the plain errors of `src/lib/engine/` and `src/lib/holds.mjs` into rummage's `answer()`. The engine may not import
 * rummage, so it throws a plain `Error` with `code` and `field`; the zones leaves call {@link refusal} on whatever it throws.
 */

import { answer } from "@cldmv/rummage/answer";

/**
 * The answer for a refusal that carries a code and a field, or the error itself when it isn't one (a coding mistake stays a fault).
 * @param {unknown} err
 * @returns {Error}
 */
export function refusal(err) {
	if (err instanceof Error && typeof err.code === "string" && typeof err.field === "string") {
		return answer(err.code, err.message, { field: err.field });
	}
	return err instanceof Error ? err : new Error(String(err));
}
