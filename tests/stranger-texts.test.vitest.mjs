/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/stranger-texts.test.vitest.mjs
 *	@Date: 2026-12-25T23:29:36-08:00 (1798270176)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T23:29:36-08:00 (1798270176)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The texts for many strangers in one finding (CLDMV/digby#170). Health gathers the addresses, so the server
 * reports no such reason itself and `findings-texts` doesn't see these.
 */

import { loadJsonv } from "@cldmv/rummage/jsonv";
import { describe, expect, it } from "vitest";

/** What health puts into `values` of the gathered finding. */
const VALUES = ["count", "addresses", "shown", "more"];
const names = (text) => [...text.matchAll(/\{\s*([a-z]+)\s*[,}]/g)].map((found) => found[1]);

describe("the texts for several strangers", () => {
	it("row 11: page, message and steps are there, the message names nothing, the others only what health gives", async () => {
		const { server } = await loadJsonv(new URL("../i18n/en-us.jsonv", import.meta.url));
		const { page, message, steps } = server.finding.stranger;
		expect([page.several, message.several, steps.several].map((text) => typeof text)).toEqual(["string", "string", "string"]);
		expect(message.several).not.toContain("{");
		expect([...names(page.several), ...names(steps.several)].filter((name) => !VALUES.includes(name))).toEqual([]);
		expect(names(page.several)).toEqual(["count", "shown", "more"]);
	});
});
