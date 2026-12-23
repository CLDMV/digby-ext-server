/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s6-privacy.test.vitest.mjs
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
 * @fileoverview The suite of slice S6 (CLDMV/digby#13): the privacy rows 6.9. Each row is data in `s6-privacy-rows.mjs`, with a title that starts with its design
 * number; this file only runs them.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s6-privacy-rows.mjs";

describe("S6 engine: the privacy rows 6.9", () => {
	for (const row of rows) {
		it(row.title, { timeout: row.timeout }, async () => {
			expect(await row.run()).toEqual(row.expect);
		});
	}
});
