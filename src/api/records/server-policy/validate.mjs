/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/records/server-policy/validate.mjs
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
 * @fileoverview The `server-policy` record's validate leaf, composed at `self.records.serverPolicy.validate` (CLDMV/digby#13, slice
 * S10). For administrators. An update replaces a section whole.
 */

import { self } from "@cldmv/rummage/runtime";
import { checkWrite } from "../../../lib/policy-record.mjs";
import { refusal } from "../../../lib/refusal.mjs";

export async function validate(mutation, current) {
	// the gate first: nothing is looked at for anybody else
	await self.host.admin.require("server-policy");
	if (mutation.op === "delete") return;
	try {
		checkWrite(current, mutation.fields);
	} catch (err) {
		throw refusal(err);
	}
	return { fields: { ...mutation.fields, key: "default" } };
}
