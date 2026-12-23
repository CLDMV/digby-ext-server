/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s8-session-random.test.vitest.mjs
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
 * @fileoverview The random run of slice S8 (CLDMV/digby#13): the row is data in `s8-session-random-rows.mjs`; this file only runs it.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s8-session-random-rows.mjs";

describe("S8 session: the random run", () => {
	for (const row of rows) {
		it(row.title, { timeout: row.timeout }, async () => {
			expect(await row.run()).toEqual(row.expect);
		});
	}
});
