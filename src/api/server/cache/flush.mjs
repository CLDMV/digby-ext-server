/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/cache/flush.mjs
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
 * @fileoverview Slothlet leaf, `ext.<app>.server.cache.flush` (CLDMV/digby#13, slice S10): forget what is kept, or what matches
 * `{ name, view, below }`. For administrators whose key may write: it changes no record, so rummage itself wouldn't refuse a
 * read-only one.
 */

import { self } from "@cldmv/rummage/runtime";
import { givenName } from "../../../lib/name.mjs";
import { refusal } from "../../../lib/refusal.mjs";
import { ready } from "../../../lib/running.mjs";

const KEYS = ["name", "view", "below"];

export async function flush(what) {
	await self.host.admin.require("server.cache.flush");
	if (!(await self.host.edit.allowed())) throw self.host.errors.answer("read-only", "server.cache.flush: refused: the caller is read-only");
	const engine = ready();
	// anything else holds no name, and would empty everything
	if (what !== undefined && what !== null && (typeof what !== "object" || Array.isArray(what))) {
		throw self.host.errors.answer("BAD_ARGUMENT", "server.cache.flush takes { name, view, below }, or nothing", { field: "what" });
	}
	// a misspelt key would do the same
	const unknown = Object.keys(what ?? {}).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) throw self.host.errors.answer("BAD_ARGUMENT", `server.cache.flush doesn't take ${unknown}`, { field: unknown });
	// what is kept is kept under canonical names: a name written another way would match nothing
	const which = what?.name === undefined ? (what ?? {}) : { ...what, name: givenName(what.name) };
	try {
		return engine.cache.flush(which);
	} catch (err) {
		throw refusal(err);
	}
}
