/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-fix1.test.vitest.mjs
 *	@Date: 2026-12-23T12:25:13-08:00 (1798057513)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:25:13-08:00 (1798057513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The suite of the fix round after the review of S6 (CLDMV/digby#13). Each row is data in `s6-fix1-rows.mjs`; this file only runs them.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s6-fix1-rows.mjs";

describe("S6 engine: the fix round after the review", () => {
	for (const row of rows) {
		it(row.title, { timeout: row.timeout }, async () => {
			expect(await row.run()).toEqual(row.expect);
		});
	}
});
