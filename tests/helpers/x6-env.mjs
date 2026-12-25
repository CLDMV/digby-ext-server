/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/x6-env.mjs
 *	@Date: 2026-12-25T15:10:57-08:00 (1798240257)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:10:57-08:00 (1798240257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the rows of early refresh (CLDMV/digby#112) have in common: the engine of the S7b rows with a resolver
 * whose answers carry a TTL the row chooses, and a few words for filling the cache and asking it.
 */

import { part, recA } from "./s3-zones.mjs";
import { env, lan, once, values } from "./s7b-env.mjs";

export const NAME = "www.example.com.";

/** An answer whose one address says which call brought it: `10.0.20.<call>`. */
export const lives = (ttl) => (question, options, n) => part({ answers: [recA(question.name, `10.0.20.${n}`, ttl)] });

/** An engine whose answers live `ttl` seconds. `begun` of a call is the number of replies sent before it began. */
export async function make({ ttl = 100, answers = lives(ttl), ...more } = {}) {
	let api;
	api = await env({ answers, begin: () => api?.channel.sent.length ?? 0, ...more });
	let at = 0;
	/** Move the clock to `seconds` after the start. */
	api.to = (seconds) => {
		const target = Math.round(seconds * 1000);
		api.clock.advance(target - at);
		at = target;
	};
	/** Fill the cache: one question and the call it needs. */
	api.fill = (name = NAME, source = lan(), over = {}) => once(api, { name, ...over }, source);
	/** One question that is answered at once, or waits: the reply's address, or null while it waits. Nothing is released. */
	api.hit = (name = NAME, source = lan(), over = {}) => {
		const before = api.channel.sent.length;
		api.ask({ name, ...over }, source);
		return api.channel.sent.length > before ? (values(api.last())[0] ?? api.last().rcode) : null;
	};
	/** How often each counter of early refresh has been raised. */
	api.prefetch = () => api.counters().prefetch ?? { started: 0, failed: 0, skipped: 0 };
	return api;
}
