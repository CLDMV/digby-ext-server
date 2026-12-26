/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/snapshot/served.mjs
 *	@Date: 2026-12-25T22:29:21-08:00 (1798266561)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:29:21-08:00 (1798266561)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf `server.snapshot.served` (CLDMV/digby#159): which snapshot the server is answering with,
 * by its version. It reads the pointer `snapshot.set` stores, so it holds after a restart of the pusher alone and says
 * `null` after one of the server. It needs no running engine and names no address. The manifest opens it to
 * `@cldmv/digby-ext-views` alone.
 */

import { current } from "../../../lib/state.mjs";

/** @returns {{ views: number|null }} the version of the current views classifier, null while there is none */
export default function served() {
	return { views: current("views")?.version ?? null };
}
