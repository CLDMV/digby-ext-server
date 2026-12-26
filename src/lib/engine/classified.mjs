/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/classified.mjs
 *	@Date: 2026-12-25T21:36:27-08:00 (1798263387)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:36:27-08:00 (1798263387)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What a client classifies as under a views snapshot (CLDMV/digby#13): asked by the engine for each query, and by the
 * list of askers for each address it keeps.
 */

/**
 * @param {object} views
 * @param {string} text - the client's address
 * @param {string|null} listener
 * @returns {object} `{ view, recursion, internal, isLan }`
 * @throws {Error} code `BAD_CLASSIFY` when the classifier gives no view; and what it throws itself
 */
export function classified(views, text, listener) {
	const client = views.classify(text, listener);
	if (client === null || typeof client !== "object" || typeof client.view !== "string") {
		throw Object.assign(new Error("classify gave no view"), { code: "BAD_CLASSIFY" });
	}
	return client;
}
