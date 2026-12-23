/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-engine.test.vitest.mjs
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
 * @fileoverview The suite of slice S6 (CLDMV/digby#13): the engine rows 6.1 to 6.8 and 6.10 to 6.14 and the review points. Each row is data in `s6-engine-rows.mjs`, with a title that starts with its design
 * number; this file only runs them.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s6-engine-rows.mjs";

describe("S6 engine: the engine rows 6.1 to 6.8 and 6.10 to 6.14 and the review points", () => {
	for (const row of rows) {
		it(row.title, { timeout: row.timeout }, async () => {
			expect(await row.run()).toEqual(row.expect);
		});
	}
});
