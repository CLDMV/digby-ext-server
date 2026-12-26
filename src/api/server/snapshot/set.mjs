/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/snapshot/set.mjs
 *	@Date: 2026-12-01T03:24:06-08:00 (1796124246)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf — exposed at `ext.<app>.server.snapshot.set` (CLDMV/digby#63 §12.1): the one door
 * the compiled views classifier arrives through. The manifest opens it to `@cldmv/digby-ext-views` alone —
 * `callers: { "snapshot.set": [...] }`, the entry relative to this package's OWN mount (the slug; rummage
 * resolves it as mountPathOf(ext) + "." + entry) — and it is not in `public`: every other caller, extension or
 * client, is refused PERMISSION_DENIED by the host before this code runs. The leaf validates the shape and
 * stores the snapshot as the current pointer for `kind` in `src/lib/state.mjs`; a second set replaces the
 * pointer. No leaf hands the snapshot out (`snapshot.served` says its version): the server reads the pointer through its lib's `current(kind)`.
 */

import { answer } from "@cldmv/rummage/answer";
import { setCurrent } from "../../../lib/state.mjs";

/**
 * @param {string} kind - the snapshot's kind; §12.1 defines exactly one, "views"
 * @param {object} snapshot - the classifier snapshot: frozen, with a `classify` function and an integer `version`
 * @returns {{ ok: true, version: number }} the stored snapshot's version
 * @throws {Error&{code:"BAD_KIND",field:"kind"}} `kind` is not "views"
 * @throws {Error&{code:"BAD_SNAPSHOT",field:"snapshot"}} the snapshot is not frozen, carries no `classify`
 *   function, or its `version` is not an integer
 */
export default function set(kind, snapshot) {
	if (kind !== "views") {
		throw answer("BAD_KIND", `kind is "views", got ${JSON.stringify(kind)}`, { field: "kind" });
	}
	if (!snapshot || typeof snapshot !== "object" || !Object.isFrozen(snapshot) || typeof snapshot.classify !== "function" || !Number.isInteger(snapshot.version)) {
		throw answer("BAD_SNAPSHOT", "snapshot is the compiled classifier snapshot — frozen, with a classify function and an integer version", { field: "snapshot" });
	}
	setCurrent(kind, snapshot);
	return { ok: true, version: snapshot.version };
}
