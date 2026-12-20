/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/settings/list.mjs
 *	@Date: 2026-10-31T21:58:48-07:00 (1793509128)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { protectedList } from "@cldmv/rummage/storage";
import { settings } from "../../../../sql/settings.mjs";

/**
 * Slothlet leaf — exposed at ext.<app>.server.settings.list
 * (siblings reach it as self.settings.list).
 * Returns { key: { ...descriptor, current } } for every setting the
 * caller has read access to. Private settings the caller can't read
 * are silently omitted from the listing.
 */
export default protectedList(settings);
